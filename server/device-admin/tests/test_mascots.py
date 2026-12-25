import base64
import http.client
import importlib.util
import json
import os
import sqlite3
import sys
import tempfile
import threading
import types
import unittest
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from device_admin_server import (
    MASCOT_ALLOWED_ANIMATIONS,
    MASCOT_OPTIONAL_POSES,
    MASCOT_REQUIRED_POSES,
    MAX_MASCOT_BODY_BYTES,
    DeviceAdminServer,
    DeviceAdminStore,
    compute_mascot_pack_digest,
    derive_device_id,
    is_mascot_eligible_version,
)


def make_png_data_url(extra_bytes: int = 16) -> str:
    raw = b"\x89PNG\r\n\x1a\n" + (b"\x00" * extra_bytes)
    return "data:image/png;base64," + base64.b64encode(raw).decode("ascii")


def make_webp_data_url(extra_bytes: int = 16) -> str:
    raw = b"RIFF" + b"\x24\x00\x00\x00" + b"WEBP" + (b"\x00" * extra_bytes)
    return "data:image/webp;base64," + base64.b64encode(raw).decode("ascii")


def make_jpeg_data_url(extra_bytes: int = 16) -> str:
    raw = b"\xff\xd8\xff\xe0" + (b"\x00" * extra_bytes) + b"\xff\xd9"
    return "data:image/jpeg;base64," + base64.b64encode(raw).decode("ascii")


def make_valid_assets(extra_bytes: int = 16, use_webp_for_sleepy: bool = True):
    assets = {}
    for pose in MASCOT_REQUIRED_POSES:
        if pose == "sleepy" and use_webp_for_sleepy:
            assets[pose] = make_webp_data_url(extra_bytes)
        else:
            assets[pose] = make_png_data_url(extra_bytes)
    return assets


class MascotVersionEligibilityTests(unittest.TestCase):
    def test_version_eligibility(self) -> None:
        self.assertFalse(is_mascot_eligible_version(None))
        self.assertFalse(is_mascot_eligible_version(""))
        self.assertFalse(is_mascot_eligible_version("0.31.3"))
        self.assertFalse(is_mascot_eligible_version("0.32.0"))
        self.assertFalse(is_mascot_eligible_version("0.31.3-beta.1"))
        self.assertFalse(is_mascot_eligible_version("0.31.2-mascot.9"))
        self.assertFalse(is_mascot_eligible_version("0.31.3-mascot"))
        self.assertFalse(is_mascot_eligible_version("0.31.3-mascot.0"))
        self.assertFalse(is_mascot_eligible_version("not-a-version"))

        self.assertTrue(is_mascot_eligible_version("0.31.3-mascot.1"))
        self.assertTrue(is_mascot_eligible_version("0.31.3-mascot.2"))
        self.assertTrue(is_mascot_eligible_version("0.31.3-mascot.10"))
        self.assertTrue(is_mascot_eligible_version("0.32.0-mascot.1"))
        self.assertTrue(is_mascot_eligible_version("1.0.0-mascot.1"))

        # Custom min_version with and without -mascot.N
        self.assertFalse(is_mascot_eligible_version("0.31.3-mascot.1", "0.31.3-mascot.2"))
        self.assertTrue(is_mascot_eligible_version("0.31.3-mascot.2", "0.31.3-mascot.2"))
        self.assertTrue(is_mascot_eligible_version("0.31.3-mascot.10", "0.31.3-mascot.2"))
        self.assertTrue(is_mascot_eligible_version("0.31.3-mascot.0", "0.31.3"))
        self.assertTrue(is_mascot_eligible_version("0.31.3-mascot", "0.31.3"))
        self.assertFalse(is_mascot_eligible_version("0.31.3", "0.31.3"))


class MascotServerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmpdir.name, "device-admin.db")
        self.admin_token = "test-admin-token-0123456789abcdef0123456789"
        self.admin_headers = {"Authorization": f"Bearer {self.admin_token}"}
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
            with urllib.request.urlopen(req, timeout=10) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read().decode("utf-8"))

    def sample_pack_payload(self, pack_id: str = "lucky-cat", extra_bytes: int = 16):
        return {
            "packId": pack_id,
            "name": "招财猫挂件",
            "description": "测试用桌面挂件包",
            "author": "T-Cube Lab",
            "version": "1.0.0",
            "minClientVersion": "0.31.3-mascot.1",
            "defaultScale": 1.1,
            "layout": {"cradle_up": {"dx": 0, "dy": -12}},
            "assets": make_valid_assets(extra_bytes=extra_bytes),
        }

    def test_pack_validation_and_body_limits(self) -> None:
        # Requires auth
        status, _ = self.request("GET", "/v1/admin/mascots")
        self.assertEqual(status, 401)
        status, _ = self.request("POST", "/v1/admin/mascots", self.sample_pack_payload())
        self.assertEqual(status, 401)

        # Invalid packId (uppercase / reserved / too short)
        for bad_id in ("A", "Bad_Id", "assign", "-starts-dash"):
            payload = self.sample_pack_payload(pack_id=bad_id)
            status, err = self.request("POST", "/v1/admin/mascots", payload, self.admin_headers)
            self.assertEqual(status, 400, bad_id)
            self.assertEqual(err["error"], "invalid_pack_id")

        # Invalid name
        payload = self.sample_pack_payload()
        payload["name"] = ""
        status, err = self.request("POST", "/v1/admin/mascots", payload, self.admin_headers)
        self.assertEqual(status, 400)
        self.assertEqual(err["error"], "invalid_name")

        # Missing required pose
        payload = self.sample_pack_payload()
        del payload["assets"]["sleepy"]
        status, err = self.request("POST", "/v1/admin/mascots", payload, self.admin_headers)
        self.assertEqual(status, 400)
        self.assertEqual(err["error"], "missing_poses")

        # Wrong magic bytes (PNG MIME with non-PNG payload)
        payload = self.sample_pack_payload()
        payload["assets"]["cradle_up"] = "data:image/png;base64," + base64.b64encode(b"NOT_A_PNG_IMAGE").decode("ascii")
        status, err = self.request("POST", "/v1/admin/mascots", payload, self.admin_headers)
        self.assertEqual(status, 400)
        self.assertEqual(err["error"], "invalid_asset_magic")

        # Wrong magic bytes (WEBP MIME with PNG payload)
        payload = self.sample_pack_payload()
        payload["assets"]["sleepy"] = "data:image/webp;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\n12345").decode("ascii")
        status, err = self.request("POST", "/v1/admin/mascots", payload, self.admin_headers)
        self.assertEqual(status, 400)
        self.assertEqual(err["error"], "invalid_asset_magic")

        # Single pose > 350 KiB rejected
        payload = self.sample_pack_payload()
        payload["assets"]["cradle_up"] = make_png_data_url(extra_bytes=350 * 1024 + 64)
        status, err = self.request("POST", "/v1/admin/mascots", payload, self.admin_headers)
        self.assertEqual(status, 400)
        self.assertEqual(err["error"], "asset_too_large")

        # Large valid pack (> 2.5 MiB and <= 3.5 MiB) accepted on POST /v1/admin/mascots
        large_payload = self.sample_pack_payload(pack_id="large-pack", extra_bytes=160 * 1024)
        for pose in MASCOT_OPTIONAL_POSES:
            large_payload["assets"][pose] = make_png_data_url(extra_bytes=160 * 1024)
        self.assertGreater(len(json.dumps(large_payload).encode("utf-8")), 2_621_440)
        self.assertLessEqual(len(json.dumps(large_payload).encode("utf-8")), MAX_MASCOT_BODY_BYTES)
        status, created = self.request("POST", "/v1/admin/mascots", large_payload, self.admin_headers)
        self.assertEqual(status, 201)
        self.assertEqual(created["ok"], True)
        self.assertEqual(created["pack"]["packId"], "large-pack")

        # > 16 KiB body is still rejected on other routes (e.g. /v1/admin/grants and /v1/admin/mascots/assign)
        oversized_other = {"deviceId": derive_device_id("W", "win-1"), "note": "x" * (17 * 1024)}
        status, err = self.request("POST", "/v1/admin/mascots/assign", oversized_other, self.admin_headers)
        self.assertEqual(status, 413)
        self.assertEqual(err["error"], "body_too_large")

        # > 3.5 MiB body rejected on POST /v1/admin/mascots
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            conn.putrequest("POST", "/v1/admin/mascots")
            conn.putheader("Authorization", f"Bearer {self.admin_token}")
            conn.putheader("Content-Type", "application/json")
            conn.putheader("Content-Length", str(MAX_MASCOT_BODY_BYTES + 1))
            conn.endheaders()
            resp = conn.getresponse()
            err = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(resp.status, 413)
            self.assertEqual(err["error"], "body_too_large")
        finally:
            conn.close()

    def test_optional_extended_poses_and_offset_layout(self) -> None:
        # Unknown pose key rejected cleanly
        bad_payload = self.sample_pack_payload(pack_id="bad-pose-pack")
        bad_payload["assets"]["fly_away"] = make_png_data_url(16)
        status, err = self.request("POST", "/v1/admin/mascots", bad_payload, self.admin_headers)
        self.assertEqual(status, 400)
        self.assertEqual(err["error"], "unexpected_poses")

        # Invalid magic bytes in an optional pose rejected cleanly
        bad_magic = self.sample_pack_payload(pack_id="bad-opt-magic")
        bad_magic["assets"]["stand_idle"] = "data:image/png;base64," + base64.b64encode(b"FAKE_IMG").decode("ascii")
        status, err = self.request("POST", "/v1/admin/mascots", bad_magic, self.admin_headers)
        self.assertEqual(status, 400)
        self.assertEqual(err["error"], "invalid_asset_magic")

        # Optional pose > 350 KiB rejected cleanly
        big_opt = self.sample_pack_payload(pack_id="big-opt-pose")
        big_opt["assets"]["dance_a"] = make_png_data_url(extra_bytes=350 * 1024 + 64)
        status, err = self.request("POST", "/v1/admin/mascots", big_opt, self.admin_headers)
        self.assertEqual(status, 400)
        self.assertEqual(err["error"], "asset_too_large")

        # Valid extended-pose pack (6 required + optional poses including dribble/dance/chase_run)
        payload = self.sample_pack_payload(pack_id="lively-fox", extra_bytes=24)
        stand_idle_url = make_png_data_url(extra_bytes=48)
        payload["assets"]["stand_idle"] = stand_idle_url
        payload["assets"]["stand_blink"] = make_png_data_url(extra_bytes=32)
        payload["assets"]["run_right"] = make_webp_data_url(extra_bytes=32)
        payload["assets"]["dance_a"] = make_png_data_url(extra_bytes=32)
        payload["assets"]["dance_b"] = make_webp_data_url(extra_bytes=32)
        payload["assets"]["dribble"] = make_webp_data_url(extra_bytes=32)
        payload["assets"]["dance"] = make_webp_data_url(extra_bytes=32)
        payload["assets"]["chase_run"] = make_webp_data_url(extra_bytes=32)
        payload["layout"] = {
            "mascotWidthRatio": 0.78,
            "offsetX": -6,
            "offsetY": 12,
            "anchors": {
                "stand_idle": {"cubeOffsetX": 0, "cubeOffsetY": -0.5, "mascotOffsetX": 0, "mascotOffsetY": 0.42},
                "cradle_up": {"cubeOffsetX": 0, "cubeOffsetY": -0.48, "mascotOffsetX": 0, "mascotOffsetY": 0.42},
            },
        }

        status, created = self.request("POST", "/v1/admin/mascots", payload, self.admin_headers)
        self.assertEqual(status, 201)
        # previewDataUrl prefers stand_idle over cradle_up
        self.assertEqual(created["pack"]["previewDataUrl"], stand_idle_url)
        initial_sha = created["pack"]["sha256"]

        # GET /v1/admin/mascots also returns stand_idle as previewDataUrl
        status, listing = self.request("GET", "/v1/admin/mascots", headers=self.admin_headers)
        self.assertEqual(status, 200)
        self.assertEqual(listing["packs"][0]["previewDataUrl"], stand_idle_url)

        # GET detail returns all 11 poses
        status, detail = self.request("GET", "/v1/admin/mascots/lively-fox", headers=self.admin_headers)
        self.assertEqual(status, 200)
        self.assertEqual(
            set(detail["pack"]["assets"].keys()),
            set(MASCOT_REQUIRED_POSES) | set(MASCOT_OPTIONAL_POSES),
        )

        # Update layout with offsetX / offsetY / anchors / defaultScale
        updated_layout = {
            "mascotWidthRatio": 0.78,
            "offsetX": 14,
            "offsetY": -18,
            "anchors": {
                "stand_idle": {"cubeOffsetX": 0, "cubeOffsetY": -0.4, "mascotOffsetX": 0, "mascotOffsetY": 0.42},
                "cradle_up": {"cubeOffsetX": 0, "cubeOffsetY": -0.38, "mascotOffsetX": 0, "mascotOffsetY": 0.42},
            },
        }
        status, upd = self.request(
            "POST",
            "/v1/admin/mascots/lively-fox/layout",
            {"defaultScale": 1.32, "layout": updated_layout},
            self.admin_headers,
        )
        self.assertEqual(status, 200)
        self.assertEqual(upd["pack"]["defaultScale"], 1.32)
        self.assertEqual(upd["pack"]["layout"]["offsetX"], 14)
        self.assertEqual(upd["pack"]["layout"]["offsetY"], -18)
        self.assertEqual(upd["pack"]["layout"]["anchors"]["stand_idle"]["cubeOffsetY"], -0.4)
        self.assertNotEqual(upd["pack"]["sha256"], initial_sha)

        # Verify Windows client sync receives all 11 poses and updated offsetX / offsetY layout
        win_dev = derive_device_id("W", "WIN-LIVELY-001")
        self.request("POST", "/v1/client/mascot", {"deviceId": win_dev, "appVersion": "0.31.3-mascot.1"})
        status, _ = self.request(
            "POST",
            "/v1/admin/mascots/assign",
            {"deviceId": win_dev, "packId": "lively-fox"},
            self.admin_headers,
        )
        self.assertEqual(status, 200)
        status, sync = self.request(
            "POST",
            "/v1/client/mascot",
            {"deviceId": win_dev, "appVersion": "0.31.3-mascot.1"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(sync["pack"]["defaultScale"], 1.32)
        self.assertEqual(sync["pack"]["layout"]["offsetX"], 14)
        self.assertEqual(sync["pack"]["layout"]["offsetY"], -18)
        self.assertEqual(
            set(sync["pack"]["assets"].keys()),
            set(MASCOT_REQUIRED_POSES) | set(MASCOT_OPTIONAL_POSES),
        )

    def test_pack_crud_layout_digest_and_audit(self) -> None:
        payload = self.sample_pack_payload()
        expected_sha, expected_size = compute_mascot_pack_digest(
            pack_id=payload["packId"],
            version=payload["version"],
            default_scale=payload["defaultScale"],
            layout=payload["layout"],
            assets=payload["assets"],
        )

        # Create
        status, created = self.request("POST", "/v1/admin/mascots", payload, self.admin_headers)
        self.assertEqual(status, 201)
        pack = created["pack"]
        self.assertEqual(pack["sha256"], expected_sha)
        self.assertEqual(pack["bytesSize"], expected_size)
        self.assertEqual(pack["previewDataUrl"], payload["assets"]["cradle_up"])
        self.assertEqual(pack["assignedCount"], 0)
        self.assertNotIn("assets", pack)

        # List packs
        status, listing = self.request("GET", "/v1/admin/mascots", headers=self.admin_headers)
        self.assertEqual(status, 200)
        self.assertEqual(len(listing["packs"]), 1)
        self.assertEqual(listing["assignments"], [])
        self.assertEqual(listing["packs"][0]["packId"], "lucky-cat")
        self.assertEqual(listing["packs"][0]["previewDataUrl"], payload["assets"]["cradle_up"])

        # Get single pack includes all 6 assets
        status, detail = self.request("GET", "/v1/admin/mascots/lucky-cat", headers=self.admin_headers)
        self.assertEqual(status, 200)
        self.assertEqual(set(detail["pack"]["assets"].keys()), set(MASCOT_REQUIRED_POSES))

        # 404 on missing pack
        status, err = self.request("GET", "/v1/admin/mascots/missing-pack", headers=self.admin_headers)
        self.assertEqual(status, 404)
        self.assertEqual(err["error"], "mascot_pack_not_found")

        # Layout update rejects out-of-range scale
        status, err = self.request(
            "POST",
            "/v1/admin/mascots/lucky-cat/layout",
            {"defaultScale": 2.5, "layout": {"cradle_up": {"dx": 5}}},
            self.admin_headers,
        )
        self.assertEqual(status, 400)
        self.assertEqual(err["error"], "invalid_default_scale")

        # Valid layout update bumps sha256
        new_layout = {"cradle_up": {"dx": 4, "dy": -8}}
        status, updated = self.request(
            "POST",
            "/v1/admin/mascots/lucky-cat/layout",
            {"defaultScale": 1.25, "layout": new_layout},
            self.admin_headers,
        )
        self.assertEqual(status, 200)
        self.assertEqual(updated["pack"]["defaultScale"], 1.25)
        self.assertEqual(updated["pack"]["layout"], new_layout)
        self.assertNotEqual(updated["pack"]["sha256"], expected_sha)

        # Delete pack
        status, deleted = self.request("POST", "/v1/admin/mascots/lucky-cat/delete", {}, self.admin_headers)
        self.assertEqual(status, 200)
        self.assertEqual(deleted, {"ok": True, "deleted": True})

        # Now missing
        status, _ = self.request("GET", "/v1/admin/mascots/lucky-cat", headers=self.admin_headers)
        self.assertEqual(status, 404)

        # Verify audit_log entries
        conn = sqlite3.connect(self.db_path)
        try:
            actions = [row[0] for row in conn.execute("SELECT action FROM audit_log ORDER BY id ASC").fetchall()]
        finally:
            conn.close()
        self.assertIn("mascot_pack_upserted", actions)
        self.assertIn("mascot_pack_deleted", actions)

    def test_assignment_eligibility_device_enrichment_and_client_sync(self) -> None:
        # Create a pack
        payload = self.sample_pack_payload(pack_id="mochi-fox")
        status, created = self.request("POST", "/v1/admin/mascots", payload, self.admin_headers)
        self.assertEqual(status, 201)
        initial_sha = created["pack"]["sha256"]

        mac_dev = derive_device_id("M", "MAC-HW-001")
        win_unseen = derive_device_id("W", "WIN-HW-UNSEEN")
        win_old = derive_device_id("W", "WIN-HW-OLD")
        win_eligible = derive_device_id("W", "WIN-HW-MASCOT")

        # Register devices via client endpoints
        self.request("POST", "/v1/client/claim", {"deviceId": mac_dev, "appVersion": "0.31.3-mascot.1"})
        self.request("POST", "/v1/client/claim", {"deviceId": win_old, "appVersion": "0.31.3"})
        # Register eligible Windows device via /v1/client/mascot (also checks unassigned response)
        status, res = self.request(
            "POST",
            "/v1/client/mascot",
            {"deviceId": win_eligible, "appVersion": "0.31.3-mascot.1"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(
            res,
            {
                "ok": True,
                "assigned": False,
                "unchanged": False,
                "pack": None,
                "assignedPackIds": [],
                "packs": [],
            },
        )

        # macOS cannot be assigned -> 400 unsupported_platform
        status, err = self.request(
            "POST",
            "/v1/admin/mascots/assign",
            {"deviceId": mac_dev, "packId": "mochi-fox"},
            self.admin_headers,
        )
        self.assertEqual(status, 400)
        self.assertEqual(err["error"], "unsupported_platform")

        # Unknown pack -> 404
        status, err = self.request(
            "POST",
            "/v1/admin/mascots/assign",
            {"deviceId": win_eligible, "packId": "does-not-exist"},
            self.admin_headers,
        )
        self.assertEqual(status, 404)
        self.assertEqual(err["error"], "mascot_pack_not_found")

        # Unseen Windows device -> 409 client_version_too_old
        status, err = self.request(
            "POST",
            "/v1/admin/mascots/assign",
            {"deviceId": win_unseen, "packId": "mochi-fox"},
            self.admin_headers,
        )
        self.assertEqual(status, 409)
        self.assertEqual(err["error"], "client_version_too_old")
        self.assertIn("0.31.3-mascot.1", err["message"])

        # Windows device on non-mascot 0.31.3 -> 409 client_version_too_old with both versions in message
        status, err = self.request(
            "POST",
            "/v1/admin/mascots/assign",
            {"deviceId": win_old, "packId": "mochi-fox"},
            self.admin_headers,
        )
        self.assertEqual(status, 409)
        self.assertEqual(err["error"], "client_version_too_old")
        self.assertIn("0.31.3", err["message"])
        self.assertIn("0.31.3-mascot.1", err["message"])

        # Eligible Windows device succeeds
        status, assigned = self.request(
            "POST",
            "/v1/admin/mascots/assign",
            {"deviceId": win_eligible, "packId": "mochi-fox", "note": "首测设备"},
            self.admin_headers,
        )
        self.assertEqual(status, 200)
        self.assertEqual(assigned["ok"], True)
        self.assertEqual(assigned["assignment"]["deviceId"], win_eligible)
        self.assertEqual(assigned["assignment"]["packId"], "mochi-fox")
        self.assertEqual(assigned["assignment"]["packName"], "招财猫挂件")
        self.assertEqual(assigned["assignment"]["note"], "首测设备")
        self.assertEqual(assigned["assignment"]["eligible"], True)

        # GET /v1/admin/devices enriches devices cleanly without breaking existing fields
        status, dev_list = self.request("GET", "/v1/admin/devices", headers=self.admin_headers)
        self.assertEqual(status, 200)
        by_id = {d["deviceId"]: d for d in dev_list["devices"]}
        self.assertEqual(by_id[mac_dev]["mascotEligible"], False)
        self.assertIsNone(by_id[mac_dev]["assignedMascotPackId"])
        self.assertEqual(by_id[win_old]["mascotEligible"], False)
        self.assertIsNone(by_id[win_old]["assignedMascotPackId"])
        self.assertEqual(by_id[win_eligible]["mascotEligible"], True)
        self.assertEqual(by_id[win_eligible]["assignedMascotPackId"], "mochi-fox")
        self.assertEqual(by_id[win_eligible]["assignedMascotName"], "招财猫挂件")

        # Client fetches assigned pack (initial sync)
        status, sync1 = self.request(
            "POST",
            "/v1/client/mascot",
            {"deviceId": win_eligible, "appVersion": "0.31.3-mascot.1"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(sync1["ok"], True)
        self.assertEqual(sync1["assigned"], True)
        self.assertEqual(sync1["unchanged"], False)
        self.assertEqual(sync1["packId"], "mochi-fox")
        self.assertEqual(sync1["sha256"], initial_sha)
        self.assertEqual(sync1["pack"]["schemaVersion"], 1)
        self.assertEqual(sync1["pack"]["packId"], "mochi-fox")
        self.assertEqual(set(sync1["pack"]["assets"].keys()), set(MASCOT_REQUIRED_POSES))

        # Client polls again with matching currentSha256 -> unchanged: true, pack: null
        status, sync2 = self.request(
            "POST",
            "/v1/client/mascot",
            {"deviceId": win_eligible, "appVersion": "0.31.3-mascot.1", "currentSha256": initial_sha},
        )
        self.assertEqual(status, 200)
        self.assertEqual(sync2["ok"], True)
        self.assertEqual(sync2["assigned"], True)
        self.assertEqual(sync2["unchanged"], True)
        self.assertEqual(sync2["packId"], "mochi-fox")
        self.assertEqual(sync2["latestAssignedPackId"], "mochi-fox")
        self.assertEqual(sync2["sha256"], initial_sha)
        self.assertIsNone(sync2["pack"])
        self.assertEqual(sync2["assignedPackIds"], ["mochi-fox"])
        self.assertEqual(len(sync2["packs"]), 1)
        self.assertEqual(sync2["packs"][0]["unchanged"], True)
        self.assertIsNone(sync2["packs"][0]["pack"])

        # Admin edits layout -> sha256 changes -> client receives updated pack
        status, layout_upd = self.request(
            "POST",
            "/v1/admin/mascots/mochi-fox/layout",
            {"defaultScale": 1.3, "layout": {"cradle_up": {"dx": 10, "dy": -5}}},
            self.admin_headers,
        )
        self.assertEqual(status, 200)
        new_sha = layout_upd["pack"]["sha256"]
        self.assertNotEqual(new_sha, initial_sha)

        status, sync3 = self.request(
            "POST",
            "/v1/client/mascot",
            {"deviceId": win_eligible, "appVersion": "0.31.3-mascot.1", "currentSha256": initial_sha},
        )
        self.assertEqual(status, 200)
        self.assertEqual(sync3["assigned"], True)
        self.assertEqual(sync3["unchanged"], False)
        self.assertEqual(sync3["sha256"], new_sha)
        self.assertEqual(sync3["pack"]["defaultScale"], 1.3)

        # macOS client always gets assigned: false
        status, mac_sync = self.request(
            "POST",
            "/v1/client/mascot",
            {"deviceId": mac_dev, "appVersion": "0.31.3-mascot.1"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(
            mac_sync,
            {
                "ok": True,
                "assigned": False,
                "unchanged": False,
                "pack": None,
                "assignedPackIds": [],
                "packs": [],
            },
        )

        # Unassign removes assignment
        status, unassign = self.request(
            "POST",
            "/v1/admin/mascots/assign",
            {"deviceId": win_eligible, "packId": None},
            self.admin_headers,
        )
        self.assertEqual(status, 200)
        self.assertEqual(
            unassign,
            {"ok": True, "assignment": None, "revokedCount": 1, "assignedMascots": []},
        )

        status, sync4 = self.request(
            "POST",
            "/v1/client/mascot",
            {"deviceId": win_eligible, "currentSha256": new_sha},
        )
        self.assertEqual(status, 200)
        self.assertEqual(
            sync4,
            {
                "ok": True,
                "assigned": False,
                "unchanged": False,
                "pack": None,
                "assignedPackIds": [],
                "packs": [],
            },
        )

        # Re-assign then delete pack -> cascades assignment removal
        status, _ = self.request(
            "POST",
            "/v1/admin/mascots/assign",
            {"deviceId": win_eligible, "packId": "mochi-fox"},
            self.admin_headers,
        )
        self.assertEqual(status, 200)
        status, _ = self.request("POST", "/v1/admin/mascots/mochi-fox/delete", {}, self.admin_headers)
        self.assertEqual(status, 200)

        status, listing = self.request("GET", "/v1/admin/mascots", headers=self.admin_headers)
        self.assertEqual(status, 200)
        self.assertEqual(listing["packs"], [])
        self.assertEqual(listing["assignments"], [])

    def test_multiframe_animations_upload_digest_layout_and_client_sync(self) -> None:
        animations = {
            "stand_idle": {
                "fps": 3.5,
                "loop": True,
                "frames": [make_webp_data_url(20), make_webp_data_url(24), make_png_data_url(18)],
            },
            "chase_run": {
                "fps": 9,
                "loop": True,
                "frames": [make_webp_data_url(22), make_webp_data_url(26), make_webp_data_url(28), make_webp_data_url(26)],
            },
            "dribble": {
                "fps": 9.6,
                "loop": True,
                "frames": [make_webp_data_url(16), make_webp_data_url(18), make_webp_data_url(20), make_jpeg_data_url(16)],
            },
            "toss": {
                "fps": 6,
                "loop": False,
                "frames": [make_png_data_url(20), make_png_data_url(24)],
            },
        }

        # Validation failures
        bad_cases = [
            ("non_dict", "not-a-dict", "invalid_animations"),
            ("unknown_key", {"fly_away": {"fps": 6, "loop": True, "frames": [make_png_data_url()]}}, "invalid_animations"),
            ("bad_fps_high", {"dribble": {"fps": 25, "loop": True, "frames": [make_png_data_url()]}}, "invalid_animations"),
            ("bad_fps_low", {"dribble": {"fps": 0.5, "loop": True, "frames": [make_png_data_url()]}}, "invalid_animations"),
            ("bad_fps_bool", {"dribble": {"fps": True, "loop": True, "frames": [make_png_data_url()]}}, "invalid_animations"),
            ("bad_loop", {"dribble": {"fps": 8, "loop": "yes", "frames": [make_png_data_url()]}}, "invalid_animations"),
            ("empty_frames", {"dribble": {"fps": 8, "loop": True, "frames": []}}, "invalid_animations"),
            (
                "too_many_frames",
                {"dribble": {"fps": 8, "loop": True, "frames": [make_webp_data_url(8)] * 25}},
                "invalid_animations",
            ),
            (
                "bad_frame_magic",
                {"dribble": {"fps": 8, "loop": True, "frames": ["data:image/webp;base64," + base64.b64encode(b"FAKEWEBP000000").decode("ascii")]}},
                "invalid_asset_magic",
            ),
            (
                "bad_jpeg_magic",
                {"dribble": {"fps": 8, "loop": True, "frames": ["data:image/jpeg;base64," + base64.b64encode(b"NOTAJPEG").decode("ascii")]}},
                "invalid_asset_magic",
            ),
            (
                "frame_too_large",
                {"dribble": {"fps": 8, "loop": True, "frames": [make_png_data_url(350 * 1024 + 64)]}},
                "asset_too_large",
            ),
        ]
        for label, bad_anim, expected_code in bad_cases:
            bad_payload = self.sample_pack_payload(pack_id=f"bad-{label.replace('_', '-')}")
            bad_payload["animations"] = bad_anim
            status, err = self.request("POST", "/v1/admin/mascots", bad_payload, self.admin_headers)
            self.assertEqual(status, 400, label)
            self.assertEqual(err["error"], expected_code, label)

        # Valid multi-frame pack upload
        payload = self.sample_pack_payload(pack_id="orange-buddy-v3")
        payload["version"] = "3.0.0"
        payload["minClientVersion"] = "0.31.3-mascot.3"
        payload["defaultScale"] = 1.0
        payload["assets"]["stand_idle"] = make_webp_data_url(20)
        payload["assets"]["dribble"] = make_webp_data_url(18)
        payload["assets"]["dance"] = make_webp_data_url(18)
        payload["assets"]["chase_run"] = make_webp_data_url(18)
        payload["animations"] = animations

        expected_sha, expected_size = compute_mascot_pack_digest(
            pack_id=payload["packId"],
            version=payload["version"],
            default_scale=payload["defaultScale"],
            layout=payload["layout"],
            assets=payload["assets"],
            animations=payload["animations"],
        )
        # Digest differs from 5-key legacy digest when animations are present
        legacy_sha, _ = compute_mascot_pack_digest(
            pack_id=payload["packId"],
            version=payload["version"],
            default_scale=payload["defaultScale"],
            layout=payload["layout"],
            assets=payload["assets"],
        )
        self.assertNotEqual(expected_sha, legacy_sha)

        status, created = self.request("POST", "/v1/admin/mascots", payload, self.admin_headers)
        self.assertEqual(status, 201)
        self.assertEqual(created["pack"]["sha256"], expected_sha)
        self.assertEqual(created["pack"]["bytesSize"], expected_size)
        self.assertEqual(created["pack"]["animationCount"], 4)
        self.assertEqual(created["pack"]["totalFrames"], 13)
        self.assertNotIn("animations", created["pack"])

        # List summary includes animationCount and totalFrames
        status, listing = self.request("GET", "/v1/admin/mascots", headers=self.admin_headers)
        self.assertEqual(status, 200)
        self.assertEqual(listing["packs"][0]["animationCount"], 4)
        self.assertEqual(listing["packs"][0]["totalFrames"], 13)

        # GET detail returns full animations
        status, detail = self.request("GET", "/v1/admin/mascots/orange-buddy-v3", headers=self.admin_headers)
        self.assertEqual(status, 200)
        self.assertEqual(detail["pack"]["animations"], animations)
        self.assertEqual(detail["pack"]["animationCount"], 4)
        self.assertEqual(detail["pack"]["totalFrames"], 13)

        # Layout update preserves animations and updates sha256 deterministically
        new_layout = {"offsetX": 8, "offsetY": -12, "mascotWidthRatio": 1, "anchors": {"dribble": {"cubeOffsetY": -0.36}}}
        expected_new_sha, _ = compute_mascot_pack_digest(
            pack_id="orange-buddy-v3",
            version="3.0.0",
            default_scale=1.15,
            layout=new_layout,
            assets=payload["assets"],
            animations=animations,
        )
        status, upd = self.request(
            "POST",
            "/v1/admin/mascots/orange-buddy-v3/layout",
            {"defaultScale": 1.15, "layout": new_layout},
            self.admin_headers,
        )
        self.assertEqual(status, 200)
        self.assertEqual(upd["pack"]["sha256"], expected_new_sha)
        self.assertEqual(upd["pack"]["animationCount"], 4)
        self.assertEqual(upd["pack"]["totalFrames"], 13)

        # Verify GET detail still has full animations after layout update
        status, detail2 = self.request("GET", "/v1/admin/mascots/orange-buddy-v3", headers=self.admin_headers)
        self.assertEqual(status, 200)
        self.assertEqual(detail2["pack"]["animations"], animations)

        # Assign to eligible Windows device & verify client sync returns animations + honors currentSha256
        win_dev = derive_device_id("W", "WIN-ANIM-001")
        self.request("POST", "/v1/client/mascot", {"deviceId": win_dev, "appVersion": "0.31.3-mascot.3"})
        status, _ = self.request(
            "POST",
            "/v1/admin/mascots/assign",
            {"deviceId": win_dev, "packId": "orange-buddy-v3"},
            self.admin_headers,
        )
        self.assertEqual(status, 200)

        status, sync = self.request(
            "POST",
            "/v1/client/mascot",
            {"deviceId": win_dev, "appVersion": "0.31.3-mascot.3"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(sync["assigned"], True)
        self.assertEqual(sync["unchanged"], False)
        self.assertEqual(sync["sha256"], expected_new_sha)
        self.assertEqual(sync["pack"]["animations"], animations)

        status, sync_cached = self.request(
            "POST",
            "/v1/client/mascot",
            {"deviceId": win_dev, "appVersion": "0.31.3-mascot.3", "currentSha256": expected_new_sha},
        )
        self.assertEqual(status, 200)
        self.assertEqual(sync_cached["ok"], True)
        self.assertEqual(sync_cached["assigned"], True)
        self.assertEqual(sync_cached["unchanged"], True)
        self.assertEqual(sync_cached["packId"], "orange-buddy-v3")
        self.assertEqual(sync_cached["sha256"], expected_new_sha)
        self.assertIsNone(sync_cached["pack"])
        self.assertEqual(sync_cached["assignedPackIds"], ["orange-buddy-v3"])
        self.assertEqual(sync_cached["packs"][0]["unchanged"], True)
        self.assertIsNone(sync_cached["packs"][0]["pack"])

    def test_v3_generated_pack_exact_sha256_and_upload(self) -> None:
        repo_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
        v3_path = os.path.join(repo_root, "build", "mascot-packs", "orange-buddy-v1", "orange-buddy-v1-v3.mascot.json")
        if not os.path.exists(v3_path):
            self.skipTest("v3 mascot pack not present in build/")
        with open(v3_path, encoding="utf-8") as fh:
            pack_data = json.load(fh)

        digest, _ = compute_mascot_pack_digest(
            pack_id=pack_data["packId"],
            version=pack_data["version"],
            default_scale=pack_data["defaultScale"],
            layout=pack_data["layout"],
            assets=pack_data["assets"],
            animations=pack_data.get("animations"),
        )
        self.assertEqual(digest, pack_data["sha256"])

        status, created = self.request("POST", "/v1/admin/mascots", pack_data, self.admin_headers)
        self.assertEqual(status, 201)
        self.assertEqual(created["pack"]["sha256"], pack_data["sha256"])
        self.assertEqual(created["pack"]["animationCount"], len(MASCOT_ALLOWED_ANIMATIONS))
        self.assertGreater(created["pack"]["totalFrames"], 20)

    def test_legacy_db_schema_migration_adds_animations_json(self) -> None:
        legacy_db = os.path.join(self.tmpdir.name, "legacy.db")
        conn = sqlite3.connect(legacy_db)
        try:
            conn.executescript(
                """
                CREATE TABLE devices (
                    device_id TEXT PRIMARY KEY,
                    platform TEXT NOT NULL,
                    first_seen_at TEXT NOT NULL,
                    last_seen_at TEXT NOT NULL,
                    app_version TEXT,
                    note TEXT NOT NULL DEFAULT ''
                );
                CREATE TABLE mascot_packs (
                    pack_id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    author TEXT NOT NULL DEFAULT '',
                    version TEXT NOT NULL DEFAULT '1.0.0',
                    min_client_version TEXT NOT NULL DEFAULT '0.31.3-mascot.1',
                    default_scale REAL NOT NULL DEFAULT 1.0,
                    layout_json TEXT NOT NULL,
                    assets_json TEXT NOT NULL,
                    sha256 TEXT NOT NULL,
                    bytes_size INTEGER NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                INSERT INTO mascot_packs VALUES (
                    'old-cat', '旧猫', '', '', '1.0.0', '0.31.3-mascot.1', 1.0,
                    '{}', '{"cradle_up":"data:image/png;base64,iVBORw0KGgo="}',
                    'abc', 10, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'
                );
                """
            )
            conn.commit()
        finally:
            conn.close()

        migrated = DeviceAdminStore(legacy_db)
        try:
            listing = migrated.list_mascots()
            self.assertEqual(len(listing["packs"]), 1)
            self.assertEqual(listing["packs"][0]["animationCount"], 0)
            self.assertEqual(listing["packs"][0]["totalFrames"], 0)
            detail = migrated.get_mascot_pack("old-cat")
            self.assertNotIn("animations", detail)
        finally:
            migrated.close()

    def test_legacy_single_pk_mascot_assignments_migrates_to_composite_pk(self) -> None:
        legacy_db = os.path.join(self.tmpdir.name, "legacy_single_pk.db")
        win_dev = derive_device_id("W", "WIN-LEGACY-PK-001")
        conn = sqlite3.connect(legacy_db)
        try:
            conn.executescript(
                f"""
                CREATE TABLE devices (
                    device_id TEXT PRIMARY KEY,
                    platform TEXT NOT NULL,
                    first_seen_at TEXT NOT NULL,
                    last_seen_at TEXT NOT NULL,
                    app_version TEXT,
                    note TEXT NOT NULL DEFAULT ''
                );
                CREATE TABLE mascot_packs (
                    pack_id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    author TEXT NOT NULL DEFAULT '',
                    version TEXT NOT NULL DEFAULT '1.0.0',
                    min_client_version TEXT NOT NULL DEFAULT '0.31.3-mascot.1',
                    default_scale REAL NOT NULL DEFAULT 1.0,
                    layout_json TEXT NOT NULL,
                    assets_json TEXT NOT NULL,
                    animations_json TEXT NOT NULL DEFAULT '{{}}',
                    sha256 TEXT NOT NULL,
                    bytes_size INTEGER NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE mascot_assignments (
                    device_id TEXT PRIMARY KEY,
                    pack_id TEXT NOT NULL,
                    assigned_at TEXT NOT NULL,
                    note TEXT NOT NULL DEFAULT '',
                    FOREIGN KEY (device_id) REFERENCES devices(device_id),
                    FOREIGN KEY (pack_id) REFERENCES mascot_packs(pack_id) ON DELETE CASCADE
                );
                INSERT INTO devices VALUES (
                    '{win_dev}', 'windows', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z', '0.31.3-mascot.2', ''
                );
                INSERT INTO mascot_packs VALUES (
                    'pack-a', '可爱噜噜小助手', '', '', '1.0.0', '0.31.3-mascot.1', 1.0,
                    '{{}}', '{{"cradle_up":"data:image/png;base64,iVBORw0KGgo="}}', '{{}}',
                    'sha-a', 10, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'
                );
                INSERT INTO mascot_packs VALUES (
                    'pack-b', '小橘猫喵喵', '', '', '1.0.0', '0.31.3-mascot.1', 1.0,
                    '{{}}', '{{"cradle_up":"data:image/png;base64,iVBORw0KGgo="}}', '{{}}',
                    'sha-b', 10, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'
                );
                INSERT INTO mascot_assignments VALUES (
                    '{win_dev}', 'pack-a', '2026-01-02T00:00:00Z', 'migrated-note'
                );
                """
            )
            conn.commit()
        finally:
            conn.close()

        # First open migrates; second open verifies idempotency
        for _ in range(2):
            store = DeviceAdminStore(legacy_db)
            try:
                cols = {row[1]: row[5] for row in store._conn.execute("PRAGMA table_info(mascot_assignments)")}
                self.assertGreater(cols["device_id"], 0)
                self.assertGreater(cols["pack_id"], 0)
                listing = store.list_mascots()
                self.assertEqual(len(listing["assignments"]), 1)
                self.assertEqual(listing["assignments"][0]["deviceId"], win_dev)
                self.assertEqual(listing["assignments"][0]["packId"], "pack-a")
                self.assertEqual(listing["assignments"][0]["note"], "migrated-note")
            finally:
                store.close()

        # Now adding a second mascot to the same device keeps BOTH rows!
        store = DeviceAdminStore(legacy_db)
        try:
            res = store.assign_mascot(device_id=win_dev, platform="windows", pack_id="pack-b", note="second")
            self.assertEqual([m["packId"] for m in res["assignedMascots"]], ["pack-b", "pack-a"])
            dev_list = store.list_devices("", False, 0, 10)
            self.assertEqual(dev_list["total"], 1)
            self.assertEqual(len(dev_list["devices"]), 1)
            self.assertEqual([m["packId"] for m in dev_list["devices"][0]["assignedMascots"]], ["pack-b", "pack-a"])
        finally:
            store.close()

    def test_multi_mascot_assignment_selective_revoke_and_no_duplicate_devices(self) -> None:
        pack_a = self.sample_pack_payload(pack_id="lulu-helper")
        pack_a["name"] = "可爱噜噜小助手"
        pack_b = self.sample_pack_payload(pack_id="orange-cat", extra_bytes=24)
        pack_b["name"] = "小橘猫喵喵"
        self.assertEqual(self.request("POST", "/v1/admin/mascots", pack_a, self.admin_headers)[0], 201)
        self.assertEqual(self.request("POST", "/v1/admin/mascots", pack_b, self.admin_headers)[0], 201)

        win_dev = derive_device_id("W", "WIN-MULTI-001")
        self.request("POST", "/v1/client/mascot", {"deviceId": win_dev, "appVersion": "0.31.3-mascot.3"})

        # Assign A then B -> device owns BOTH B and A (newest first)
        status, res_a = self.request(
            "POST",
            "/v1/admin/mascots/assign",
            {"deviceId": win_dev, "packId": "lulu-helper", "note": "first"},
            self.admin_headers,
        )
        self.assertEqual(status, 200)
        self.assertEqual([m["packId"] for m in res_a["assignedMascots"]], ["lulu-helper"])

        status, res_b = self.request(
            "POST",
            "/v1/admin/mascots/assign",
            {"deviceId": win_dev, "packId": "orange-cat", "note": "second"},
            self.admin_headers,
        )
        self.assertEqual(status, 200)
        self.assertEqual([m["packId"] for m in res_b["assignedMascots"]], ["orange-cat", "lulu-helper"])

        # list_devices returns 1 device row (NO duplicates!) with both assignedMascots
        status, dev_list = self.request("GET", "/v1/admin/devices", headers=self.admin_headers)
        self.assertEqual(status, 200)
        self.assertEqual(dev_list["total"], 1)
        self.assertEqual(len(dev_list["devices"]), 1)
        dev = dev_list["devices"][0]
        self.assertEqual([m["packId"] for m in dev["assignedMascots"]], ["orange-cat", "lulu-helper"])
        self.assertEqual([m["packName"] for m in dev["assignedMascots"]], ["小橘猫喵喵", "可爱噜噜小助手"])
        # Backward-compatible legacy fields reflect latest assigned mascot
        self.assertEqual(dev["assignedMascotPackId"], "orange-cat")
        self.assertEqual(dev["assignedMascotName"], "小橘猫喵喵")

        # list_mascots reports accurate assignedCount and both assignment rows
        status, mascot_list = self.request("GET", "/v1/admin/mascots", headers=self.admin_headers)
        self.assertEqual(status, 200)
        counts = {p["packId"]: p["assignedCount"] for p in mascot_list["packs"]}
        self.assertEqual(counts, {"lulu-helper": 1, "orange-cat": 1})
        self.assertEqual(len(mascot_list["assignments"]), 2)
        self.assertEqual([a["packId"] for a in mascot_list["assignments"]], ["orange-cat", "lulu-helper"])

        # Selective revoke of ONLY pack B leaves pack A completely untouched!
        status, rev_b = self.request(
            "POST",
            "/v1/admin/mascots/assign",
            {"deviceId": win_dev, "packId": None, "revokePackId": "orange-cat"},
            self.admin_headers,
        )
        self.assertEqual(status, 200)
        self.assertIsNone(rev_b["assignment"])
        self.assertEqual(rev_b["revokedPackId"], "orange-cat")
        self.assertEqual(rev_b["revokedCount"], 1)
        self.assertEqual([m["packId"] for m in rev_b["assignedMascots"]], ["lulu-helper"])

        status, dev_list2 = self.request("GET", "/v1/admin/devices", headers=self.admin_headers)
        self.assertEqual(status, 200)
        self.assertEqual([m["packId"] for m in dev_list2["devices"][0]["assignedMascots"]], ["lulu-helper"])
        self.assertEqual(dev_list2["devices"][0]["assignedMascotPackId"], "lulu-helper")
        self.assertEqual(dev_list2["devices"][0]["assignedMascotName"], "可爱噜噜小助手")

        # Audit log records mascot_revoked with packId
        conn = sqlite3.connect(self.db_path)
        try:
            audit_rows = conn.execute(
                "SELECT action, detail_json FROM audit_log WHERE action = 'mascot_revoked'"
            ).fetchall()
        finally:
            conn.close()
        self.assertEqual(len(audit_rows), 1)
        self.assertEqual(json.loads(audit_rows[0][1])["packId"], "orange-cat")

        # action="revoke" with revokePackId also works cleanly
        self.request(
            "POST",
            "/v1/admin/mascots/assign",
            {"deviceId": win_dev, "packId": "orange-cat"},
            self.admin_headers,
        )
        status, rev_action = self.request(
            "POST",
            "/v1/admin/mascots/assign",
            {"deviceId": win_dev, "action": "revoke", "revokePackId": "lulu-helper"},
            self.admin_headers,
        )
        self.assertEqual(status, 200)
        self.assertEqual(rev_action["revokedPackId"], "lulu-helper")
        self.assertEqual([m["packId"] for m in rev_action["assignedMascots"]], ["orange-cat"])

        # Legacy revoke-all removes everything
        status, rev_all = self.request(
            "POST",
            "/v1/admin/mascots/assign",
            {"deviceId": win_dev, "packId": None},
            self.admin_headers,
        )
        self.assertEqual(status, 200)
        self.assertEqual(rev_all["revokedCount"], 1)
        self.assertEqual(rev_all["assignedMascots"], [])

    def test_multi_pack_client_sync_with_cached_digests(self) -> None:
        pack_a = self.sample_pack_payload(pack_id="pack-alpha", extra_bytes=16)
        pack_a["name"] = "阿尔法玩偶"
        pack_b = self.sample_pack_payload(pack_id="pack-beta", extra_bytes=32)
        pack_b["name"] = "贝塔玩偶"
        status, created_a = self.request("POST", "/v1/admin/mascots", pack_a, self.admin_headers)
        self.assertEqual(status, 201)
        sha_a = created_a["pack"]["sha256"]
        status, created_b = self.request("POST", "/v1/admin/mascots", pack_b, self.admin_headers)
        self.assertEqual(status, 201)
        sha_b = created_b["pack"]["sha256"]

        win_dev = derive_device_id("W", "WIN-SYNC-MULTI-001")
        self.request("POST", "/v1/client/mascot", {"deviceId": win_dev, "appVersion": "0.31.3-mascot.3"})
        self.request("POST", "/v1/admin/mascots/assign", {"deviceId": win_dev, "packId": "pack-alpha"}, self.admin_headers)
        self.request("POST", "/v1/admin/mascots/assign", {"deviceId": win_dev, "packId": "pack-beta"}, self.admin_headers)

        # Invalid cachedDigests rejected cleanly
        status, err = self.request(
            "POST",
            "/v1/client/mascot",
            {"deviceId": win_dev, "appVersion": "0.31.3-mascot.3", "cachedDigests": ["not-a-dict"]},
        )
        self.assertEqual(status, 400)
        self.assertEqual(err["error"], "invalid_cached_digests")

        # Initial sync without cachedDigests returns full payloads for both packs (newest first: beta, alpha)
        status, sync1 = self.request(
            "POST",
            "/v1/client/mascot",
            {"deviceId": win_dev, "appVersion": "0.31.3-mascot.3"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(sync1["assigned"], True)
        self.assertEqual(sync1["allUnchanged"], False)
        self.assertEqual(sync1["assignedPackIds"], ["pack-beta", "pack-alpha"])
        self.assertEqual(sync1["latestAssignedPackId"], "pack-beta")
        self.assertEqual(sync1["packId"], "pack-beta")
        self.assertEqual(sync1["sha256"], sha_b)
        self.assertEqual(sync1["unchanged"], False)
        self.assertEqual(sync1["pack"]["packId"], "pack-beta")
        self.assertEqual(len(sync1["packs"]), 2)
        self.assertEqual(sync1["packs"][0]["packId"], "pack-beta")
        self.assertEqual(sync1["packs"][0]["unchanged"], False)
        self.assertEqual(sync1["packs"][0]["pack"]["name"], "贝塔玩偶")
        self.assertEqual(sync1["packs"][1]["packId"], "pack-alpha")
        self.assertEqual(sync1["packs"][1]["unchanged"], False)
        self.assertEqual(sync1["packs"][1]["pack"]["name"], "阿尔法玩偶")

        # Partial cache: alpha cached, beta new -> alpha unchanged (pack: None), beta full payload
        status, sync2 = self.request(
            "POST",
            "/v1/client/mascot",
            {"deviceId": win_dev, "appVersion": "0.31.3-mascot.3", "cachedDigests": {"pack-alpha": sha_a}},
        )
        self.assertEqual(status, 200)
        self.assertEqual(sync2["allUnchanged"], False)
        self.assertEqual(sync2["assignedPackIds"], ["pack-beta", "pack-alpha"])
        by_pack = {entry["packId"]: entry for entry in sync2["packs"]}
        self.assertEqual(by_pack["pack-alpha"]["unchanged"], True)
        self.assertIsNone(by_pack["pack-alpha"]["pack"])
        self.assertEqual(by_pack["pack-beta"]["unchanged"], False)
        self.assertEqual(by_pack["pack-beta"]["pack"]["packId"], "pack-beta")

        # Full cache: both alpha and beta cached -> allUnchanged: True, all pack: None
        status, sync3 = self.request(
            "POST",
            "/v1/client/mascot",
            {
                "deviceId": win_dev,
                "appVersion": "0.31.3-mascot.3",
                "cachedDigests": {"pack-alpha": sha_a, "pack-beta": sha_b},
            },
        )
        self.assertEqual(status, 200)
        self.assertEqual(sync3["assigned"], True)
        self.assertEqual(sync3["allUnchanged"], True)
        self.assertEqual(sync3["unchanged"], True)
        self.assertIsNone(sync3["pack"])
        for entry in sync3["packs"]:
            self.assertEqual(entry["unchanged"], True)
            self.assertIsNone(entry["pack"])

        # Updating alpha layout invalidates ONLY alpha digest
        status, upd_a = self.request(
            "POST",
            "/v1/admin/mascots/pack-alpha/layout",
            {"defaultScale": 1.25, "layout": {"offsetX": 6, "offsetY": -4}},
            self.admin_headers,
        )
        self.assertEqual(status, 200)
        new_sha_a = upd_a["pack"]["sha256"]
        self.assertNotEqual(new_sha_a, sha_a)

        status, sync4 = self.request(
            "POST",
            "/v1/client/mascot",
            {
                "deviceId": win_dev,
                "appVersion": "0.31.3-mascot.3",
                "cachedDigests": {"pack-alpha": sha_a, "pack-beta": sha_b},
            },
        )
        self.assertEqual(status, 200)
        self.assertEqual(sync4["allUnchanged"], False)
        by_pack4 = {entry["packId"]: entry for entry in sync4["packs"]}
        self.assertEqual(by_pack4["pack-beta"]["unchanged"], True)
        self.assertIsNone(by_pack4["pack-beta"]["pack"])
        self.assertEqual(by_pack4["pack-alpha"]["unchanged"], False)
        self.assertEqual(by_pack4["pack-alpha"]["sha256"], new_sha_a)
        self.assertEqual(by_pack4["pack-alpha"]["pack"]["defaultScale"], 1.25)

        # Revoking beta removes it from assignedPackIds while alpha remains cached
        self.request(
            "POST",
            "/v1/admin/mascots/assign",
            {"deviceId": win_dev, "packId": None, "revokePackId": "pack-beta"},
            self.admin_headers,
        )
        status, sync5 = self.request(
            "POST",
            "/v1/client/mascot",
            {
                "deviceId": win_dev,
                "appVersion": "0.31.3-mascot.3",
                "cachedDigests": {"pack-alpha": new_sha_a, "pack-beta": sha_b},
            },
        )
        self.assertEqual(status, 200)
        self.assertEqual(sync5["assignedPackIds"], ["pack-alpha"])
        self.assertEqual(sync5["latestAssignedPackId"], "pack-alpha")
        self.assertEqual(sync5["allUnchanged"], True)
        self.assertEqual(len(sync5["packs"]), 1)
        self.assertEqual(sync5["packs"][0]["unchanged"], True)
        self.assertIsNone(sync5["packs"][0]["pack"])


class MascotAdminBridgeTests(unittest.TestCase):
    """End-to-end test of website/feedback-server.py mascot bridge against DeviceAdminServer."""

    @classmethod
    def setUpClass(cls) -> None:
        cls._injected_stubs = []
        if "pymysql" not in sys.modules:
            pymysql_mod = types.ModuleType("pymysql")
            pymysql_mod.MySQLError = Exception
            pymysql_mod.connections = types.SimpleNamespace(Connection=object)
            cursors_mod = types.ModuleType("pymysql.cursors")
            cursors_mod.DictCursor = object
            sys.modules["pymysql"] = pymysql_mod
            sys.modules["pymysql.cursors"] = cursors_mod
            cls._injected_stubs = ["pymysql", "pymysql.cursors"]

        repo_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
        feedback_path = os.path.join(repo_root, "website", "feedback-server.py")
        spec = importlib.util.spec_from_file_location("feedback_server_for_mascot_test", feedback_path)
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        cls.feedback_mod = mod

    @classmethod
    def tearDownClass(cls) -> None:
        for name in cls._injected_stubs:
            sys.modules.pop(name, None)

    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmpdir.name, "bridge.db")
        self.admin_token = "bridge-admin-token-0123456789abcdef0123456789"
        self.store = DeviceAdminStore(self.db_path)
        self.device_server = DeviceAdminServer(("127.0.0.1", 0), store=self.store, admin_token=self.admin_token)
        self.device_port = self.device_server.server_address[1]
        self.device_thread = threading.Thread(target=self.device_server.serve_forever, daemon=True)
        self.device_thread.start()

        api = self.feedback_mod
        self.session_ver = "mascot-bridge-session"

        class BridgeHandler(api.FeedbackHandler):
            def is_admin_authenticated(handler_self, conn=None):
                return api.verify_admin_token(handler_self.get_admin_cookie(), self.session_ver)

        self.web_server = api.ThreadingHTTPServer(("127.0.0.1", 0), BridgeHandler)
        self.web_port = self.web_server.server_address[1]
        self.web_thread = threading.Thread(target=self.web_server.serve_forever, daemon=True)
        self.web_thread.start()

        self._old_port = os.environ.get("TCUBE_MANAGE_PORT")
        self._old_token = os.environ.get("TCUBE_MANAGE_ADMIN_TOKEN")
        os.environ["TCUBE_MANAGE_PORT"] = str(self.device_port)
        os.environ["TCUBE_MANAGE_ADMIN_TOKEN"] = self.admin_token
        self.cookie = api.ADMIN_COOKIE_NAME + "=" + api.sign_admin_token(self.session_ver)

    def tearDown(self) -> None:
        if self._old_port is None:
            os.environ.pop("TCUBE_MANAGE_PORT", None)
        else:
            os.environ["TCUBE_MANAGE_PORT"] = self._old_port
        if self._old_token is None:
            os.environ.pop("TCUBE_MANAGE_ADMIN_TOKEN", None)
        else:
            os.environ["TCUBE_MANAGE_ADMIN_TOKEN"] = self._old_token
        self.web_server.shutdown()
        self.web_server.server_close()
        self.device_server.shutdown()
        self.device_server.server_close()
        self.store.close()
        self.tmpdir.cleanup()

    def bridge_request(self, method: str, subpath: str, body=None, auth: bool = True, origin: str = "https://tcube.gd306.cn"):
        data = None if body is None else json.dumps(body).encode("utf-8")
        headers = {"X-TCube-Admin": "1", "Origin": origin}
        if data is not None:
            headers["Content-Type"] = "application/json"
        if auth:
            headers["Cookie"] = self.cookie
        url = f"http://127.0.0.1:{self.web_port}/api/feedback/admin/manage/{subpath}"
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read().decode("utf-8"))

    def test_mascot_bridge_routes_and_limits(self) -> None:
        # Unauthenticated blocked
        status, _ = self.bridge_request("GET", "mascots", auth=False)
        self.assertEqual(status, 401)

        # Invalid Origin blocked on mutation
        pack_body = {
            "packId": "bridge-cat",
            "name": "桥接测试猫",
            "version": "1.0.0",
            "defaultScale": 1.0,
            "layout": {"cradle_up": {"dx": 0, "dy": 0}},
            "assets": make_valid_assets(extra_bytes=12 * 1024),  # > 32 KiB total JSON
        }
        status, _ = self.bridge_request("POST", "mascots", pack_body, origin="https://evil.invalid")
        self.assertEqual(status, 403)

        # Disallowed subpaths blocked with 404
        status, _ = self.bridge_request("GET", "mascots/bridge-cat/layout")
        self.assertEqual(status, 404)
        status, _ = self.bridge_request("POST", "mascots/bridge-cat", {})
        self.assertEqual(status, 404)

        # POST mascots allows > 32 KiB body up to 2.5 MiB
        status, created = self.bridge_request("POST", "mascots", pack_body)
        self.assertEqual(status, 201)
        self.assertEqual(created["pack"]["packId"], "bridge-cat")

        # GET mascots and GET mascots/<packId>
        status, listing = self.bridge_request("GET", "mascots")
        self.assertEqual(status, 200)
        self.assertEqual(len(listing["packs"]), 1)

        status, detail = self.bridge_request("GET", "mascots/bridge-cat")
        self.assertEqual(status, 200)
        self.assertEqual(set(detail["pack"]["assets"].keys()), set(MASCOT_REQUIRED_POSES))

        # POST mascots/<packId>/layout
        status, upd = self.bridge_request(
            "POST",
            "mascots/bridge-cat/layout",
            {"defaultScale": 1.2, "layout": {"cradle_up": {"dx": 2, "dy": -4}}},
        )
        self.assertEqual(status, 200)
        self.assertNotEqual(upd["pack"]["sha256"], created["pack"]["sha256"])

        # Register eligible Windows device directly on device server and assign via bridge
        win_dev = derive_device_id("W", "BRIDGE-WIN-001")
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.device_port}/v1/client/mascot",
            data=json.dumps({"deviceId": win_dev, "appVersion": "0.31.3-mascot.1"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as r:
            self.assertEqual(r.status, 200)

        status, assigned = self.bridge_request(
            "POST",
            "mascots/assign",
            {"deviceId": win_dev, "packId": "bridge-cat", "note": "via bridge"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(assigned["assignment"]["packId"], "bridge-cat")

        # Non-upload mascot route keeps 32 KiB limit
        status, err = self.bridge_request(
            "POST",
            "mascots/assign",
            {"deviceId": win_dev, "packId": "bridge-cat", "note": "a" * (33 * 1024)},
        )
        self.assertEqual(status, 413)
        self.assertEqual(err["error"], "payload_too_large")

        # POST mascots/<packId>/delete
        status, deleted = self.bridge_request("POST", "mascots/bridge-cat/delete", {})
        self.assertEqual(status, 200)
        self.assertEqual(deleted, {"ok": True, "deleted": True})


if __name__ == "__main__":
    unittest.main()
