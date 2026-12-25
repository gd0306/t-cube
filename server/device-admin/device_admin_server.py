#!/usr/bin/env python3
"""T-Cube Device Identity & Admin Grant API server (zero third-party dependencies).

Provides:
  - Admin endpoints (Bearer token authenticated) to issue/query/revoke grants
    such as `draw_tickets` for hardware-bound T-Cube device identity codes.
  - Client endpoints to claim and acknowledge pending grants idempotently.
  - Persistent SQLite (WAL) storage designed to extend cleanly to future
    management actions (e.g., limited-edition SP serials, targeted themes).
"""

import base64
import datetime as dt
import hashlib
import hmac
import json
import math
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
MAX_MASCOT_BODY_BYTES = 3_670_016
MAX_MASCOT_PACK_BYTES = MAX_MASCOT_BODY_BYTES
MAX_MASCOT_POSE_BYTES = 350 * 1024
MAX_MASCOT_LAYOUT_BYTES = 32 * 1024
MAX_APPLIED_IDS_PER_CLAIM = 500
MAX_ACK_IDS = 200
SESSION_TTL = 12 * 3600

MASCOT_PACK_ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9_-]{1,47}$")
MASCOT_RESERVED_PACK_IDS = {"assign"}
MASCOT_REQUIRED_POSES = (
    "cradle_up",
    "hold_idle",
    "hold_happy",
    "head_balance",
    "peek_edge",
    "sleepy",
)
MASCOT_OPTIONAL_POSES = (
    "stand_idle",
    "stand_blink",
    "run_right",
    "dance_a",
    "dance_b",
    "dribble",
    "dance",
    "chase_run",
)
OPTIONAL_MASCOT_POSES = MASCOT_OPTIONAL_POSES
MASCOT_REQUIRED_POSE_SET = frozenset(MASCOT_REQUIRED_POSES)
MASCOT_OPTIONAL_POSE_SET = frozenset(MASCOT_OPTIONAL_POSES)
MASCOT_ALLOWED_POSES = MASCOT_REQUIRED_POSES + MASCOT_OPTIONAL_POSES
MASCOT_ALLOWED_POSE_SET = frozenset(MASCOT_ALLOWED_POSES)
MASCOT_ALLOWED_ANIMATIONS = (
    "stand_idle",
    "chase_run",
    "dribble",
    "dance",
    "toss",
    "head_balance",
    "poke_giggle",
    "sleepy",
    "peek_edge",
)
MASCOT_ALLOWED_ANIMATION_SET = frozenset(MASCOT_ALLOWED_ANIMATIONS)
MIN_MASCOT_ANIMATION_FPS = 1.0
MAX_MASCOT_ANIMATION_FPS = 24.0
MIN_MASCOT_ANIMATION_FRAMES = 1
MAX_MASCOT_ANIMATION_FRAMES = 24
MASCOT_DATA_URL_PATTERN = re.compile(r"^data:image/(png|webp|jpeg);base64,([A-Za-z0-9+/=\s]+)$", re.IGNORECASE)
MASCOT_VERSION_PATTERN = re.compile(
    r"^v?(\d+)\.(\d+)\.(\d+)(?:-mascot(?:\.(\d+))?)?(?:\+[0-9A-Za-z.-]+)?$"
)
DEFAULT_MASCOT_MIN_CLIENT_VERSION = "0.31.3-mascot.1"
MIN_MASCOT_SCALE = 0.5
MAX_MASCOT_SCALE = 1.8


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


def parse_mascot_version(raw: Optional[str], *, require_mascot_tag: bool) -> Optional[Tuple[int, int, int, int]]:
    if not isinstance(raw, str):
        return None
    candidate = raw.strip()
    if not candidate:
        return None
    if require_mascot_tag and "-mascot" not in candidate:
        return None
    match = MASCOT_VERSION_PATTERN.match(candidate)
    if not match:
        return None
    major = int(match.group(1))
    minor = int(match.group(2))
    patch = int(match.group(3))
    mascot_rev = int(match.group(4)) if match.group(4) is not None else 0
    return (major, minor, patch, mascot_rev)


def is_mascot_eligible_version(
    app_version: Optional[str],
    min_version: str = DEFAULT_MASCOT_MIN_CLIENT_VERSION,
) -> bool:
    parsed_app = parse_mascot_version(app_version, require_mascot_tag=True)
    if parsed_app is None:
        return False
    parsed_min = parse_mascot_version(min_version, require_mascot_tag=False)
    if parsed_min is None:
        return False
    return parsed_app >= parsed_min


