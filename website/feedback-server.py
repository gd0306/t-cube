#!/usr/bin/env python3
"""Lightweight MySQL-backed feedback API for tcube.gd306.cn (Python 3.8+)."""

from datetime import datetime, timezone
import hashlib
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
import os
import re
import secrets
import signal
import sys
import threading
import time
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import parse_qs, urlparse

import pymysql
from pymysql.cursors import DictCursor

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
)
LOGGER = logging.getLogger("tcube-feedback")

VALID_KINDS = ("bug", "feature", "ux", "other")
PLATFORM_MAP = {
    "all": "ALL",
    "win": "Win",
    "windows": "Win",
    "mac": "Mac",
    "macos": "Mac",
}
VALID_PLATFORMS = ("ALL", "Win", "Mac")
MAX_BODY_BYTES = 32 * 1024
SUBMIT_WINDOW_SHORT = 600
SUBMIT_LIMIT_SHORT = 5
SUBMIT_WINDOW_LONG = 86400
SUBMIT_LIMIT_LONG = 20
UPVOTE_WINDOW = 60
UPVOTE_LIMIT = 30
UPVOTE_PATH_RE = re.compile(r"^/api/feedback/([1-9][0-9]{0,17})/upvote/?$")
APP_VERSION_RE = re.compile(r"^[0-9A-Za-z._+\- ]{0,32}$")


class Config:
    def __init__(self) -> None:
        self.db_host = os.environ.get("TCUBE_DB_HOST", "127.0.0.1")
        self.db_port = int(os.environ.get("TCUBE_DB_PORT", "3306"))
        self.db_user = os.environ.get("TCUBE_DB_USER", "root")
        self.db_password = os.environ.get("TCUBE_DB_PASSWORD", "")
        self.db_name = os.environ.get("TCUBE_DB_NAME", "tcube_feedback")
        self.bind_host = os.environ.get("TCUBE_FEEDBACK_BIND", "127.0.0.1")
        self.bind_port = int(os.environ.get("TCUBE_FEEDBACK_PORT", "8788"))
        self.salt = os.environ.get("TCUBE_FEEDBACK_SALT") or secrets.token_hex(32)


CONFIG = Config()


class SlidingWindowLimiter:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._buckets: Dict[str, List[float]] = {}

    def check_and_record(
        self, key: str, limits: List[Tuple[int, int]]
    ) -> Tuple[bool, int]:
        now = time.monotonic()
        max_window = max(w for w, _ in limits)
        with self._lock:
            entries = [ts for ts in self._buckets.get(key, []) if now - ts < max_window]
            for window_sec, max_count in limits:
                recent = [ts for ts in entries if now - ts < window_sec]
                if len(recent) >= max_count:
                    retry_after = max(1, int(window_sec - (now - recent[0])) + 1)
                    self._buckets[key] = entries
                    return False, retry_after
            entries.append(now)
            self._buckets[key] = entries
            if len(self._buckets) > 4096:
                cutoff = now - max_window
                self._buckets = {
                    k: [t for t in v if t >= cutoff]
                    for k, v in self._buckets.items()
                    if v and v[-1] >= cutoff
                }
            return True, 0


SUBMIT_LIMITER = SlidingWindowLimiter()
UPVOTE_LIMITER = SlidingWindowLimiter()


def get_connection() -> pymysql.connections.Connection:
    return pymysql.connect(
        host=CONFIG.db_host,
        port=CONFIG.db_port,
        user=CONFIG.db_user,
        password=CONFIG.db_password,
        database=CONFIG.db_name,
        charset="utf8mb4",
        cursorclass=DictCursor,
        autocommit=False,
        connect_timeout=5,
        read_timeout=10,
        write_timeout=10,
    )


def hash_identity(raw_ip: str) -> str:
    payload = "{}:{}".format(CONFIG.salt, raw_ip).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def format_timestamp(value: Any, unix_ts: Any = None) -> str:
    if unix_ts is not None:
        try:
            return (
                datetime.fromtimestamp(float(unix_ts), tz=timezone.utc)
                .isoformat()
                .replace("+00:00", "Z")
            )
        except (TypeError, ValueError, OSError):
            pass
    if isinstance(value, datetime):
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc).isoformat().replace("+00:00", "Z")
        return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    return str(value or "")


