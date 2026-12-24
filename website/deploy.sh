#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TCUBE_SITE_HOST="${TCUBE_SITE_HOST:?Set TCUBE_SITE_HOST to the authorized SSH target}"
DEPLOY_ID="$(date +%Y%m%d-%H%M%S)-$(openssl rand -hex 4)"
STAGE="$ROOT/.build/website/package-$DEPLOY_ID"
mkdir -p "$STAGE/public" "$STAGE/ops"
for file in index.html style.css app.js release.json feedback.html feedback.css feedback.js feedback-admin.html admin-devices.js admin-mascots.js feedback-admin.css feedback-admin.js; do cp "$ROOT/website/$file" "$STAGE/public/$file"; done
cp -R "$ROOT/website/assets" "$STAGE/public/assets"
cp "$ROOT/website/refresh-release.py" "$ROOT/website/t-cube-release-refresh.service" "$ROOT/website/t-cube-release-refresh.timer" "$ROOT/website/feedback-server.py" "$ROOT/website/t-cube-feedback.service" "$ROOT/website/feedback-schema.sql" "$STAGE/ops/"
cp "$ROOT/website/nginx/t-cube-site-https.conf" "$STAGE/ops/t-cube-site.conf"
cp "$ROOT/server/device-admin/nginx-device-admin.conf" "$STAGE/ops/t-cube-device-admin.conf"
find "$STAGE/public" -type f -exec chmod 644 {} +
find "$STAGE/public" -type d -exec chmod 755 {} +
COPYFILE_DISABLE=1 tar -czf "$STAGE.tar.gz" -C "$STAGE" public ops
ARCHIVE_SHA="$(shasum -a 256 "$STAGE.tar.gz" | cut -d ' ' -f 1)"
SSH_ARGS=(-o BatchMode=yes -o ControlMaster=no -o ControlPath=none -o ConnectTimeout=20)
if [[ -n "${TCUBE_SITE_INTERFACE:-}" ]]; then SSH_ARGS+=(-o "ProxyCommand=nc -b $TCUBE_SITE_INTERFACE -w 25 %h %p"); fi
scp "${SSH_ARGS[@]}" "$STAGE.tar.gz" "${TCUBE_SITE_HOST}:/tmp/t-cube-$DEPLOY_ID.tar.gz"
ssh "${SSH_ARGS[@]}" "${TCUBE_SITE_HOST}" "bash -s -- '$DEPLOY_ID' '$ARCHIVE_SHA'" <<'REMOTE'
set -euo pipefail
DEPLOY_ID="$1"; EXPECTED_SHA="$2"
exec 9>/run/lock/t-cube-deploy.lock
flock -n 9
ARCHIVE="/tmp/t-cube-$DEPLOY_ID.tar.gz"
ACTUAL_SHA="$(sha256sum "$ARCHIVE" | cut -d ' ' -f 1)"
test "$ACTUAL_SHA" = "$EXPECTED_SHA"
RELEASE="/var/www/t-cube/releases/$DEPLOY_ID"
mkdir -p "$RELEASE"
tar -xzf "$ARCHIVE" -C "$RELEASE"
if command -v restorecon >/dev/null 2>&1; then restorecon -R "$RELEASE/public"; fi
test -s "$RELEASE/public/index.html"
test -s "$RELEASE/public/feedback.html"
test -s "$RELEASE/public/feedback-admin.html"
test -s "$RELEASE/public/assets/social-preview.jpg"
test -s "$RELEASE/public/assets/nunito-sans-latin.woff2"
test -s "$RELEASE/public/assets/roboto-condensed-latin.woff2"
/usr/local/bin/python3 "$RELEASE/ops/refresh-release.py" --force --root "$RELEASE/public"
ORIGIN=https://tcube.gd306.cn
ACTIVE=/var/www/html/t-cube
BACKUP="/var/backups/t-cube-site/$DEPLOY_ID"
FEEDBACK_SERVICE=t-cube-feedback.service
REFRESH_TIMER=t-cube-release-refresh.timer
OPS_FILES=(
    /opt/t-cube-site/refresh-release.py
    /etc/systemd/system/t-cube-release-refresh.service
    /etc/systemd/system/t-cube-release-refresh.timer
    /opt/t-cube-feedback/feedback-server.py
    /opt/t-cube-feedback/feedback-schema.sql
    /etc/systemd/system/t-cube-feedback.service
    /etc/nginx/t-cube-site.conf
    /etc/nginx/t-cube-device-admin.conf
)

