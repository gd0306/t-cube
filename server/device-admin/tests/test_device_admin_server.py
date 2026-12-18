import http.client
import sqlite3
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from device_admin_server import (
    DeviceAdminServer,
    DeviceAdminStore,
    derive_device_id,
    normalize_and_validate_device_id,
)


class DeviceAdminServerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmpdir.name, "device-admin.db")
        self.admin_token = "test-admin-token-0123456789abcdef0123456789"
        self.store = DeviceAdminStore(self.db_path)
        self.server = DeviceAdminServer(("127.0.0.1", 0), store=self.store, admin_token=self.admin_token)
        self.port = self.server.server_address[1]
        self.base_url = f"http://127.0.0.1:{self.port}"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.store.close()
        self.tmpdir.cleanup()

    def request(self, method: str, path: str, body=None, headers=None):
        data = None if body is None else json.dumps(body).encode("utf-8")
        req_headers = {"Content-Type": "application/json"} if data is not None else {}
        if headers:
            req_headers.update(headers)
        req = urllib.request.Request(f"{self.base_url}{path}", data=data, headers=req_headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read().decode("utf-8"))

    def test_console_session_expiration_and_logout(self):
        master = {"Authorization": "Bearer " + self.admin_token}
        path = "/v1/admin/session"
        self.assertEqual(self.request("POST", path, {})[0], 401)
        for expire in [False, True]:
            session = self.request("POST", path, {}, master)[1]["session"]
            self.assertNotEqual(session, self.admin_token)
            headers = {"Authorization": "Bearer " + session}
            self.assertEqual(self.request("GET", "/v1/admin/devices", headers=headers)[0], 200)
            self.assertEqual(self.request("POST", path, {}, headers)[0], 403)
            if expire:
                with self.server.session_lock:
                    self.server.sessions[session] = 0
            else:
                self.assertEqual(self.request("POST", "/v1/admin/logout", {}, headers)[0], 200)
            self.assertEqual(self.request("GET", "/v1/admin/devices", headers=headers)[0], 403)
            self.assertEqual(self.request("GET", "/v1/admin/devices", headers=master)[0], 200)

    def test_console_and_authenticated_device_list(self):
        with urllib.request.urlopen(self.base_url + "/console") as page:
            html = page.read().decode()
            self.assertNotIn(self.admin_token, html)
            self.assertNotIn("__NONCE__", html)
            self.assertIn("frame-ancestors 'none'", page.headers["Content-Security-Policy"])
        path = "/v1/admin/devices"
        auth = {"Authorization": "Bearer " + self.admin_token}
        self.assertEqual(self.request("GET", path)[0], 401)
        self.assertEqual(self.request("GET", path + "?limit=101", headers=auth)[0], 400)
        device = derive_device_id("W", "demo")
        other = derive_device_id("M", "demo")
        self.request("POST", "/v1/client/claim", {"deviceId": other, "appVersion": "1.0"})
        self.request("POST", "/v1/admin/grants", {"deviceId": device, "type": "reset_collection"}, auth)
        result = self.request("GET", path + "?pending=1", headers=auth)[1]
        self.assertEqual(result["total"], 1)
        self.assertEqual(result["devices"][0]["pendingCount"], 1)
        self.assertIsNone(result["devices"][0]["lastClaimAt"])
        self.request("POST", "/v1/client/claim", {"deviceId": device, "appVersion": "2.0"})
        result = self.request("GET", path + "?q=tc-w", headers=auth)[1]
        self.assertEqual(result["total"], 1)
        self.assertEqual(result["devices"][0]["appVersion"], "2.0")
        timestamp = result["devices"][0]["lastClaimAt"]
        self.assertTrue(timestamp)
        self.request("POST", "/v1/admin/grants", {"deviceId": device, "amount": 1}, auth)
        detail = self.request("GET", path + "/" + device, headers=auth)[1]
        self.assertEqual(detail["device"]["lastClaimAt"], timestamp)
        result = self.request("GET", path + "?offset=1&limit=1", headers=auth)[1]
        self.assertEqual((result["total"], len(result["devices"])), (2, 1))

    def test_legacy_records_are_not_presented_as_client_syncs(self):
        path = os.path.join(self.tmpdir.name, "legacy.db")
        conn = sqlite3.connect(path)
        conn.executescript("""
            CREATE TABLE devices(device_id TEXT PRIMARY KEY, platform TEXT, first_seen_at TEXT,
                                 last_seen_at TEXT, app_version TEXT, note TEXT);
            INSERT INTO devices VALUES ('TC-M-AQD5-N770-KYT3-N','macos','old','old','1.0','');
        """)
        conn.close()
        for _ in range(2):
            store = DeviceAdminStore(path)
            try:
                device = store.list_devices("", False, 0, 10)["devices"][0]
                self.assertIsNone(device["lastClaimAt"])
                self.assertEqual(device["appVersion"], "1.0")
            finally:
                store.close()

    def test_revoke_then_list_on_same_connection(self):
        auth = {"Authorization": "Bearer " + self.admin_token}
        body = {"deviceId": derive_device_id("M", "demo"), "amount": 5}
        grant = self.request("POST", "/v1/admin/grants", body, auth)[1]["grant"]
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request("POST", "/v1/admin/grants/" + grant["grantId"] + "/revoke", "{}", auth)
            self.assertEqual(json.loads(conn.getresponse().read())["grant"]["status"], "revoked")
            conn.request("GET", "/v1/admin/devices?pending=1", headers=auth)
            self.assertEqual(json.loads(conn.getresponse().read())["total"], 0)
        finally:
            conn.close()

    def test_device_id_derivation_and_checksum_validation(self) -> None:
        mac_id = derive_device_id("M", "8F1A2B3C-4D5E-6F70-8192-A3B4C5D6E7F8")
        win_id = derive_device_id("W", "8f1a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8")
        self.assertEqual(mac_id, "TC-M-AQD5-N770-KYT3-N")
        self.assertEqual(win_id, "TC-W-6P4A-HZF9-DHX7-E")
        self.assertNotEqual(mac_id[5:], win_id[5:])
        self.assertEqual(mac_id, derive_device_id("m", "  8f1a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8  "))

        self.assertEqual(normalize_and_validate_device_id(mac_id.lower()), (mac_id, "macos"))
        self.assertEqual(normalize_and_validate_device_id(win_id), (win_id, "windows"))

        # Corrupting the check digit must be rejected
        bad_check = mac_id[:-1] + ("0" if mac_id[-1] != "0" else "1")
        self.assertIsNone(normalize_and_validate_device_id(bad_check))
        self.assertIsNone(normalize_and_validate_device_id("TC-X-AAAA-BBBB-CCCC-0"))

    def test_admin_auth_grant_issue_claim_ack_and_idempotency(self) -> None:
        status, health = self.request("GET", "/v1/health")
        self.assertEqual(status, 200)
        self.assertEqual(health["ok"], True)

        device_id = derive_device_id("M", "HARDWARE-UUID-MAC-001")

        # Unauthorized without Bearer token
        status, _ = self.request("POST", "/v1/admin/grants", {"deviceId": device_id, "type": "draw_tickets", "amount": 2})
        self.assertEqual(status, 401)

        # Forbidden with wrong Bearer token
        status, _ = self.request(
            "POST",
            "/v1/admin/grants",
            {"deviceId": device_id, "type": "draw_tickets", "amount": 2},
            headers={"Authorization": "Bearer wrong-token"},
        )
        self.assertEqual(status, 403)

        admin_headers = {"Authorization": f"Bearer {self.admin_token}"}

        # Invalid device checksum rejected
        bad_id = device_id[:-1] + ("0" if device_id[-1] != "0" else "1")
        status, err = self.request(
            "POST",
            "/v1/admin/grants",
            {"deviceId": bad_id, "type": "draw_tickets", "amount": 2},
            headers=admin_headers,
        )
        self.assertEqual(status, 400)
        self.assertEqual(err["error"], "invalid_device_id")

        # Issue grant with idempotencyKey
        status, created = self.request(
            "POST",
            "/v1/admin/grants",
            {
                "deviceId": device_id,
                "type": "draw_tickets",
                "amount": 3,
                "reason": "内测奖励",
                "idempotencyKey": "reward-001",
            },
            headers=admin_headers,
        )
        self.assertEqual(status, 201)
        self.assertEqual(created["idempotentReplay"], False)
        self.assertEqual(created["grant"]["amount"], 3)
        self.assertEqual(created["deviceSummary"]["pendingTickets"], 3)
        grant_id = created["grant"]["grantId"]

        # Replaying same idempotencyKey returns existing grant without duplicating
        status, replayed = self.request(
            "POST",
            "/v1/admin/grants",
            {
                "deviceId": device_id,
                "type": "draw_tickets",
                "amount": 3,
                "reason": "内测奖励",
                "idempotencyKey": "reward-001",
            },
            headers=admin_headers,
        )
        self.assertEqual(status, 200)
        self.assertEqual(replayed["idempotentReplay"], True)
        self.assertEqual(replayed["grant"]["grantId"], grant_id)

        # Client claims pending grants
        status, claimed = self.request("POST", "/v1/client/claim", {"deviceId": device_id, "appVersion": "0.27.2", "appliedGrantIds": []})
        self.assertEqual(status, 200)
        self.assertEqual(len(claimed["grants"]), 1)
        self.assertEqual(claimed["grants"][0]["grantId"], grant_id)
        self.assertEqual(claimed["grants"][0]["amount"], 3)

        # Client acks after local commit
        status, acked = self.request("POST", "/v1/client/ack", {"deviceId": device_id, "grantIds": [grant_id]})
        self.assertEqual(status, 200)
        self.assertEqual(acked["acked"], 1)

        # Subsequent claim returns empty
        status, claimed2 = self.request("POST", "/v1/client/claim", {"deviceId": device_id, "appliedGrantIds": [grant_id]})
        self.assertEqual(status, 200)
        self.assertEqual(claimed2["grants"], [])

        # Revoking already-claimed grant returns 409
        status, revoke_err = self.request("POST", f"/v1/admin/grants/{grant_id}/revoke", {}, headers=admin_headers)
        self.assertEqual(status, 409)
        self.assertEqual(revoke_err["error"], "already_claimed")

        # Device query reflects claimed totals
        status, dev_info = self.request("GET", f"/v1/admin/devices/{device_id}", headers=admin_headers)
        self.assertEqual(status, 200)
        self.assertEqual(dev_info["summary"]["claimedTickets"], 3)
        self.assertEqual(dev_info["summary"]["pendingTickets"], 0)
        self.assertEqual(dev_info["device"]["appVersion"], "0.27.2")

    def test_self_healing_claim_and_revoke_pending(self) -> None:
        device_id = derive_device_id("W", "WIN-GUID-999")
        admin_headers = {"Authorization": f"Bearer {self.admin_token}"}

        # Grant 1: simulate lost ack -> next claim includes appliedGrantIds and auto-closes it
        _, g1 = self.request("POST", "/v1/admin/grants", {"deviceId": device_id, "type": "draw_tickets", "amount": 2}, headers=admin_headers)
        gid1 = g1["grant"]["grantId"]
        status, claim_res = self.request("POST", "/v1/client/claim", {"deviceId": device_id, "appliedGrantIds": [gid1]})
        self.assertEqual(status, 200)
        self.assertEqual(claim_res["grants"], [])

        # Grant 2: revoke while still pending
        _, g2 = self.request("POST", "/v1/admin/grants", {"deviceId": device_id, "type": "draw_tickets", "amount": 5}, headers=admin_headers)
        gid2 = g2["grant"]["grantId"]
        status, rev = self.request("POST", f"/v1/admin/grants/{gid2}/revoke", {}, headers=admin_headers)
        self.assertEqual(status, 200)
        self.assertEqual(rev["grant"]["status"], "revoked")

        # Client sees nothing pending
        status, claim_after_revoke = self.request("POST", "/v1/client/claim", {"deviceId": device_id, "appliedGrantIds": [gid1]})
        self.assertEqual(status, 200)
        self.assertEqual(claim_after_revoke["grants"], [])

    def test_reset_collection_grant_ordering_validation_and_idempotency(self) -> None:
        device_id = derive_device_id("M", "HARDWARE-UUID-MAC-RESET-001")
        admin_headers = {"Authorization": f"Bearer {self.admin_token}"}

        # Invalid clearTickets type rejected
        status, err = self.request(
            "POST",
            "/v1/admin/grants",
            {"deviceId": device_id, "type": "reset_collection", "clearTickets": "yes"},
            headers=admin_headers,
        )
        self.assertEqual(status, 400)
        self.assertEqual(err["error"], "invalid_clear_tickets")

        # Issue reset_collection(clearTickets=True) followed immediately by draw_tickets(50)
        status, reset_res = self.request(
            "POST",
            "/v1/admin/grants",
            {
                "deviceId": device_id,
                "type": "reset_collection",
                "clearTickets": True,
                "reason": "重新验证概率",
                "idempotencyKey": "reset-001",
            },
            headers=admin_headers,
        )
        self.assertEqual(status, 201)
        self.assertEqual(reset_res["grant"]["type"], "reset_collection")
        self.assertEqual(reset_res["grant"]["clearTickets"], True)
        reset_id = reset_res["grant"]["grantId"]

        # Same idempotencyKey with different clearTickets conflicts (409)
        status, conflict = self.request(
            "POST",
            "/v1/admin/grants",
            {
                "deviceId": device_id,
                "type": "reset_collection",
                "clearTickets": False,
                "idempotencyKey": "reset-001",
            },
            headers=admin_headers,
        )
        self.assertEqual(status, 409)
        self.assertEqual(conflict["error"], "idempotency_conflict")

        status, ticket_res = self.request(
            "POST",
            "/v1/admin/grants",
            {
                "deviceId": device_id,
                "type": "draw_tickets",
                "amount": 50,
                "reason": "重置后补发50抽",
                "idempotencyKey": "tickets-after-reset-001",
            },
            headers=admin_headers,
        )
        self.assertEqual(status, 201)
        ticket_id = ticket_res["grant"]["grantId"]

        # Claim must preserve strict insertion order even within the same second
        status, claimed = self.request("POST", "/v1/client/claim", {"deviceId": device_id, "appliedGrantIds": []})
        self.assertEqual(status, 200)
        self.assertEqual(len(claimed["grants"]), 2)
        self.assertEqual(claimed["grants"][0]["grantId"], reset_id)
        self.assertEqual(claimed["grants"][0]["type"], "reset_collection")
        self.assertEqual(claimed["grants"][0]["amount"], 0)
        self.assertEqual(claimed["grants"][0]["clearTickets"], True)
        self.assertEqual(claimed["grants"][1]["grantId"], ticket_id)
        self.assertEqual(claimed["grants"][1]["type"], "draw_tickets")
        self.assertEqual(claimed["grants"][1]["amount"], 50)

        # Ack closes both
        status, acked = self.request("POST", "/v1/client/ack", {"deviceId": device_id, "grantIds": [reset_id, ticket_id]})
        self.assertEqual(status, 200)
        self.assertEqual(acked["acked"], 2)


if __name__ == "__main__":
    unittest.main()