def serialize_public_item(row: Dict[str, Any], voted: bool = False) -> Dict[str, Any]:
    """Strictly serialize ONLY public fields. Never include contact, IP, or UA."""
    return {
        "id": int(row["id"]),
        "kind": str(row["kind"]),
        "platform": str(row["platform"]),
        "title": str(row["title"]),
        "description": str(row["description"]),
        "app_version": str(row.get("app_version") or ""),
        "status": str(row.get("status") or "open"),
        "upvotes": int(row.get("upvotes") or 0),
        "voted": bool(voted),
        "created_at": format_timestamp(row.get("created_at"), row.get("created_ts")),
    }


def normalize_platform(raw: Any) -> Optional[str]:
    if not isinstance(raw, str):
        return None
    key = raw.strip().lower()
    return PLATFORM_MAP.get(key)


def clean_single_line(raw: Any, max_len: int) -> str:
    if not isinstance(raw, str):
        return ""
    text = re.sub(r"[\r\n\t]+", " ", raw).strip()
    return text[:max_len]


def clean_multiline(raw: Any, max_len: int) -> str:
    if not isinstance(raw, str):
        return ""
    text = raw.replace("\r\n", "\n").replace("\r", "\n").strip()
    text = re.sub(r"\n{4,}", "\n\n\n", text)
    return text[:max_len]


