#!/usr/bin/env python3
"""Zero-dependency asyncio blind E2EE relay server for T-Cube clipboard sync."""

from __future__ import annotations

import asyncio
import base64
import binascii
from collections import OrderedDict, deque
from dataclasses import dataclass
import hashlib
import hmac
from http import HTTPStatus
import ipaddress
import json
import logging
import math
import os
import re
import secrets
import signal
import sys
import time
from typing import Any, Deque, Dict, List, Optional, Set, Tuple
from urllib.parse import parse_qs, urlsplit


LOGGER = logging.getLogger("tcube-sync")

HEX64_RE = re.compile(r"^[0-9a-f]{64}$")
CONTENT_LENGTH_RE = re.compile(r"^[0-9]+$")
ROOM_OVERHEAD_BYTES = 64
ITEM_OVERHEAD_BYTES = 64
MAX_IP_BUCKETS = 10_000


class RelayError(Exception):
    """Structured HTTP error returned without logging payload details."""

    def __init__(
        self,
        status: int,
        code: str,
        *,
        close_connection: bool = False,
        headers: Optional[Dict[str, str]] = None,
    ) -> None:
        super().__init__(code)
        self.status = status
        self.code = code
        self.close_connection = close_connection
        self.headers = headers or {}


def _env_int(name: str, default: int, minimum: int = 1) -> int:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    value = int(raw.strip())
    if value < minimum:
        raise ValueError(f"{name} must be >= {minimum}")
    return value


def _env_float(name: str, default: float, minimum: float = 0.01) -> float:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    value = float(raw.strip())
    if not math.isfinite(value) or value < minimum:
        raise ValueError(f"{name} must be >= {minimum}")
    return value


def _env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    normalized = raw.strip().lower()
    if normalized in ("1", "true", "yes", "on"):
        return True
    if normalized in ("0", "false", "no", "off"):
        return False
    raise ValueError(f"{name} must be a boolean")


@dataclass(frozen=True)
class RelayConfig:
    """Configuration for the in-memory clipboard sync relay."""

    host: str = "127.0.0.1"
    port: int = 8789
    max_items_per_room: int = 20
    ttl_seconds: float = 1800.0
    max_global_bytes: int = 32 * 1024 * 1024
    max_rooms: int = 4000
    max_body_bytes: int = 128 * 1024
    max_ciphertext_bytes: int = 96 * 1024
    max_header_bytes: int = 16 * 1024
    ip_push_burst: int = 10
    ip_push_rate: float = 2.0
    room_push_per_min: int = 30
    max_polls_per_room: int = 8
    max_polls_per_ip: int = 20
    max_wait_seconds: float = 25.0
    read_timeout_seconds: float = 10.0
    trust_proxy_headers: bool = True

    @classmethod
    def from_env(cls) -> "RelayConfig":
        return cls(
            host=os.environ.get("TCUBE_SYNC_HOST", "127.0.0.1").strip() or "127.0.0.1",
            port=_env_int("TCUBE_SYNC_PORT", 8789, minimum=0),
            max_items_per_room=_env_int("TCUBE_SYNC_MAX_ITEMS_PER_ROOM", 20, minimum=1),
            ttl_seconds=_env_float("TCUBE_SYNC_TTL_SECONDS", 1800.0, minimum=0.05),
            max_global_bytes=_env_int("TCUBE_SYNC_MAX_GLOBAL_BYTES", 32 * 1024 * 1024, minimum=256),
            max_rooms=_env_int("TCUBE_SYNC_MAX_ROOMS", 4000, minimum=1),
            max_body_bytes=_env_int("TCUBE_SYNC_MAX_BODY_BYTES", 128 * 1024, minimum=256),
            max_ciphertext_bytes=_env_int("TCUBE_SYNC_MAX_CIPHERTEXT_BYTES", 96 * 1024, minimum=64),
            max_header_bytes=_env_int("TCUBE_SYNC_MAX_HEADER_BYTES", 16 * 1024, minimum=512),
            ip_push_burst=_env_int("TCUBE_SYNC_IP_PUSH_BURST", 10, minimum=1),
            ip_push_rate=_env_float("TCUBE_SYNC_IP_PUSH_RATE", 2.0, minimum=0.01),
            room_push_per_min=_env_int("TCUBE_SYNC_ROOM_PUSH_PER_MIN", 30, minimum=1),
            max_polls_per_room=_env_int("TCUBE_SYNC_MAX_POLLS_PER_ROOM", 8, minimum=1),
            max_polls_per_ip=_env_int("TCUBE_SYNC_MAX_POLLS_PER_IP", 20, minimum=1),
            max_wait_seconds=_env_float("TCUBE_SYNC_MAX_WAIT_SECONDS", 25.0, minimum=1.0),
            read_timeout_seconds=_env_float("TCUBE_SYNC_READ_TIMEOUT_SECONDS", 10.0, minimum=0.5),
            trust_proxy_headers=_env_bool("TCUBE_SYNC_TRUST_PROXY", True),
        )


