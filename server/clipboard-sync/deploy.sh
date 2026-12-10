#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SYNC_DIR="$ROOT/server/clipboard-sync"
TCUBE_SITE_HOST="${TCUBE_SITE_HOST:?Set TCUBE_SITE_HOST to the authorized SSH target}"
DEPLOY_ID="$(date +%Y%m%d-%H%M%S)-$(openssl rand -hex 4)"
STAGE="$ROOT/.build/clipboard-sync/package-$DEPLOY_ID"

mkdir -p "$STAGE"
cp "$SYNC_DIR/clipboard_sync_server.py" "$STAGE/clipboard_sync_server.py"
cp "$SYNC_DIR/t-cube-sync.service" "$STAGE/t-cube-sync.service"
cp "$SYNC_DIR/nginx-clipboard-sync.conf" "$STAGE/nginx-clipboard-sync.conf"
chmod 755 "$STAGE/clipboard_sync_server.py"
chmod 644 "$STAGE/t-cube-sync.service" "$STAGE/nginx-clipboard-sync.conf"

COPYFILE_DISABLE=1 tar -czf "$STAGE.tar.gz" -C "$STAGE" clipboard_sync_server.py t-cube-sync.service nginx-clipboard-sync.conf
ARCHIVE_SHA="$(shasum -a 256 "$STAGE.tar.gz" | cut -d ' ' -f 1)"

SSH_ARGS=(-o BatchMode=yes -o ControlMaster=no -o ControlPath=none -o ConnectTimeout=20)
if [[ -n "${TCUBE_SITE_INTERFACE:-}" ]]; then
    SSH_ARGS+=(-o "ProxyCommand=nc -b $TCUBE_SITE_INTERFACE -w 25 %h %p")
fi

scp "${SSH_ARGS[@]}" "$STAGE.tar.gz" "${TCUBE_SITE_HOST}:/tmp/t-cube-sync-$DEPLOY_ID.tar.gz"
ssh "${SSH_ARGS[@]}" "${TCUBE_SITE_HOST}" "bash -s -- '$DEPLOY_ID' '$ARCHIVE_SHA'" <<'REMOTE'
set -euo pipefail
DEPLOY_ID="$1"
EXPECTED_SHA="$2"

exec 9>/run/lock/t-cube-sync-deploy.lock
flock -n 9

ARCHIVE="/tmp/t-cube-sync-$DEPLOY_ID.tar.gz"
ACTUAL_SHA="$(sha256sum "$ARCHIVE" | cut -d ' ' -f 1)"
test "$ACTUAL_SHA" = "$EXPECTED_SHA"

BACKUP="/var/backups/t-cube-sync/$DEPLOY_ID"
INCOMING="$BACKUP/incoming"
mkdir -p "$INCOMING" /opt/t-cube-sync
tar -xzf "$ARCHIVE" -C "$INCOMING"
test -s "$INCOMING/clipboard_sync_server.py"
test -s "$INCOMING/t-cube-sync.service"
test -s "$INCOMING/nginx-clipboard-sync.conf"

if ! test -s /etc/nginx/t-cube-site.conf || ! grep -Eq 'listen[[:space:]]+443[[:space:]]+ssl' /etc/nginx/t-cube-site.conf; then
    printf 'HTTPS vhost /etc/nginx/t-cube-site.conf is not active yet. Enable HTTPS before deploying clipboard sync.\n' >&2
    exit 1
fi
if ! grep -Fq 't-cube-clipboard-sync' /etc/nginx/t-cube-site.conf; then
    printf 'Missing include /etc/nginx/t-cube-clipboard-sync*.conf; in /etc/nginx/t-cube-site.conf.\n' >&2
    exit 1
fi

SERVICE_NAME=t-cube-sync.service
TARGET_SCRIPT=/opt/t-cube-sync/clipboard_sync_server.py
TARGET_UNIT="/etc/systemd/system/$SERVICE_NAME"
TARGET_NGINX=/etc/nginx/t-cube-clipboard-sync.conf

for path in "$TARGET_SCRIPT" "$TARGET_UNIT" "$TARGET_NGINX"; do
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
    printf 'Clipboard sync deployment failed. Restoring previous relay service and nginx config.\n' >&2
    rm -f "$TARGET_SCRIPT.next-$DEPLOY_ID" "$TARGET_UNIT.next-$DEPLOY_ID" "$TARGET_NGINX.next-$DEPLOY_ID"
    systemctl stop "$SERVICE_NAME" 2>/dev/null
    if ! $was_enabled; then systemctl disable "$SERVICE_NAME" 2>/dev/null; fi
    for path in "$TARGET_SCRIPT" "$TARGET_UNIT" "$TARGET_NGINX"; do
        prev="$BACKUP/$(basename "$path")"
        if test -e "$prev"; then
            cp -a "$prev" "$path"
        else
            rm -f "$path"
        fi
    done
    systemctl daemon-reload
    if $was_active; then systemctl start "$SERVICE_NAME"; fi
    if nginx -t; then nginx -s reload; fi
    return "$result"
}
trap rollback EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

install -m 755 "$INCOMING/clipboard_sync_server.py" "$TARGET_SCRIPT.next-$DEPLOY_ID"
mv -Tf "$TARGET_SCRIPT.next-$DEPLOY_ID" "$TARGET_SCRIPT"

install -m 644 "$INCOMING/t-cube-sync.service" "$TARGET_UNIT.next-$DEPLOY_ID"
mv -Tf "$TARGET_UNIT.next-$DEPLOY_ID" "$TARGET_UNIT"

install -m 644 "$INCOMING/nginx-clipboard-sync.conf" "$TARGET_NGINX.next-$DEPLOY_ID"
mv -Tf "$TARGET_NGINX.next-$DEPLOY_ID" "$TARGET_NGINX"

nginx -t
systemctl daemon-reload
systemctl restart "$SERVICE_NAME"
nginx -s reload

ready=false
for attempt in {1..15}; do
    if curl -fsS --max-time 5 http://127.0.0.1:8789/v1/health > "$BACKUP/local-health.json" 2>"$BACKUP/health.err" &&
        curl -fsS --max-time 5 --resolve 'tcube.gd306.cn:443:127.0.0.1' https://tcube.gd306.cn/api/clipboard-sync/v1/health > "$BACKUP/https-health.json" 2>>"$BACKUP/health.err" &&
        /usr/local/bin/python3 -c 'import json,sys; d=json.load(sys.stdin); sys.exit(not (d.get("ok") is True and d.get("version") == 1))' < "$BACKUP/https-health.json"; then
        ready=true
        break
    fi
    sleep 1
done

if ! $ready; then
    cat "$BACKUP/health.err" >&2
    printf 'Clipboard sync relay health check failed.\n' >&2
    exit 1
fi

systemctl enable "$SERVICE_NAME"
systemctl is-active --quiet "$SERVICE_NAME"

trap - EXIT INT TERM
rm -f "$ARCHIVE"
sha256sum "$TARGET_SCRIPT" "$TARGET_UNIT" "$TARGET_NGINX"
printf 'DEPLOYED_CLIPBOARD_SYNC %s\n' "$DEPLOY_ID"
REMOTE

printf '%s\n' "$DEPLOY_ID" > "$ROOT/.build/clipboard-sync/deploy-id"
