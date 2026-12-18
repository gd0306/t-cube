#!/usr/bin/env python3
"""T-Cube Device Identity & Admin Grant API server (zero third-party dependencies).

Provides:
  - Admin endpoints (Bearer token authenticated) to issue/query/revoke grants
    such as `draw_tickets` for hardware-bound T-Cube device identity codes.
  - Client endpoints to claim and acknowledge pending grants idempotently.
  - Persistent SQLite (WAL) storage designed to extend cleanly to future
    management actions (e.g., limited-edition SP serials, targeted themes).
"""

import datetime as dt
import hashlib
import hmac
import json
import os
import re
import secrets
import socketserver
import sqlite3
import sys
import threading
import time
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any, Dict, List, Optional, Tuple

SERVICE_NAME = "t-cube-device-admin"
API_VERSION = 1

CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
CROCKFORD_INDEX = {ch: idx for idx, ch in enumerate(CROCKFORD_ALPHABET)}
DEVICE_ID_PATTERN = re.compile(
    r"^TC-([MW])-([0-9A-HJKMNP-TV-Z]{4})-([0-9A-HJKMNP-TV-Z]{4})-([0-9A-HJKMNP-TV-Z]{4})-([0-9A-HJKMNP-TV-Z])$"
)

ALLOWED_GRANT_TYPES = {"draw_tickets", "reset_collection"}
MIN_TICKET_AMOUNT = 1
MAX_TICKET_AMOUNT = 100
MAX_REASON_LENGTH = 200
MAX_IDEMPOTENCY_KEY_LENGTH = 128
MAX_APP_VERSION_LENGTH = 48
MAX_BODY_BYTES = 16 * 1024
MAX_APPLIED_IDS_PER_CLAIM = 500
MAX_ACK_IDS = 200
SESSION_TTL = 12 * 3600


def utc_now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def derive_device_id(platform_tag: str, raw_hardware_id: str) -> str:
    """Deterministic hardware-bound device identity code matching Swift & TypeScript."""
    tag = platform_tag.strip().upper()
    if tag not in ("M", "W"):
        raise ValueError("platform_tag must be 'M' or 'W'")
    normalized = raw_hardware_id.strip().upper()
    if not normalized:
        raise ValueError("raw_hardware_id must not be empty")
    digest = hashlib.sha256(f"tcube:device-id:v1:{tag}:{normalized}".encode("utf-8")).digest()
    bits60 = int.from_bytes(digest[:8], "big") >> 4
    chars: List[str] = []
    for shift in range(55, -1, -5):
        chars.append(CROCKFORD_ALPHABET[(bits60 >> shift) & 0x1F])
    payload = "".join(chars)
    check = compute_device_check_char(tag, payload)
    return f"TC-{tag}-{payload[0:4]}-{payload[4:8]}-{payload[8:12]}-{check}"


def compute_device_check_char(platform_tag: str, payload12: str) -> str:
    tag_val = 1 if platform_tag == "M" else 2
    values = [tag_val] + [CROCKFORD_INDEX[ch] for ch in payload12]
    acc = sum(val * (idx + 1) for idx, val in enumerate(values)) % 32
    return CROCKFORD_ALPHABET[acc]


def normalize_and_validate_device_id(raw: Any) -> Optional[Tuple[str, str]]:
    """Returns `(canonical_device_id, platform_name)` or `None` if invalid."""
    if not isinstance(raw, str):
        return None
    candidate = raw.strip().upper()
    match = DEVICE_ID_PATTERN.match(candidate)
    if not match:
        return None
    tag, g1, g2, g3, check = match.groups()
    payload = g1 + g2 + g3
    if compute_device_check_char(tag, payload) != check:
        return None
    platform_name = "macos" if tag == "M" else "windows"
    return (f"TC-{tag}-{g1}-{g2}-{g3}-{check}", platform_name)


