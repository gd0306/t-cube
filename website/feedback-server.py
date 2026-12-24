#!/usr/bin/env python3
"""Lightweight MySQL-backed feedback & admin API for tcube.gd306.cn (Python 3.8+)."""

import base64
from datetime import datetime, timezone
import hashlib
import hmac
from http import HTTPStatus
from http.client import HTTPConnection, HTTPException
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
import os
import re
import secrets
import signal
import threading
import time
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import parse_qs, urlencode, urlparse

import pymysql
from pymysql.cursors import DictCursor

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
)
LOGGER = logging.getLogger("tcube-feedback")

VALID_KINDS = ("bug", "feature", "ux", "other")
VALID_STATUSES = ("open", "planned", "in_progress", "done")
PLATFORM_MAP = {
    "all": "ALL",
    "win": "Win",
    "windows": "Win",
    "mac": "Mac",
    "macos": "Mac",
}
VALID_PLATFORMS = ("ALL", "Win", "Mac")

MAX_BODY_BYTES = 32 * 1024
MAX_MASCOT_BODY_BYTES = 3_670_016
MAX_MASCOT_RESPONSE_BYTES = 16 * 1024 * 1024
FEEDBACK_SCHEMA_VERSION = 3
RELEASE_PATH = os.environ.get("TCUBE_RELEASE_PATH", "/var/www/html/t-cube/release.json")
ADMIN_ALLOWED_ORIGIN = "https://tcube.gd306.cn"
DOWNLOAD_STATS_CACHE_TTL = 5.0
SUBMIT_WINDOW_SHORT = 600
SUBMIT_LIMIT_SHORT = 5
SUBMIT_WINDOW_LONG = 86400
SUBMIT_LIMIT_LONG = 20
UPVOTE_WINDOW = 60
UPVOTE_LIMIT = 30
ADMIN_LOGIN_WINDOW = 900
ADMIN_LOGIN_LIMIT = 5

ADMIN_COOKIE_NAME = "tcube_admin_session"
ADMIN_SESSION_TTL = 7 * 86400
PBKDF2_ITERATIONS = 200000

UPVOTE_PATH_RE = re.compile(r"^/api/feedback/([1-9][0-9]{0,17})/upvote/?$")
ADMIN_ITEM_PATH_RE = re.compile(r"^/api/feedback/admin/items/([1-9][0-9]{0,17})/?$")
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
        self.admin_secret = (
            os.environ.get("TCUBE_ADMIN_SECRET")
            or hashlib.sha256(("admin:" + self.salt).encode("utf-8")).hexdigest()
        )
        self.admin_initial_password = os.environ.get("TCUBE_ADMIN_INITIAL_PASSWORD", "").strip()


CONFIG = Config()


class SlidingWindowLimiter:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._buckets: Dict[str, List[float]] = {}

    def check_only(self, key: str, limits: List[Tuple[int, int]]) -> Tuple[bool, int]:
        now = time.monotonic()
        max_window = max(w for w, _ in limits)
        with self._lock:
            entries = [ts for ts in self._buckets.get(key, []) if now - ts < max_window]
            self._buckets[key] = entries
            for window_sec, max_count in limits:
                recent = [ts for ts in entries if now - ts < window_sec]
                if len(recent) >= max_count:
                    retry_after = max(1, int(window_sec - (now - recent[0])) + 1)
                    return False, retry_after
            return True, 0

    def record(self, key: str, max_window: int) -> None:
        now = time.monotonic()
        with self._lock:
            entries = [ts for ts in self._buckets.get(key, []) if now - ts < max_window]
            entries.append(now)
            self._buckets[key] = entries
            if len(self._buckets) > 4096:
                cutoff = now - max_window
                self._buckets = {
                    k: [t for t in v if t >= cutoff]
                    for k, v in self._buckets.items()
                    if v and v[-1] >= cutoff
                }

    def clear(self, key: str) -> None:
        with self._lock:
            self._buckets.pop(key, None)

    def check_and_record(
        self, key: str, limits: List[Tuple[int, int]]
    ) -> Tuple[bool, int]:
        allowed, retry_after = self.check_only(key, limits)
        if not allowed:
            return False, retry_after
        self.record(key, max(w for w, _ in limits))
        return True, 0


DOWNLOAD_LIMITER = SlidingWindowLimiter()
SUBMIT_LIMITER = SlidingWindowLimiter()
UPVOTE_LIMITER = SlidingWindowLimiter()
ADMIN_LOGIN_LIMITER = SlidingWindowLimiter()

_RELEASE_CACHE_LOCK = threading.Lock()
_RELEASE_CACHE: Tuple[str, int, int, str] = ("", -1, -1, "")

_DOWNLOAD_STATS_LOCK = threading.Lock()
_DOWNLOAD_STATS_CACHE: Tuple[float, Optional[Dict[str, Any]]] = (0.0, None)


def get_current_release_version() -> str:
    global _RELEASE_CACHE
    path_str = os.fspath(RELEASE_PATH)
    st = os.stat(path_str)
    with _RELEASE_CACHE_LOCK:
        cached_path, cached_mtime, cached_size, cached_version = _RELEASE_CACHE
        if cached_path == path_str and cached_mtime == st.st_mtime_ns and cached_size == st.st_size:
            return cached_version
    with open(path_str, encoding="utf-8") as release:
        version = str(json.load(release)["version"])
    with _RELEASE_CACHE_LOCK:
        _RELEASE_CACHE = (path_str, st.st_mtime_ns, st.st_size, version)
    return version


