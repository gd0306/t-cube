import asyncio
import base64
import json
import logging
import os
import sys
import time
import unittest
from pathlib import Path
from typing import Dict, Optional, Tuple
from unittest.mock import patch

SERVER_DIR = Path(__file__).resolve().parents[1]
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

from clipboard_sync_server import RelayConfig, RelayError, RelayHTTPServer, RelayStore  # noqa: E402


ROOM_A = "a" * 64
AUTH_A = "1" * 64
AUTH_WRONG = "2" * 64
ROOM_B = "b" * 64
AUTH_B = "3" * 64
ROOM_C = "c" * 64
AUTH_C = "4" * 64


async def raw_http_request(
    host: str,
    port: int,
    method: str,
    target: str,
    headers: Optional[Dict[str, str]] = None,
    body: bytes = b"",
    close_connection: bool = True,
) -> Tuple[int, Dict[str, str], bytes]:
    reader, writer = await asyncio.open_connection(host, port)
    try:
        req_headers = {"Host": f"{host}:{port}"}
        if close_connection:
            req_headers["Connection"] = "close"
        if body or method in ("POST", "PUT"):
            req_headers["Content-Length"] = str(len(body))
        if headers:
            req_headers.update(headers)
        lines = [f"{method} {target} HTTP/1.1"]
        for k, v in req_headers.items():
            lines.append(f"{k}: {v}")
        raw = ("\r\n".join(lines) + "\r\n\r\n").encode("ascii") + body
        writer.write(raw)
        await writer.drain()
        return await _read_http_response(reader)
    finally:
        writer.close()
        try:
            await writer.wait_closed()
        except OSError:
            pass


async def _read_http_response(
    reader: asyncio.StreamReader,
) -> Tuple[int, Dict[str, str], bytes]:
    head = await reader.readuntil(b"\r\n\r\n")
    head_lines = head[:-4].decode("latin1").split("\r\n")
    status_parts = head_lines[0].split(" ", 2)
    status = int(status_parts[1])
    resp_headers: Dict[str, str] = {}
    for line in head_lines[1:]:
        name, value = line.split(":", 1)
        resp_headers[name.strip().lower()] = value.strip()
    content_length = int(resp_headers.get("content-length", "0"))
    resp_body = await reader.readexactly(content_length) if content_length else b""
    return status, resp_headers, resp_body


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def auth_headers(room: str = ROOM_A, auth: str = AUTH_A, ip: Optional[str] = None) -> Dict[str, str]:
    headers = {
        "X-TCube-Sync-Room": room,
        "X-TCube-Sync-Auth": auth,
    }
    if ip is not None:
        headers["X-Real-IP"] = ip
    return headers


class ClipboardSyncServerTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self._servers: list[RelayHTTPServer] = []

    async def asyncTearDown(self) -> None:
        for server in reversed(self._servers):
            await server.stop()

    async def start_server(self, config: Optional[RelayConfig] = None) -> RelayHTTPServer:
        cfg = config or RelayConfig(host="127.0.0.1", port=0)
        server = RelayHTTPServer(cfg)
        await server.start()
        self._servers.append(server)
        return server

    async def json_request(
        self,
        server: RelayHTTPServer,
        method: str,
        target: str,
        headers: Optional[Dict[str, str]] = None,
        payload: Optional[object] = None,
    ) -> Tuple[int, Dict[str, str], dict]:
        req_headers = dict(headers or {})
        body = b""
        if payload is not None:
            req_headers.setdefault("Content-Type", "application/json")
            body = json.dumps(payload).encode("utf-8")
        status, resp_headers, resp_body = await raw_http_request(
            server.bound_host,
            server.bound_port,
            method,
            target,
            headers=req_headers,
            body=body,
        )
        return status, resp_headers, json.loads(resp_body.decode("utf-8"))

    async def test_health_endpoint_returns_ok_version_1(self) -> None:
        defaults = RelayConfig()
        self.assertEqual(defaults.host, "127.0.0.1")
        self.assertEqual(defaults.port, 8789)
        self.assertEqual(defaults.max_items_per_room, 20)
        self.assertEqual(defaults.ttl_seconds, 1800)
        self.assertEqual(defaults.max_global_bytes, 32 * 1024 * 1024)
        self.assertEqual(defaults.max_rooms, 4000)
        self.assertEqual(defaults.max_body_bytes, 128 * 1024)
        self.assertEqual(defaults.max_ciphertext_bytes, 96 * 1024)
        self.assertEqual(defaults.ip_push_burst, 10)
        self.assertEqual(defaults.ip_push_rate, 2.0)
        self.assertEqual(defaults.room_push_per_min, 30)
        self.assertEqual(defaults.max_polls_per_room, 8)
        self.assertEqual(defaults.max_polls_per_ip, 20)

        server = await self.start_server()
        status, _, data = await self.json_request(server, "GET", "/v1/health")
        self.assertEqual(status, 200)
        self.assertEqual(data, {"ok": True, "version": 1})

        status_404, _, _ = await self.json_request(server, "GET", "/v1/nonexistent")
        self.assertEqual(status_404, 404)

        status_405, _, _ = await self.json_request(server, "POST", "/v1/health")
        self.assertEqual(status_405, 405)

    async def test_push_and_poll_wakes_waiting_client_immediately(self) -> None:
        server = await self.start_server()
        poll_task = asyncio.create_task(
            self.json_request(
                server,
                "GET",
                "/v1/poll?since=0&wait=5",
                headers=auth_headers(),
            )
        )
        await asyncio.sleep(0.05)

        t0 = time.monotonic()
        cipher = b64(b"sealed-clipboard-payload-1")
        push_status, _, push_data = await self.json_request(
            server,
            "POST",
            "/v1/push",
            headers=auth_headers(),
            payload={"messageId": "msg-1", "ciphertext": cipher},
        )
        self.assertEqual(push_status, 200)
        self.assertTrue(push_data["ok"])
        self.assertEqual(push_data["seq"], 1)
        self.assertEqual(len(push_data["epoch"]), 16)
        self.assertIsInstance(push_data["serverTime"], int)

        poll_status, _, poll_data = await poll_task
        elapsed = time.monotonic() - t0
        self.assertLess(elapsed, 0.5)
        self.assertEqual(poll_status, 200)
        self.assertTrue(poll_data["ok"])
        self.assertFalse(poll_data["reset"])
        self.assertEqual(poll_data["epoch"], push_data["epoch"])
        self.assertEqual(poll_data["latestSeq"], 1)
        self.assertEqual(len(poll_data["items"]), 1)
        item = poll_data["items"][0]
        self.assertEqual(item["seq"], 1)
        self.assertEqual(item["messageId"], "msg-1")
        self.assertEqual(item["ciphertext"], cipher)
        self.assertIsInstance(item["createdAt"], int)

    async def test_first_poll_since_latest_returns_cursor_with_empty_items(self) -> None:
        server = await self.start_server()
        for idx in (1, 2):
            status, _, _ = await self.json_request(
                server,
                "POST",
                "/v1/push",
                headers=auth_headers(),
                payload={"messageId": f"msg-{idx}", "ciphertext": b64(f"cipher-{idx}".encode())},
            )
            self.assertEqual(status, 200)

        t0 = time.monotonic()
        status, _, data = await self.json_request(
            server,
            "GET",
            "/v1/poll?since=latest&wait=5",
            headers=auth_headers(),
        )
        self.assertLess(time.monotonic() - t0, 0.5)
        self.assertEqual(status, 200)
        self.assertTrue(data["ok"])
        self.assertFalse(data["reset"])
        self.assertEqual(data["latestSeq"], 2)
        self.assertEqual(data["items"], [])
        self.assertRegex(data["epoch"], r"^[0-9a-f]{16}$")

        epoch = data["epoch"]
        status_after, _, data_after = await self.json_request(
            server,
            "GET",
            f"/v1/poll?since=2&epoch={epoch}&wait=0",
            headers=auth_headers(),
        )
        self.assertEqual(status_after, 200)
        self.assertEqual(data_after["items"], [])

        await self.json_request(
            server,
            "POST",
            "/v1/push",
            headers=auth_headers(),
            payload={"messageId": "msg-3", "ciphertext": b64(b"cipher-3")},
        )
        status_new, _, data_new = await self.json_request(
            server,
            "GET",
            f"/v1/poll?since=2&epoch={epoch}&wait=0",
            headers=auth_headers(),
        )
        self.assertEqual(status_new, 200)
        self.assertEqual([i["seq"] for i in data_new["items"]], [3])

    async def test_duplicate_message_id_is_idempotent(self) -> None:
        server = await self.start_server()
        cipher = b64(b"idempotent-payload")
        st1, _, d1 = await self.json_request(
            server,
            "POST",
            "/v1/push",
            headers=auth_headers(),
            payload={"messageId": "dup-1", "ciphertext": cipher},
        )
        st2, _, d2 = await self.json_request(
            server,
            "POST",
            "/v1/push",
            headers=auth_headers(),
            payload={"messageId": "dup-1", "ciphertext": cipher},
        )
        st3, _, d3 = await self.json_request(
            server,
            "POST",
            "/v1/push",
            headers=auth_headers(),
            payload={"messageId": "msg-2", "ciphertext": b64(b"second-payload")},
        )
        self.assertEqual((st1, st2, st3), (200, 200, 200))
        self.assertEqual(d1["seq"], 1)
        self.assertEqual(d2["seq"], 1)
        self.assertEqual(d2["epoch"], d1["epoch"])
        self.assertEqual(d3["seq"], 2)

        _, _, poll_data = await self.json_request(
            server,
            "GET",
            "/v1/poll?since=0&wait=0",
            headers=auth_headers(),
        )
        self.assertEqual([item["messageId"] for item in poll_data["items"]], ["dup-1", "msg-2"])

    async def test_wrong_auth_token_for_existing_room_returns_403(self) -> None:
        server = await self.start_server()
        st1, _, _ = await self.json_request(
            server,
            "POST",
            "/v1/push",
            headers=auth_headers(ROOM_A, AUTH_A),
            payload={"messageId": "m1", "ciphertext": b64(b"secret")},
        )
        self.assertEqual(st1, 200)

        st_wrong_push, _, err_push = await self.json_request(
            server,
            "POST",
            "/v1/push",
            headers=auth_headers(ROOM_A, AUTH_WRONG),
            payload={"messageId": "m2", "ciphertext": b64(b"evil")},
        )
        self.assertEqual(st_wrong_push, 403)
        self.assertFalse(err_push["ok"])

        st_wrong_poll, _, err_poll = await self.json_request(
            server,
            "GET",
            "/v1/poll?since=0&wait=0",
            headers=auth_headers(ROOM_A, AUTH_WRONG),
        )
        self.assertEqual(st_wrong_poll, 403)
        self.assertFalse(err_poll["ok"])

        # Poll-created room also binds auth token
        st_poll_create, _, _ = await self.json_request(
            server,
            "GET",
            "/v1/poll?since=latest&wait=0",
            headers=auth_headers(ROOM_B, AUTH_B),
        )
        self.assertEqual(st_poll_create, 200)

        st_wrong_b, _, _ = await self.json_request(
            server,
            "POST",
            "/v1/push",
            headers=auth_headers(ROOM_B, AUTH_WRONG),
            payload={"messageId": "m3", "ciphertext": b64(b"evil")},
        )
        self.assertEqual(st_wrong_b, 403)

    async def test_epoch_mismatch_after_room_reset_returns_reset_true_and_all_new_items(self) -> None:
        server = await self.start_server(
            RelayConfig(host="127.0.0.1", port=0, ttl_seconds=0.1)
        )
        _, _, p1 = await self.json_request(
            server,
            "POST",
            "/v1/push",
            headers=auth_headers(),
            payload={"messageId": "old-1", "ciphertext": b64(b"old-1")},
        )
        _, _, p2 = await self.json_request(
            server,
            "POST",
            "/v1/push",
            headers=auth_headers(),
            payload={"messageId": "old-2", "ciphertext": b64(b"old-2")},
        )
        old_epoch = p1["epoch"]
        self.assertEqual(p2["seq"], 2)

        # Let room expire, then recreate it with 3 new items so new latestSeq (3) > old since (2).
        await asyncio.sleep(0.15)
        for idx in (1, 2, 3):
            st, _, push_res = await self.json_request(
                server,
                "POST",
                "/v1/push",
                headers=auth_headers(),
                payload={"messageId": f"new-{idx}", "ciphertext": b64(f"new-{idx}".encode())},
            )
            self.assertEqual(st, 200)
            new_epoch = push_res["epoch"]

        self.assertNotEqual(new_epoch, old_epoch)

        t0 = time.monotonic()
        st_poll, _, poll_res = await self.json_request(
            server,
            "GET",
            f"/v1/poll?since=2&epoch={old_epoch}&wait=5",
            headers=auth_headers(),
        )
        self.assertLess(time.monotonic() - t0, 0.5)
        self.assertEqual(st_poll, 200)
        self.assertTrue(poll_res["ok"])
        self.assertTrue(poll_res["reset"])
        self.assertEqual(poll_res["epoch"], new_epoch)
        self.assertEqual(poll_res["latestSeq"], 3)
        self.assertEqual(
            [item["messageId"] for item in poll_res["items"]],
            ["new-1", "new-2", "new-3"],
        )

    async def test_ttl_expiry_and_global_memory_lru_eviction(self) -> None:
        server = await self.start_server(
            RelayConfig(
                host="127.0.0.1",
                port=0,
                max_global_bytes=2048,
                ttl_seconds=0.1,
                max_rooms=10,
            )
        )
        payload_chunk = b64(b"x" * 600)  # ~800 bytes base64 per item

        _, _, r1 = await self.json_request(
            server,
            "POST",
            "/v1/push",
            headers=auth_headers(ROOM_A, AUTH_A, ip="10.0.0.1"),
            payload={"messageId": "a1", "ciphertext": payload_chunk},
        )
        _, _, r2 = await self.json_request(
            server,
            "POST",
            "/v1/push",
            headers=auth_headers(ROOM_B, AUTH_B, ip="10.0.0.2"),
            payload={"messageId": "b1", "ciphertext": payload_chunk},
        )
        epoch_a = r1["epoch"]
        epoch_b = r2["epoch"]

        # Touch Room A so Room B becomes the LRU room.
        st_touch, _, touch_res = await self.json_request(
            server,
            "GET",
            f"/v1/poll?since=latest&epoch={epoch_a}&wait=0",
            headers=auth_headers(ROOM_A, AUTH_A, ip="10.0.0.1"),
        )
        self.assertEqual(st_touch, 200)
        self.assertFalse(touch_res["reset"])

        # Push Room C (~800 bytes), exceeding 2048 bytes -> Room B must be evicted, Room A retained.
        st_c, _, _ = await self.json_request(
            server,
            "POST",
            "/v1/push",
            headers=auth_headers(ROOM_C, AUTH_C, ip="10.0.0.3"),
            payload={"messageId": "c1", "ciphertext": payload_chunk},
        )
        self.assertEqual(st_c, 200)
        self.assertLessEqual(server.store.total_bytes, 2048)

        st_a, _, data_a = await self.json_request(
            server,
            "GET",
            f"/v1/poll?since=0&epoch={epoch_a}&wait=0",
            headers=auth_headers(ROOM_A, AUTH_A, ip="10.0.0.1"),
        )
        self.assertEqual(st_a, 200)
        self.assertFalse(data_a["reset"])
        self.assertEqual([i["messageId"] for i in data_a["items"]], ["a1"])

        st_b, _, data_b = await self.json_request(
            server,
            "GET",
            f"/v1/poll?since=0&epoch={epoch_b}&wait=0",
            headers=auth_headers(ROOM_B, AUTH_B, ip="10.0.0.2"),
        )
        self.assertEqual(st_b, 200)
        self.assertTrue(data_b["reset"])
        self.assertEqual(data_b["items"], [])

        # Wait past TTL (0.1s) -> remaining items and idle rooms expire.
        await asyncio.sleep(0.15)
        st_a_exp, _, data_a_exp = await self.json_request(
            server,
            "GET",
            f"/v1/poll?since=0&epoch={epoch_a}&wait=0",
            headers=auth_headers(ROOM_A, AUTH_A, ip="10.0.0.1"),
        )
        self.assertEqual(st_a_exp, 200)
        self.assertTrue(data_a_exp["reset"])
        self.assertEqual(data_a_exp["items"], [])
        self.assertEqual(data_a_exp["latestSeq"], 0)

    async def test_oversized_body_returns_413_and_invalid_headers_return_400(self) -> None:
        server = await self.start_server(
            RelayConfig(
                host="127.0.0.1",
                port=0,
                max_body_bytes=2048,
                max_ciphertext_bytes=1024,
                max_header_bytes=1024,
            )
        )

        # Oversized HTTP body (> max_body_bytes) -> 413
        big_body = json.dumps({"messageId": "m1", "ciphertext": b64(b"a" * 2000)}).encode("utf-8")
        st_413, _, err_413 = await raw_http_request(
            server.bound_host,
            server.bound_port,
            "POST",
            "/v1/push",
            headers={**auth_headers(), "Content-Type": "application/json"},
            body=big_body,
        )
        self.assertEqual(st_413, 413)
        self.assertFalse(json.loads(err_413.decode())["ok"])

        # Body <= max_body_bytes (2048), but decoded ciphertext > max_ciphertext_bytes (1024) -> 413
        over_cipher_body = json.dumps(
            {"messageId": "m2", "ciphertext": b64(b"b" * 1200)}
        ).encode("utf-8")
        self.assertLessEqual(len(over_cipher_body), 2048)
        st_cipher_413, _, _ = await raw_http_request(
            server.bound_host,
            server.bound_port,
            "POST",
            "/v1/push",
            headers={**auth_headers(), "Content-Type": "application/json"},
            body=over_cipher_body,
        )
        self.assertEqual(st_cipher_413, 413)

        # Invalid/missing room & auth headers -> 400
        bad_header_cases = [
            {},
            {"X-TCube-Sync-Room": ROOM_A},
            {"X-TCube-Sync-Room": "short", "X-TCube-Sync-Auth": AUTH_A},
            {"X-TCube-Sync-Room": "A" * 64, "X-TCube-Sync-Auth": AUTH_A},
            {"X-TCube-Sync-Room": ROOM_A, "X-TCube-Sync-Auth": "z" * 64},
        ]
        for bad_hdrs in bad_header_cases:
            st, _, data = await self.json_request(
                server,
                "GET",
                "/v1/poll?since=0&wait=0",
                headers=bad_hdrs,
            )
            self.assertEqual(st, 400, f"Expected 400 for headers {bad_hdrs}")
            self.assertFalse(data["ok"])

        # Malformed JSON and truncated/invalid Base64 -> 400
        for bad_raw in (b"{not json", b"[]", b'{"messageId":"","ciphertext":"AAAA"}', b'{"messageId":"m1","ciphertext":"not-valid-b64!"}', b'{"messageId":"m1","ciphertext":"YQ="}', b'{"messageId":"m1","ciphertext":""}'):
            st, _, _ = await raw_http_request(
                server.bound_host,
                server.bound_port,
                "POST",
                "/v1/push",
                headers={**auth_headers(), "Content-Type": "application/json"},
                body=bad_raw,
            )
            self.assertEqual(st, 400, f"Expected 400 for body {bad_raw!r}")

        # Invalid query parameters -> 400
        for bad_query in ("/v1/poll?since=-1&wait=0", "/v1/poll?since=abc&wait=0", "/v1/poll?since=0&wait=nan"):
            st, _, _ = await self.json_request(server, "GET", bad_query, headers=auth_headers())
            self.assertEqual(st, 400, f"Expected 400 for query {bad_query}")

        # Oversized HTTP header section -> 400
        st_hdr_big, _, _ = await raw_http_request(
            server.bound_host,
            server.bound_port,
            "GET",
            "/v1/health",
            headers={"X-Padding": "x" * 1500},
        )
        self.assertEqual(st_hdr_big, 400)

    async def test_rate_limits_and_concurrent_poll_caps_return_429(self) -> None:
        server = await self.start_server(
            RelayConfig(
                host="127.0.0.1",
                port=0,
                ip_push_burst=3,
                ip_push_rate=0.05,
                room_push_per_min=5,
                max_polls_per_room=3,
                max_polls_per_ip=4,
            )
        )

        # 1) IP push burst cap (3 allowed, 4th -> 429)
        for idx in range(3):
            st, _, _ = await self.json_request(
                server,
                "POST",
                "/v1/push",
                headers=auth_headers(ROOM_A, AUTH_A, ip="203.0.113.10"),
                payload={"messageId": f"ip-{idx}", "ciphertext": b64(b"ok")},
            )
            self.assertEqual(st, 200)
        st_ip_429, hdrs_ip, err_ip = await self.json_request(
            server,
            "POST",
            "/v1/push",
            headers=auth_headers(ROOM_A, AUTH_A, ip="203.0.113.10"),
            payload={"messageId": "ip-over", "ciphertext": b64(b"limited")},
        )
        self.assertEqual(st_ip_429, 429)
        self.assertFalse(err_ip["ok"])
        self.assertIn("retry-after", hdrs_ip)
        self.assertGreaterEqual(int(hdrs_ip["retry-after"]), 1)

        # 2) Room push per-minute cap (5 total allowed in ROOM_A across distinct IPs, 6th -> 429)
        # ROOM_A already has 3 pushes above; 2 more from different IPs succeed, 3rd (6th total) -> 429
        for idx in range(2):
            st, _, _ = await self.json_request(
                server,
                "POST",
                "/v1/push",
                headers=auth_headers(ROOM_A, AUTH_A, ip=f"203.0.113.{20 + idx}"),
                payload={"messageId": f"rm-{idx}", "ciphertext": b64(b"ok")},
            )
            self.assertEqual(st, 200)
        st_room_429, hdrs_room, _ = await self.json_request(
            server,
            "POST",
            "/v1/push",
            headers=auth_headers(ROOM_A, AUTH_A, ip="203.0.113.29"),
            payload={"messageId": "rm-over", "ciphertext": b64(b"limited")},
        )
        self.assertEqual(st_room_429, 429)
        self.assertIn("retry-after", hdrs_room)
        self.assertGreaterEqual(int(hdrs_room["retry-after"]), 1)

        # 3) Concurrent polls per room cap (max_polls_per_room=3)
        room_poll_tasks = [
            asyncio.create_task(
                self.json_request(
                    server,
                    "GET",
                    "/v1/poll?since=0&wait=5",
                    headers=auth_headers(ROOM_B, AUTH_B, ip=f"198.51.100.{idx + 1}"),
                )
            )
            for idx in range(3)
        ]
        await asyncio.sleep(0.05)

        st_room_poll_429, _, _ = await self.json_request(
            server,
            "GET",
            "/v1/poll?since=0&wait=0",
            headers=auth_headers(ROOM_B, AUTH_B, ip="198.51.100.99"),
        )
        self.assertEqual(st_room_poll_429, 429)

        # Wake the 3 room pollers cleanly via push
        await self.json_request(
            server,
            "POST",
            "/v1/push",
            headers=auth_headers(ROOM_B, AUTH_B, ip="198.51.100.50"),
            payload={"messageId": "wake-b", "ciphertext": b64(b"wake")},
        )
        for t in room_poll_tasks:
            st, _, _ = await t
            self.assertEqual(st, 200)

        # 4) Concurrent polls per IP cap (max_polls_per_ip=4 across different rooms)
        ip_poll_tasks = [
            asyncio.create_task(
                self.json_request(
                    server,
                    "GET",
                    "/v1/poll?since=0&wait=5",
                    headers=auth_headers(f"{idx:064x}", AUTH_C, ip="192.0.2.77"),
                )
            )
            for idx in range(1, 5)
        ]
        await asyncio.sleep(0.05)

        st_ip_poll_429, _, _ = await self.json_request(
            server,
            "GET",
            "/v1/poll?since=0&wait=0",
            headers=auth_headers(f"{99:064x}", AUTH_C, ip="192.0.2.77"),
        )
        self.assertEqual(st_ip_poll_429, 429)

        for t in ip_poll_tasks:
            t.cancel()
        await asyncio.gather(*ip_poll_tasks, return_exceptions=True)

        # Client disconnects should release poll slots immediately
        await asyncio.sleep(0.05)
        st_ip_after_cancel, _, _ = await self.json_request(
            server,
            "GET",
            "/v1/poll?since=0&wait=0",
            headers=auth_headers(f"{99:064x}", AUTH_C, ip="192.0.2.77"),
        )
        self.assertEqual(st_ip_after_cancel, 200)

    async def test_keep_alive_room_ring_cap_and_no_secret_logging(self) -> None:
        server = await self.start_server(
            RelayConfig(host="127.0.0.1", port=0, max_items_per_room=3, room_push_per_min=30)
        )
        secret_cipher = b64(b"TOP-SECRET-PLAINTEXT-NOT-IN-LOGS")
        secret_msg_id = "msg-never-logged-123"
        records: list[str] = []

        class ListHandler(logging.Handler):
            def emit(self, record: logging.LogRecord) -> None:
                records.append(self.format(record))

        logger = logging.getLogger("tcube-sync")
        prev_level = logger.level
        logger.setLevel(logging.INFO)
        handler = ListHandler()
        logger.addHandler(handler)
        try:
            # Reuse one keep-alive socket for multiple pushes + polls
            reader, writer = await asyncio.open_connection(server.bound_host, server.bound_port)
            try:
                for idx in range(5):
                    body = json.dumps(
                        {
                            "messageId": secret_msg_id if idx == 4 else f"m-{idx}",
                            "ciphertext": secret_cipher if idx == 4 else b64(f"item-{idx}".encode()),
                        }
                    ).encode("utf-8")
                    req = (
                        f"POST /v1/push HTTP/1.1\r\n"
                        f"Host: {server.bound_host}:{server.bound_port}\r\n"
                        f"X-TCube-Sync-Room: {ROOM_A}\r\n"
                        f"X-TCube-Sync-Auth: {AUTH_A}\r\n"
                        f"Content-Type: application/json\r\n"
                        f"Content-Length: {len(body)}\r\n"
                        f"\r\n"
                    ).encode("ascii") + body
                    writer.write(req)
                    await writer.drain()
                    st, _, _ = await _read_http_response(reader)
                    self.assertEqual(st, 200)

                poll_req = (
                    f"GET /v1/poll?since=0&wait=0 HTTP/1.1\r\n"
                    f"Host: {server.bound_host}:{server.bound_port}\r\n"
                    f"X-TCube-Sync-Room: {ROOM_A}\r\n"
                    f"X-TCube-Sync-Auth: {AUTH_A}\r\n"
                    f"Connection: close\r\n"
                    f"\r\n"
                ).encode("ascii")
                writer.write(poll_req)
                await writer.drain()
                st_poll, _, poll_bytes = await _read_http_response(reader)
                self.assertEqual(st_poll, 200)
                poll_data = json.loads(poll_bytes.decode("utf-8"))
                self.assertEqual([i["seq"] for i in poll_data["items"]], [3, 4, 5])
            finally:
                writer.close()
                await writer.wait_closed()
        finally:
            logger.removeHandler(handler)
            logger.setLevel(prev_level)

        joined_logs = "\n".join(records)
        self.assertNotIn(secret_cipher, joined_logs)
        self.assertNotIn(secret_msg_id, joined_logs)
        self.assertNotIn(AUTH_A, joined_logs)

    async def test_max_rooms_lru_eviction_and_http_smuggling_and_env_config(self) -> None:
        with patch.dict(
            os.environ,
            {
                "TCUBE_SYNC_HOST": "0.0.0.0",
                "TCUBE_SYNC_PORT": "9999",
                "TCUBE_SYNC_MAX_ITEMS_PER_ROOM": "5",
                "TCUBE_SYNC_TTL_SECONDS": "60",
                "TCUBE_SYNC_MAX_ROOMS": "2",
                "TCUBE_SYNC_TRUST_PROXY": "false",
            },
            clear=False,
        ):
            env_cfg = RelayConfig.from_env()
            self.assertEqual(env_cfg.host, "0.0.0.0")
            self.assertEqual(env_cfg.port, 9999)
            self.assertEqual(env_cfg.max_items_per_room, 5)
            self.assertEqual(env_cfg.ttl_seconds, 60.0)
            self.assertEqual(env_cfg.max_rooms, 2)
            self.assertFalse(env_cfg.trust_proxy_headers)

        server = await self.start_server(RelayConfig(host="127.0.0.1", port=0, max_rooms=2))
        _, _, r1 = await self.json_request(
            server,
            "POST",
            "/v1/push",
            headers=auth_headers(ROOM_A, AUTH_A, ip="10.1.0.1"),
            payload={"messageId": "r1", "ciphertext": b64(b"a")},
        )
        _, _, _ = await self.json_request(
            server,
            "POST",
            "/v1/push",
            headers=auth_headers(ROOM_B, AUTH_B, ip="10.1.0.2"),
            payload={"messageId": "r2", "ciphertext": b64(b"b")},
        )
        # Touch Room A so Room B is evicted when Room C is created.
        await self.json_request(
            server,
            "GET",
            f"/v1/poll?since=latest&epoch={r1['epoch']}&wait=0",
            headers=auth_headers(ROOM_A, AUTH_A, ip="10.1.0.1"),
        )
        await self.json_request(
            server,
            "POST",
            "/v1/push",
            headers=auth_headers(ROOM_C, AUTH_C, ip="10.1.0.3"),
            payload={"messageId": "r3", "ciphertext": b64(b"c")},
        )
        self.assertEqual(server.store.room_count, 2)
        _, _, check_a = await self.json_request(
            server,
            "GET",
            f"/v1/poll?since=0&epoch={r1['epoch']}&wait=0",
            headers=auth_headers(ROOM_A, AUTH_A, ip="10.1.0.1"),
        )
        self.assertFalse(check_a["reset"])

        # Reject ambiguous Content-Length + Transfer-Encoding smuggling attempt
        reader, writer = await asyncio.open_connection(server.bound_host, server.bound_port)
        try:
            smuggle = (
                f"POST /v1/push HTTP/1.1\r\n"
                f"Host: {server.bound_host}:{server.bound_port}\r\n"
                f"X-TCube-Sync-Room: {ROOM_A}\r\n"
                f"X-TCube-Sync-Auth: {AUTH_A}\r\n"
                f"Content-Length: 5\r\n"
                f"Transfer-Encoding: chunked\r\n"
                f"\r\n"
                f"0\r\n\r\n"
            ).encode("ascii")
            writer.write(smuggle)
            await writer.drain()
            st_smuggle, _, _ = await _read_http_response(reader)
            self.assertEqual(st_smuggle, 400)
        finally:
            writer.close()
            await writer.wait_closed()

    async def test_long_poll_room_replaced_with_different_auth_returns_403(self) -> None:
        server = await self.start_server(
            RelayConfig(host="127.0.0.1", port=0, ttl_seconds=0.08)
        )
        poll_task = asyncio.create_task(
            self.json_request(
                server,
                "GET",
                "/v1/poll?since=0&wait=1.0",
                headers=auth_headers(ROOM_A, AUTH_A, ip="198.51.100.10"),
            )
        )
        # Wait past TTL so the original ROOM_A expires while poll_task is suspended.
        await asyncio.sleep(0.12)

        secret_cipher = b64(b"other-user-secret-payload")
        st_push, _, _ = await self.json_request(
            server,
            "POST",
            "/v1/push",
            headers=auth_headers(ROOM_A, AUTH_WRONG, ip="198.51.100.11"),
            payload={"messageId": "new-owner-msg", "ciphertext": secret_cipher},
        )
        self.assertEqual(st_push, 200)

        st_poll, _, poll_data = await poll_task
        self.assertEqual(st_poll, 403)
        self.assertFalse(poll_data["ok"])
        self.assertEqual(poll_data["error"], "forbidden")
        self.assertNotIn("items", poll_data)

        # Also verify post-loop exit path when room is replaced with different auth
        store = RelayStore(RelayConfig(ttl_seconds=0.05))
        disconnect_ev = asyncio.Event()
        post_loop_poll = asyncio.create_task(
            store.poll(
                ROOM_A,
                AUTH_A,
                "127.0.0.1",
                since=0,
                is_latest=False,
                epoch="",
                wait_seconds=1.0,
                disconnect_event=disconnect_ev,
            )
        )
        await asyncio.sleep(0.08)
        disconnect_ev.set()
        store.push(ROOM_A, AUTH_WRONG, "127.0.0.2", "m2", secret_cipher)
        with self.assertRaises(RelayError) as ctx:
            await post_loop_poll
        self.assertEqual(int(ctx.exception.status), 403)

    async def test_disconnected_client_during_malformed_request_does_not_crash_loop(self) -> None:
        server = await self.start_server()
        loop = asyncio.get_running_loop()
        loop_exceptions: list[dict] = []
        prev_handler = loop.get_exception_handler()
        loop.set_exception_handler(lambda _loop, ctx: loop_exceptions.append(ctx))
        try:
            with patch.object(
                server,
                "_write_json_response",
                side_effect=BrokenPipeError("client disconnected before error write"),
            ):
                _, writer = await asyncio.open_connection(server.bound_host, server.bound_port)
                writer.write(b"GET /v1/health")  # incomplete request triggers RelayError
                await writer.drain()
                writer.close()
                await writer.wait_closed()
                await asyncio.sleep(0.05)

            st, _, data = await self.json_request(server, "GET", "/v1/health")
            self.assertEqual(st, 200)
            self.assertEqual(data, {"ok": True, "version": 1})
        finally:
            loop.set_exception_handler(prev_handler)

        self.assertEqual(loop_exceptions, [])

    async def test_idle_keep_alive_closes_silently_without_408_while_partial_stalled_returns_408(self) -> None:
        server = await self.start_server(
            RelayConfig(host="127.0.0.1", port=0, read_timeout_seconds=0.15)
        )

        # 1) Idle keep-alive socket after a completed request closes silently with EOF (no unsolicited 408)
        reader, writer = await asyncio.open_connection(server.bound_host, server.bound_port)
        try:
            req = (
                f"GET /v1/health HTTP/1.1\r\n"
                f"Host: {server.bound_host}:{server.bound_port}\r\n"
                f"\r\n"
            ).encode("ascii")
            writer.write(req)
            await writer.drain()
            st, _, body = await _read_http_response(reader)
            self.assertEqual(st, 200)
            self.assertEqual(json.loads(body.decode("utf-8")), {"ok": True, "version": 1})

            trailing = await asyncio.wait_for(reader.read(), timeout=1.5)
            self.assertEqual(trailing, b"")
        finally:
            writer.close()
            try:
                await writer.wait_closed()
            except OSError:
                pass

        # 2) Partial request that stalls mid-header still returns 408 read_timeout
        partial_reader, partial_writer = await asyncio.open_connection(server.bound_host, server.bound_port)
        try:
            partial_writer.write(b"GET /v1/health HTTP/1.1\r\nHost: localhost\r\n")
            await partial_writer.drain()
            st_408, _, body_408 = await asyncio.wait_for(_read_http_response(partial_reader), timeout=1.5)
            self.assertEqual(st_408, 408)
            self.assertEqual(json.loads(body_408.decode("utf-8")), {"ok": False, "error": "read_timeout"})
        finally:
            partial_writer.close()
            try:
                await partial_writer.wait_closed()
            except OSError:
                pass

    async def test_chunked_transfer_framing_and_oversized_trailers_rejected(self) -> None:
        server = await self.start_server(
            RelayConfig(host="127.0.0.1", port=0, max_header_bytes=512)
        )

        # 1) Valid chunked POST with multiple chunks and a small benign trailer succeeds
        payload = json.dumps({"messageId": "chunk-ok-1", "ciphertext": b64(b"chunked-secret")}).encode("utf-8")
        split_at = len(payload) // 2
        part1 = payload[:split_at]
        part2 = payload[split_at:]
        chunked_req = (
            f"POST /v1/push HTTP/1.1\r\n"
            f"Host: {server.bound_host}:{server.bound_port}\r\n"
            f"X-TCube-Sync-Room: {ROOM_A}\r\n"
            f"X-TCube-Sync-Auth: {AUTH_A}\r\n"
            f"Content-Type: application/json\r\n"
            f"Transfer-Encoding: chunked\r\n"
            f"Connection: close\r\n"
            f"\r\n"
            f"{len(part1):x}\r\n"
        ).encode("ascii") + part1 + f"\r\n{len(part2):x}\r\n".encode("ascii") + part2 + b"\r\n0\r\nX-Note: ok\r\n\r\n"

        reader, writer = await asyncio.open_connection(server.bound_host, server.bound_port)
        try:
            writer.write(chunked_req)
            await writer.drain()
            st, _, body = await _read_http_response(reader)
            self.assertEqual(st, 200)
            data = json.loads(body.decode("utf-8"))
            self.assertTrue(data["ok"])
            self.assertEqual(data["seq"], 1)
        finally:
            writer.close()
            try:
                await writer.wait_closed()
            except OSError:
                pass

        _, _, poll_data = await self.json_request(
            server,
            "GET",
            "/v1/poll?since=0&wait=0",
            headers=auth_headers(),
        )
        self.assertEqual([i["messageId"] for i in poll_data["items"]], ["chunk-ok-1"])

        # 2) Chunked POST with cumulative trailers > max_header_bytes (512) is rejected cleanly (400 or 413)
        trailer_lines = "".join(f"X-Trailer-{idx}: {'a' * 100}\r\n" for idx in range(6))
        oversized_trailer_req = (
            f"POST /v1/push HTTP/1.1\r\n"
            f"Host: {server.bound_host}:{server.bound_port}\r\n"
            f"X-TCube-Sync-Room: {ROOM_A}\r\n"
            f"X-TCube-Sync-Auth: {AUTH_A}\r\n"
            f"Content-Type: application/json\r\n"
            f"Transfer-Encoding: chunked\r\n"
            f"Connection: close\r\n"
            f"\r\n"
            f"{len(payload):x}\r\n"
        ).encode("ascii") + payload + f"\r\n0\r\n{trailer_lines}\r\n".encode("ascii")

        bad_reader, bad_writer = await asyncio.open_connection(server.bound_host, server.bound_port)
        try:
            bad_writer.write(oversized_trailer_req)
            await bad_writer.drain()
            st_bad, _, err_bad = await _read_http_response(bad_reader)
            self.assertIn(st_bad, (400, 413))
            self.assertFalse(json.loads(err_bad.decode("utf-8"))["ok"])
        finally:
            bad_writer.close()
            try:
                await bad_writer.wait_closed()
            except OSError:
                pass

    async def test_non_loopback_and_untrusted_proxy_ignore_spoofed_forwarded_headers(self) -> None:
        trusted_server = await self.start_server(
            RelayConfig(
                host="127.0.0.1",
                port=0,
                trust_proxy_headers=True,
                ip_push_burst=1,
                ip_push_rate=0.01,
            )
        )
        self.assertEqual(
            trusted_server._extract_client_ip(
                "203.0.113.5",
                {"x-forwarded-for": "198.51.100.1", "x-real-ip": "198.51.100.2"},
            ),
            "203.0.113.5",
        )
        self.assertEqual(
            trusted_server._extract_client_ip(
                "127.0.0.1",
                {"x-forwarded-for": "198.51.100.1"},
            ),
            "198.51.100.1",
        )

        # End-to-end: non-loopback peer IP ignores spoofed X-Forwarded-For even when trust_proxy_headers=True
        with patch.object(asyncio.StreamWriter, "get_extra_info", return_value=("203.0.113.55", 50000)):
            st1, _, _ = await self.json_request(
                trusted_server,
                "POST",
                "/v1/push",
                headers={**auth_headers(), "X-Forwarded-For": "198.51.100.10", "X-Real-IP": "198.51.100.10"},
                payload={"messageId": "spoof-1", "ciphertext": b64(b"one")},
            )
            st2, hdrs2, err2 = await self.json_request(
                trusted_server,
                "POST",
                "/v1/push",
                headers={**auth_headers(), "X-Forwarded-For": "198.51.100.11", "X-Real-IP": "198.51.100.11"},
                payload={"messageId": "spoof-2", "ciphertext": b64(b"two")},
            )
        self.assertEqual(st1, 200)
        self.assertEqual(st2, 429)
        self.assertEqual(err2["error"], "ip_rate_limited")
        self.assertGreaterEqual(int(hdrs2["retry-after"]), 1)

        # When trust_proxy_headers=False, loopback also ignores forwarded headers
        untrusted_server = await self.start_server(
            RelayConfig(
                host="127.0.0.1",
                port=0,
                trust_proxy_headers=False,
                ip_push_burst=1,
                ip_push_rate=0.01,
            )
        )
        st_u1, _, _ = await self.json_request(
            untrusted_server,
            "POST",
            "/v1/push",
            headers={**auth_headers(ROOM_B, AUTH_B), "X-Forwarded-For": "198.51.100.20"},
            payload={"messageId": "untrusted-1", "ciphertext": b64(b"one")},
        )
        st_u2, hdrs_u2, err_u2 = await self.json_request(
            untrusted_server,
            "POST",
            "/v1/push",
            headers={**auth_headers(ROOM_B, AUTH_B), "X-Forwarded-For": "198.51.100.21"},
            payload={"messageId": "untrusted-2", "ciphertext": b64(b"two")},
        )
        self.assertEqual(st_u1, 200)
        self.assertEqual(st_u2, 429)
        self.assertEqual(err_u2["error"], "ip_rate_limited")
        self.assertGreaterEqual(int(hdrs_u2["retry-after"]), 1)