if ! test -s /etc/t-cube-feedback/env; then
    printf 'Missing feedback environment file /etc/t-cube-feedback/env. See website/README.md.\n' >&2
    exit 1
fi
if ! grep -Eq 'listen[[:space:]]+443[[:space:]]+ssl' /etc/nginx/t-cube-site.conf; then
    printf 'Enable HTTPS and the feedback API proxy before activating this release. See website/README.md.\n' >&2
    exit 1
fi
sed -i 's|http://tcube.gd306.cn/|https://tcube.gd306.cn/|g' "$RELEASE/public/index.html"
nginx -t
HOMEPAGE_BEFORE="$(sha256sum /var/www/html/index.html | cut -d ' ' -f 1)"
mkdir -p "$BACKUP/ops" /opt/t-cube-site /opt/t-cube-feedback
if test -L "$ACTIVE"; then
    cp -a "$ACTIVE" "$BACKUP/previous"
elif test -e "$ACTIVE" && ! test -d "$ACTIVE"; then
    printf 'Unexpected file at %s.\n' "$ACTIVE" >&2
    exit 1
fi
for path in "${OPS_FILES[@]}"; do
    if test -e "$path"; then cp -a "$path" "$BACKUP/ops/"; fi
done
feedback_was_active=false
timer_was_active=false
feedback_was_enabled=false
timer_was_enabled=false
if systemctl is-active --quiet "$FEEDBACK_SERVICE"; then feedback_was_active=true; fi
if systemctl is-active --quiet "$REFRESH_TIMER"; then timer_was_active=true; fi
if systemctl is-enabled --quiet "$FEEDBACK_SERVICE"; then feedback_was_enabled=true; fi
if systemctl is-enabled --quiet "$REFRESH_TIMER"; then timer_was_enabled=true; fi

rollback() {
    local result=$?
    test "$result" -ne 0 || return 0
    set +e
    printf 'Deployment failed. Restoring the previous product release and service files.\n' >&2
    if test -d "$BACKUP/previous-directory"; then
        if test -L "$ACTIVE"; then rm -f "$ACTIVE"; fi
        mv "$BACKUP/previous-directory" "$ACTIVE"
    elif test -L "$BACKUP/previous"; then
        cp -a "$BACKUP/previous" "$ACTIVE.rollback-$DEPLOY_ID"
        mv -Tf "$ACTIVE.rollback-$DEPLOY_ID" "$ACTIVE"
    elif test -L "$ACTIVE" && test "$(readlink "$ACTIVE")" = "$RELEASE/public"; then
        rm -f "$ACTIVE"
    fi
    rm -f "$ACTIVE.next-$DEPLOY_ID"

    systemctl stop "$FEEDBACK_SERVICE" "$REFRESH_TIMER" 2>/dev/null
    if ! $feedback_was_enabled; then systemctl disable "$FEEDBACK_SERVICE" 2>/dev/null; fi
    if ! $timer_was_enabled; then systemctl disable "$REFRESH_TIMER" 2>/dev/null; fi
    for path in "${OPS_FILES[@]}"; do
        previous="$BACKUP/ops/$(basename "$path")"
        if test -e "$previous"; then cp -a "$previous" "$path"; else rm -f "$path"; fi
    done
    nginx -t && nginx -s reload
    systemctl daemon-reload
    if $feedback_was_active; then systemctl start "$FEEDBACK_SERVICE"; fi
    if $timer_was_active; then systemctl start "$REFRESH_TIMER"; fi
    return "$result"
}
trap rollback EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if ! id -u tcube >/dev/null 2>&1; then
    NOLOGIN="$(command -v nologin || echo /sbin/nologin)"
    useradd --system --no-create-home --shell "$NOLOGIN" tcube
fi
install -m 644 "$RELEASE/ops/refresh-release.py" /opt/t-cube-site/refresh-release.py
install -m 644 "$RELEASE/ops/t-cube-release-refresh.service" /etc/systemd/system/t-cube-release-refresh.service
install -m 644 "$RELEASE/ops/$REFRESH_TIMER" "/etc/systemd/system/$REFRESH_TIMER"
install -m 755 "$RELEASE/ops/feedback-server.py" /opt/t-cube-feedback/feedback-server.py
install -m 644 "$RELEASE/ops/feedback-schema.sql" /opt/t-cube-feedback/feedback-schema.sql
install -m 644 "$RELEASE/ops/$FEEDBACK_SERVICE" "/etc/systemd/system/$FEEDBACK_SERVICE"
systemctl daemon-reload
systemctl restart "$FEEDBACK_SERVICE"