def invalidate_download_stats_cache() -> None:
    global _DOWNLOAD_STATS_CACHE
    with _DOWNLOAD_STATS_LOCK:
        _DOWNLOAD_STATS_CACHE = (0.0, None)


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


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt.encode("ascii"),
        PBKDF2_ITERATIONS,
    ).hex()
    return "pbkdf2_sha256${}${}${}".format(PBKDF2_ITERATIONS, salt, dk)


def verify_password(password: str, stored_hash: str) -> bool:
    if not stored_hash or not stored_hash.startswith("pbkdf2_sha256$"):
        return False
    parts = stored_hash.split("$")
    if len(parts) != 4:
        return False
    try:
        iterations = int(parts[1])
    except ValueError:
        return False
    salt = parts[2]
    expected_dk = parts[3]
    actual_dk = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt.encode("ascii"),
        iterations,
    ).hex()
    return hmac.compare_digest(actual_dk, expected_dk)


def check_feedback_schema(cur: DictCursor) -> None:
    """Check the columns that the public and admin endpoints actually use."""
    cur.execute("""
        SELECT id, kind, platform, title, description, app_version, contact, status,
               upvotes, admin_reply, admin_reply_at, is_hidden, client_ip_hash,
               user_agent, created_at
        FROM feedback_items LIMIT 0
        """)
    cur.execute("SELECT feedback_id, voter_hash FROM feedback_upvotes LIMIT 0")
    cur.execute("SELECT config_key, config_value FROM feedback_admin_config LIMIT 0")
    cur.execute("SELECT event_id, clicked_at, platform, app_version FROM download_clicks LIMIT 0")


def migrate_feedback_schema() -> None:
    """Upgrade an initialized database before serving requests; keep existing data."""
    lock_name = "tcube-feedback:" + hashlib.sha256(CONFIG.db_name.encode("utf-8")).hexdigest()[:40]
    with get_connection() as conn:
        with conn.cursor() as cur:
            # The named lock is released on connection close, including on errors.
            cur.execute("SELECT GET_LOCK(%s, 5) AS acquired", (lock_name,))
            if cur.fetchone()["acquired"] != 1:
                raise RuntimeError("Could not acquire feedback schema migration lock")
            cur.execute("SELECT id FROM feedback_items LIMIT 0")
            cur.execute("SHOW TABLES LIKE 'download_clicks'")
            if not cur.fetchone():
                cur.execute("""
                    CREATE TABLE IF NOT EXISTS download_clicks (
                        event_id BINARY(16) NOT NULL,
                        clicked_at BIGINT UNSIGNED NOT NULL COMMENT 'Server Unix seconds',
                        platform ENUM('windows','macos') NOT NULL,
                        app_version VARCHAR(32) CHARACTER SET ascii NOT NULL,
                        PRIMARY KEY (event_id),
                        KEY idx_click_time (clicked_at, platform, app_version),
                        KEY idx_click_release (app_version, platform, clicked_at)
                    ) ENGINE=InnoDB
                    """)
            cur.execute("SELECT feedback_id, voter_hash FROM feedback_upvotes LIMIT 0")
            cur.execute("""
                SELECT COLUMN_NAME FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'feedback_items'
                """)
            columns = {row["COLUMN_NAME"] for row in cur.fetchall()}
            additions = [definition for name, definition in (
                ("admin_reply", "ADD COLUMN admin_reply TEXT NULL"),
                ("admin_reply_at", "ADD COLUMN admin_reply_at TIMESTAMP NULL DEFAULT NULL"),
                ("is_hidden", "ADD COLUMN is_hidden TINYINT(1) NOT NULL DEFAULT 0"),
            ) if name not in columns]
            cur.execute("SHOW INDEX FROM feedback_items WHERE Key_name = 'idx_hidden_created'")
            if not cur.fetchone():
                additions.append("ADD KEY idx_hidden_created (is_hidden, created_at, id)")
            if additions:
                # Only literal definitions above can become SQL statements.
                cur.execute("ALTER TABLE feedback_items " + ", ".join(additions))
            cur.execute("""
                SELECT COUNT(*) AS present FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'feedback_admin_config'
                """)
            if not cur.fetchone()["present"]:
                cur.execute("""
                    CREATE TABLE IF NOT EXISTS feedback_admin_config (
                        config_key VARCHAR(64) NOT NULL,
                        config_value VARCHAR(512) NOT NULL,
                        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                        PRIMARY KEY (config_key)
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
                    """)
            cur.execute(
                "SELECT config_key, config_value FROM feedback_admin_config "
                "WHERE config_key IN ('admin_password_hash', 'session_version')"
            )
            existing = {row["config_key"]: row["config_value"] for row in cur.fetchall()}

            if "admin_password_hash" not in existing and CONFIG.admin_initial_password:
                cur.execute(
                    "INSERT IGNORE INTO feedback_admin_config (config_key, config_value) VALUES ('admin_password_hash', %s)",
                    (hash_password(CONFIG.admin_initial_password),),
                )
            if "session_version" not in existing:
                cur.execute(
                    "INSERT IGNORE INTO feedback_admin_config (config_key, config_value) VALUES ('session_version', %s)",
                    (secrets.token_hex(12),),
                )
            check_feedback_schema(cur)
        conn.commit()


