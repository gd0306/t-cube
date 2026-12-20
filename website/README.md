# T-Cube product page

Chinese-first bilingual product website for https://tcube.gd306.cn/, with static pages and a separate feedback API.

- `index.html`, `style.css`, `app.js`: dependency-free page with keyboard material tabs, native image dialogs, remembered language selection, a keyboard-accessible system/light/dark theme switcher with a saved preference, and an interactive hero particle canvas.
- `copy.json`: reference bilingual copy inventory. It is not loaded by the page or included in deployment, and there is no automatic synchronization with `app.js`. Runtime translations are inline in `app.js` (`translations` and theme labels); update those and the matching default HTML text when changing visible copy, and keep this reference inventory aligned.
- `assets/`: actual native renders/UI captures from `docs/images/` and self-hosted Nunito Sans / Roboto Condensed fallbacks (OFL licenses included); installed Avenir Next / Avenir Next Condensed take priority.
- `release.json`: validated latest stable release with platform installers, sizes and checksums.
- `refresh-release.py`: credential-free GitHub stable-release refresh; rejects incomplete releases and keeps previous valid files if fetching or validation fails. Atomically updates JSON and the HTML's no-JavaScript fallback links.
- `t-cube-release-refresh.*`: hourly systemd refresh on the maintainer's existing server; not a browser background task.
- `feedback.html`, `feedback-admin.html`, and their CSS/JS: the public suggestion wall and the maintainer console. Only authenticated API calls can read private feedback details or change records.
- `feedback-server.py`, `feedback-schema.sql`, `t-cube-feedback.service`: the loopback Python API, MySQL bootstrap schema, and systemd unit.
- `deploy.sh`: deploy the public site, feedback service, and release-refresh tooling.
- `nginx/`, `configure-domain.sh`: dedicated-domain routing templates and HTTP bootstrap.
- `prepare-https.sh`, `enable-https.sh`: stage TLS configuration and install the server activation helper, then enable HTTPS after certificates are supplied.

The interactive result card at `#ai` uses fixed bilingual examples. It keeps edits in page memory for each language and action. It never reads the clipboard or calls a model. Only **Copy result** writes to the clipboard. If the browser blocks access, the text stays editable for manual copying.

With the Windows workspace dev dependencies and Chrome installed, run `node website/tests/ai-browser.cjs` to check the sample, language changes, keyboard access, clipboard fallback, layout and download links. The test replaces the clipboard with an in-memory stub. Set `TCUBE_SITE_SCREENSHOTS` to an output directory to capture desktop and mobile examples.

Preview:

```bash
python3 -m http.server 8765 --bind 127.0.0.1 --directory website
```

`deploy.sh` packages the product and feedback HTML/CSS/JS, `release.json`, and `assets/` in each release's `public/` directory. Server tools and units travel separately in `ops/`. The refresh script is installed to `/opt/t-cube-site/refresh-release.py`, the feedback API and bootstrap schema to `/opt/t-cube-feedback/`, and the units to `/etc/systemd/system/`. Keep server environment files outside both directories and the repository.

Releases live under `/var/www/t-cube/releases/`; `/var/www/html/t-cube` selects the active release's `public/` directory. Prior releases and the existing domain homepage remain intact. Deployment and verification evidence is kept under ignored `.build/website/`.

After configuring the feedback service and HTTPS as described below, deploy using the maintainer's authorized SSH credentials:

```bash
TCUBE_SITE_HOST=root@your-server bash website/deploy.sh
```

`TCUBE_SITE_INTERFACE` is an optional troubleshooting parameter for binding SSH/SCP to a specific local interface when a proxy interferes. For example, this maintainer Mac has used `TCUBE_SITE_INTERFACE=en0`; verify the interface on the current machine before using it. Normal deployment needs only `TCUBE_SITE_HOST`.

`deploy.sh` verifies the archive, backs up the current route and service files, and starts the staged feedback service. It verifies the migrated schema and public list through the existing HTTPS proxy before switching the active symlink. After switching, it compares the served product and feedback HTML with the active release and verifies that the separate main homepage is unchanged. A failed deployment restores the previous site and service files. Additive database changes remain in place and are compatible with the earlier feedback service.

For a manual content rollback, create a temporary symlink beside `/var/www/html/t-cube` pointing to a retained release's `public/` directory, then replace the active symlink with `mv -Tf`. For a service rollback, restore its files and units from the corresponding `/var/backups/t-cube-site/<deploy-id>/ops/`, run `systemctl daemon-reload`, and restart the prior units. Keep any releases referenced by the active route or backups.

