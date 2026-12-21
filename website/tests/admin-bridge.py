"""Exercise the real device API and the web admin bridge without production data."""
import importlib.util
import json
import os
from pathlib import Path
import secrets
import sys
import threading
from urllib.error import HTTPError
from urllib.request import Request, urlopen

root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root / "server/device-admin"))
from device_admin_server import DeviceAdminServer, DeviceAdminStore, derive_device_id

spec = importlib.util.spec_from_file_location("feedback", root / "website/feedback-server.py")
api = importlib.util.module_from_spec(spec)
spec.loader.exec_module(api)
token = secrets.token_hex(24)
store = DeviceAdminStore(":memory:")
version = "session-one"


class Handler(api.FeedbackHandler):
    def is_admin_authenticated(self, conn=None):
        return api.verify_admin_token(self.get_admin_cookie(), version)


with DeviceAdminServer(("127.0.0.1", 0), store=store, admin_token=token) as device, \
        api.ThreadingHTTPServer(("127.0.0.1", 0), Handler) as web:
    os.environ["TCUBE_MANAGE_PORT"] = str(device.server_port)
    os.environ["TCUBE_MANAGE_ADMIN_TOKEN"] = token
    for service in (device, web):
        threading.Thread(target=service.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{web.server_port}/api/feedback/admin/manage/"
    cookie = api.ADMIN_COOKIE_NAME + "=" + api.sign_admin_token(version)

    def call(path, status=200, body=None, auth=True, origin="https://tcube.gd306.cn"):
        headers = {"Content-Type": "application/json", "X-TCube-Admin": "1", "Origin": origin}
        if auth:
            headers["Cookie"] = cookie
        try:
            res = urlopen(Request(base + path, None if body is None else json.dumps(body).encode(), headers))
        except HTTPError as exc:
            res = exc
        raw = res.read()
        assert token.encode() not in raw
        assert res.status == status, (path, res.status)
        return json.loads(raw)

    try:
        target = derive_device_id("M", "demo")
        grant = dict(deviceId=target, type="draw_tickets", amount=10, idempotencyKey="test")
        call("devices", 401, auth=False)
        call("grants", 401, grant, auth=False)
        call("session", 404, {})
        call("grants", 403, grant, origin="https://other.invalid")
        assert call("devices")["total"] == 0
        result = call("grants", 201, grant)
        assert call("grants", body=grant)["idempotentReplay"]
        assert call("devices/" + target)["summary"]["pendingTickets"] == 10
        call("grants/" + result["grant"]["grantId"] + "/revoke", body={})
        assert call("devices/" + target)["summary"]["pendingTickets"] == 0
        reset = dict(deviceId=target, type="reset_collection", clearTickets=False, idempotencyKey="reset")
        call("grants", 400, reset)
        call("grants", 201, dict(reset, confirmation=target[-6:]))
        assert len(call("grants?status=pending")["grants"]) == 1
        # Verify CSRF guard on non-bridge admin mutation endpoints as well.
        admin_root = f"http://127.0.0.1:{web.server_port}/api/feedback/admin/"
        for method, endpoint, hdrs, payload in [
            ("POST", "logout", {"Cookie": cookie}, b""),
            ("POST", "logout", {"Cookie": cookie, "Origin": "https://other.invalid", "X-TCube-Admin": "1"}, b""),
            ("DELETE", "items/1", {"Cookie": cookie, "Origin": "https://tcube.gd306.cn"}, None),
            ("POST", "password", {"Cookie": cookie, "Content-Type": "application/json", "Origin": "https://tcube.gd306.cn"}, b"{}"),
        ]:
            try:
                urlopen(Request(admin_root + endpoint, data=payload, headers=hdrs, method=method))
                raise AssertionError(f"Expected 403 for {method} {endpoint}")
            except HTTPError as exc:
                assert exc.code == 403, (method, endpoint, exc.code)
        res = urlopen(Request(
            admin_root + "logout",
            data=b"",
            headers={"Cookie": cookie, "Origin": "https://tcube.gd306.cn", "X-TCube-Admin": "1"},
            method="POST",
        ))
        assert res.status == 200
        version = "session-two"
        call("devices", 401)
        print("Admin bridge permissions, idempotency, grant, revoke, reset, CSRF guard and session rotation passed")
    finally:
        web.shutdown()
        device.shutdown()
        store.close()