def read_admin_auth_state(conn: pymysql.connections.Connection) -> Tuple[str, str]:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT config_key, config_value FROM feedback_admin_config "
            "WHERE config_key IN ('admin_password_hash', 'session_version')"
        )
        rows = {row["config_key"]: row["config_value"] for row in cur.fetchall()}
    return rows.get("admin_password_hash", ""), rows.get("session_version", "")


def sign_admin_token(session_version: str) -> str:
    payload = {
        "exp": int(time.time()) + ADMIN_SESSION_TTL,
        "sv": session_version,
    }
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    encoded = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    sig = hmac.new(
        CONFIG.admin_secret.encode("utf-8"),
        encoded.encode("ascii"),
        hashlib.sha256,
    ).hexdigest()
    return "{}.{}".format(encoded, sig)


def verify_admin_token(token: str, expected_sv: str) -> bool:
    if not token or not expected_sv or "." not in token:
        return False
    encoded, sig = token.rsplit(".", 1)
    expected_sig = hmac.new(
        CONFIG.admin_secret.encode("utf-8"),
        encoded.encode("ascii"),
        hashlib.sha256,
    ).hexdigest()
    if not hmac.compare_digest(sig, expected_sig):
        return False
    pad = "=" * ((4 - len(encoded) % 4) % 4)
    try:
        payload = json.loads(base64.urlsafe_b64decode(encoded + pad).decode("utf-8"))
    except Exception:
        return False
    if not isinstance(payload, dict):
        return False
    exp = payload.get("exp")
    sv = payload.get("sv")
    if not isinstance(exp, int) or exp < int(time.time()):
        return False
    if not isinstance(sv, str) or not hmac.compare_digest(sv, expected_sv):
        return False
    return True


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
    reply_text = str(row.get("admin_reply") or "")
    reply_ts = row.get("admin_reply_ts")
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
        "admin_reply": reply_text,
        "admin_reply_at": format_timestamp(row.get("admin_reply_at"), reply_ts) if reply_text else "",
        "created_at": format_timestamp(row.get("created_at"), row.get("created_ts")),
    }