@dataclass(frozen=True)
class RelayItem:
    """Single encrypted relay item held only in RAM."""

    __slots__ = ("seq", "message_id", "ciphertext", "created_at_ms", "expires_at", "byte_size")

    seq: int
    message_id: str
    ciphertext: str
    created_at_ms: int
    expires_at: float
    byte_size: int

    def to_wire(self) -> Dict[str, Any]:
        return {
            "seq": self.seq,
            "messageId": self.message_id,
            "ciphertext": self.ciphertext,
            "createdAt": self.created_at_ms,
        }


class _TokenBucket:
    """Per-IP token bucket for push rate limiting."""

    __slots__ = ("tokens", "last_ts")

    def __init__(self, burst: int, now: float) -> None:
        self.tokens: float = float(burst)
        self.last_ts: float = now

    def consume(self, burst: int, rate: float, now: float) -> Tuple[bool, int]:
        elapsed = max(0.0, now - self.last_ts)
        self.tokens = min(float(burst), self.tokens + elapsed * rate)
        self.last_ts = now
        if self.tokens >= 1.0:
            self.tokens -= 1.0
            return True, 0
        retry_after = max(1, math.ceil((1.0 - self.tokens) / rate))
        return False, retry_after


class _RelayRoom:
    """In-memory state for a single sync room."""

    __slots__ = (
        "room_id",
        "auth_digest",
        "epoch",
        "latest_seq",
        "items",
        "seen_messages",
        "push_timestamps",
        "active_polls",
        "wait_event",
        "last_active",
        "expires_at",
        "byte_size",
        "evicted",
    )

    def __init__(self, room_id: str, auth_digest: bytes, now: float, ttl_seconds: float) -> None:
        self.room_id = room_id
        self.auth_digest = auth_digest
        self.epoch = secrets.token_hex(8)
        self.latest_seq = 0
        self.items: Deque[RelayItem] = deque()
        self.seen_messages: OrderedDict[str, Tuple[int, int, float]] = OrderedDict()
        self.push_timestamps: Deque[float] = deque()
        self.active_polls = 0
        self.wait_event = asyncio.Event()
        self.last_active = now
        self.expires_at = now + ttl_seconds
        self.byte_size = ROOM_OVERHEAD_BYTES
        self.evicted = False

    def notify_waiters(self) -> None:
        previous = self.wait_event
        self.wait_event = asyncio.Event()
        previous.set()