The two static files are updated independently and atomically. Network errors, incomplete releases and invalid asset hosts are rejected before writes; a filesystem error between replacements can leave new validated JSON with the older valid HTML fallback, rather than breaking existing downloads.

Dedicated domain bootstrap (HTTP before certificate activation):

```bash
TCUBE_SITE_HOST=root@your-server bash website/configure-domain.sh
```

This installs `nginx/t-cube-site.conf` at `/etc/nginx/t-cube-site.conf` and includes it after the existing default servers, preserving their routing. The bootstrap serves the active product release directly at `http://tcube.gd306.cn/` (redirected to `https://tcube.gd306.cn/` after HTTPS activation); no `/t-cube` URL prefix is required. `/etc/nginx/t-cube-legacy-locations.conf` redirects old product paths to the new root while retaining asset paths and query parameters. The existing main HTTP site may first redirect an old link to HTTPS before it reaches the product redirect. All site downloads must use Tencent Cloud COS at `https://download.gd306.cn/t-cube/<version>/<filename>` without a leading `v`. Follow [the release procedure](../docs/releasing.md) to publish the four assets. GitHub Releases supplies the reference sizes and digests. Deployment and version changes verify full anonymous downloads. Hourly checks of unchanged assets use HEAD requests. Keep the previous verified COS links on failure and never fall back to GitHub downloads.

The root/index HTML and release metadata use `Cache-Control: no-cache` so browsers revalidate migration and release changes.

The configuration script backs up the main config and owned include files under `/var/backups/t-cube-site/domain-*`, runs `nginx -t`, gracefully reloads Nginx with `nginx -s reload`, and verifies the new host, legacy asset redirect and unchanged personal homepage. A failed verification restores the backups. The HTTP bootstrap expects a product page already present. Feedback deployment requires the dedicated HTTPS origin.

### Prepare and enable HTTPS

The prepared TLS template mirrors the existing main site's SSL cache, timeout and cipher settings. Stage it without changing the active HTTP site:

```bash
TCUBE_SITE_HOST=root@your-server bash website/prepare-https.sh
```

This stages `nginx/t-cube-site-https.conf` at `/etc/nginx/t-cube-site-https.conf.pending` and installs the repository's `website/enable-https.sh` as the server command `/usr/local/sbin/enable-tcube-https`. It leaves the active site configuration unchanged.

Upload the Nginx/PEM certificate bundle (leaf certificate followed by intermediate certificates) and matching unencrypted PEM private key to:

- `/opt/ssl/tcube.gd306.cn_nginx/tcube.gd306.cn_bundle.crt`
- `/opt/ssl/tcube.gd306.cn_nginx/tcube.gd306.cn.key`

Then run on the server:

```bash
sudo /usr/local/sbin/enable-tcube-https
```

The staged template lives at `/etc/nginx/t-cube-site-https.conf.pending`. The activation helper checks expiry, hostname coverage and key matching, sets private-key mode `600`, backs up the active site/legacy redirects/HTML, installs the TLS server, validates Nginx and reloads gracefully. It verifies the HTTPS response with normal certificate verification and enables the HTTP-to-HTTPS redirect; a failure restores the previous configuration and HTML. It also changes current canonical/share metadata and legacy redirects to HTTPS. The helper is not an automatic certificate-renewal service.

Future content deployments detect an enabled TLS server, preserve HTTPS metadata and verify that origin. Re-running `configure-domain.sh` preserves an already-enabled TLS server instead of reverting it to HTTP. The main site's existing certificate covers only `gd306.cn` and `www.gd306.cn`; the uploaded certificate must cover `tcube.gd306.cn` or a matching wildcard.

### Prepare or upgrade feedback

