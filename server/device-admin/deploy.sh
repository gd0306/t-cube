#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ADMIN_DIR="$ROOT/server/device-admin"
TCUBE_SITE_HOST="${TCUBE_SITE_HOST:?Set TCUBE_SITE_HOST to the authorized SSH target}"
DEPLOY_ID="$(date +%Y%m%d-%H%M%S)-$(openssl rand -hex 4)"
STAGE="$ROOT/.build/device-admin/package-$DEPLOY_ID"

mkdir -p "$STAGE"
cp "$ADMIN_DIR/console.html" "$STAGE/console.html"
cp "$ADMIN_DIR/device_admin_server.py" "$STAGE/device_admin_server.py"
cp "$ADMIN_DIR/t-cube-manage.service" "$STAGE/t-cube-manage.service"
cp "$ADMIN_DIR/nginx-device-admin.conf" "$STAGE/nginx-device-admin.conf"
chmod 755 "$STAGE/device_admin_server.py"
chmod 644 "$STAGE/t-cube-manage.service" "$STAGE/nginx-device-admin.conf"

COPYFILE_DISABLE=1 tar -czf "$STAGE.tar.gz" -C "$STAGE" console.html device_admin_server.py t-cube-manage.service nginx-device-admin.conf
ARCHIVE_SHA="$(shasum -a 256 "$STAGE.tar.gz" | cut -d ' ' -f 1)"

SSH_ARGS=(-o BatchMode=yes -o ControlMaster=no -o ControlPath=none -o ConnectTimeout=20)
if [[ -n "${TCUBE_SITE_INTERFACE:-}" ]]; then
    SSH_ARGS+=(-o "ProxyCommand=nc -b $TCUBE_SITE_INTERFACE -w 25 %h %p")
fi

scp "${SSH_ARGS[@]}" "$STAGE.tar.gz" "${TCUBE_SITE_HOST}:/tmp/t-cube-manage-$DEPLOY_ID.tar.gz"
ssh "${SSH_ARGS[@]}" "${TCUBE_SITE_HOST}" "bash -s -- '$DEPLOY_ID' '$ARCHIVE_SHA'" <<'REMOTE'
set -euo pipefail
DEPLOY_ID="$1"
EXPECTED_SHA="$2"

exec 9>/run/lock/t-cube-manage-deploy.lock
flock -n 9

ARCHIVE="/tmp/t-cube-manage-$DEPLOY_ID.tar.gz"
ACTUAL_SHA="$(sha256sum "$ARCHIVE" | cut -d ' ' -f 1)"
test "$ACTUAL_SHA" = "$EXPECTED_SHA"

BACKUP="/var/backups/t-cube-manage/$DEPLOY_ID"
INCOMING="$BACKUP/incoming"
mkdir -p "$INCOMING" /opt/t-cube-manage /var/lib/t-cube-manage /etc/t-cube-manage
chmod 700 /etc/t-cube-manage
if ! id -u tcube >/dev/null 2>&1; then
    NOLOGIN="$(command -v nologin || echo /sbin/nologin)"
    useradd --system --no-create-home --shell "$NOLOGIN" tcube
fi
tar -xzf "$ARCHIVE" -C "$INCOMING"
test -s "$INCOMING/device_admin_server.py"
test -s "$INCOMING/console.html"
test -s "$INCOMING/t-cube-manage.service"
test -s "$INCOMING/nginx-device-admin.conf"

if ! test -s /etc/nginx/t-cube-site.conf || ! grep -Eq 'listen[[:space:]]+443[[:space:]]+ssl' /etc/nginx/t-cube-site.conf; then
    printf 'HTTPS vhost /etc/nginx/t-cube-site.conf is not active yet.\n' >&2
    exit 1
fi

# Generate a strong random admin token once on first deploy if /etc/t-cube-manage/env does not exist.
if ! test -s /etc/t-cube-manage/env; then
    TOKEN="$(openssl rand -hex 32)"
    umask 077
    cat > /etc/t-cube-manage/env <<EOF
TCUBE_MANAGE_HOST=127.0.0.1
TCUBE_MANAGE_PORT=8790
TCUBE_MANAGE_DB_PATH=/var/lib/t-cube-manage/device-admin.db
TCUBE_MANAGE_ADMIN_TOKEN=${TOKEN}
TCUBE_MANAGE_TRUST_PROXY=true
EOF
    chmod 600 /etc/t-cube-manage/env
    printf 'GENERATED_NEW_ADMIN_ENV /etc/t-cube-manage/env\n'
fi

# Ensure nginx site config includes /etc/nginx/t-cube-device-admin*.conf;
if ! grep -Fq 't-cube-device-admin' /etc/nginx/t-cube-site.conf; then
    cp -a /etc/nginx/t-cube-site.conf "$BACKUP/t-cube-site.conf"
    sed -i '/t-cube-clipboard-sync/a\    include /etc/nginx/t-cube-device-admin*.conf;' /etc/nginx/t-cube-site.conf
fi

# Capture a consistent backup including committed WAL changes before migration.
if test -s /etc/t-cube-manage/env; then
    /usr/bin/python3 - "$BACKUP" <<'PYBACKUP'
import os, sqlite3, subprocess, sys
with open("/etc/t-cube-manage/env") as env:
    db = next((line.split("=", 1)[1].strip() for line in env
               if line.startswith("TCUBE_MANAGE_DB_PATH=")), "/var/lib/t-cube-manage/device-admin.db")