class RateLimiter:
    def __init__(self, rate_per_sec: float, burst: float) -> None:
        self._rate = max(0.1, rate_per_sec)
        self._burst = max(1.0, burst)
        self._lock = threading.Lock()
        self._buckets: Dict[str, Tuple[float, float]] = {}

    def allow(self, key: str) -> bool:
        now = time.monotonic()
        with self._lock:
            tokens, last = self._buckets.get(key, (self._burst, now))
            tokens = min(self._burst, tokens + max(0.0, now - last) * self._rate)
            if tokens < 1.0:
                self._buckets[key] = (tokens, now)
                return False
            self._buckets[key] = (tokens - 1.0, now)
            if len(self._buckets) > 4096:
                cutoff = now - 600.0
                self._buckets = {k: v for k, v in self._buckets.items() if v[1] >= cutoff}
            return True


class DeviceAdminError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


class DeviceAdminStore:
    def __init__(self, db_path: str) -> None:
        self.db_path = db_path
        parent = os.path.dirname(os.path.abspath(db_path))
        if parent:
            os.makedirs(parent, exist_ok=True)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(db_path, check_same_thread=False, isolation_level=None)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def _init_schema(self) -> None:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("PRAGMA journal_mode=WAL;")
            cur.execute("PRAGMA synchronous=NORMAL;")
            cur.execute("PRAGMA foreign_keys=ON;")
            cur.executescript(
                """
                CREATE TABLE IF NOT EXISTS devices (
                    device_id TEXT PRIMARY KEY,
                    platform TEXT NOT NULL,
                    first_seen_at TEXT NOT NULL,
                    last_seen_at TEXT NOT NULL,
                    app_version TEXT,
                    note TEXT NOT NULL DEFAULT ''
                );

                CREATE TABLE IF NOT EXISTS grants (
                    grant_id TEXT PRIMARY KEY,
                    device_id TEXT NOT NULL,
                    grant_type TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    reason TEXT NOT NULL DEFAULT '',
                    idempotency_key TEXT UNIQUE,
                    status TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    claimed_at TEXT,
                    revoked_at TEXT,
                    FOREIGN KEY (device_id) REFERENCES devices(device_id)
                );

                CREATE INDEX IF NOT EXISTS idx_grants_device_status
                    ON grants(device_id, status, created_at);

                CREATE TABLE IF NOT EXISTS audit_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    action TEXT NOT NULL,
                    device_id TEXT,
                    grant_id TEXT,
                    detail_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL
                );
                """
            )
            # Legacy last_seen_at also includes admin actions. Never backfill from it.
            if not any(row[1] == "last_claim_at" for row in cur.execute("PRAGMA table_info(devices)")):
                cur.execute("ALTER TABLE devices ADD COLUMN last_claim_at TEXT")
            cur.execute("CREATE INDEX IF NOT EXISTS idx_device_activity ON devices(last_seen_at DESC, device_id)")
            cur.close()

    def _ensure_device(self, cur: sqlite3.Cursor, device_id: str, platform: str, now: str, app_version: Optional[str] = None) -> None:
        row = cur.execute("SELECT device_id FROM devices WHERE device_id = ?", (device_id,)).fetchone()
        if row is None:
            cur.execute(
                "INSERT INTO devices (device_id, platform, first_seen_at, last_seen_at, app_version) VALUES (?, ?, ?, ?, ?)",
                (device_id, platform, now, now, app_version),
            )
        elif app_version is not None:
            cur.execute(
                "UPDATE devices SET last_seen_at = ?, app_version = ? WHERE device_id = ?",
                (now, app_version, device_id),
            )
        else:
            cur.execute(
                "UPDATE devices SET last_seen_at = ? WHERE device_id = ?",
                (now, device_id),
            )

    @staticmethod
    def _serialize_grant(row: sqlite3.Row) -> Dict[str, Any]:
        payload = json.loads(row["payload_json"])
        out: Dict[str, Any] = {
            "grantId": row["grant_id"],
            "deviceId": row["device_id"],
            "type": row["grant_type"],
            "payload": payload,
            "reason": row["reason"],
            "status": row["status"],
            "createdAt": row["created_at"],
            "claimedAt": row["claimed_at"],
            "revokedAt": row["revoked_at"],
        }
        if row["grant_type"] == "draw_tickets":
            out["amount"] = int(payload.get("amount", 0))
        elif row["grant_type"] == "reset_collection":
            out["clearTickets"] = bool(payload.get("clearTickets", False))
        if row["idempotency_key"]:
            out["idempotencyKey"] = row["idempotency_key"]
        return out

    def _device_summary(self, cur: sqlite3.Cursor, device_id: str) -> Dict[str, int]:
        rows = cur.execute(
            "SELECT grant_type, status, payload_json FROM grants WHERE device_id = ?",
            (device_id,),
        ).fetchall()
        pending_tickets = 0
        claimed_tickets = 0
        pending_count = 0
        claimed_count = 0
        for row in rows:
            if row["grant_type"] != "draw_tickets":
                continue
            amount = int(json.loads(row["payload_json"]).get("amount", 0))
            if row["status"] == "pending":
                pending_tickets += amount
                pending_count += 1
            elif row["status"] == "claimed":
                claimed_tickets += amount
                claimed_count += 1
        return {
            "pendingTickets": pending_tickets,
            "claimedTickets": claimed_tickets,
            "pendingGrants": pending_count,
            "claimedGrants": claimed_count,
        }

    def create_grant(
        self,
        *,
        device_id: str,
        platform: str,
        grant_type: str,
        payload: Dict[str, Any],
        reason: str,
        idempotency_key: Optional[str],
    ) -> Tuple[Dict[str, Any], Dict[str, int], bool]:
        now = utc_now_iso()
        payload_json = json.dumps(payload, separators=(",", ":"), sort_keys=True)
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("BEGIN IMMEDIATE")
            try:
                if idempotency_key:
                    existing = cur.execute(
                        "SELECT * FROM grants WHERE idempotency_key = ?",
                        (idempotency_key,),
                    ).fetchone()
                    if existing is not None:
                        if existing["device_id"] != device_id or existing["grant_type"] != grant_type or existing["payload_json"] != payload_json:
                            raise DeviceAdminError(
                                HTTPStatus.CONFLICT,
                                "idempotency_conflict",
                                "idempotencyKey was already used with different grant parameters.",
                            )
                        summary = self._device_summary(cur, device_id)
                        cur.execute("COMMIT")
                        return (self._serialize_grant(existing), summary, True)

                self._ensure_device(cur, device_id, platform, now)
                grant_id = f"grt_{secrets.token_hex(12)}"
                cur.execute(
                    """
                    INSERT INTO grants (grant_id, device_id, grant_type, payload_json, reason, idempotency_key, status, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
                    """,
                    (grant_id, device_id, grant_type, payload_json, reason, idempotency_key, now),
                )
                audit_detail = {"type": grant_type, "payload": payload, "reason": reason}
                if grant_type == "draw_tickets":
                    audit_detail["amount"] = int(payload.get("amount", 0))
                cur.execute(
                    "INSERT INTO audit_log (action, device_id, grant_id, detail_json, created_at) VALUES (?, ?, ?, ?, ?)",
                    ("grant_created", device_id, grant_id, json.dumps(audit_detail, ensure_ascii=False), now),
                )
                created = cur.execute("SELECT * FROM grants WHERE grant_id = ?", (grant_id,)).fetchone()
                summary = self._device_summary(cur, device_id)
                cur.execute("COMMIT")
                return (self._serialize_grant(created), summary, False)
            except Exception:
                cur.execute("ROLLBACK")
                raise
            finally:
                cur.close()

    def list_devices(self, query: str, pending: bool, offset: int, limit: int) -> Dict[str, Any]:
        where = "WHERE instr(d.device_id, ?) > 0" if query else ""
        params = (query.upper(),) if query else ()
        if pending:
            where += (" AND " if where else "WHERE ") + """EXISTS (
                SELECT 1 FROM grants g WHERE g.device_id=d.device_id AND g.status='pending')"""
        with self._lock:
            total = self._conn.execute("SELECT count(*) FROM devices d " + where, params).fetchone()[0]
            rows = self._conn.execute(
                """SELECT d.device_id AS deviceId, d.platform, d.app_version AS appVersion,
                          d.last_claim_at AS lastClaimAt, d.last_seen_at AS lastSeenAt,
                          (SELECT count(*) FROM grants g WHERE g.device_id=d.device_id
                           AND g.status='pending') AS pendingCount
                   FROM devices d """ + where + " ORDER BY d.last_seen_at DESC, d.device_id LIMIT ? OFFSET ?",
                (*params, limit, offset),
            )
            return {"total": total, "devices": [dict(row) for row in rows]}

    def get_device(self, device_id: str) -> Dict[str, Any]:
        with self._lock:
            cur = self._conn.cursor()
            try:
                dev = cur.execute("SELECT * FROM devices WHERE device_id = ?", (device_id,)).fetchone()
                rows = cur.execute(
                    "SELECT * FROM grants WHERE device_id = ? ORDER BY created_at DESC, rowid DESC",
                    (device_id,),
                ).fetchall()
                summary = self._device_summary(cur, device_id)
                return {
                    "deviceId": device_id,
                    "registered": dev is not None,
                    "device": None if dev is None else {
                        "deviceId": dev["device_id"],
                        "platform": dev["platform"],
                        "firstSeenAt": dev["first_seen_at"],
                        "lastSeenAt": dev["last_seen_at"],
                        "lastClaimAt": dev["last_claim_at"],
                        "appVersion": dev["app_version"],
                    },
                    "summary": summary,
                    "grants": [self._serialize_grant(r) for r in rows],
                }
            finally:
                cur.close()

    def list_grants(self, *, device_id: Optional[str], status: Optional[str], limit: int) -> List[Dict[str, Any]]:
        clauses: List[str] = []
        params: List[Any] = []
        if device_id:
            clauses.append("device_id = ?")
            params.append(device_id)
        if status:
            clauses.append("status = ?")
            params.append(status)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(limit)
        with self._lock:
            cur = self._conn.cursor()
            try:
                rows = cur.execute(
                    f"SELECT * FROM grants {where} ORDER BY created_at DESC LIMIT ?",
                    params,
                ).fetchall()
                return [self._serialize_grant(r) for r in rows]
            finally:
                cur.close()

    def revoke_grant(self, grant_id: str) -> Dict[str, Any]:
        now = utc_now_iso()
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("BEGIN IMMEDIATE")
            try:
                row = cur.execute("SELECT * FROM grants WHERE grant_id = ?", (grant_id,)).fetchone()
                if row is None:
                    raise DeviceAdminError(HTTPStatus.NOT_FOUND, "grant_not_found", "Grant not found.")
                if row["status"] == "claimed":
                    raise DeviceAdminError(HTTPStatus.CONFLICT, "already_claimed", "Grant has already been claimed by the client.")
                if row["status"] == "pending":
                    cur.execute(
                        "UPDATE grants SET status = 'revoked', revoked_at = ? WHERE grant_id = ?",
                        (now, grant_id),
                    )
                    cur.execute(
                        "INSERT INTO audit_log (action, device_id, grant_id, detail_json, created_at) VALUES (?, ?, ?, '{}', ?)",
                        ("grant_revoked", row["device_id"], grant_id, now),
                    )
                updated = cur.execute("SELECT * FROM grants WHERE grant_id = ?", (grant_id,)).fetchone()
                cur.execute("COMMIT")
                return self._serialize_grant(updated)
            except Exception:
                cur.execute("ROLLBACK")
                raise
            finally:
                cur.close()

    def claim_for_device(
        self,
        *,
        device_id: str,
        platform: str,
        app_version: Optional[str],
        applied_grant_ids: List[str],
    ) -> List[Dict[str, Any]]:
        now = utc_now_iso()
        applied_set = {gid for gid in applied_grant_ids if isinstance(gid, str) and gid}
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("BEGIN IMMEDIATE")
            try:
                self._ensure_device(cur, device_id, platform, now, app_version=app_version)
                cur.execute("UPDATE devices SET last_claim_at = ? WHERE device_id = ?", (now, device_id))
                if applied_set:
                    placeholders = ",".join("?" for _ in applied_set)
                    cur.execute(
                        f"UPDATE grants SET status = 'claimed', claimed_at = COALESCE(claimed_at, ?) "
                        f"WHERE device_id = ? AND status = 'pending' AND grant_id IN ({placeholders})",
                        [now, device_id, *sorted(applied_set)],
                    )
                rows = cur.execute(
                    "SELECT * FROM grants WHERE device_id = ? AND status = 'pending' ORDER BY created_at ASC, rowid ASC",
                    (device_id,),
                ).fetchall()
                cur.execute("COMMIT")
                result: List[Dict[str, Any]] = []
                for r in rows:
                    payload = json.loads(r["payload_json"])
                    item: Dict[str, Any] = {
                        "grantId": r["grant_id"],
                        "type": r["grant_type"],
                        "amount": 0,
                        "reason": r["reason"],
                        "createdAt": r["created_at"],
                    }
                    if r["grant_type"] == "draw_tickets":
                        item["amount"] = int(payload.get("amount", 0))
                    elif r["grant_type"] == "reset_collection":
                        item["clearTickets"] = bool(payload.get("clearTickets", False))
                    result.append(item)
                return result
            except Exception:
                cur.execute("ROLLBACK")
                raise
            finally:
                cur.close()

    def ack_grants(self, *, device_id: str, grant_ids: List[str]) -> int:
        clean_ids = sorted({gid for gid in grant_ids if isinstance(gid, str) and gid})
        if not clean_ids:
            return 0
        now = utc_now_iso()
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("BEGIN IMMEDIATE")
            try:
                placeholders = ",".join("?" for _ in clean_ids)
                cur.execute(
                    f"UPDATE grants SET status = 'claimed', claimed_at = COALESCE(claimed_at, ?) "
                    f"WHERE device_id = ? AND status = 'pending' AND grant_id IN ({placeholders})",
                    [now, device_id, *clean_ids],
                )
                acked = cur.rowcount if cur.rowcount is not None and cur.rowcount > 0 else 0
                if acked > 0:
                    cur.execute(
                        "INSERT INTO audit_log (action, device_id, grant_id, detail_json, created_at) VALUES (?, ?, NULL, ?, ?)",
                        ("grants_claimed", device_id, json.dumps({"grantIds": clean_ids, "acked": acked}), now),
                    )
                cur.execute("COMMIT")
                return acked
            except Exception:
                cur.execute("ROLLBACK")
                raise
            finally:
                cur.close()


