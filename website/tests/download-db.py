"""Run against a disposable MySQL socket with an empty tcube_feedback schema."""
import importlib.util
import json
import sys
import threading
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError

import pymysql

root = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("feedback", root / "feedback-server.py")
api = importlib.util.module_from_spec(spec)
spec.loader.exec_module(api)
api.RELEASE_PATH = root / "release.json"
version = json.loads(api.RELEASE_PATH.read_text())["version"]
api.get_connection = lambda: pymysql.connect(
    unix_socket=sys.argv[1], user="root", database="tcube_feedback",
    cursorclass=pymysql.cursors.DictCursor)
api.migrate_feedback_schema()
api.migrate_feedback_schema()
with api.get_connection() as db:
    _, sv = api.read_admin_auth_state(db)
    with db.cursor() as cur:
        cur.execute("SELECT COUNT(*) AS n FROM download_clicks")
        assert cur.fetchone()["n"] == 0
cookie = api.ADMIN_COOKIE_NAME + "=" + api.sign_admin_token(sv)
server = api.ThreadingHTTPServer(("127.0.0.1", 0), api.FeedbackHandler)
threading.Thread(target=server.serve_forever, daemon=True).start()


def request(status, data=None, **headers):
    path = "/downloads" if data else "/admin/downloads"
    headers["Content-Type"] = "application/json"
    req = Request(f"http://127.0.0.1:{server.server_port}/api/feedback" + path,
                  data=json.dumps(data).encode() if data else None, headers=headers)
    try:
        response = urlopen(req, timeout=4)
    except HTTPError as exc:
        response = exc
    body = json.load(response)
    assert response.code == status, body
    return body


try:
    request(401)
    assert request(200, Cookie=cookie)["items"] == []
    click = dict(event_id="a"*32, platform="windows", version=version)
    request(403, click)
    request(403, click, Origin="https://example.org")
    request(400, dict(click, platform="linux"), Origin="https://tcube.gd306.cn")
    request(400, dict(click, version="999.999.999"), Origin="https://tcube.gd306.cn")
    request(200, click, Origin="https://tcube.gd306.cn")
    request(200, click, Origin="https://tcube.gd306.cn")
    request(200, dict(click, event_id="b"*32, platform="macos"), Origin="https://tcube.gd306.cn")
    with api.get_connection() as db:
        with db.cursor() as cur:
            for id_char, age in [("c", 600), ("d", 90000)]:
                cur.execute("INSERT INTO download_clicks VALUES (UNHEX(%s),UNIX_TIMESTAMP()-%s,'windows','0.0.1')",
                            (id_char*32, age))
        db.commit()
    api.invalidate_download_stats_cache()
    stats = request(200, Cookie=cookie)
    rows = stats["items"]
    assert sum(p["clicks"] for p in stats["trend"]) == 4
    assert all(0 <= p["day_index"] <= 6 for p in stats["trend"])
    assert len(rows) == 3
    assert sum(r["total"] for r in rows) == 4
    assert sum(r["hour"] for r in rows) == 3
    assert sum(r["recent"] for r in rows) == 2
    assert all(r["today"] == 1 for r in rows if r["app_version"] == version)
    print("Download API access, validation, deduplication and windows passed")
finally:
    server.shutdown()
    server.server_close()