def _normalize_canonical_json(value: Any) -> Any:
    if isinstance(value, bool) or value is None or isinstance(value, str):
        return value
    if isinstance(value, float):
        if value.is_integer():
            return int(value)
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, dict):
        return {str(k): _normalize_canonical_json(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_normalize_canonical_json(v) for v in value]
    return value


def compute_mascot_pack_digest(
    *,
    pack_id: str,
    version: str,
    default_scale: float,
    layout: Dict[str, Any],
    assets: Dict[str, str],
    animations: Optional[Dict[str, Any]] = None,
) -> Tuple[str, int]:
    payload: Dict[str, Any] = {
        "packId": pack_id,
        "version": version,
        "defaultScale": float(default_scale),
        "layout": layout,
        "assets": assets,
    }
    if animations:
        payload["animations"] = animations
    canonical = _normalize_canonical_json(payload)
    raw = json.dumps(canonical, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf-8")
    return hashlib.sha256(raw).hexdigest(), len(raw)


def validate_mascot_scale(raw: Any) -> float:
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise DeviceAdminError(
            HTTPStatus.BAD_REQUEST,
            "invalid_default_scale",
            f"defaultScale must be a number between {MIN_MASCOT_SCALE} and {MAX_MASCOT_SCALE}.",
        )
    value = float(raw)
    if not math.isfinite(value) or value < MIN_MASCOT_SCALE or value > MAX_MASCOT_SCALE:
        raise DeviceAdminError(
            HTTPStatus.BAD_REQUEST,
            "invalid_default_scale",
            f"defaultScale must be between {MIN_MASCOT_SCALE} and {MAX_MASCOT_SCALE}.",
        )
    return value


def validate_mascot_layout(raw: Any) -> Tuple[Dict[str, Any], str]:
    if not isinstance(raw, dict):
        raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_layout", "layout must be a JSON object.")
    encoded = json.dumps(raw, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    if len(encoded.encode("utf-8")) > MAX_MASCOT_LAYOUT_BYTES:
        raise DeviceAdminError(
            HTTPStatus.BAD_REQUEST,
            "invalid_layout",
            "layout exceeds 32 KiB limit.",
        )
    return raw, encoded


def validate_mascot_image_data_url(val: Any, label: str) -> str:
    if not isinstance(val, str):
        raise DeviceAdminError(
            HTTPStatus.BAD_REQUEST,
            "invalid_asset",
            f"Asset '{label}' must be a data:image/(png|webp|jpeg);base64,... string.",
        )
    match = MASCOT_DATA_URL_PATTERN.match(val.strip())
    if not match:
        raise DeviceAdminError(
            HTTPStatus.BAD_REQUEST,
            "invalid_asset",
            f"Asset '{label}' must be a valid PNG, WEBP, or JPEG base64 data URL.",
        )
    img_fmt = match.group(1).lower()
    b64_raw = re.sub(r"\s+", "", match.group(2))
    try:
        decoded = base64.b64decode(b64_raw, validate=True)
    except Exception as exc:
        raise DeviceAdminError(
            HTTPStatus.BAD_REQUEST,
            "invalid_asset",
            f"Asset '{label}' contains invalid base64 data.",
        ) from exc
    if len(decoded) == 0:
        raise DeviceAdminError(
            HTTPStatus.BAD_REQUEST,
            "invalid_asset",
            f"Asset '{label}' must not be empty.",
        )
    if len(decoded) > MAX_MASCOT_POSE_BYTES:
        raise DeviceAdminError(
            HTTPStatus.BAD_REQUEST,
            "asset_too_large",
            f"Asset '{label}' exceeds 350 KiB limit.",
        )
    if img_fmt == "png":
        if len(decoded) < 4 or decoded[:4] != b"\x89PNG":
            raise DeviceAdminError(
                HTTPStatus.BAD_REQUEST,
                "invalid_asset_magic",
                f"Asset '{label}' does not have valid PNG magic bytes.",
            )
    elif img_fmt == "webp":
        if len(decoded) < 12 or decoded[:4] != b"RIFF" or decoded[8:12] != b"WEBP":
            raise DeviceAdminError(
                HTTPStatus.BAD_REQUEST,
                "invalid_asset_magic",
                f"Asset '{label}' does not have valid WEBP magic bytes.",
            )
    elif img_fmt == "jpeg":
        if len(decoded) < 3 or decoded[:3] != b"\xff\xd8\xff":
            raise DeviceAdminError(
                HTTPStatus.BAD_REQUEST,
                "invalid_asset_magic",
                f"Asset '{label}' does not have valid JPEG magic bytes.",
            )
    return f"data:image/{img_fmt};base64,{b64_raw}"


def validate_mascot_assets(raw: Any) -> Dict[str, str]:
    if not isinstance(raw, dict):
        raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_assets", "assets must be a JSON object.")
    keys = set(raw.keys())
    missing = sorted(MASCOT_REQUIRED_POSE_SET - keys)
    if missing:
        raise DeviceAdminError(
            HTTPStatus.BAD_REQUEST,
            "missing_poses",
            f"Missing required pose assets: {', '.join(missing)}.",
        )
    extra = sorted(keys - MASCOT_ALLOWED_POSE_SET)
    if extra:
        raise DeviceAdminError(
            HTTPStatus.BAD_REQUEST,
            "unexpected_poses",
            f"Unexpected pose keys: {', '.join(extra)}.",
        )

    cleaned: Dict[str, str] = {}
    for pose in MASCOT_ALLOWED_POSES:
        if pose not in raw:
            continue
        cleaned[pose] = validate_mascot_image_data_url(raw.get(pose), pose)
    return cleaned


def validate_mascot_animations(raw: Any) -> Dict[str, Dict[str, Any]]:
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise DeviceAdminError(
            HTTPStatus.BAD_REQUEST,
            "invalid_animations",
            "animations must be a JSON object.",
        )
    extra = sorted(set(raw.keys()) - MASCOT_ALLOWED_ANIMATION_SET)
    if extra:
        raise DeviceAdminError(
            HTTPStatus.BAD_REQUEST,
            "invalid_animations",
            f"Unexpected animation keys: {', '.join(extra)}.",
        )

    cleaned: Dict[str, Dict[str, Any]] = {}
    for anim_key in MASCOT_ALLOWED_ANIMATIONS:
        if anim_key not in raw:
            continue
        entry = raw.get(anim_key)
        if not isinstance(entry, dict):
            raise DeviceAdminError(
                HTTPStatus.BAD_REQUEST,
                "invalid_animations",
                f"Animation '{anim_key}' must be a JSON object.",
            )
        raw_fps = entry.get("fps")
        if isinstance(raw_fps, bool) or not isinstance(raw_fps, (int, float)):
            raise DeviceAdminError(
                HTTPStatus.BAD_REQUEST,
                "invalid_animations",
                f"Animation '{anim_key}' fps must be a number between 1 and 24.",
            )
        fps_f = float(raw_fps)
        if not math.isfinite(fps_f) or fps_f < MIN_MASCOT_ANIMATION_FPS or fps_f > MAX_MASCOT_ANIMATION_FPS:
            raise DeviceAdminError(
                HTTPStatus.BAD_REQUEST,
                "invalid_animations",
                f"Animation '{anim_key}' fps must be between 1 and 24.",
            )
        fps_val: Any = int(fps_f) if fps_f.is_integer() else fps_f

        raw_loop = entry.get("loop")
        if not isinstance(raw_loop, bool):
            raise DeviceAdminError(
                HTTPStatus.BAD_REQUEST,
                "invalid_animations",
                f"Animation '{anim_key}' loop must be a boolean.",
            )

        raw_frames = entry.get("frames")
        if (
            not isinstance(raw_frames, list)
            or len(raw_frames) < MIN_MASCOT_ANIMATION_FRAMES
            or len(raw_frames) > MAX_MASCOT_ANIMATION_FRAMES
        ):
            raise DeviceAdminError(
                HTTPStatus.BAD_REQUEST,
                "invalid_animations",
                f"Animation '{anim_key}' frames must be a list of {MIN_MASCOT_ANIMATION_FRAMES}-{MAX_MASCOT_ANIMATION_FRAMES} image data URLs.",
            )

        cleaned_frames = [
            validate_mascot_image_data_url(frame, f"animations.{anim_key}.frames[{idx}]")
            for idx, frame in enumerate(raw_frames)
        ]
        cleaned[anim_key] = {
            "fps": fps_val,
            "loop": raw_loop,
            "frames": cleaned_frames,
        }
    return cleaned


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

                CREATE TABLE IF NOT EXISTS mascot_packs (
                    pack_id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    author TEXT NOT NULL DEFAULT '',
                    version TEXT NOT NULL DEFAULT '1.0.0',
                    min_client_version TEXT NOT NULL DEFAULT '0.31.3-mascot.1',
                    default_scale REAL NOT NULL DEFAULT 1.0,
                    layout_json TEXT NOT NULL,
                    assets_json TEXT NOT NULL,
                    animations_json TEXT NOT NULL DEFAULT '{}',
                    sha256 TEXT NOT NULL,
                    bytes_size INTEGER NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS mascot_assignments (
                    device_id TEXT NOT NULL,
                    pack_id TEXT NOT NULL,
                    assigned_at TEXT NOT NULL,
                    note TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (device_id, pack_id),
                    FOREIGN KEY (device_id) REFERENCES devices(device_id),
                    FOREIGN KEY (pack_id) REFERENCES mascot_packs(pack_id) ON DELETE CASCADE
                );
                """
            )
            # Legacy last_seen_at also includes admin actions. Never backfill from it.
            if not any(row[1] == "last_claim_at" for row in cur.execute("PRAGMA table_info(devices)")):
                cur.execute("ALTER TABLE devices ADD COLUMN last_claim_at TEXT")
            if not any(row[1] == "animations_json" for row in cur.execute("PRAGMA table_info(mascot_packs)")):
                cur.execute("ALTER TABLE mascot_packs ADD COLUMN animations_json TEXT NOT NULL DEFAULT '{}'")
            assign_cols = cur.execute("PRAGMA table_info(mascot_assignments)").fetchall()
            pack_id_col = next((row for row in assign_cols if row[1] == "pack_id"), None)
            if pack_id_col is not None and int(pack_id_col[5]) == 0:
                cur.execute("PRAGMA foreign_keys=OFF;")
                cur.execute("BEGIN IMMEDIATE")
                try:
                    cur.execute("DROP TABLE IF EXISTS mascot_assignments_v2")
                    cur.execute(
                        """
                        CREATE TABLE mascot_assignments_v2 (
                            device_id TEXT NOT NULL,
                            pack_id TEXT NOT NULL,
                            assigned_at TEXT NOT NULL,
                            note TEXT NOT NULL DEFAULT '',
                            PRIMARY KEY (device_id, pack_id),
                            FOREIGN KEY (device_id) REFERENCES devices(device_id),
                            FOREIGN KEY (pack_id) REFERENCES mascot_packs(pack_id) ON DELETE CASCADE
                        )
                        """
                    )
                    cur.execute(
                        """
                        INSERT OR REPLACE INTO mascot_assignments_v2 (device_id, pack_id, assigned_at, note)
                        SELECT device_id, pack_id, assigned_at, note FROM mascot_assignments
                        """
                    )
                    cur.execute("DROP TABLE mascot_assignments")
                    cur.execute("ALTER TABLE mascot_assignments_v2 RENAME TO mascot_assignments")
                    cur.execute("COMMIT")
                except Exception:
                    cur.execute("ROLLBACK")
                    raise
                finally:
                    cur.execute("PRAGMA foreign_keys=ON;")
            cur.execute("CREATE INDEX IF NOT EXISTS idx_device_activity ON devices(last_seen_at DESC, device_id)")
            cur.execute(
                "CREATE INDEX IF NOT EXISTS idx_mascot_assign_device ON mascot_assignments(device_id, assigned_at DESC)"
            )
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
                   FROM devices d """
                + where + " ORDER BY d.last_seen_at DESC, d.device_id LIMIT ? OFFSET ?",
                (*params, limit, offset),
            ).fetchall()
            devices: List[Dict[str, Any]] = [dict(row) for row in rows]
            assignments_by_device: Dict[str, List[Dict[str, Any]]] = {}
            if devices:
                device_ids = [item["deviceId"] for item in devices]
                placeholders = ",".join("?" for _ in device_ids)
                assign_rows = self._conn.execute(
                    f"""
                    SELECT a.device_id, a.pack_id, a.assigned_at, p.name AS pack_name
                    FROM mascot_assignments a
                    JOIN mascot_packs p ON p.pack_id = a.pack_id
                    WHERE a.device_id IN ({placeholders})
                    ORDER BY a.assigned_at DESC, a.rowid DESC, a.pack_id ASC
                    """,
                    device_ids,
                ).fetchall()
                for ar in assign_rows:
                    assignments_by_device.setdefault(ar["device_id"], []).append(
                        {
                            "packId": ar["pack_id"],
                            "packName": ar["pack_name"],
                            "assignedAt": ar["assigned_at"],
                        }
                    )
            for item in devices:
                assigned_list = assignments_by_device.get(item["deviceId"], [])
                item["assignedMascots"] = assigned_list
                item["assignedMascotPackId"] = assigned_list[0]["packId"] if assigned_list else None
                item["assignedMascotName"] = assigned_list[0]["packName"] if assigned_list else None
                item["mascotEligible"] = (
                    item["platform"] == "windows"
                    and is_mascot_eligible_version(item["appVersion"])
                )
            return {"total": total, "devices": devices}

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

    @staticmethod
    def _parse_animations_json(raw: Optional[str]) -> Dict[str, Any]:
        if not raw:
            return {}
        try:
            parsed = json.loads(raw)
        except Exception:
            return {}
        return parsed if isinstance(parsed, dict) else {}

    @staticmethod
    def _serialize_mascot_pack(
        row: sqlite3.Row,
        *,
        assigned_count: int = 0,
        include_assets: bool = False,
    ) -> Dict[str, Any]:
        assets = json.loads(row["assets_json"])
        layout = json.loads(row["layout_json"])
        animations_raw = row["animations_json"] if "animations_json" in row.keys() else "{}"
        animations = DeviceAdminStore._parse_animations_json(animations_raw)
        animation_count = len(animations)
        total_frames = sum(
            len(clip.get("frames", []))
            for clip in animations.values()
            if isinstance(clip, dict) and isinstance(clip.get("frames"), list)
        )
        out: Dict[str, Any] = {
            "packId": row["pack_id"],
            "name": row["name"],
            "description": row["description"],
            "author": row["author"],
            "version": row["version"],
            "minClientVersion": row["min_client_version"],
            "defaultScale": float(row["default_scale"]),
            "layout": layout,
            "sha256": row["sha256"],
            "bytesSize": int(row["bytes_size"]),
            "animationCount": animation_count,
            "totalFrames": total_frames,
            "previewDataUrl": assets.get("stand_idle") or assets.get("cradle_up") or "",
            "assignedCount": int(assigned_count),
            "createdAt": row["created_at"],
            "updatedAt": row["updated_at"],
        }
        if include_assets:
            out["assets"] = assets
            if animations:
                out["animations"] = animations
        return out

    def list_mascots(self) -> Dict[str, Any]:
        with self._lock:
            cur = self._conn.cursor()
            try:
                pack_rows = cur.execute(
                    """
                    SELECT p.*,
                           (SELECT count(*) FROM mascot_assignments a WHERE a.pack_id = p.pack_id) AS assigned_count
                    FROM mascot_packs p
                    ORDER BY p.updated_at DESC, p.pack_id ASC
                    """
                ).fetchall()
                assignment_rows = cur.execute(
                    """
                    SELECT a.device_id, a.pack_id, a.assigned_at, a.note,
                           p.name AS pack_name, p.min_client_version,
                           d.platform, d.app_version, d.last_seen_at
                    FROM mascot_assignments a
                    JOIN mascot_packs p ON p.pack_id = a.pack_id
                    LEFT JOIN devices d ON d.device_id = a.device_id
                    ORDER BY a.assigned_at DESC, a.rowid DESC, a.device_id ASC, a.pack_id ASC
                    """
                ).fetchall()
                packs = [
                    self._serialize_mascot_pack(r, assigned_count=r["assigned_count"], include_assets=False)
                    for r in pack_rows
                ]
                assignments = [
                    {
                        "deviceId": r["device_id"],
                        "packId": r["pack_id"],
                        "packName": r["pack_name"],
                        "assignedAt": r["assigned_at"],
                        "note": r["note"],
                        "appVersion": r["app_version"],
                        "lastSeenAt": r["last_seen_at"],
                        "eligible": (
                            r["platform"] == "windows"
                            and is_mascot_eligible_version(r["app_version"], r["min_client_version"])
                        ),
                    }
                    for r in assignment_rows
                ]
                return {"packs": packs, "assignments": assignments}
            finally:
                cur.close()

    def get_mascot_pack(self, pack_id: str) -> Dict[str, Any]:
        with self._lock:
            cur = self._conn.cursor()
            try:
                row = cur.execute(
                    """
                    SELECT p.*,
                           (SELECT count(*) FROM mascot_assignments a WHERE a.pack_id = p.pack_id) AS assigned_count
                    FROM mascot_packs p
                    WHERE p.pack_id = ?
                    """,
                    (pack_id,),
                ).fetchone()
                if row is None:
                    raise DeviceAdminError(HTTPStatus.NOT_FOUND, "mascot_pack_not_found", "Mascot pack not found.")
                return self._serialize_mascot_pack(row, assigned_count=row["assigned_count"], include_assets=True)
            finally:
                cur.close()

    def upsert_mascot_pack(
        self,
        *,
        pack_id: str,
        name: str,
        description: str,
        author: str,
        version: str,
        min_client_version: str,
        default_scale: float,
        layout: Dict[str, Any],
        layout_json: str,
        assets: Dict[str, str],
        animations: Optional[Dict[str, Any]] = None,
    ) -> Tuple[Dict[str, Any], bool]:
        clean_animations = animations or {}
        sha256, bytes_size = compute_mascot_pack_digest(
            pack_id=pack_id,
            version=version,
            default_scale=default_scale,
            layout=layout,
            assets=assets,
            animations=clean_animations or None,
        )
        if bytes_size > MAX_MASCOT_PACK_BYTES:
            raise DeviceAdminError(
                HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                "pack_too_large",
                "Mascot pack payload exceeds 3.5 MiB limit.",
            )
        assets_json = json.dumps(assets, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        animations_json = json.dumps(clean_animations, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        now = utc_now_iso()
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("BEGIN IMMEDIATE")
            try:
                existing = cur.execute(
                    "SELECT pack_id FROM mascot_packs WHERE pack_id = ?",
                    (pack_id,),
                ).fetchone()
                created = existing is None
                if created:
                    cur.execute(
                        """
                        INSERT INTO mascot_packs (
                            pack_id, name, description, author, version, min_client_version,
                            default_scale, layout_json, assets_json, animations_json, sha256, bytes_size,
                            created_at, updated_at
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            pack_id, name, description, author, version, min_client_version,
                            float(default_scale), layout_json, assets_json, animations_json, sha256, bytes_size,
                            now, now,
                        ),
                    )
                else:
                    cur.execute(
                        """
                        UPDATE mascot_packs
                        SET name = ?, description = ?, author = ?, version = ?, min_client_version = ?,
                            default_scale = ?, layout_json = ?, assets_json = ?, animations_json = ?, sha256 = ?,
                            bytes_size = ?, updated_at = ?
                        WHERE pack_id = ?
                        """,
                        (
                            name, description, author, version, min_client_version,
                            float(default_scale), layout_json, assets_json, animations_json, sha256,
                            bytes_size, now, pack_id,
                        ),
                    )
                cur.execute(
                    "INSERT INTO audit_log (action, device_id, grant_id, detail_json, created_at) VALUES (?, NULL, NULL, ?, ?)",
                    (
                        "mascot_pack_upserted",
                        json.dumps(
                            {
                                "packId": pack_id,
                                "version": version,
                                "sha256": sha256,
                                "bytesSize": bytes_size,
                                "animationCount": len(clean_animations),
                                "created": created,
                            },
                            ensure_ascii=False,
                        ),
                        now,
                    ),
                )
                row = cur.execute(
                    """
                    SELECT p.*,
                           (SELECT count(*) FROM mascot_assignments a WHERE a.pack_id = p.pack_id) AS assigned_count
                    FROM mascot_packs p
                    WHERE p.pack_id = ?
                    """,
                    (pack_id,),
                ).fetchone()
                cur.execute("COMMIT")
                return self._serialize_mascot_pack(row, assigned_count=row["assigned_count"], include_assets=False), created
            except Exception:
                cur.execute("ROLLBACK")
                raise
            finally:
                cur.close()

    def update_mascot_layout(
        self,
        *,
        pack_id: str,
        layout: Dict[str, Any],
        layout_json: str,
        default_scale: Optional[float],
    ) -> Dict[str, Any]:
        now = utc_now_iso()
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("BEGIN IMMEDIATE")
            try:
                existing = cur.execute("SELECT * FROM mascot_packs WHERE pack_id = ?", (pack_id,)).fetchone()
                if existing is None:
                    raise DeviceAdminError(HTTPStatus.NOT_FOUND, "mascot_pack_not_found", "Mascot pack not found.")
                new_scale = float(existing["default_scale"]) if default_scale is None else float(default_scale)
                assets = json.loads(existing["assets_json"])
                animations_raw = existing["animations_json"] if "animations_json" in existing.keys() else "{}"
                animations = self._parse_animations_json(animations_raw)
                sha256, bytes_size = compute_mascot_pack_digest(
                    pack_id=pack_id,
                    version=existing["version"],
                    default_scale=new_scale,
                    layout=layout,
                    assets=assets,
                    animations=animations or None,
                )
                cur.execute(
                    """
                    UPDATE mascot_packs
                    SET default_scale = ?, layout_json = ?, sha256 = ?, bytes_size = ?, updated_at = ?
                    WHERE pack_id = ?
                    """,
                    (new_scale, layout_json, sha256, bytes_size, now, pack_id),
                )
                cur.execute(
                    "INSERT INTO audit_log (action, device_id, grant_id, detail_json, created_at) VALUES (?, NULL, NULL, ?, ?)",
                    (
                        "mascot_pack_layout_updated",
                        json.dumps({"packId": pack_id, "defaultScale": new_scale, "sha256": sha256}, ensure_ascii=False),
                        now,
                    ),
                )
                row = cur.execute(
                    """
                    SELECT p.*,
                           (SELECT count(*) FROM mascot_assignments a WHERE a.pack_id = p.pack_id) AS assigned_count
                    FROM mascot_packs p
                    WHERE p.pack_id = ?
                    """,
                    (pack_id,),
                ).fetchone()
                cur.execute("COMMIT")
                return self._serialize_mascot_pack(row, assigned_count=row["assigned_count"], include_assets=False)
            except Exception:
                cur.execute("ROLLBACK")
                raise
            finally:
                cur.close()

    def delete_mascot_pack(self, pack_id: str) -> None:
        now = utc_now_iso()
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("BEGIN IMMEDIATE")
            try:
                existing = cur.execute("SELECT pack_id, name FROM mascot_packs WHERE pack_id = ?", (pack_id,)).fetchone()
                if existing is None:
                    raise DeviceAdminError(HTTPStatus.NOT_FOUND, "mascot_pack_not_found", "Mascot pack not found.")
                cur.execute("DELETE FROM mascot_assignments WHERE pack_id = ?", (pack_id,))
                removed_assignments = cur.rowcount if cur.rowcount is not None and cur.rowcount > 0 else 0
                cur.execute("DELETE FROM mascot_packs WHERE pack_id = ?", (pack_id,))
                cur.execute(
                    "INSERT INTO audit_log (action, device_id, grant_id, detail_json, created_at) VALUES (?, NULL, NULL, ?, ?)",
                    (
                        "mascot_pack_deleted",
                        json.dumps(
                            {"packId": pack_id, "name": existing["name"], "removedAssignments": removed_assignments},
                            ensure_ascii=False,
                        ),
                        now,
                    ),
                )
                cur.execute("COMMIT")
            except Exception:
                cur.execute("ROLLBACK")
                raise
            finally:
                cur.close()

    @staticmethod
    def _device_assigned_mascots(cur: sqlite3.Cursor, device_id: str) -> List[Dict[str, Any]]:
        rows = cur.execute(
            """
            SELECT a.pack_id, p.name AS pack_name, a.assigned_at
            FROM mascot_assignments a
            JOIN mascot_packs p ON p.pack_id = a.pack_id
            WHERE a.device_id = ?
            ORDER BY a.assigned_at DESC, a.rowid DESC, a.pack_id ASC
            """,
            (device_id,),
        ).fetchall()
        return [
            {
                "packId": r["pack_id"],
                "packName": r["pack_name"],
                "assignedAt": r["assigned_at"],
            }
            for r in rows
        ]

    @staticmethod
    def _serialize_client_mascot_pack(row: sqlite3.Row) -> Dict[str, Any]:
        animations_raw = row["animations_json"] if "animations_json" in row.keys() else "{}"
        animations = DeviceAdminStore._parse_animations_json(animations_raw)
        pack_payload: Dict[str, Any] = {
            "schemaVersion": 1,
            "packId": row["pack_id"],
            "name": row["name"],
            "description": row["description"],
            "author": row["author"],
            "version": row["version"],
            "minClientVersion": row["min_client_version"],
            "defaultScale": float(row["default_scale"]),
            "layout": json.loads(row["layout_json"]),
            "sha256": row["sha256"],
            "assets": json.loads(row["assets_json"]),
        }
        if animations:
            pack_payload["animations"] = animations
        return pack_payload

    def assign_mascot(
        self,
        *,
        device_id: str,
        platform: str,
        pack_id: Optional[str],
        note: str,
        revoke_pack_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        now = utc_now_iso()
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("BEGIN IMMEDIATE")
            try:
                if pack_id is None:
                    if revoke_pack_id:
                        cur.execute(
                            "DELETE FROM mascot_assignments WHERE device_id = ? AND pack_id = ?",
                            (device_id, revoke_pack_id),
                        )
                        revoked_count = cur.rowcount if cur.rowcount is not None and cur.rowcount > 0 else 0
                        cur.execute(
                            "INSERT INTO audit_log (action, device_id, grant_id, detail_json, created_at) VALUES (?, ?, NULL, ?, ?)",
                            (
                                "mascot_revoked",
                                device_id,
                                json.dumps({"packId": revoke_pack_id, "revokedCount": revoked_count}, ensure_ascii=False),
                                now,
                            ),
                        )
                        remaining = self._device_assigned_mascots(cur, device_id)
                        cur.execute("COMMIT")
                        return {
                            "assignment": None,
                            "revokedPackId": revoke_pack_id,
                            "revokedCount": revoked_count,
                            "assignedMascots": remaining,
                        }

                    prev_rows = cur.execute(
                        "SELECT pack_id FROM mascot_assignments WHERE device_id = ? ORDER BY assigned_at DESC, rowid DESC",
                        (device_id,),
                    ).fetchall()
                    prev_ids = [r["pack_id"] for r in prev_rows]
                    cur.execute("DELETE FROM mascot_assignments WHERE device_id = ?", (device_id,))
                    revoked_count = cur.rowcount if cur.rowcount is not None and cur.rowcount > 0 else 0
                    cur.execute(
                        "INSERT INTO audit_log (action, device_id, grant_id, detail_json, created_at) VALUES (?, ?, NULL, ?, ?)",
                        (
                            "mascot_unassigned",
                            device_id,
                            json.dumps(
                                {
                                    "previousPackId": prev_ids[0] if prev_ids else None,
                                    "previousPackIds": prev_ids,
                                    "revokedCount": revoked_count,
                                },
                                ensure_ascii=False,
                            ),
                            now,
                        ),
                    )
                    cur.execute("COMMIT")
                    return {
                        "assignment": None,
                        "revokedCount": revoked_count,
                        "assignedMascots": [],
                    }

                if platform != "windows":
                    raise DeviceAdminError(
                        HTTPStatus.BAD_REQUEST,
                        "unsupported_platform",
                        "桌面挂件仅支持 Windows 设备。",
                    )

                pack = cur.execute(
                    "SELECT pack_id, name, min_client_version FROM mascot_packs WHERE pack_id = ?",
                    (pack_id,),
                ).fetchone()
                if pack is None:
                    raise DeviceAdminError(HTTPStatus.NOT_FOUND, "mascot_pack_not_found", "Mascot pack not found.")

                dev = cur.execute(
                    "SELECT device_id, platform, app_version FROM devices WHERE device_id = ?",
                    (device_id,),
                ).fetchone()
                min_ver = pack["min_client_version"]
                if dev is None:
                    raise DeviceAdminError(
                        HTTPStatus.CONFLICT,
                        "client_version_too_old",
                        f"设备尚未上报客户端版本（当前版本：未上报），无法分配桌面挂件；要求客户端版本 >= {min_ver}（含 -mascot 实验版）。",
                    )
                cur_ver = dev["app_version"]
                if not is_mascot_eligible_version(cur_ver, min_ver):
                    cur_ver_label = cur_ver if cur_ver else "未知"
                    raise DeviceAdminError(
                        HTTPStatus.CONFLICT,
                        "client_version_too_old",
                        f"设备当前客户端版本为 {cur_ver_label}，低于该挂件包要求的最低版本 {min_ver}（需安装含 -mascot 的实验版）。",
                    )

                cur.execute(
                    """
                    INSERT OR REPLACE INTO mascot_assignments (device_id, pack_id, assigned_at, note)
                    VALUES (?, ?, ?, ?)
                    """,
                    (device_id, pack_id, now, note),
                )
                cur.execute(
                    "INSERT INTO audit_log (action, device_id, grant_id, detail_json, created_at) VALUES (?, ?, NULL, ?, ?)",
                    (
                        "mascot_assigned",
                        device_id,
                        json.dumps({"packId": pack_id, "note": note}, ensure_ascii=False),
                        now,
                    ),
                )
                assigned_mascots = self._device_assigned_mascots(cur, device_id)
                cur.execute("COMMIT")
                return {
                    "assignment": {
                        "deviceId": device_id,
                        "packId": pack_id,
                        "packName": pack["name"],
                        "assignedAt": now,
                        "note": note,
                        "appVersion": cur_ver,
                        "eligible": True,
                    },
                    "assignedMascots": assigned_mascots,
                }
            except Exception:
                cur.execute("ROLLBACK")
                raise
            finally:
                cur.close()

    def get_client_mascot(
        self,
        *,
        device_id: str,
        platform: str,
        app_version: Optional[str],
        current_sha256: Optional[str],
        cached_digests: Optional[Dict[str, str]] = None,
    ) -> Dict[str, Any]:
        now = utc_now_iso()
        digests = cached_digests or {}
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("BEGIN IMMEDIATE")
            try:
                self._ensure_device(cur, device_id, platform, now, app_version=app_version)
                if platform != "windows":
                    cur.execute("COMMIT")
                    return {
                        "assigned": False,
                        "unchanged": False,
                        "pack": None,
                        "assignedPackIds": [],
                        "packs": [],
                    }
                rows = cur.execute(
                    """
                    SELECT p.*, a.assigned_at
                    FROM mascot_assignments a
                    JOIN mascot_packs p ON p.pack_id = a.pack_id
                    WHERE a.device_id = ?
                    ORDER BY a.assigned_at DESC, a.rowid DESC, p.pack_id ASC
                    """,
                    (device_id,),
                ).fetchall()
                cur.execute("COMMIT")
                if not rows:
                    return {
                        "assigned": False,
                        "unchanged": False,
                        "pack": None,
                        "assignedPackIds": [],
                        "packs": [],
                    }
                assigned_pack_ids = [r["pack_id"] for r in rows]
                packs_entries: List[Dict[str, Any]] = []
                for idx, row in enumerate(rows):
                    pid = row["pack_id"]
                    expected_sha = row["sha256"]
                    cached_sha = digests.get(pid)
                    if cached_sha is not None:
                        entry_unchanged = bool(cached_sha) and hmac.compare_digest(cached_sha, expected_sha)
                    elif not digests and idx == 0 and current_sha256:
                        entry_unchanged = hmac.compare_digest(current_sha256, expected_sha)
                    else:
                        entry_unchanged = False
                    packs_entries.append(
                        {
                            "packId": pid,
                            "sha256": expected_sha,
                            "assignedAt": row["assigned_at"],
                            "unchanged": entry_unchanged,
                            "pack": None if entry_unchanged else self._serialize_client_mascot_pack(row),
                        }
                    )

                primary = rows[0]
                if current_sha256:
                    primary_unchanged = hmac.compare_digest(current_sha256, primary["sha256"])
                elif digests:
                    primary_unchanged = packs_entries[0]["unchanged"]
                else:
                    primary_unchanged = False

                if primary_unchanged:
                    primary_pack = None
                else:
                    primary_pack = (
                        packs_entries[0]["pack"]
                        if packs_entries[0]["pack"] is not None
                        else self._serialize_client_mascot_pack(primary)
                    )

                all_unchanged = bool(digests) and all(entry["unchanged"] for entry in packs_entries)
                return {
                    "assigned": True,
                    "unchanged": primary_unchanged,
                    "allUnchanged": all_unchanged,
                    "packId": primary["pack_id"],
                    "latestAssignedPackId": primary["pack_id"],
                    "sha256": primary["sha256"],
                    "pack": primary_pack,
                    "assignedPackIds": assigned_pack_ids,
                    "packs": packs_entries,
                }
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

    def _read_json_body(self, max_bytes: int = MAX_BODY_BYTES) -> Dict[str, Any]:
        length_header = self.headers.get("Content-Length")
        if length_header is None:
            raise DeviceAdminError(HTTPStatus.LENGTH_REQUIRED, "length_required", "Content-Length header is required.")
        try:
            length = int(length_header)
        except ValueError as exc:
            raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_content_length", "Invalid Content-Length.") from exc
        if length < 0 or length > max_bytes:
            limit_desc = "16 KiB" if max_bytes == MAX_BODY_BYTES else f"{max_bytes} bytes"
            raise DeviceAdminError(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "body_too_large", f"Request body exceeds {limit_desc} limit.")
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

            if path == "/v1/admin/mascots":
                self._require_admin()
                result = self.server.store.list_mascots()
                self._send_json(HTTPStatus.OK, {"ok": True, **result})
                return

            if path.startswith("/v1/admin/mascots/"):
                self._require_admin()
                pack_id = urllib.parse.unquote(path[len("/v1/admin/mascots/"):])
                if "/" in pack_id:
                    self._send_error(HTTPStatus.NOT_FOUND, "not_found", "Endpoint not found.")
                    return
                if not MASCOT_PACK_ID_PATTERN.fullmatch(pack_id) or pack_id in MASCOT_RESERVED_PACK_IDS:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_pack_id", "Invalid packId format.")
                pack = self.server.store.get_mascot_pack(pack_id)
                self._send_json(HTTPStatus.OK, {"ok": True, "pack": pack})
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

            if path == "/v1/admin/mascots":
                self._require_admin()
                body = self._read_json_body(max_bytes=MAX_MASCOT_BODY_BYTES)

                raw_pack_id = body.get("packId")
                if (
                    not isinstance(raw_pack_id, str)
                    or not MASCOT_PACK_ID_PATTERN.fullmatch(raw_pack_id.strip())
                    or raw_pack_id.strip() in MASCOT_RESERVED_PACK_IDS
                ):
                    raise DeviceAdminError(
                        HTTPStatus.BAD_REQUEST,
                        "invalid_pack_id",
                        "packId must match ^[a-z0-9][a-z0-9_-]{1,47}$ and cannot be a reserved name.",
                    )
                pack_id = raw_pack_id.strip()

                raw_name = body.get("name")
                if not isinstance(raw_name, str) or not (1 <= len(raw_name.strip()) <= 60):
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_name", "name must be 1-60 characters.")
                name = raw_name.strip()

                raw_desc = body.get("description", "")
                if raw_desc is None:
                    raw_desc = ""
                if not isinstance(raw_desc, str) or len(raw_desc.strip()) > 500:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_description", "description must be a string <= 500 chars.")
                description = raw_desc.strip()

                raw_author = body.get("author", "")
                if raw_author is None:
                    raw_author = ""
                if not isinstance(raw_author, str) or len(raw_author.strip()) > 80:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_author", "author must be a string <= 80 chars.")
                author = raw_author.strip()

                raw_version = body.get("version", "1.0.0")
                if raw_version is None or (isinstance(raw_version, str) and not raw_version.strip()):
                    raw_version = "1.0.0"
                if not isinstance(raw_version, str) or len(raw_version.strip()) > 32:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_version", "version must be a string <= 32 chars.")
                version = raw_version.strip()

                raw_min_ver = body.get("minClientVersion", DEFAULT_MASCOT_MIN_CLIENT_VERSION)
                if raw_min_ver is None or (isinstance(raw_min_ver, str) and not raw_min_ver.strip()):
                    min_client_version = DEFAULT_MASCOT_MIN_CLIENT_VERSION
                elif (
                    not isinstance(raw_min_ver, str)
                    or len(raw_min_ver.strip()) > MAX_APP_VERSION_LENGTH
                    or parse_mascot_version(raw_min_ver.strip(), require_mascot_tag=False) is None
                ):
                    raise DeviceAdminError(
                        HTTPStatus.BAD_REQUEST,
                        "invalid_min_client_version",
                        "minClientVersion must be a valid version string (e.g. 0.31.3-mascot.1).",
                    )
                else:
                    min_client_version = raw_min_ver.strip()

                raw_scale = body.get("defaultScale", 1.0)
                default_scale = validate_mascot_scale(1.0 if raw_scale is None else raw_scale)

                raw_layout = body.get("layout", {})
                layout, layout_json = validate_mascot_layout({} if raw_layout is None else raw_layout)
                assets = validate_mascot_assets(body.get("assets"))
                animations = validate_mascot_animations(body.get("animations"))

                pack, created = self.server.store.upsert_mascot_pack(
                    pack_id=pack_id,
                    name=name,
                    description=description,
                    author=author,
                    version=version,
                    min_client_version=min_client_version,
                    default_scale=default_scale,
                    layout=layout,
                    layout_json=layout_json,
                    assets=assets,
                    animations=animations,
                )
                status = HTTPStatus.CREATED if created else HTTPStatus.OK
                self._send_json(status, {"ok": True, "pack": pack})
                return

            if path == "/v1/admin/mascots/assign":
                self._require_admin()
                body = self._read_json_body()
                validated = normalize_and_validate_device_id(body.get("deviceId"))
                if not validated:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_device_id", "Invalid deviceId format or checksum.")
                device_id, platform = validated

                raw_action = body.get("action")
                action: Optional[str] = None
                if raw_action is not None:
                    if not isinstance(raw_action, str) or raw_action.strip() not in ("", "assign", "revoke"):
                        raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_action", "action must be 'assign' or 'revoke'.")
                    action = raw_action.strip() or None

                raw_pack_id = body.get("packId")
                pack_id_val: Optional[str]
                if raw_pack_id is None or (isinstance(raw_pack_id, str) and not raw_pack_id.strip()):
                    pack_id_val = None
                elif isinstance(raw_pack_id, str) and MASCOT_PACK_ID_PATTERN.fullmatch(raw_pack_id.strip()) and raw_pack_id.strip() not in MASCOT_RESERVED_PACK_IDS:
                    pack_id_val = raw_pack_id.strip()
                else:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_pack_id", "Invalid packId format.")

                raw_revoke_pack_id = body.get("revokePackId")
                revoke_pack_id_val: Optional[str]
                if raw_revoke_pack_id is None or (isinstance(raw_revoke_pack_id, str) and not raw_revoke_pack_id.strip()):
                    revoke_pack_id_val = None
                elif (
                    isinstance(raw_revoke_pack_id, str)
                    and MASCOT_PACK_ID_PATTERN.fullmatch(raw_revoke_pack_id.strip())
                    and raw_revoke_pack_id.strip() not in MASCOT_RESERVED_PACK_IDS
                ):
                    revoke_pack_id_val = raw_revoke_pack_id.strip()
                else:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_pack_id", "Invalid revokePackId format.")

                if action == "revoke":
                    if revoke_pack_id_val is None and pack_id_val is not None:
                        revoke_pack_id_val = pack_id_val
                    pack_id_val = None

                raw_note = body.get("note", "")
                if raw_note is None:
                    raw_note = ""
                if not isinstance(raw_note, str) or len(raw_note) > MAX_REASON_LENGTH:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_note", f"note must be a string <= {MAX_REASON_LENGTH} chars.")
                note = raw_note.strip()

                result = self.server.store.assign_mascot(
                    device_id=device_id,
                    platform=platform,
                    pack_id=pack_id_val,
                    note=note,
                    revoke_pack_id=revoke_pack_id_val,
                )
                self._send_json(HTTPStatus.OK, {"ok": True, **result})
                return

            if path.startswith("/v1/admin/mascots/") and path.endswith("/layout"):
                self._require_admin()
                body = self._read_json_body()
                pack_id = urllib.parse.unquote(path[len("/v1/admin/mascots/"):-len("/layout")])
                if "/" in pack_id or not MASCOT_PACK_ID_PATTERN.fullmatch(pack_id) or pack_id in MASCOT_RESERVED_PACK_IDS:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_pack_id", "Invalid packId format.")
                if "layout" not in body:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_layout", "layout is required.")
                layout, layout_json = validate_mascot_layout(body.get("layout"))
                default_scale_opt: Optional[float] = None
                if "defaultScale" in body and body["defaultScale"] is not None:
                    default_scale_opt = validate_mascot_scale(body["defaultScale"])
                pack = self.server.store.update_mascot_layout(
                    pack_id=pack_id,
                    layout=layout,
                    layout_json=layout_json,
                    default_scale=default_scale_opt,
                )
                self._send_json(HTTPStatus.OK, {"ok": True, "pack": pack})
                return

            if path.startswith("/v1/admin/mascots/") and path.endswith("/delete"):
                self._require_admin()
                if self.headers.get("Content-Length") is not None:
                    self._read_json_body()
                pack_id = urllib.parse.unquote(path[len("/v1/admin/mascots/"):-len("/delete")])
                if "/" in pack_id or not MASCOT_PACK_ID_PATTERN.fullmatch(pack_id) or pack_id in MASCOT_RESERVED_PACK_IDS:
                    raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_pack_id", "Invalid packId format.")
                self.server.store.delete_mascot_pack(pack_id)
                self._send_json(HTTPStatus.OK, {"ok": True, "deleted": True})
                return

            if path == "/v1/client/mascot":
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

                raw_sha = body.get("currentSha256")
                current_sha256: Optional[str] = None
                if raw_sha is not None:
                    if not isinstance(raw_sha, str) or len(raw_sha.strip()) > 128:
                        raise DeviceAdminError(HTTPStatus.BAD_REQUEST, "invalid_sha256", "Invalid currentSha256.")
                    current_sha256 = raw_sha.strip() or None

                raw_cached = body.get("cachedDigests")
                cached_digests: Dict[str, str] = {}
                if raw_cached is not None:
                    if not isinstance(raw_cached, dict) or len(raw_cached) > 100:
                        raise DeviceAdminError(
                            HTTPStatus.BAD_REQUEST,
                            "invalid_cached_digests",
                            "cachedDigests must be an object mapping packId to sha256.",
                        )
                    for k, v in raw_cached.items():
                        if not isinstance(k, str) or not k.strip() or len(k.strip()) > 64:
                            raise DeviceAdminError(
                                HTTPStatus.BAD_REQUEST,
                                "invalid_cached_digests",
                                "Invalid packId key in cachedDigests.",
                            )
                        if not isinstance(v, str) or len(v.strip()) > 128:
                            raise DeviceAdminError(
                                HTTPStatus.BAD_REQUEST,
                                "invalid_cached_digests",
                                "Invalid sha256 value in cachedDigests.",
                            )
                        if v.strip():
                            cached_digests[k.strip()] = v.strip()

                result = self.server.store.get_client_mascot(
                    device_id=device_id,
                    platform=platform,
                    app_version=app_version,
                    current_sha256=current_sha256,
                    cached_digests=cached_digests,
                )
                self._send_json(HTTPStatus.OK, {"ok": True, **result})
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