class FeedbackHandler(BaseHTTPRequestHandler):
    server_version = "TCubeFeedback/1.0"

    def log_message(self, fmt: str, *args: Any) -> None:
        LOGGER.info("%s - %s", self.client_ip(), fmt % args)

    def client_ip(self) -> str:
        real_ip = self.headers.get("X-Real-IP", "").strip()
        if real_ip:
            return real_ip
        forwarded = self.headers.get("X-Forwarded-For", "").strip()
        if forwarded:
            return forwarded.split(",")[0].strip()
        return self.client_address[0] if self.client_address else "127.0.0.1"

    def send_json(self, status: int, payload: Dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def read_json_body(self) -> Tuple[Optional[Dict[str, Any]], Optional[Tuple[int, str]]]:
        length_header = self.headers.get("Content-Length", "0")
        try:
            length = int(length_header)
        except ValueError:
            return None, (HTTPStatus.BAD_REQUEST, "invalid_content_length")
        if length <= 0:
            return None, (HTTPStatus.BAD_REQUEST, "empty_body")
        if length > MAX_BODY_BYTES:
            return None, (HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "payload_too_large")
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return None, (HTTPStatus.BAD_REQUEST, "invalid_json")
        if not isinstance(data, dict):
            return None, (HTTPStatus.BAD_REQUEST, "invalid_json_object")
        return data, None

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        if path == "/api/feedback/health":
            self.handle_health()
            return
        if path == "/api/feedback":
            self.handle_list(parse_qs(parsed.query, keep_blank_values=False))
            return
        self.send_json(HTTPStatus.NOT_FOUND, {"error": "not_found"})

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        if path == "/api/feedback":
            self.handle_create()
            return
        match = UPVOTE_PATH_RE.match(parsed.path)
        if match:
            self.handle_upvote(int(match.group(1)))
            return
        self.send_json(HTTPStatus.NOT_FOUND, {"error": "not_found"})

    def handle_health(self) -> None:
        conn = None
        try:
            conn = get_connection()
            with conn.cursor() as cur:
                cur.execute("SELECT 1 AS ok")
                cur.fetchone()
            self.send_json(HTTPStatus.OK, {"ok": True})
        except Exception as exc:
            LOGGER.error("Health check failed: %s", exc)
            self.send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"ok": False, "error": "db_unavailable"})
        finally:
            if conn:
                conn.close()

    def handle_list(self, query: Dict[str, List[str]]) -> None:
        platform_param = (query.get("platform", [""])[0] or "").strip()
        kind_param = (query.get("kind", [""])[0] or "").strip().lower()
        sort_param = (query.get("sort", ["recent"])[0] or "recent").strip().lower()
        search_param = (query.get("q", [""])[0] or "").strip()[:60]

        try:
            limit = int(query.get("limit", ["30"])[0])
        except ValueError:
            limit = 30
        limit = max(1, min(limit, 50))

        try:
            offset = int(query.get("offset", ["0"])[0])
        except ValueError:
            offset = 0
        offset = max(0, min(offset, 500))

        conditions: List[str] = []
        params: List[Any] = []

        if platform_param and platform_param.lower() != "any":
            normalized = normalize_platform(platform_param)
            if normalized in VALID_PLATFORMS:
                conditions.append("f.platform = %s")
                params.append(normalized)

        if kind_param and kind_param != "all":
            if kind_param in VALID_KINDS:
                conditions.append("f.kind = %s")
                params.append(kind_param)

        if search_param:
            like = "%{}%".format(search_param.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_"))
            conditions.append("(f.title LIKE %s OR f.description LIKE %s)")
            params.extend([like, like])

        where_sql = ("WHERE " + " AND ".join(conditions)) if conditions else ""
        order_sql = (
            "ORDER BY f.upvotes DESC, f.created_at DESC, f.id DESC"
            if sort_param == "top"
            else "ORDER BY f.created_at DESC, f.id DESC"
        )

        voter_hash = hash_identity(self.client_ip())

        conn = None
        try:
            conn = get_connection()
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT
                        f.id, f.kind, f.platform, f.title, f.description,
                        f.app_version, f.status, f.upvotes, f.created_at,
                        UNIX_TIMESTAMP(f.created_at) AS created_ts,
                        CASE WHEN u.voter_hash IS NULL THEN 0 ELSE 1 END AS voted
                    FROM feedback_items f
                    LEFT JOIN feedback_upvotes u
                        ON u.feedback_id = f.id AND u.voter_hash = %s
                    {where_sql}
                    {order_sql}
                    LIMIT %s OFFSET %s
                    """.format(where_sql=where_sql, order_sql=order_sql),
                    [voter_hash] + params + [limit, offset],
                )
                rows = cur.fetchall()

                cur.execute(
                    """
                    SELECT
                        COUNT(*) AS total,
                        SUM(CASE WHEN kind = 'bug' THEN 1 ELSE 0 END) AS bug,
                        SUM(CASE WHEN kind = 'feature' THEN 1 ELSE 0 END) AS feature,
                        SUM(CASE WHEN kind = 'ux' THEN 1 ELSE 0 END) AS ux,
                        SUM(CASE WHEN kind = 'other' THEN 1 ELSE 0 END) AS other,
                        SUM(CASE WHEN platform = 'ALL' THEN 1 ELSE 0 END) AS all_platform,
                        SUM(CASE WHEN platform = 'Win' THEN 1 ELSE 0 END) AS win,
                        SUM(CASE WHEN platform = 'Mac' THEN 1 ELSE 0 END) AS mac
                    FROM feedback_items
                    """
                )
                stats_row = cur.fetchone() or {}

            items = [
                serialize_public_item(row, voted=bool(row.get("voted")))
                for row in rows
            ]
            stats = {
                "total": int(stats_row.get("total") or 0),
                "bug": int(stats_row.get("bug") or 0),
                "feature": int(stats_row.get("feature") or 0),
                "ux": int(stats_row.get("ux") or 0),
                "other": int(stats_row.get("other") or 0),
                "all_platform": int(stats_row.get("all_platform") or 0),
                "win": int(stats_row.get("win") or 0),
                "mac": int(stats_row.get("mac") or 0),
            }
            self.send_json(HTTPStatus.OK, {"items": items, "stats": stats})
        except Exception as exc:
            LOGGER.error("Failed to list feedback: %s", exc)
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "server_error"})
        finally:
            if conn:
                conn.close()

    def handle_create(self) -> None:
        data, err = self.read_json_body()
        if err is not None:
            status, code = err
            self.send_json(status, {"error": code})
            return
        assert data is not None

        # Honeypot anti-spam trap
        if str(data.get("website") or "").strip():
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid_request"})
            return

        kind = str(data.get("kind") or "feature").strip().lower()
        if kind not in VALID_KINDS:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid_kind"})
            return

        platform = normalize_platform(data.get("platform"))
        if platform not in VALID_PLATFORMS:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid_platform"})
            return

        title = clean_single_line(data.get("title"), 120)
        if len(title) < 2:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "title_too_short"})
            return

        description = clean_multiline(data.get("description"), 4000)
        if len(description) < 5:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "description_too_short"})
            return

        contact = clean_single_line(data.get("contact"), 160)
        app_version = clean_single_line(data.get("app_version"), 32)
        if app_version and not APP_VERSION_RE.match(app_version):
            app_version = ""

        ip_hash = hash_identity(self.client_ip())
        allowed, retry_after = SUBMIT_LIMITER.check_and_record(
            ip_hash,
            [
                (SUBMIT_WINDOW_SHORT, SUBMIT_LIMIT_SHORT),
                (SUBMIT_WINDOW_LONG, SUBMIT_LIMIT_LONG),
            ],
        )
        if not allowed:
            self.send_json(
                HTTPStatus.TOO_MANY_REQUESTS,
                {"error": "rate_limited", "retry_after": retry_after},
            )
            return

        user_agent = clean_single_line(self.headers.get("User-Agent", ""), 255)

        conn = None
        try:
            conn = get_connection()
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO feedback_items
                        (kind, platform, title, description, app_version, contact, status, upvotes, client_ip_hash, user_agent)
                    VALUES
                        (%s, %s, %s, %s, %s, %s, 'open', 1, %s, %s)
                    """,
                    (kind, platform, title, description, app_version, contact, ip_hash, user_agent),
                )
                item_id = int(cur.lastrowid)
                cur.execute(
                    """
                    INSERT IGNORE INTO feedback_upvotes (feedback_id, voter_hash)
                    VALUES (%s, %s)
                    """,
                    (item_id, ip_hash),
                )
                cur.execute(
                    """
                    SELECT
                        id, kind, platform, title, description, app_version,
                        status, upvotes, created_at, UNIX_TIMESTAMP(created_at) AS created_ts
                    FROM feedback_items
                    WHERE id = %s
                    """,
                    (item_id,),
                )
                row = cur.fetchone()
            conn.commit()
            assert row is not None
            self.send_json(
                HTTPStatus.CREATED,
                {
                    "item": serialize_public_item(row, voted=True),
                    "contact_saved": bool(contact),
                },
            )
        except Exception as exc:
            if conn:
                conn.rollback()
            LOGGER.error("Failed to create feedback: %s", exc)
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "server_error"})
        finally:
            if conn:
                conn.close()

    def handle_upvote(self, item_id: int) -> None:
        voter_hash = hash_identity(self.client_ip())
        allowed, retry_after = UPVOTE_LIMITER.check_and_record(
            voter_hash,
            [(UPVOTE_WINDOW, UPVOTE_LIMIT)],
        )
        if not allowed:
            self.send_json(
                HTTPStatus.TOO_MANY_REQUESTS,
                {"error": "rate_limited", "retry_after": retry_after},
            )
            return

        conn = None
        try:
            conn = get_connection()
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT id, upvotes FROM feedback_items WHERE id = %s FOR UPDATE",
                    (item_id,),
                )
                row = cur.fetchone()
                if not row:
                    conn.rollback()
                    self.send_json(HTTPStatus.NOT_FOUND, {"error": "not_found"})
                    return

                cur.execute(
                    "SELECT 1 FROM feedback_upvotes WHERE feedback_id = %s AND voter_hash = %s",
                    (item_id, voter_hash),
                )
                already_voted = cur.fetchone() is not None

                if already_voted:
                    cur.execute(
                        "DELETE FROM feedback_upvotes WHERE feedback_id = %s AND voter_hash = %s",
                        (item_id, voter_hash),
                    )
                    cur.execute(
                        "UPDATE feedback_items SET upvotes = GREATEST(upvotes - 1, 0) WHERE id = %s",
                        (item_id,),
                    )
                    voted = False
                else:
                    cur.execute(
                        "INSERT IGNORE INTO feedback_upvotes (feedback_id, voter_hash) VALUES (%s, %s)",
                        (item_id, voter_hash),
                    )
                    cur.execute(
                        "UPDATE feedback_items SET upvotes = upvotes + 1 WHERE id = %s",
                        (item_id,),
                    )
                    voted = True

                cur.execute("SELECT upvotes FROM feedback_items WHERE id = %s", (item_id,))
                updated = cur.fetchone()
            conn.commit()
            self.send_json(
                HTTPStatus.OK,
                {
                    "id": item_id,
                    "upvotes": int(updated["upvotes"]) if updated else 0,
                    "voted": voted,
                },
            )
        except Exception as exc:
            if conn:
                conn.rollback()
            LOGGER.error("Failed to toggle upvote for %s: %s", item_id, exc)
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "server_error"})
        finally:
            if conn:
                conn.close()


def main() -> None:
    if not CONFIG.db_password:
        LOGGER.warning("TCUBE_DB_PASSWORD is empty; check /etc/t-cube-feedback/env")

    server = ThreadingHTTPServer((CONFIG.bind_host, CONFIG.bind_port), FeedbackHandler)
    server.daemon_threads = True

    def handle_signal(signum: int, _frame: Any) -> None:
        LOGGER.info("Received signal %s, shutting down...", signum)
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    LOGGER.info(
        "T-Cube feedback API listening on http://%s:%d (db=%s)",
        CONFIG.bind_host,
        CONFIG.bind_port,
        CONFIG.db_name,
    )
    try:
        server.serve_forever()
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