def serialize_admin_item(row: Dict[str, Any]) -> Dict[str, Any]:
    """Serialize full feedback item for authenticated maintainer only."""
    reply_text = str(row.get("admin_reply") or "")
    reply_ts = row.get("admin_reply_ts")
    return {
        "id": int(row["id"]),
        "kind": str(row["kind"]),
        "platform": str(row["platform"]),
        "title": str(row["title"]),
        "description": str(row["description"]),
        "app_version": str(row.get("app_version") or ""),
        "contact": str(row.get("contact") or ""),
        "status": str(row.get("status") or "open"),
        "upvotes": int(row.get("upvotes") or 0),
        "admin_reply": reply_text,
        "admin_reply_at": format_timestamp(row.get("admin_reply_at"), reply_ts) if reply_text else "",
        "is_hidden": bool(row.get("is_hidden")),
        "user_agent": str(row.get("user_agent") or ""),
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


def escape_like(value: str) -> str:
    return "%{}%".format(
        value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    )


def page_bounds(query: Dict[str, List[str]], default: int, maximum: int) -> Tuple[int, int]:
    try:
        limit = int(query.get("limit", [str(default)])[0])
    except ValueError:
        limit = default
    try:
        offset = int(query.get("offset", ["0"])[0])
    except ValueError:
        offset = 0
    return max(1, min(limit, maximum)), max(0, min(offset, 2**31 - 1))


class FeedbackHandler(BaseHTTPRequestHandler):
    server_version = "TCubeFeedback/1.1"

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

    def is_https_request(self) -> bool:
        proto = self.headers.get("X-Forwarded-Proto", "").strip().lower()
        return proto == "https"

    def is_valid_admin_mutation(self, require_json: bool = True) -> bool:
        if (self.headers.get("Origin") != ADMIN_ALLOWED_ORIGIN
                or self.headers.get("X-TCube-Admin") != "1"):
            return False
        if require_json and self.headers.get_content_type() != "application/json":
            return False
        return True

    def build_session_cookie_header(self, token: str, clear: bool = False) -> str:
        parts = [
            "{}={}".format(ADMIN_COOKIE_NAME, "" if clear else token),
            "Path=/api/feedback/admin",
            "HttpOnly",
            "SameSite=Strict",
            "Max-Age={}".format(0 if clear else ADMIN_SESSION_TTL),
        ]
        if self.is_https_request():
            parts.append("Secure")
        return "; ".join(parts)

    def get_admin_cookie(self) -> str:
        raw_cookie = self.headers.get("Cookie", "")
        if not raw_cookie:
            return ""
        jar: SimpleCookie = SimpleCookie()
        try:
            jar.load(raw_cookie)
        except Exception:
            return ""
        morsel = jar.get(ADMIN_COOKIE_NAME)
        return morsel.value if morsel else ""

    def is_admin_authenticated(self, conn: Optional[pymysql.connections.Connection] = None) -> bool:
        token = self.get_admin_cookie()
        if not token:
            return False
        owned_conn = None
        try:
            active_conn = conn
            if active_conn is None:
                owned_conn = get_connection()
                active_conn = owned_conn
            _, session_version = read_admin_auth_state(active_conn)
            return verify_admin_token(token, session_version)
        except Exception as exc:
            LOGGER.error("Admin session check failed: %s", exc)
            return False
        finally:
            if owned_conn:
                owned_conn.close()

    def send_json(
        self,
        status: int,
        payload: Dict[str, Any],
        extra_headers: Optional[List[Tuple[str, str]]] = None,
    ) -> None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if extra_headers:
            for k, v in extra_headers:
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def read_json_body(
        self, max_bytes: int = MAX_BODY_BYTES
    ) -> Tuple[Optional[Dict[str, Any]], Optional[Tuple[int, str]]]:
        length_header = self.headers.get("Content-Length", "0")
        try:
            length = int(length_header)
        except ValueError:
            return None, (HTTPStatus.BAD_REQUEST, "invalid_content_length")
        if length <= 0:
            return None, (HTTPStatus.BAD_REQUEST, "empty_body")
        if length > max_bytes:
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
        if parsed.path.startswith("/api/feedback/admin/manage/"):
            return self.handle_management(parsed)
        if path == "/api/feedback/health":
            self.handle_health()
            return
        if path == "/api/feedback":
            self.handle_list(parse_qs(parsed.query, keep_blank_values=False))
            return
        if path == "/api/feedback/admin/downloads":
            self.handle_download_stats()
            return
        if path == "/api/feedback/admin/session":
            self.handle_admin_session()
            return
        if path == "/api/feedback/admin/items":
            self.handle_admin_list(parse_qs(parsed.query, keep_blank_values=False))
            return
        self.send_json(HTTPStatus.NOT_FOUND, {"error": "not_found"})

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        if parsed.path.startswith("/api/feedback/admin/manage/"):
            return self.handle_management(parsed)
        if path == "/api/feedback":
            self.handle_create()
            return
        if path == "/api/feedback/downloads":
            self.handle_download_click()
            return
        match = UPVOTE_PATH_RE.match(parsed.path)
        if match:
            self.handle_upvote(int(match.group(1)))
            return
        if path == "/api/feedback/admin/login":
            self.handle_admin_login()
            return
        if path == "/api/feedback/admin/logout":
            self.handle_admin_logout()
            return
        if path == "/api/feedback/admin/password":
            self.handle_admin_change_password()
            return
        admin_match = ADMIN_ITEM_PATH_RE.match(parsed.path)
        if admin_match:
            self.handle_admin_update_item(int(admin_match.group(1)))
            return
        self.send_json(HTTPStatus.NOT_FOUND, {"error": "not_found"})

    def do_PATCH(self) -> None:
        parsed = urlparse(self.path)
        admin_match = ADMIN_ITEM_PATH_RE.match(parsed.path)
        if admin_match:
            self.handle_admin_update_item(int(admin_match.group(1)))
            return
        self.send_json(HTTPStatus.NOT_FOUND, {"error": "not_found"})

    def do_DELETE(self) -> None:
        parsed = urlparse(self.path)
        admin_match = ADMIN_ITEM_PATH_RE.match(parsed.path)
        if admin_match:
            self.handle_admin_delete_item(int(admin_match.group(1)))
            return
        self.send_json(HTTPStatus.NOT_FOUND, {"error": "not_found"})

    # --- Public endpoints ---

    def handle_health(self) -> None:
        conn = None
        try:
            conn = get_connection()
            with conn.cursor() as cur:
                check_feedback_schema(cur)
            self.send_json(HTTPStatus.OK, {"ok": True, "schema": FEEDBACK_SCHEMA_VERSION})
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

        limit, offset = page_bounds(query, 30, 50)

        conditions: List[str] = ["f.is_hidden = 0"]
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
            like = escape_like(search_param)
            conditions.append("(f.title LIKE %s OR f.description LIKE %s)")
            params.extend([like, like])

        where_sql = "WHERE " + " AND ".join(conditions)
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
                        f.app_version, f.status, f.upvotes,
                        f.admin_reply, f.admin_reply_at,
                        UNIX_TIMESTAMP(f.admin_reply_at) AS admin_reply_ts,
                        f.created_at,
                        UNIX_TIMESTAMP(f.created_at) AS created_ts,
                        CASE WHEN u.voter_hash IS NULL THEN 0 ELSE 1 END AS voted
                    FROM feedback_items f
                    LEFT JOIN feedback_upvotes u
                        ON u.feedback_id = f.id AND u.voter_hash = %s
                    {where_sql}
                    {order_sql}
                    LIMIT %s OFFSET %s
                    """.format(where_sql=where_sql, order_sql=order_sql),
                    [voter_hash] + params + [limit + 1, offset],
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
                    WHERE is_hidden = 0
                    """
                )
                stats_row = cur.fetchone() or {}

            items = [
                serialize_public_item(row, voted=bool(row.get("voted")))
                for row in rows[:limit]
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
            self.send_json(HTTPStatus.OK, {"items": items, "stats": stats, "has_more": len(rows) > limit})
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
                        (kind, platform, title, description, app_version, contact, status, upvotes, is_hidden, client_ip_hash, user_agent)
                    VALUES
                        (%s, %s, %s, %s, %s, %s, 'open', 1, 0, %s, %s)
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
                        status, upvotes, admin_reply, admin_reply_at,
                        UNIX_TIMESTAMP(admin_reply_at) AS admin_reply_ts,
                        created_at, UNIX_TIMESTAMP(created_at) AS created_ts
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
                    "SELECT id, upvotes FROM feedback_items WHERE id = %s AND is_hidden = 0 FOR UPDATE",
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

    # --- Admin endpoints ---

    def handle_download_click(self) -> None:
        if (self.headers.get_content_type() != "application/json"
                or self.headers.get("Sec-Fetch-Site", "same-origin") != "same-origin"
                or self.headers.get("Origin") != ADMIN_ALLOWED_ORIGIN):
            return self.send_json(403, {"error": "invalid_origin"})
        allowed, _ = DOWNLOAD_LIMITER.check_and_record(hash_identity(self.client_ip()), [(60, 120)])
        if not allowed:
            return self.send_json(429, {"error": "rate_limited"})
        data, error = self.read_json_body()
        if error:
            return self.send_json(error[0], {"error": error[1]})
        platform = data.get("platform")
        version = data.get("version")
        event = data.get("event_id")
        if (platform not in ("macos", "windows") or not isinstance(version, str)
                or not re.fullmatch(r"[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}", version)
                or not isinstance(event, str) or not re.fullmatch(r"[a-f0-9]{32}", event)):
            return self.send_json(400, {"error": "invalid_click"})
        try:
            if get_current_release_version() != version:
                return self.send_json(400, {"error": "unknown_release"})
            with get_connection() as conn:
                with conn.cursor() as cur:
                    cur.execute("""
                        INSERT INTO download_clicks (event_id, clicked_at, platform, app_version)
                        VALUES (UNHEX(%s), UNIX_TIMESTAMP(), %s, %s)
                        ON DUPLICATE KEY UPDATE event_id = event_id
                        """, (event, platform, version))
                conn.commit()
            invalidate_download_stats_cache()
        except (OSError, ValueError, KeyError, pymysql.MySQLError):
            LOGGER.exception("Download click unavailable")
            return self.send_json(503, {"error": "unavailable"})
        self.send_json(200, {"ok": True})

    def handle_management(self, parsed) -> None:
        """Expose selected device operations only to the existing website admin."""
        if not self.is_admin_authenticated():
            return self.send_json(401, {"error": "unauthorized"})
        path = parsed.path[len("/api/feedback/admin/manage/"):]
        payload = None
        is_mascot_route = path == "mascots" or path.startswith("mascots/")
        timeout_sec = 20 if (self.command == "POST" and path == "mascots") or is_mascot_route else 8
        if self.command == "GET":
            if not re.fullmatch(
                r"devices(?:/TC-[MW]-(?:[A-Z0-9]{4}-){3}[A-Z0-9])?|grants|mascots(?:/[a-z0-9][a-z0-9_-]{1,47})?",
                path,
            ):
                return self.send_json(404, {"error": "not_found"})
            if parsed.query:
                path += "?" + urlencode(parse_qs(parsed.query), doseq=True)
        else:
            if not re.fullmatch(
                r"grants(?:/grt_[a-f0-9]{24}/revoke)?|mascots(?:/assign|/[a-z0-9][a-z0-9_-]{1,47}/(?:layout|delete))?",
                path,
            ):
                return self.send_json(404, {"error": "not_found"})
            if not self.is_valid_admin_mutation(require_json=True):
                return self.send_json(403, {"error": "invalid_origin"})
            max_req_bytes = MAX_MASCOT_BODY_BYTES if path == "mascots" else MAX_BODY_BYTES
            data, error = self.read_json_body(max_bytes=max_req_bytes)
            if error:
                return self.send_json(error[0], {"error": error[1]})
            if path == "grants":
                device = data.get("deviceId")
                if (not isinstance(device, str) or not device or not data.get("idempotencyKey")
                        or data.get("type") not in ("draw_tickets", "reset_collection")):
                    return self.send_json(400, {"error": "invalid_grant"})
                if data["type"] == "reset_collection" and data.pop("confirmation", None) != device[-6:]:
                    return self.send_json(400, {"error": "confirmation_required"})
            payload = json.dumps(data).encode()
        token = os.environ.get("TCUBE_MANAGE_ADMIN_TOKEN", "").strip()
        if not token:
            return self.send_json(503, {"error": "admin_not_configured"})
        upstream = HTTPConnection("127.0.0.1", int(os.environ.get("TCUBE_MANAGE_PORT", "8790")), timeout=timeout_sec)
        try:
            upstream.request(self.command, "/v1/admin/" + path, payload, {
                "Authorization": "Bearer " + token, "Content-Type": "application/json",
            })
            response = upstream.getresponse()
            if response.status in (401, 403) or response.status >= 500:
                return self.send_json(502, {"error": "device_service_unavailable"})
            if is_mascot_route:
                raw_resp = response.read(MAX_MASCOT_RESPONSE_BYTES + 1)
                if len(raw_resp) > MAX_MASCOT_RESPONSE_BYTES:
                    return self.send_json(502, {"error": "device_service_unavailable"})
            else:
                raw_resp = response.read()
            self.send_json(response.status, json.loads(raw_resp))
        except (OSError, HTTPException, ValueError):
            self.send_json(502, {"error": "device_service_unavailable"})
        finally:
            upstream.close()

    def handle_download_stats(self) -> None:
        global _DOWNLOAD_STATS_CACHE
        try:
            with get_connection() as conn:
                if not self.is_admin_authenticated(conn):
                    return self.send_json(401, {"error": "unauthorized"})
                now_mono = time.monotonic()
                with _DOWNLOAD_STATS_LOCK:
                    cached_at, cached_payload = _DOWNLOAD_STATS_CACHE
                    if cached_payload is not None and (now_mono - cached_at) < DOWNLOAD_STATS_CACHE_TTL:
                        return self.send_json(200, cached_payload)
                with conn.cursor() as cur:
                    cur.execute("SELECT UNIX_TIMESTAMP() AS as_of")
                    now = int(cur.fetchone()["as_of"])
                    midnight = (now + 28800) // 86400 * 86400 - 28800
                    cur.execute("""
                        SELECT platform, app_version, MAX(clicked_at) AS last_click,
                            COUNT(*) AS total,
                            COUNT(CASE WHEN clicked_at >= %s THEN 1 END) AS today,
                            COUNT(CASE WHEN clicked_at > %s THEN 1 END) AS hour,
                            COUNT(CASE WHEN clicked_at > %s THEN 1 END) AS recent
                        FROM download_clicks
                        WHERE clicked_at <= %s
                        GROUP BY platform, app_version ORDER BY last_click DESC
                        """, (midnight, now - 3600, now - 300, now))
                    rows = cur.fetchall()
                    cur.execute("""
                        SELECT platform, app_version, FLOOR((CAST(clicked_at AS SIGNED) - %s) / 86400) AS day_index,
                               COUNT(*) AS clicks FROM download_clicks
                        WHERE clicked_at >= %s AND clicked_at <= %s
                        GROUP BY platform, app_version, day_index
                        """, (midnight - 6 * 86400, midnight - 6 * 86400, now))
                    trend = cur.fetchall()
                    for point in trend:
                        point["day_index"] = int(point["day_index"])
                payload = {"as_of": now, "items": rows, "trend": trend}
                with _DOWNLOAD_STATS_LOCK:
                    _DOWNLOAD_STATS_CACHE = (time.monotonic(), payload)
        except pymysql.MySQLError:
            LOGGER.exception("Download statistics unavailable")
            return self.send_json(503, {"error": "unavailable"})
        self.send_json(200, payload)

    def handle_admin_session(self) -> None:
        self.send_json(HTTPStatus.OK, {"authenticated": self.is_admin_authenticated()})

    def handle_admin_login(self) -> None:
        if not self.is_valid_admin_mutation(require_json=True):
            self.send_json(HTTPStatus.FORBIDDEN, {"error": "invalid_origin"})
            return
        ip_hash = hash_identity("admin-login:" + self.client_ip())
        allowed, retry_after = ADMIN_LOGIN_LIMITER.check_only(
            ip_hash, [(ADMIN_LOGIN_WINDOW, ADMIN_LOGIN_LIMIT)]
        )
        if not allowed:
            self.send_json(
                HTTPStatus.TOO_MANY_REQUESTS,
                {"error": "too_many_attempts", "retry_after": retry_after},
            )
            return

        data, err = self.read_json_body()
        if err is not None:
            status, code = err
            self.send_json(status, {"error": code})
            return
        assert data is not None

        password = str(data.get("password") or "")
        if not password or len(password) > 128:
            ADMIN_LOGIN_LIMITER.record(ip_hash, ADMIN_LOGIN_WINDOW)
            time.sleep(0.35)
            self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "invalid_password"})
            return

        conn = None
        try:
            conn = get_connection()
            stored_hash, session_version = read_admin_auth_state(conn)
            if not stored_hash or not verify_password(password, stored_hash):
                ADMIN_LOGIN_LIMITER.record(ip_hash, ADMIN_LOGIN_WINDOW)
                time.sleep(0.35)
                self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "invalid_password"})
                return

            ADMIN_LOGIN_LIMITER.clear(ip_hash)
            token = sign_admin_token(session_version)
            self.send_json(
                HTTPStatus.OK,
                {"ok": True},
                extra_headers=[("Set-Cookie", self.build_session_cookie_header(token))],
            )
        except Exception as exc:
            LOGGER.error("Admin login failed: %s", exc)
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "server_error"})
        finally:
            if conn:
                conn.close()

    def handle_admin_logout(self) -> None:
        if not self.is_valid_admin_mutation(require_json=False):
            self.send_json(HTTPStatus.FORBIDDEN, {"error": "invalid_origin"})
            return
        self.send_json(
            HTTPStatus.OK,
            {"ok": True},
            extra_headers=[("Set-Cookie", self.build_session_cookie_header("", clear=True))],
        )

    def handle_admin_change_password(self) -> None:
        if not self.is_valid_admin_mutation(require_json=True):
            self.send_json(HTTPStatus.FORBIDDEN, {"error": "invalid_origin"})
            return
        conn = None
        try:
            conn = get_connection()
            if not self.is_admin_authenticated(conn):
                self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "unauthorized"})
                return

            data, err = self.read_json_body()
            if err is not None:
                status, code = err
                self.send_json(status, {"error": code})
                return
            assert data is not None

            current_password = str(data.get("current_password") or "")
            new_password = str(data.get("new_password") or "")

            if len(new_password) < 8 or len(new_password) > 128:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "password_length_invalid"})
                return

            stored_hash, _ = read_admin_auth_state(conn)
            if not verify_password(current_password, stored_hash):
                time.sleep(0.3)
                self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "current_password_incorrect"})
                return

            new_hash = hash_password(new_password)
            new_sv = secrets.token_hex(12)
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO feedback_admin_config (config_key, config_value)
                    VALUES ('admin_password_hash', %s)
                    ON DUPLICATE KEY UPDATE config_value = VALUES(config_value)
                    """,
                    (new_hash,),
                )
                cur.execute(
                    """
                    INSERT INTO feedback_admin_config (config_key, config_value)
                    VALUES ('session_version', %s)
                    ON DUPLICATE KEY UPDATE config_value = VALUES(config_value)
                    """,
                    (new_sv,),
                )
            conn.commit()
            token = sign_admin_token(new_sv)
            self.send_json(
                HTTPStatus.OK,
                {"ok": True},
                extra_headers=[("Set-Cookie", self.build_session_cookie_header(token))],
            )
        except Exception as exc:
            if conn:
                conn.rollback()
            LOGGER.error("Admin password change failed: %s", exc)
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "server_error"})
        finally:
            if conn:
                conn.close()

    def handle_admin_list(self, query: Dict[str, List[str]]) -> None:
        conn = None
        try:
            conn = get_connection()
            if not self.is_admin_authenticated(conn):
                self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "unauthorized"})
                return

            platform_param = (query.get("platform", [""])[0] or "").strip()
            kind_param = (query.get("kind", [""])[0] or "").strip().lower()
            status_param = (query.get("status", [""])[0] or "").strip().lower()
            visibility_param = (query.get("visibility", ["all"])[0] or "all").strip().lower()
            has_contact_param = (query.get("has_contact", ["0"])[0] or "0").strip()
            sort_param = (query.get("sort", ["recent"])[0] or "recent").strip().lower()
            search_param = (query.get("q", [""])[0] or "").strip()[:80]

            limit, offset = page_bounds(query, 100, 200)

            conditions: List[str] = []
            params: List[Any] = []

            if platform_param and platform_param.lower() != "any":
                normalized = normalize_platform(platform_param)
                if normalized in VALID_PLATFORMS:
                    conditions.append("platform = %s")
                    params.append(normalized)

            if kind_param and kind_param != "all" and kind_param in VALID_KINDS:
                conditions.append("kind = %s")
                params.append(kind_param)

            if status_param and status_param != "all" and status_param in VALID_STATUSES:
                conditions.append("status = %s")
                params.append(status_param)

            if visibility_param == "visible":
                conditions.append("is_hidden = 0")
            elif visibility_param == "hidden":
                conditions.append("is_hidden = 1")

            if has_contact_param == "1":
                conditions.append("contact <> ''")

            if search_param:
                like = escape_like(search_param)
                conditions.append(
                    "(title LIKE %s OR description LIKE %s OR contact LIKE %s OR COALESCE(admin_reply, '') LIKE %s)"
                )
                params.extend([like, like, like, like])

            where_sql = ("WHERE " + " AND ".join(conditions)) if conditions else ""
            order_sql = (
                "ORDER BY upvotes DESC, created_at DESC, id DESC"
                if sort_param == "top"
                else "ORDER BY created_at DESC, id DESC"
            )

            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT
                        id, kind, platform, title, description, app_version,
                        contact, status, upvotes, admin_reply, admin_reply_at,
                        UNIX_TIMESTAMP(admin_reply_at) AS admin_reply_ts,
                        is_hidden, user_agent, created_at,
                        UNIX_TIMESTAMP(created_at) AS created_ts
                    FROM feedback_items
                    {where_sql}
                    {order_sql}
                    LIMIT %s OFFSET %s
                    """.format(where_sql=where_sql, order_sql=order_sql),
                    params + [limit + 1, offset],
                )
                rows = cur.fetchall()

                cur.execute(
                    """
                    SELECT
                        COUNT(*) AS total,
                        SUM(CASE WHEN status = 'open' AND is_hidden = 0 THEN 1 ELSE 0 END) AS open_count,
                        SUM(CASE WHEN status = 'planned' AND is_hidden = 0 THEN 1 ELSE 0 END) AS planned_count,
                        SUM(CASE WHEN status = 'in_progress' AND is_hidden = 0 THEN 1 ELSE 0 END) AS in_progress_count,
                        SUM(CASE WHEN status = 'done' AND is_hidden = 0 THEN 1 ELSE 0 END) AS done_count,
                        SUM(CASE WHEN is_hidden = 1 THEN 1 ELSE 0 END) AS hidden_count,
                        SUM(CASE WHEN contact <> '' THEN 1 ELSE 0 END) AS contact_count,
                        SUM(CASE WHEN COALESCE(admin_reply, '') <> '' THEN 1 ELSE 0 END) AS replied_count
                    FROM feedback_items
                    """
                )
                stats_row = cur.fetchone() or {}

            items = [serialize_admin_item(row) for row in rows[:limit]]
            stats = {
                "total": int(stats_row.get("total") or 0),
                "open": int(stats_row.get("open_count") or 0),
                "planned": int(stats_row.get("planned_count") or 0),
                "in_progress": int(stats_row.get("in_progress_count") or 0),
                "done": int(stats_row.get("done_count") or 0),
                "hidden": int(stats_row.get("hidden_count") or 0),
                "with_contact": int(stats_row.get("contact_count") or 0),
                "replied": int(stats_row.get("replied_count") or 0),
            }
            self.send_json(HTTPStatus.OK, {"items": items, "stats": stats, "has_more": len(rows) > limit})
        except Exception as exc:
            LOGGER.error("Admin list failed: %s", exc)
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "server_error"})
        finally:
            if conn:
                conn.close()

    def handle_admin_update_item(self, item_id: int) -> None:
        if not self.is_valid_admin_mutation(require_json=True):
            self.send_json(HTTPStatus.FORBIDDEN, {"error": "invalid_origin"})
            return
        conn = None
        try:
            conn = get_connection()
            if not self.is_admin_authenticated(conn):
                self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "unauthorized"})
                return

            data, err = self.read_json_body()
            if err is not None:
                status, code = err
                self.send_json(status, {"error": code})
                return
            assert data is not None

            updates: List[str] = []
            params: List[Any] = []

            if "status" in data:
                st = str(data.get("status") or "").strip().lower()
                if st not in VALID_STATUSES:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid_status"})
                    return
                updates.append("status = %s")
                params.append(st)

            if "kind" in data:
                kd = str(data.get("kind") or "").strip().lower()
                if kd not in VALID_KINDS:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid_kind"})
                    return
                updates.append("kind = %s")
                params.append(kd)

            if "platform" in data:
                pl = normalize_platform(data.get("platform"))
                if pl not in VALID_PLATFORMS:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid_platform"})
                    return
                updates.append("platform = %s")
                params.append(pl)

            if "is_hidden" in data:
                hidden = 1 if bool(data.get("is_hidden")) else 0
                updates.append("is_hidden = %s")
                params.append(hidden)

            if "admin_reply" in data:
                reply = clean_multiline(data.get("admin_reply"), 2000)
                if reply:
                    updates.append("admin_reply = %s")
                    updates.append("admin_reply_at = CURRENT_TIMESTAMP")
                    params.append(reply)
                else:
                    updates.append("admin_reply = NULL")
                    updates.append("admin_reply_at = NULL")

            if not updates:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "no_updates"})
                return

            with conn.cursor() as cur:
                cur.execute("SELECT id FROM feedback_items WHERE id = %s", (item_id,))
                if not cur.fetchone():
                    self.send_json(HTTPStatus.NOT_FOUND, {"error": "not_found"})
                    return
                cur.execute(
                    "UPDATE feedback_items SET {} WHERE id = %s".format(", ".join(updates)),
                    params + [item_id],
                )
                cur.execute(
                    """
                    SELECT
                        id, kind, platform, title, description, app_version,
                        contact, status, upvotes, admin_reply, admin_reply_at,
                        UNIX_TIMESTAMP(admin_reply_at) AS admin_reply_ts,
                        is_hidden, user_agent, created_at,
                        UNIX_TIMESTAMP(created_at) AS created_ts
                    FROM feedback_items
                    WHERE id = %s
                    """,
                    (item_id,),
                )
                row = cur.fetchone()
            conn.commit()
            assert row is not None
            self.send_json(HTTPStatus.OK, {"item": serialize_admin_item(row)})
        except Exception as exc:
            if conn:
                conn.rollback()
            LOGGER.error("Admin update item %s failed: %s", item_id, exc)
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "server_error"})
        finally:
            if conn:
                conn.close()

    def handle_admin_delete_item(self, item_id: int) -> None:
        if not self.is_valid_admin_mutation(require_json=False):
            self.send_json(HTTPStatus.FORBIDDEN, {"error": "invalid_origin"})
            return
        conn = None
        try:
            conn = get_connection()
            if not self.is_admin_authenticated(conn):
                self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "unauthorized"})
                return

            with conn.cursor() as cur:
                cur.execute("DELETE FROM feedback_items WHERE id = %s", (item_id,))
                deleted = cur.rowcount
            conn.commit()
            if deleted == 0:
                self.send_json(HTTPStatus.NOT_FOUND, {"error": "not_found"})
                return
            self.send_json(HTTPStatus.OK, {"deleted": True, "id": item_id})
        except Exception as exc:
            if conn:
                conn.rollback()
            LOGGER.error("Admin delete item %s failed: %s", item_id, exc)
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "server_error"})
        finally:
            if conn:
                conn.close()


def main() -> None:
    if not CONFIG.db_password:
        LOGGER.warning("TCUBE_DB_PASSWORD is empty; check /etc/t-cube-feedback/env")

    migrate_feedback_schema()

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