if os.path.isfile(db):
    os.umask(0o077)
    target = sys.argv[1] + "/device-admin.db"
    subprocess.run(["/usr/bin/sqlite3", db, ".backup " + target], check=True)
    with sqlite3.connect(target) as dst:
        if dst.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise RuntimeError("Database backup failed integrity check")
    print("Verified SQLite backup")
PYBACKUP
fi

SERVICE_NAME=t-cube-manage.service
TARGET_PAGE=/opt/t-cube-manage/console.html
TARGET_SCRIPT=/opt/t-cube-manage/device_admin_server.py
TARGET_UNIT="/etc/systemd/system/$SERVICE_NAME"
TARGET_NGINX=/etc/nginx/t-cube-device-admin.conf

for path in "$TARGET_SCRIPT" "$TARGET_PAGE" "$TARGET_UNIT" "$TARGET_NGINX"; do
    if test -e "$path"; then
        cp -a "$path" "$BACKUP/$(basename "$path")"
    fi
done

was_active=false
was_enabled=false
if systemctl is-active --quiet "$SERVICE_NAME"; then was_active=true; fi
if systemctl is-enabled --quiet "$SERVICE_NAME"; then was_enabled=true; fi

rollback() {
    local result=$?
    test "$result" -ne 0 || return 0
    set +e
    printf 'Device admin deployment failed. Restoring previous service and nginx config.\n' >&2
    rm -f "$TARGET_PAGE.next-$DEPLOY_ID" "$TARGET_SCRIPT.next-$DEPLOY_ID" "$TARGET_UNIT.next-$DEPLOY_ID" "$TARGET_NGINX.next-$DEPLOY_ID"
    systemctl stop "$SERVICE_NAME" 2>/dev/null
    if ! $was_enabled; then systemctl disable "$SERVICE_NAME" 2>/dev/null; fi
    for path in "$TARGET_SCRIPT" "$TARGET_PAGE" "$TARGET_UNIT" "$TARGET_NGINX"; do
        prev="$BACKUP/$(basename "$path")"
        if test -e "$prev"; then
            cp -a "$prev" "$path"
        else
            rm -f "$path"
        fi
    done
    if test -e "$BACKUP/t-cube-site.conf"; then
        cp -a "$BACKUP/t-cube-site.conf" /etc/nginx/t-cube-site.conf
    fi
    systemctl daemon-reload
    if $was_active; then systemctl start "$SERVICE_NAME"; fi
    if nginx -t; then nginx -s reload; fi
    return "$result"
}
trap rollback EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

install -m 644 "$INCOMING/console.html" "$TARGET_PAGE.next-$DEPLOY_ID"
mv -Tf "$TARGET_PAGE.next-$DEPLOY_ID" "$TARGET_PAGE"

install -m 755 "$INCOMING/device_admin_server.py" "$TARGET_SCRIPT.next-$DEPLOY_ID"
mv -Tf "$TARGET_SCRIPT.next-$DEPLOY_ID" "$TARGET_SCRIPT"

install -m 644 "$INCOMING/t-cube-manage.service" "$TARGET_UNIT.next-$DEPLOY_ID"
mv -Tf "$TARGET_UNIT.next-$DEPLOY_ID" "$TARGET_UNIT"

install -m 644 "$INCOMING/nginx-device-admin.conf" "$TARGET_NGINX.next-$DEPLOY_ID"
mv -Tf "$TARGET_NGINX.next-$DEPLOY_ID" "$TARGET_NGINX"

chown -R tcube:tcube /var/lib/t-cube-manage
chmod 750 /var/lib/t-cube-manage
nginx -t
systemctl daemon-reload
systemctl restart "$SERVICE_NAME"
nginx -s reload

ready=false
for attempt in {1..15}; do
    if curl -fsS --max-time 5 http://127.0.0.1:8790/v1/health > "$BACKUP/local-health.json" 2>"$BACKUP/health.err" &&
        curl -fsS --max-time 5 --resolve 'tcube.gd306.cn:443:127.0.0.1' https://tcube.gd306.cn/api/manage/v1/health > "$BACKUP/https-health.json" 2>>"$BACKUP/health.err" &&
        test "$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 --resolve 'tcube.gd306.cn:443:127.0.0.1' https://tcube.gd306.cn/api/manage/v1/admin/devices)" = "404" &&
        curl -fsS --max-time 5 --resolve 'tcube.gd306.cn:443:127.0.0.1' -L https://tcube.gd306.cn/manage/ > "$BACKUP/console-check.html" 2>>"$BACKUP/health.err" &&
        grep -q 'id="login-form"' "$BACKUP/console-check.html" &&
        /usr/bin/python3 -c 'import json,sys; d=json.load(sys.stdin); sys.exit(not (d.get("ok") is True and d.get("version") == 1))' < "$BACKUP/https-health.json"; then
        ready=true
        break
    fi
    sleep 1
done

if ! $ready; then
    cat "$BACKUP/health.err" >&2
    printf 'Device admin health check failed.\n' >&2
    exit 1
fi

systemctl enable "$SERVICE_NAME"
systemctl is-active --quiet "$SERVICE_NAME"

trap - EXIT INT TERM
rm -f "$ARCHIVE"
sha256sum "$TARGET_SCRIPT" "$TARGET_PAGE" "$TARGET_UNIT" "$TARGET_NGINX"
printf 'DEPLOYED_DEVICE_ADMIN %s\n' "$DEPLOY_ID"
REMOTE

printf '%s\n' "$DEPLOY_ID" > "$ROOT/.build/device-admin/deploy-id"