class RelayStore:
    """Pure-memory room buffer, TTL pruner, LRU evictor, and rate limiter."""

    def __init__(self, config: RelayConfig) -> None:
        self.config = config
        self._rooms: OrderedDict[str, _RelayRoom] = OrderedDict()
        self._total_bytes = 0
        self._ip_push_buckets: OrderedDict[str, _TokenBucket] = OrderedDict()
        self._ip_poll_counts: Dict[str, int] = {}

    @property
    def total_bytes(self) -> int:
        return self._total_bytes

    @property
    def room_count(self) -> int:
        return len(self._rooms)

    @staticmethod
    def _auth_digest(auth_token: str) -> bytes:
        return hashlib.sha256(auth_token.encode("ascii")).digest()

    def _evict_room(self, room_id: str) -> None:
        room = self._rooms.pop(room_id, None)
        if room is None:
            return
        self._total_bytes = max(0, self._total_bytes - room.byte_size)
        room.byte_size = 0
        room.items.clear()
        room.seen_messages.clear()
        room.evicted = True
        room.notify_waiters()

    def prune_expired(self, now: Optional[float] = None) -> None:
        ts = time.monotonic() if now is None else now
        while self._rooms:
            first_id, first_room = next(iter(self._rooms.items()))
            if first_room.expires_at <= ts:
                self._evict_room(first_id)
            else:
                break

    def _prune_room_items(self, room: _RelayRoom, now: float) -> None:
        while room.items and room.items[0].expires_at <= now:
            expired = room.items.popleft()
            room.byte_size = max(ROOM_OVERHEAD_BYTES, room.byte_size - expired.byte_size)
            self._total_bytes = max(0, self._total_bytes - expired.byte_size)

        while room.seen_messages:
            first_msg_id, (_, _, exp) = next(iter(room.seen_messages.items()))
            if exp <= now:
                room.seen_messages.pop(first_msg_id)
            else:
                break

    def _get_or_create_room(
        self, room_id: str, auth_token: str, now: float
    ) -> _RelayRoom:
        self.prune_expired(now)
        auth_digest = self._auth_digest(auth_token)
        existing = self._rooms.get(room_id)
        if existing is not None:
            if not hmac.compare_digest(existing.auth_digest, auth_digest):
                raise RelayError(HTTPStatus.FORBIDDEN, "forbidden")
            existing.last_active = now
            existing.expires_at = now + self.config.ttl_seconds
            self._rooms.move_to_end(room_id)
            self._prune_room_items(existing, now)
            return existing

        while len(self._rooms) >= self.config.max_rooms:
            oldest_id = next(iter(self._rooms))
            self._evict_room(oldest_id)

        while (
            self._total_bytes + ROOM_OVERHEAD_BYTES > self.config.max_global_bytes
            and self._rooms
        ):
            oldest_id = next(iter(self._rooms))
            self._evict_room(oldest_id)

        room = _RelayRoom(room_id, auth_digest, now, self.config.ttl_seconds)
        self._rooms[room_id] = room
        self._total_bytes += room.byte_size
        return room

    def _allow_ip_push(self, client_ip: str, now: float) -> None:
        bucket = self._ip_push_buckets.get(client_ip)
        if bucket is None:
            while len(self._ip_push_buckets) >= MAX_IP_BUCKETS:
                self._ip_push_buckets.popitem(last=False)
            bucket = _TokenBucket(self.config.ip_push_burst, now)
            self._ip_push_buckets[client_ip] = bucket
        else:
            self._ip_push_buckets.move_to_end(client_ip)

        allowed, retry_after = bucket.consume(
            self.config.ip_push_burst, self.config.ip_push_rate, now
        )
        if not allowed:
            raise RelayError(
                HTTPStatus.TOO_MANY_REQUESTS,
                "ip_rate_limited",
                headers={"Retry-After": str(retry_after)},
            )

    def _allow_room_push(self, room: _RelayRoom, now: float) -> None:
        cutoff = now - 60.0
        while room.push_timestamps and room.push_timestamps[0] <= cutoff:
            room.push_timestamps.popleft()
        if len(room.push_timestamps) >= self.config.room_push_per_min:
            oldest = room.push_timestamps[0]
            retry_after = max(1, math.ceil(60.0 - (now - oldest)))
            raise RelayError(
                HTTPStatus.TOO_MANY_REQUESTS,
                "room_rate_limited",
                headers={"Retry-After": str(retry_after)},
            )
        room.push_timestamps.append(now)

    def push(
        self,
        room_id: str,
        auth_token: str,
        client_ip: str,
        message_id: str,
        ciphertext: str,
    ) -> Dict[str, Any]:
        now = time.monotonic()
        self._allow_ip_push(client_ip, now)
        room = self._get_or_create_room(room_id, auth_token, now)
        self._allow_room_push(room, now)

        seen = room.seen_messages.get(message_id)
        if seen is not None:
            seq, created_at_ms, _ = seen
            room.seen_messages.move_to_end(message_id)
            return {
                "ok": True,
                "seq": seq,
                "epoch": room.epoch,
                "serverTime": created_at_ms,
            }

        item_bytes = len(ciphertext) + len(message_id) + ITEM_OVERHEAD_BYTES
        if ROOM_OVERHEAD_BYTES + item_bytes > self.config.max_global_bytes:
            raise RelayError(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "memory_budget_exceeded")

        while len(room.items) >= self.config.max_items_per_room:
            popped = room.items.popleft()
            room.byte_size = max(ROOM_OVERHEAD_BYTES, room.byte_size - popped.byte_size)
            self._total_bytes = max(0, self._total_bytes - popped.byte_size)

        while (
            self._total_bytes + item_bytes > self.config.max_global_bytes
            and len(self._rooms) > 1
        ):
            oldest_id = next(iter(self._rooms))
            if oldest_id == room_id:
                break
            self._evict_room(oldest_id)

        while self._total_bytes + item_bytes > self.config.max_global_bytes and room.items:
            popped = room.items.popleft()
            room.byte_size = max(ROOM_OVERHEAD_BYTES, room.byte_size - popped.byte_size)
            self._total_bytes = max(0, self._total_bytes - popped.byte_size)

        if self._total_bytes + item_bytes > self.config.max_global_bytes:
            raise RelayError(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "memory_budget_exceeded")

        room.latest_seq += 1
        now_ms = int(time.time() * 1000)
        expires_at = now + self.config.ttl_seconds
        item = RelayItem(
            seq=room.latest_seq,
            message_id=message_id,
            ciphertext=ciphertext,
            created_at_ms=now_ms,
            expires_at=expires_at,
            byte_size=item_bytes,
        )
        room.items.append(item)
        room.byte_size += item.byte_size
        self._total_bytes += item.byte_size

        max_seen = max(self.config.max_items_per_room * 2, 32)
        room.seen_messages[message_id] = (item.seq, item.created_at_ms, expires_at)
        while len(room.seen_messages) > max_seen:
            room.seen_messages.popitem(last=False)

        room.notify_waiters()
        return {
            "ok": True,
            "seq": item.seq,
            "epoch": room.epoch,
            "serverTime": item.created_at_ms,
        }

    @staticmethod
    def _replaced_room_response(
        original_room: _RelayRoom,
        current_room: _RelayRoom,
    ) -> Dict[str, Any]:
        if not hmac.compare_digest(current_room.auth_digest, original_room.auth_digest):
            raise RelayError(HTTPStatus.FORBIDDEN, "forbidden")
        return {
            "ok": True,
            "epoch": current_room.epoch,
            "reset": True,
            "latestSeq": current_room.latest_seq,
            "items": [item.to_wire() for item in current_room.items],
        }

    async def poll(
        self,
        room_id: str,
        auth_token: str,
        client_ip: str,
        since: Optional[int],
        is_latest: bool,
        epoch: str,
        wait_seconds: float,
        disconnect_event: Optional[asyncio.Event] = None,
    ) -> Dict[str, Any]:
        now = time.monotonic()
        current_ip_polls = self._ip_poll_counts.get(client_ip, 0)
        if current_ip_polls >= self.config.max_polls_per_ip:
            raise RelayError(HTTPStatus.TOO_MANY_REQUESTS, "too_many_polls")

        room = self._get_or_create_room(room_id, auth_token, now)
        if room.active_polls >= self.config.max_polls_per_room:
            raise RelayError(HTTPStatus.TOO_MANY_REQUESTS, "too_many_polls")

        self._ip_poll_counts[client_ip] = current_ip_polls + 1
        room.active_polls += 1
        try:
            if is_latest:
                return {
                    "ok": True,
                    "epoch": room.epoch,
                    "reset": False,
                    "latestSeq": room.latest_seq,
                    "items": [],
                }

            since_seq = 0 if since is None else since
            if epoch and epoch != room.epoch:
                return {
                    "ok": True,
                    "epoch": room.epoch,
                    "reset": True,
                    "latestSeq": room.latest_seq,
                    "items": [item.to_wire() for item in room.items],
                }

            matching = [item.to_wire() for item in room.items if item.seq > since_seq]
            if matching or wait_seconds <= 0.0:
                return {
                    "ok": True,
                    "epoch": room.epoch,
                    "reset": False,
                    "latestSeq": room.latest_seq,
                    "items": matching,
                }

            observed_epoch = room.epoch
            observed_latest = room.latest_seq
            deadline = now + wait_seconds

            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0.0:
                    break
                if disconnect_event is not None and disconnect_event.is_set():
                    break

                wait_ev = room.wait_event
                wait_task = asyncio.create_task(wait_ev.wait())
                disc_task = (
                    asyncio.create_task(disconnect_event.wait())
                    if disconnect_event is not None
                    else None
                )
                tasks: Set[asyncio.Task[Any]] = {wait_task}
                if disc_task is not None:
                    tasks.add(disc_task)

                try:
                    done, pending = await asyncio.wait(
                        tasks,
                        timeout=remaining,
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    for pending_task in pending:
                        pending_task.cancel()
                    if pending:
                        await asyncio.gather(*pending, return_exceptions=True)
                except BaseException:
                    for t in tasks:
                        if not t.done():
                            t.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
                    raise

                if disconnect_event is not None and disconnect_event.is_set():
                    break

                cur_now = time.monotonic()
                self.prune_expired(cur_now)
                current_room = self._rooms.get(room_id)
                if current_room is None:
                    return {
                        "ok": True,
                        "epoch": observed_epoch,
                        "reset": False,
                        "latestSeq": observed_latest,
                        "items": [],
                    }
                if current_room is not room or room.evicted:
                    return self._replaced_room_response(room, current_room)

                room.last_active = cur_now
                room.expires_at = cur_now + self.config.ttl_seconds
                self._rooms.move_to_end(room_id)
                self._prune_room_items(room, cur_now)

                matching = [item.to_wire() for item in room.items if item.seq > since_seq]
                if matching:
                    return {
                        "ok": True,
                        "epoch": room.epoch,
                        "reset": False,
                        "latestSeq": room.latest_seq,
                        "items": matching,
                    }
                if not done:
                    break

            cur_now = time.monotonic()
            self.prune_expired(cur_now)
            current_room = self._rooms.get(room_id)
            if current_room is None:
                return {
                    "ok": True,
                    "epoch": observed_epoch,
                    "reset": False,
                    "latestSeq": observed_latest,
                    "items": [],
                }
            if current_room is not room or room.evicted:
                return self._replaced_room_response(room, current_room)
            self._prune_room_items(current_room, cur_now)
            return {
                "ok": True,
                "epoch": current_room.epoch,
                "reset": False,
                "latestSeq": current_room.latest_seq,
                "items": [item.to_wire() for item in current_room.items if item.seq > since_seq],
            }
        finally:
            room.active_polls = max(0, room.active_polls - 1)
            remaining_ip = self._ip_poll_counts.get(client_ip, 1) - 1
            if remaining_ip <= 0:
                self._ip_poll_counts.pop(client_ip, None)
            else:
                self._ip_poll_counts[client_ip] = remaining_ip


class _RelayStreamProtocol(asyncio.StreamReaderProtocol):
    """StreamReaderProtocol tracking client disconnect during long-polling."""

    def __init__(
        self,
        reader: asyncio.StreamReader,
        client_connected_cb: Any,
        loop: asyncio.AbstractEventLoop,
        disconnect_event: asyncio.Event,
    ) -> None:
        super().__init__(reader, client_connected_cb, loop=loop)
        self.disconnect_event = disconnect_event

    def eof_received(self) -> Optional[bool]:
        self.disconnect_event.set()
        return super().eof_received()

    def connection_lost(self, exc: Optional[BaseException]) -> None:
        self.disconnect_event.set()
        super().connection_lost(exc)


class RelayHTTPServer:
    """Pure asyncio HTTP/1.1 server for the clipboard sync blind relay."""

    def __init__(self, config: Optional[RelayConfig] = None) -> None:
        self.config = config or RelayConfig.from_env()
        self.store = RelayStore(self.config)
        self._server: Optional[asyncio.AbstractServer] = None
        self._active_tasks: Set[asyncio.Task[Any]] = set()
        self.bound_host: str = self.config.host
        self.bound_port: int = self.config.port

    async def start(self) -> None:
        loop = asyncio.get_running_loop()

        def protocol_factory() -> _RelayStreamProtocol:
            reader = asyncio.StreamReader(limit=max(self.config.max_header_bytes, 65536))
            disconnect_event = asyncio.Event()
            return _RelayStreamProtocol(
                reader,
                lambda r, w: self._spawn_connection(r, w, disconnect_event),
                loop,
                disconnect_event,
            )

        self._server = await loop.create_server(
            protocol_factory,
            self.config.host,
            self.config.port,
            reuse_address=True,
            backlog=256,
        )
        if self._server.sockets:
            sockname = self._server.sockets[0].getsockname()
            self.bound_host = str(sockname[0])
            self.bound_port = int(sockname[1])
        LOGGER.info(
            "Clipboard sync relay listening on %s:%s",
            self.bound_host,
            self.bound_port,
        )

    def _spawn_connection(
        self,
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
        disconnect_event: asyncio.Event,
    ) -> None:
        task = asyncio.create_task(self._handle_connection(reader, writer, disconnect_event))
        self._active_tasks.add(task)
        task.add_done_callback(self._active_tasks.discard)

    async def stop(self) -> None:
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
            self._server = None
        for task in list(self._active_tasks):
            task.cancel()
        if self._active_tasks:
            await asyncio.gather(*self._active_tasks, return_exceptions=True)
        self._active_tasks.clear()

    async def serve_forever(self) -> None:
        if self._server is None:
            await self.start()
        assert self._server is not None
        async with self._server:
            await self._server.serve_forever()

    async def _handle_connection(
        self,
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
        disconnect_event: asyncio.Event,
    ) -> None:
        peer_info = writer.get_extra_info("peername")
        peer_ip = str(peer_info[0]) if isinstance(peer_info, tuple) and peer_info else "0.0.0.0"

        try:
            while True:
                parsed = await self._read_http_request(reader)
                if parsed is None:
                    break
                method, target, http_version, headers, body, wants_close = parsed
                close_after = wants_close

                try:
                    status, resp_headers, resp_payload = await self._dispatch(
                        method,
                        target,
                        headers,
                        body,
                        peer_ip,
                        disconnect_event,
                    )
                except RelayError as exc:
                    status = int(exc.status)
                    resp_headers = dict(exc.headers)
                    resp_payload = {"ok": False, "error": exc.code}
                    if exc.close_connection:
                        close_after = True

                await self._write_json_response(
                    writer,
                    http_version,
                    status,
                    resp_payload,
                    extra_headers=resp_headers,
                    close_connection=close_after,
                )
                if close_after or disconnect_event.is_set():
                    break
        except RelayError as exc:
            try:
                await self._write_json_response(
                    writer,
                    "HTTP/1.1",
                    int(exc.status),
                    {"ok": False, "error": exc.code},
                    extra_headers=exc.headers,
                    close_connection=True,
                )
            except (ConnectionResetError, BrokenPipeError, OSError):
                pass
        except (asyncio.CancelledError, ConnectionResetError, BrokenPipeError, OSError):
            pass
        except Exception:
            LOGGER.exception("Unexpected error in clipboard sync relay connection handler")
            try:
                await self._write_json_response(
                    writer,
                    "HTTP/1.1",
                    HTTPStatus.INTERNAL_SERVER_ERROR,
                    {"ok": False, "error": "internal_error"},
                    close_connection=True,
                )
            except OSError:
                pass
        finally:
            try:
                writer.close()
                await writer.wait_closed()
            except OSError:
                pass

    async def _read_http_request(
        self, reader: asyncio.StreamReader
    ) -> Optional[Tuple[str, str, str, Dict[str, str], bytes, bool]]:
        # Wait for the first byte first so idle keep-alive timeouts close silently without 408.
        try:
            first_byte = await asyncio.wait_for(
                reader.readexactly(1),
                timeout=self.config.read_timeout_seconds,
            )
        except (asyncio.IncompleteReadError, asyncio.TimeoutError):
            return None

        if first_byte in (b"\r", b"\n"):
            raise RelayError(
                HTTPStatus.BAD_REQUEST, "malformed_http", close_connection=True
            )

        try:
            rest_head = await asyncio.wait_for(
                reader.readuntil(b"\r\n\r\n"),
                timeout=self.config.read_timeout_seconds,
            )
        except asyncio.IncompleteReadError as exc:
            if len(first_byte) + len(exc.partial) > self.config.max_header_bytes:
                raise RelayError(
                    HTTPStatus.BAD_REQUEST, "headers_too_large", close_connection=True
                ) from exc
            raise RelayError(
                HTTPStatus.BAD_REQUEST, "malformed_http", close_connection=True
            ) from exc
        except asyncio.LimitOverrunError as exc:
            raise RelayError(
                HTTPStatus.BAD_REQUEST, "headers_too_large", close_connection=True
            ) from exc
        except asyncio.TimeoutError as exc:
            raise RelayError(
                HTTPStatus.REQUEST_TIMEOUT, "read_timeout", close_connection=True
            ) from exc

        raw_head = first_byte + rest_head

        if len(raw_head) > self.config.max_header_bytes:
            raise RelayError(
                HTTPStatus.BAD_REQUEST, "headers_too_large", close_connection=True
            )

        try:
            head_text = raw_head[:-4].decode("ascii")
        except UnicodeDecodeError as exc:
            raise RelayError(
                HTTPStatus.BAD_REQUEST, "malformed_http", close_connection=True
            ) from exc

        lines = head_text.split("\r\n")
        if not lines or not lines[0]:
            raise RelayError(
                HTTPStatus.BAD_REQUEST, "malformed_http", close_connection=True
            )

        req_parts = lines[0].split(" ")
        if len(req_parts) != 3:
            raise RelayError(
                HTTPStatus.BAD_REQUEST, "malformed_request_line", close_connection=True
            )
        method, target, http_version = req_parts
        if not method or not target or http_version not in ("HTTP/1.1", "HTTP/1.0"):
            raise RelayError(
                HTTPStatus.BAD_REQUEST, "malformed_request_line", close_connection=True
            )
        if any(ord(c) < 33 or ord(c) >= 127 for c in method + target):
            raise RelayError(
                HTTPStatus.BAD_REQUEST, "malformed_request_line", close_connection=True
            )

        headers: Dict[str, str] = {}
        seen_single_headers: Set[str] = set()
        for raw_line in lines[1:]:
            if not raw_line or raw_line[0] in (" ", "\t") or ":" not in raw_line:
                raise RelayError(
                    HTTPStatus.BAD_REQUEST, "malformed_header", close_connection=True
                )
            name, value = raw_line.split(":", 1)
            if not name or any(ord(c) <= 32 or ord(c) >= 127 for c in name):
                raise RelayError(
                    HTTPStatus.BAD_REQUEST, "malformed_header", close_connection=True
                )
            lname = name.lower()
            cleaned_val = value.strip(" \t")
            if any(ord(c) < 32 and c != "\t" or ord(c) == 127 for c in cleaned_val):
                raise RelayError(
                    HTTPStatus.BAD_REQUEST, "malformed_header", close_connection=True
                )
            if lname in (
                "content-length",
                "transfer-encoding",
                "x-tcube-sync-room",
                "x-tcube-sync-auth",
            ):
                if lname in seen_single_headers:
                    raise RelayError(
                        HTTPStatus.BAD_REQUEST, "duplicate_header", close_connection=True
                    )
                seen_single_headers.add(lname)
            if lname in headers:
                headers[lname] = f"{headers[lname]}, {cleaned_val}"
            else:
                headers[lname] = cleaned_val

        conn_hdr = headers.get("connection", "").lower()
        conn_tokens = {tok.strip() for tok in conn_hdr.split(",") if tok.strip()}
        if http_version == "HTTP/1.0":
            wants_close = "keep-alive" not in conn_tokens
        else:
            wants_close = "close" in conn_tokens

        has_cl = "content-length" in headers
        has_te = "transfer-encoding" in headers
        if has_cl and has_te:
            raise RelayError(
                HTTPStatus.BAD_REQUEST, "ambiguous_framing", close_connection=True
            )

        body = b""
        if has_te:
            te_val = headers["transfer-encoding"].lower()
            if te_val != "chunked":
                raise RelayError(
                    HTTPStatus.BAD_REQUEST, "unsupported_transfer_encoding", close_connection=True
                )
            body = await self._read_chunked_body(reader)
        elif has_cl:
            cl_str = headers["content-length"]
            if not CONTENT_LENGTH_RE.fullmatch(cl_str):
                raise RelayError(
                    HTTPStatus.BAD_REQUEST, "invalid_content_length", close_connection=True
                )
            content_length = int(cl_str)
            if content_length > self.config.max_body_bytes:
                raise RelayError(
                    HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                    "body_too_large",
                    close_connection=True,
                )
            if content_length > 0:
                try:
                    body = await asyncio.wait_for(
                        reader.readexactly(content_length),
                        timeout=self.config.read_timeout_seconds,
                    )
                except asyncio.IncompleteReadError as exc:
                    raise RelayError(
                        HTTPStatus.BAD_REQUEST, "incomplete_body", close_connection=True
                    ) from exc
                except asyncio.TimeoutError as exc:
                    raise RelayError(
                        HTTPStatus.REQUEST_TIMEOUT, "read_timeout", close_connection=True
                    ) from exc

        return method, target, http_version, headers, body, wants_close

    async def _read_chunked_body(self, reader: asyncio.StreamReader) -> bytes:
        chunks = bytearray()
        while True:
            try:
                size_line = await asyncio.wait_for(
                    reader.readuntil(b"\r\n"),
                    timeout=self.config.read_timeout_seconds,
                )
            except (asyncio.IncompleteReadError, asyncio.LimitOverrunError, asyncio.TimeoutError) as exc:
                raise RelayError(
                    HTTPStatus.BAD_REQUEST, "malformed_chunked_body", close_connection=True
                ) from exc

            size_token = size_line[:-2].split(b";", 1)[0].strip()
            if not re.fullmatch(rb"[0-9a-fA-F]{1,16}", size_token):
                raise RelayError(
                    HTTPStatus.BAD_REQUEST, "malformed_chunked_body", close_connection=True
                )
            chunk_size = int(size_token, 16)
            if len(chunks) + chunk_size > self.config.max_body_bytes:
                raise RelayError(
                    HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                    "body_too_large",
                    close_connection=True,
                )
            if chunk_size == 0:
                # Consume trailing headers until empty CRLF, bounded by max_header_bytes.
                trailer_bytes = 0
                while True:
                    try:
                        trailer = await asyncio.wait_for(
                            reader.readuntil(b"\r\n"),
                            timeout=self.config.read_timeout_seconds,
                        )
                    except asyncio.LimitOverrunError as exc:
                        raise RelayError(
                            HTTPStatus.BAD_REQUEST, "headers_too_large", close_connection=True
                        ) from exc
                    except (asyncio.IncompleteReadError, asyncio.TimeoutError) as exc:
                        raise RelayError(
                            HTTPStatus.BAD_REQUEST, "malformed_chunked_body", close_connection=True
                        ) from exc
                    trailer_bytes += len(trailer)
                    if trailer_bytes > self.config.max_header_bytes:
                        raise RelayError(
                            HTTPStatus.BAD_REQUEST, "headers_too_large", close_connection=True
                        )
                    if trailer == b"\r\n":
                        break
                return bytes(chunks)

            try:
                chunk_data = await asyncio.wait_for(
                    reader.readexactly(chunk_size),
                    timeout=self.config.read_timeout_seconds,
                )
                crlf = await asyncio.wait_for(
                    reader.readexactly(2),
                    timeout=self.config.read_timeout_seconds,
                )
            except (asyncio.IncompleteReadError, asyncio.TimeoutError) as exc:
                raise RelayError(
                    HTTPStatus.BAD_REQUEST, "malformed_chunked_body", close_connection=True
                ) from exc
            if crlf != b"\r\n":
                raise RelayError(
                    HTTPStatus.BAD_REQUEST, "malformed_chunked_body", close_connection=True
                )
            chunks.extend(chunk_data)

    def _extract_client_ip(self, peer_ip: str, headers: Dict[str, str]) -> str:
        if not self.config.trust_proxy_headers:
            return peer_ip
        try:
            is_loopback = ipaddress.ip_address(peer_ip).is_loopback
        except ValueError:
            is_loopback = False
        if not is_loopback:
            return peer_ip

        real_ip = headers.get("x-real-ip", "").strip()
        if real_ip:
            try:
                return str(ipaddress.ip_address(real_ip))
            except ValueError:
                pass

        forwarded_for = headers.get("x-forwarded-for", "").strip()
        if forwarded_for:
            first = forwarded_for.split(",", 1)[0].strip()
            try:
                return str(ipaddress.ip_address(first))
            except ValueError:
                pass

        return peer_ip

    @staticmethod
    def _extract_auth_headers(headers: Dict[str, str]) -> Tuple[str, str]:
        room_id = headers.get("x-tcube-sync-room", "")
        auth_token = headers.get("x-tcube-sync-auth", "")
        if not HEX64_RE.fullmatch(room_id):
            raise RelayError(HTTPStatus.BAD_REQUEST, "invalid_room_id")
        if not HEX64_RE.fullmatch(auth_token):
            raise RelayError(HTTPStatus.BAD_REQUEST, "invalid_auth_token")
        return room_id, auth_token

    async def _dispatch(
        self,
        method: str,
        target: str,
        headers: Dict[str, str],
        body: bytes,
        peer_ip: str,
        disconnect_event: asyncio.Event,
    ) -> Tuple[int, Dict[str, str], Dict[str, Any]]:
        parsed_url = urlsplit(target)
        path = parsed_url.path

        if path == "/v1/health":
            if method != "GET":
                raise RelayError(
                    HTTPStatus.METHOD_NOT_ALLOWED,
                    "method_not_allowed",
                    headers={"Allow": "GET"},
                )
            return HTTPStatus.OK, {}, {"ok": True, "version": 1}

        if path == "/v1/push":
            if method != "POST":
                raise RelayError(
                    HTTPStatus.METHOD_NOT_ALLOWED,
                    "method_not_allowed",
                    headers={"Allow": "POST"},
                )
            room_id, auth_token = self._extract_auth_headers(headers)
            message_id, ciphertext = self._parse_push_body(body)
            client_ip = self._extract_client_ip(peer_ip, headers)
            payload = self.store.push(room_id, auth_token, client_ip, message_id, ciphertext)
            return HTTPStatus.OK, {}, payload

        if path == "/v1/poll":
            if method != "GET":
                raise RelayError(
                    HTTPStatus.METHOD_NOT_ALLOWED,
                    "method_not_allowed",
                    headers={"Allow": "GET"},
                )
            room_id, auth_token = self._extract_auth_headers(headers)
            since, is_latest, epoch, wait_seconds = self._parse_poll_query(parsed_url.query)
            client_ip = self._extract_client_ip(peer_ip, headers)
            payload = await self.store.poll(
                room_id,
                auth_token,
                client_ip,
                since=since,
                is_latest=is_latest,
                epoch=epoch,
                wait_seconds=wait_seconds,
                disconnect_event=disconnect_event,
            )
            return HTTPStatus.OK, {}, payload

        raise RelayError(HTTPStatus.NOT_FOUND, "not_found")

    def _parse_push_body(self, body: bytes) -> Tuple[str, str]:
        if len(body) > self.config.max_body_bytes:
            raise RelayError(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "body_too_large")
        if not body:
            raise RelayError(HTTPStatus.BAD_REQUEST, "empty_body")

        try:
            decoded_json = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise RelayError(HTTPStatus.BAD_REQUEST, "invalid_json") from exc

        if not isinstance(decoded_json, dict):
            raise RelayError(HTTPStatus.BAD_REQUEST, "invalid_json")

        message_id = decoded_json.get("messageId")
        ciphertext = decoded_json.get("ciphertext")

        if (
            not isinstance(message_id, str)
            or not (1 <= len(message_id) <= 128)
            or message_id.strip() != message_id
            or any(ord(c) < 32 or ord(c) == 127 for c in message_id)
        ):
            raise RelayError(HTTPStatus.BAD_REQUEST, "invalid_message_id")

        if not isinstance(ciphertext, str) or not ciphertext:
            raise RelayError(HTTPStatus.BAD_REQUEST, "invalid_ciphertext")

        try:
            raw_cipher = base64.b64decode(ciphertext.encode("ascii"), validate=True)
        except (UnicodeEncodeError, binascii.Error, ValueError) as exc:
            raise RelayError(HTTPStatus.BAD_REQUEST, "invalid_ciphertext") from exc

        if not raw_cipher:
            raise RelayError(HTTPStatus.BAD_REQUEST, "invalid_ciphertext")
        if len(raw_cipher) > self.config.max_ciphertext_bytes:
            raise RelayError(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "ciphertext_too_large")

        return message_id, ciphertext

    def _parse_poll_query(self, query: str) -> Tuple[Optional[int], bool, str, float]:
        params = parse_qs(query, keep_blank_values=True)
        since_vals = params.get("since")
        is_latest = False
        since_int: Optional[int] = 0

        if since_vals:
            raw_since = since_vals[-1]
            if raw_since == "latest":
                is_latest = True
                since_int = None
            elif CONTENT_LENGTH_RE.fullmatch(raw_since):
                since_int = int(raw_since)
                if since_int < 0 or since_int > (1 << 63) - 1:
                    raise RelayError(HTTPStatus.BAD_REQUEST, "invalid_since")
            else:
                raise RelayError(HTTPStatus.BAD_REQUEST, "invalid_since")

        epoch_vals = params.get("epoch")
        epoch = epoch_vals[-1] if epoch_vals else ""
        if len(epoch) > 64 or any(ord(c) < 33 or ord(c) >= 127 for c in epoch):
            raise RelayError(HTTPStatus.BAD_REQUEST, "invalid_epoch")

        wait_vals = params.get("wait")
        wait_seconds = 0.0
        if wait_vals and wait_vals[-1] != "":
            try:
                parsed_wait = float(wait_vals[-1])
            except ValueError as exc:
                raise RelayError(HTTPStatus.BAD_REQUEST, "invalid_wait") from exc
            if not math.isfinite(parsed_wait):
                raise RelayError(HTTPStatus.BAD_REQUEST, "invalid_wait")
            wait_seconds = max(0.0, min(self.config.max_wait_seconds, parsed_wait))

        return since_int, is_latest, epoch, wait_seconds

    @staticmethod
    async def _write_json_response(
        writer: asyncio.StreamWriter,
        http_version: str,
        status: int,
        payload: Dict[str, Any],
        *,
        extra_headers: Optional[Dict[str, str]] = None,
        close_connection: bool = False,
    ) -> None:
        if writer.is_closing():
            return
        body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        try:
            phrase = HTTPStatus(status).phrase
        except ValueError:
            phrase = "Status"
        resp_version = "HTTP/1.1" if http_version != "HTTP/1.0" else "HTTP/1.0"
        lines = [
            f"{resp_version} {status} {phrase}",
            "Content-Type: application/json; charset=utf-8",
            f"Content-Length: {len(body)}",
            "Cache-Control: no-store",
            f"Connection: {'close' if close_connection else 'keep-alive'}",
        ]
        if extra_headers:
            for k, v in extra_headers.items():
                lines.append(f"{k}: {v}")
        raw = ("\r\n".join(lines) + "\r\n\r\n").encode("ascii") + body
        writer.write(raw)
        await writer.drain()


async def _run_server() -> None:
    config = RelayConfig.from_env()
    server = RelayHTTPServer(config)
    await server.start()

    loop = asyncio.get_running_loop()
    stop_event = asyncio.Event()

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except NotImplementedError:
            pass

    try:
        await stop_event.wait()
    finally:
        LOGGER.info("Shutting down clipboard sync relay")
        await server.stop()


def main() -> int:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(message)s",
    )
    try:
        asyncio.run(_run_server())
    except KeyboardInterrupt:
        pass
    except Exception:
        LOGGER.exception("Clipboard sync relay failed to start")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