site_get() {
    curl -fsS --max-time 5 --resolve 'tcube.gd306.cn:443:127.0.0.1' "$ORIGIN$1"
}

ready=false
for attempt in {1..15}; do
    if site_get /api/feedback/health > "$BACKUP/feedback-health.json" 2>"$BACKUP/feedback-check.err" &&
        /usr/local/bin/python3 -c 'import json,sys; data=json.load(sys.stdin); sys.exit(not (data.get("ok") is True and data.get("schema") == 3))' < "$BACKUP/feedback-health.json"; then
        ready=true
        break
    fi
    sleep 1
done
if ! $ready; then
    cat "$BACKUP/feedback-check.err" >&2
    printf 'Feedback schema or HTTPS API proxy is not ready. See website/README.md.\n' >&2
    exit 1
fi
site_get '/api/feedback?limit=1' | /usr/local/bin/python3 -c 'import json,sys; data=json.load(sys.stdin); sys.exit(not (isinstance(data.get("items"), list) and isinstance(data.get("has_more"), bool)))'

if test -d "$ACTIVE" && ! test -L "$ACTIVE"; then mv "$ACTIVE" "$BACKUP/previous-directory"; fi
ln -s "$RELEASE/public" "$ACTIVE.next-$DEPLOY_ID"
mv -Tf "$ACTIVE.next-$DEPLOY_ID" "$ACTIVE"
# Only replace known repository-managed Nginx route templates. Preserve custom server edits.
upgrade_routes() {
    local name="$1"; shift
    local path="/etc/nginx/$name"
    if cmp -s "$path" "$RELEASE/ops/$name"; then return; fi
    local current matched=false
    current="$(sha256sum "$path" | cut -d ' ' -f 1)"
    for known in "$@"; do
        if [[ "$current" == "$known" ]]; then
            matched=true
            break
        fi
    done
    if ! $matched; then
        echo "Review local edits in $path before applying the admin routes" >&2
        return 1
    fi
    install -m 644 "$RELEASE/ops/$name" "$path"
}
upgrade_routes t-cube-site.conf \
    9a82e0ef16f14ed2eec7e49818f455f7e196d50500444a4be29c2a9268e37f36 \
    760fa172ff9bbb6eb2fd2dff423e110de01b72535db72a338c595fafd54eac01 \
    ee1d9d8cbb3099f8b6cbcbb8bd6ef94f0c4d0de9dcbf2ea5e53999be45417087 \
    706bd0e52dc8cf45154f72d705ce0a09dbf08771929b1ae4dce916a5f9125126
upgrade_routes t-cube-device-admin.conf \
    bdb5dc7384dcd19b4e0ddb4710bc08c4922e6fd61724bb35ccf4fcea753c2fb7 \
    bf3185852884a13698233a467612a2e2ec2d90cdc61d731eefe885e5ad780c51
nginx -t
nginx -s reload
for attempt in {1..10}; do
    if site_get /admin/ > "$BACKUP/feedback-admin.html" && cmp -s "$BACKUP/feedback-admin.html" "$ACTIVE/feedback-admin.html"; then break; fi
    sleep 1
done
site_get / > "$BACKUP/homepage.html"
cmp "$BACKUP/homepage.html" "$ACTIVE/index.html"
site_get /feedback.html > "$BACKUP/feedback.html"
cmp "$BACKUP/feedback.html" "$ACTIVE/feedback.html"
site_get /admin/ > "$BACKUP/feedback-admin.html"
cmp "$BACKUP/feedback-admin.html" "$ACTIVE/feedback-admin.html"
HOMEPAGE_AFTER="$(sha256sum /var/www/html/index.html | cut -d ' ' -f 1)"
test "$HOMEPAGE_BEFORE" = "$HOMEPAGE_AFTER"
systemctl enable "$FEEDBACK_SERVICE"
systemctl enable --now "$REFRESH_TIMER"
systemctl is-active --quiet "$FEEDBACK_SERVICE"
systemctl is-active --quiet "$REFRESH_TIMER"

trap - EXIT INT TERM
sha256sum "$ACTIVE/index.html" "$ACTIVE/style.css" "$ACTIVE/app.js"
printf 'DEPLOYED %s\nHOMEPAGE_SHA256 %s\n' "$RELEASE" "$HOMEPAGE_AFTER"
rm -f "$ARCHIVE"
REMOTE
printf '%s\n' "$DEPLOY_ID" > "$ROOT/.build/website/deploy-id"