class DeviceAdminServer(socketserver.ThreadingMixIn, HTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(
        self,
        server_address: Tuple[str, int],
        store: DeviceAdminStore,
        admin_token: str,
        trust_proxy: bool = True,
        client_limiter: Optional[RateLimiter] = None,
    ) -> None:
        self.store = store
        self.admin_token = admin_token.strip()
        self.sessions = {}  # type: Dict[str, float]
        self.session_lock = threading.Lock()
        self.trust_proxy = trust_proxy
        self.client_limiter = client_limiter or RateLimiter(rate_per_sec=2.0, burst=15.0)
        super().__init__(server_address, DeviceAdminRequestHandler)


class DeviceAdminRequestHandler(BaseHTTPRequestHandler):
    server: DeviceAdminServer
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        # Never log Authorization headers or tokens; emit compact structured stderr lines.
        sys.stderr.write(f"[{utc_now_iso()}] {self.command} {self.path.split('?', 1)[0]}\n")

    def _client_ip(self) -> str:
        peer = self.client_address[0] if self.client_address else "unknown"
        if self.server.trust_proxy and peer in ("127.0.0.1", "::1"):
            real_ip = self.headers.get("X-Real-IP")
            if real_ip and real_ip.strip():
                return real_ip.strip()
            forwarded = self.headers.get("X-Forwarded-For")
            if forwarded and forwarded.strip():
                return forwarded.split(",")[0].strip()
        return peer

    def _send_json(self, status: int, body: Dict[str, Any]) -> None:
        raw = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(raw)

    def _send_error(self, status: int, code: str, message: str) -> None:
        self.close_connection = True  # An early rejection may leave an unread request body.
        self._send_json(status, {"ok": False, "error": code, "message": message})

    def _read_json_body(self) -> Dict[str, Any]:
        length_header = self.headers.get("Content-Length")
        if length_header is None:
            raise DeviceAdminError(HTTPStatus.LENGTH_REQUIRED, "length_required", "Content-Length header is required.")
        try:
            length = int(length_header)
        except ValueError as exc:
            raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_content_length", "Invalid Content-Length.") from exc
        if length < 0 or length > MAX_BODY_BYTES:
            raise DeviceAdminError(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "body_too_large", "Request body exceeds 16 KiB limit.")
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except Exception as exc:
            raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_json", "Request body must be valid UTF-8 JSON.") from exc
        if not isinstance(parsed, dict):
            raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_json", "JSON body must be an object.")
        return parsed

    def _require_admin(self, master_only: bool = False) -> str:
        expected = self.server.admin_token
        if len(expected) < 24:
            raise DeviceAdminError(
                HTTPStatus.SERVICE_UNAVAILABLE,
                "admin_not_configured",
                "Server admin token is not configured.",
            )
        auth = self.headers.get("Authorization", "")
        if not auth.startswith("Bearer "):
            raise DeviceAdminError(HTTPStatus.UNAUTHORIZED, "unauthorized", "Missing Bearer token.")
        presented = auth[len("Bearer "):].strip()
        if hmac.compare_digest(presented.encode("utf-8"), expected.encode("utf-8")):
            return presented
        if not master_only:
            with self.server.session_lock:
                if self.server.sessions.get(presented, 0) > time.monotonic():
                    return presented
        raise DeviceAdminError(HTTPStatus.FORBIDDEN, "forbidden", "Invalid admin token.")

    def _console_session(self, revoke: bool) -> None:
        credential = self._require_admin(master_only=not revoke)
        if self.headers.get("Content-Length") is not None:
            self._read_json_body()
        result = {"ok": True}  # type: Dict[str, Any]
        with self.server.session_lock:
            sessions = self.server.sessions
            if revoke:
                sessions.pop(credential, None)
            else:
                now = time.monotonic()
                for key in [k for k, expiry in sessions.items() if expiry <= now]:
                    del sessions[key]
                if len(sessions) >= 256:
                    del sessions[min(sessions, key=sessions.get)]
                session = secrets.token_urlsafe(32)
                sessions[session] = now + SESSION_TTL
                result["session"] = session
        self._send_json(200, result)

    def _require_client_rate_limit(self) -> None:
        if not self.server.client_limiter.allow(self._client_ip()):
            raise DeviceAdminError(HTTPStatus.TOO_MANY_REQUESTS, "rate_limited", "Too many requests; please retry shortly.")

    def _console(self) -> None:
        nonce = secrets.token_hex(16)
        with open(os.path.join(os.path.dirname(__file__), "console.html"), encoding="utf-8") as page:
            raw = page.read().replace("__NONCE__", nonce).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Content-Security-Policy", (
            f"default-src 'none'; script-src 'nonce-{nonce}'; style-src 'nonce-{nonce}'; "
            "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
        ))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path.rstrip("/") or "/"
        try:
            if path == "/console":
                self._console()
                return

            if path == "/v1/admin/devices":
                self._require_admin()
                qs = urllib.parse.parse_qs(parsed.query)
                query = qs.get("q", [""])[0].strip()
                pending = qs.get("pending", ["0"])[0]
                try:
                    offset = int(qs.get("offset", ["0"])[0])
                    limit = int(qs.get("limit", ["25"])[0])
                    if len(query) > 32 or pending not in ("0", "1") or not (0 <= offset <= 2**31 and 1 <= limit <= 100):
                        raise ValueError
                except ValueError:
                    raise DeviceAdminError(400, "invalid_filter", "Invalid device list filter.")
                result = self.server.store.list_devices(query, pending == "1", offset, limit)
                self._send_json(200, {"ok": True, **result})
                return

            if path == "/v1/health":
                self._send_json(HTTPStatus.OK, {"ok": True, "version": API_VERSION, "service": SERVICE_NAME})
                return

            if path == "/v1/admin/grants":
                self._require_admin()
                qs = urllib.parse.parse_qs(parsed.query)
                raw_dev = qs.get("deviceId", [None])[0]
                device_id: Optional[str] = None
                if raw_dev:
                    validated = normalize_and_validate_device_id(raw_dev)
                    if not validated:
                        raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_device_id", "Invalid deviceId format or checksum.")
                    device_id = validated[0]
                status_filter = qs.get("status", [None])[0]
                if status_filter and status_filter not in ("pending", "claimed", "revoked"):
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_status", "status must be pending, claimed, or revoked.")
                raw_limit = qs.get("limit", ["50"])[0]
                try:
                    limit = max(1, min(200, int(raw_limit)))
                except ValueError as exc:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_limit", "limit must be an integer.") from exc
                grants = self.server.store.list_grants(device_id=device_id, status=status_filter, limit=limit)
                self._send_json(HTTPStatus.OK, {"ok": True, "grants": grants})
                return

            if path.startswith("/v1/admin/devices/"):
                self._require_admin()
                raw_dev = urllib.parse.unquote(path[len("/v1/admin/devices/"):])
                validated = normalize_and_validate_device_id(raw_dev)
                if not validated:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_device_id", "Invalid deviceId format or checksum.")
                info = self.server.store.get_device(validated[0])
                self._send_json(HTTPStatus.OK, {"ok": True, **info})
                return

            self._send_error(HTTPStatus.NOT_FOUND, "not_found", "Endpoint not found.")
        except DeviceAdminError as exc:
            self._send_error(exc.status, exc.code, exc.message)
        except Exception:
            self._send_error(HTTPStatus.INTERNAL_SERVER_ERROR, "internal_error", "Internal server error.")

    def do_POST(self) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path.rstrip("/") or "/"
        try:
            if path in ("/v1/admin/session", "/v1/admin/logout"):
                self._console_session(revoke=path.endswith("/logout"))
                return

            if path == "/v1/admin/grants":
                self._require_admin()
                body = self._read_json_body()
                validated = normalize_and_validate_device_id(body.get("deviceId"))
                if not validated:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_device_id", "Invalid deviceId format or checksum.")
                device_id, platform = validated

                grant_type = body.get("type", "draw_tickets")
                if not isinstance(grant_type, str) or grant_type not in ALLOWED_GRANT_TYPES:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "unsupported_grant_type", "Unsupported grant type.")

                grant_payload: Dict[str, Any]
                if grant_type == "draw_tickets":
                    amount = body.get("amount")
                    if not isinstance(amount, int) or isinstance(amount, bool) or amount < MIN_TICKET_AMOUNT or amount > MAX_TICKET_AMOUNT:
                        raise DeviceAdminError(
                            HTTPStatus.BAD_REQUEST,
                            "invalid_amount",
                            f"amount must be an integer between {MIN_TICKET_AMOUNT} and {MAX_TICKET_AMOUNT}.",
                        )
                    grant_payload = {"amount": amount}
                elif grant_type == "reset_collection":
                    raw_clear = body.get("clearTickets", False)
                    if not isinstance(raw_clear, bool):
                        raise DeviceAdminError(
                            HTTPStatus.BAD_REQUEST,
                            "invalid_clear_tickets",
                            "clearTickets must be a boolean.",
                        )
                    grant_payload = {"clearTickets": raw_clear}
                else:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "unsupported_grant_type", "Unsupported grant type.")

                raw_reason = body.get("reason", "")
                if not isinstance(raw_reason, str) or len(raw_reason) > MAX_REASON_LENGTH:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_reason", f"reason must be a string <= {MAX_REASON_LENGTH} chars.")
                reason = raw_reason.strip()

                raw_idem = body.get("idempotencyKey")
                idempotency_key: Optional[str] = None
                if raw_idem is not None:
                    if not isinstance(raw_idem, str) or not raw_idem.strip() or len(raw_idem.strip()) > MAX_IDEMPOTENCY_KEY_LENGTH:
                        raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_idempotency_key", "Invalid idempotencyKey.")
                    idempotency_key = raw_idem.strip()

                grant, summary, replayed = self.server.store.create_grant(
                    device_id=device_id,
                    platform=platform,
                    grant_type=grant_type,
                    payload=grant_payload,
                    reason=reason,
                    idempotency_key=idempotency_key,
                )
                status = HTTPStatus.OK if replayed else HTTPStatus.CREATED
                self._send_json(
                    status,
                    {
                        "ok": True,
                        "idempotentReplay": replayed,
                        "grant": grant,
                        "deviceSummary": summary,
                    },
                )
                return

            if path.startswith("/v1/admin/grants/") and path.endswith("/revoke"):
                self._require_admin()
                # Consume optional JSON before reusing the HTTP/1.1 connection.
                if self.headers.get("Content-Length") is not None:
                    self._read_json_body()
                grant_id = urllib.parse.unquote(path[len("/v1/admin/grants/"):-len("/revoke")]).strip("/")
                if not grant_id or len(grant_id) > 64:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_grant_id", "Invalid grantId.")
                revoked = self.server.store.revoke_grant(grant_id)
                self._send_json(HTTPStatus.OK, {"ok": True, "grant": revoked})
                return

            if path == "/v1/client/claim":
                self._require_client_rate_limit()
                body = self._read_json_body()
                validated = normalize_and_validate_device_id(body.get("deviceId"))
                if not validated:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_device_id", "Invalid deviceId format or checksum.")
                device_id, platform = validated

                raw_ver = body.get("appVersion")
                app_version: Optional[str] = None
                if raw_ver is not None:
                    if not isinstance(raw_ver, str) or len(raw_ver.strip()) > MAX_APP_VERSION_LENGTH:
                        raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_app_version", "Invalid appVersion.")
                    app_version = raw_ver.strip() or None

                raw_applied = body.get("appliedGrantIds", [])
                if not isinstance(raw_applied, list) or len(raw_applied) > MAX_APPLIED_IDS_PER_CLAIM:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_applied_grant_ids", "Invalid appliedGrantIds.")
                applied_ids = [item.strip() for item in raw_applied if isinstance(item, str) and item.strip()]

                grants = self.server.store.claim_for_device(
                    device_id=device_id,
                    platform=platform,
                    app_version=app_version,
                    applied_grant_ids=applied_ids,
                )
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "deviceId": device_id,
                        "grants": grants,
                        "serverTime": int(time.time()),
                    },
                )
                return

            if path == "/v1/client/ack":
                self._require_client_rate_limit()
                body = self._read_json_body()
                validated = normalize_and_validate_device_id(body.get("deviceId"))
                if not validated:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_device_id", "Invalid deviceId format or checksum.")
                device_id, _ = validated

                raw_ids = body.get("grantIds")
                if not isinstance(raw_ids, list) or len(raw_ids) > MAX_ACK_IDS:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_grant_ids", "grantIds must be a list.")
                grant_ids = [item.strip() for item in raw_ids if isinstance(item, str) and item.strip()]
                acked = self.server.store.ack_grants(device_id=device_id, grant_ids=grant_ids)
                self._send_json(HTTPStatus.OK, {"ok": True, "acked": acked})
                return

            self._send_error(HTTPStatus.NOT_FOUND, "not_found", "Endpoint not found.")
        except DeviceAdminError as exc:
            self._send_error(exc.status, exc.code, exc.message)
        except Exception:
            self._send_error(HTTPStatus.INTERNAL_SERVER_ERROR, "internal_error", "Internal server error.")


def main() -> None:
    host = os.environ.get("TCUBE_MANAGE_HOST", "127.0.0.1")
    port = int(os.environ.get("TCUBE_MANAGE_PORT", "8790"))
    db_path = os.environ.get("TCUBE_MANAGE_DB_PATH", "/var/lib/t-cube-manage/device-admin.db")
    admin_token = os.environ.get("TCUBE_MANAGE_ADMIN_TOKEN", "")
    trust_proxy = os.environ.get("TCUBE_MANAGE_TRUST_PROXY", "true").lower() in ("1", "true", "yes")

    store = DeviceAdminStore(db_path)
    server = DeviceAdminServer((host, port), store=store, admin_token=admin_token, trust_proxy=trust_proxy)
    sys.stderr.write(f"[{utc_now_iso()}] {SERVICE_NAME} listening on http://{host}:{port} (db={db_path})\n")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        store.close()


if __name__ == "__main__":
    main()