1. Use Python 3.8+ with PyMySQL installed for `/usr/local/bin/python3` and MySQL with an InnoDB database. For a fresh installation, apply `feedback-schema.sql` to `tcube_feedback` with the local database administrator. Keep a verified database backup before upgrading an existing installation. The API upgrades old schemas on startup under a database lock, adding moderation and reply columns and the associated index without modifying existing feedback, votes, or admin settings.
2. Create `/etc/t-cube-feedback/env` owned by root with mode `0600`. Set `TCUBE_DB_HOST`, `TCUBE_DB_PORT`, `TCUBE_DB_NAME`, `TCUBE_DB_USER`, `TCUBE_DB_PASSWORD`, and a persistent random `TCUBE_FEEDBACK_SALT` and `TCUBE_ADMIN_SECRET`. For a new console, set `TCUBE_ADMIN_INITIAL_PASSWORD` for first startup. Existing admin credentials and session version are preserved. Keep the feedback service on `127.0.0.1:8788` to match the proxy. Use a dedicated database account with `SELECT`, `INSERT`, `UPDATE`, and `DELETE` on the feedback schema. The first download statistics migration requires `CREATE`. A legacy schema upgrade also requires `ALTER`, `CREATE`, and `INDEX` during migration; remove those privileges after verification.
3. Check the active TLS virtual host. For an existing older `/etc/nginx/t-cube-site.conf`, back it up and add the feedback page and `/api/feedback` location blocks from `nginx/t-cube-site-https.conf` inside the HTTPS server only. Preserve its certificate, root, and legacy redirects. Run `nginx -t` before `nginx -s reload`; restore the backup and reload if either check fails. For a fresh origin with no active page yet, stage the HTTPS virtual host with the matching certificate, web root, and legacy-location include before the first deployment. Start the regular deploy once the route is configured.
4. Verify `/api/feedback/health` returns `{"ok":true,"schema":3}` and `/api/feedback?limit=1` returns a list with `has_more`. Open `/feedback` and sign in to `/admin/` to confirm each view loads. If deploy stops before activation, check `journalctl -u t-cube-feedback.service` and the `feedback-check.err` in the deployment backup for connection, migration, permission, or proxy errors.

Run the local browser regressions with `node website/tests/feedback-browser.cjs` after installing the Windows workspace's dev dependencies. The test runs a temporary local server, launches Chrome, and mocks feedback responses to check draft retention, search ordering, and pagination.

## Operations console

Open `/admin/` with the existing feedback administrator password. The old `/feedback-admin.html` and `/manage/` URLs redirect to the feedback and device panels. Overview counts include devices recorded by pre-issuance. The download chart groups the last seven calendar days in Shanghai. Grants shows up to 100 recent entries by status. Select a device to see its full history, issue tickets, reset a collection or revoke pending operations.

The feedback service uses the device service environment file on the server. Restart both services when rotating its management credential. The restricted bridge at `/api/feedback/admin/manage/` revalidates the administrator session for each request and forwards only device and grant operations to the loopback service. Client APIs and the separate SQLite and MySQL stores remain unchanged. The first deployment upgrades the previous Nginx route files after comparing their checksums. Review custom edits before merging the routes. Verify with `python3 website/tests/admin-bridge.py` (PyMySQL required), `node website/tests/feedback-browser.cjs` and `python3 -m unittest discover -s server/device-admin/tests`. Use only simulated devices for destructive tests.

## Download clicks

The four installer anchors keep their direct COS URLs. Each primary or middle click sends a best-effort JSON POST to `/api/feedback/downloads` without delaying the download. Only the current release in `/var/www/html/t-cube/release.json` (override with `TCUBE_RELEASE_PATH`) and the two supported platforms are accepted. The process rate-limits reports per IP to 120 per minute. The `download_clicks` table stores a random ID per click for deduplication, server Unix seconds, platform and version. It stores no IP, user agent or stable device identifier. Standard server request logs are separate.

Sign in at `/admin/#downloads` to view and filter counts. The visible page polls the authenticated `GET /api/feedback/admin/downloads` every 15 seconds. Counts cover rolling 5-minute and 1-hour windows, today in Shanghai, and all events since launch. Repeated clicks count separately. Disabled JavaScript, direct COS requests, blocked reports and old tabs on a previous release may be missed. Clicks can be spoofed and do not confirm a transfer or installation. Use COS monitoring for billing alerts.

Future alert queries can use the time index, for example:

```sql
SELECT platform, app_version, COUNT(*) AS clicks
FROM download_clicks
WHERE clicked_at > UNIX_TIMESTAMP() - 300
GROUP BY platform, app_version;
```

For integration tests, initialize a fresh disposable MySQL instance bound only to a private socket, apply `feedback-schema.sql` there, then run `python3 website/tests/download-db.py /path/to/test.sock` with PyMySQL installed. The test inserts fixtures. Never point it at production.
