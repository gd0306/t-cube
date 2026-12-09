# T-Cube Clipboard Sync Relay Server

Zero-dependency Python 3.10+ `asyncio` blind relay for T-Cube cross-device end-to-end encrypted plain-text clipboard sync.

- **Pure memory, zero disk writes:** Buffered items exist only in RAM with automatic TTL eviction and hard byte/room caps.
- **Blind to content:** Only receives opaque `roomId`, `authToken`, `messageId`, and Base64 AES-256-GCM ciphertexts. Never logs message bodies, ciphertexts, or auth tokens.
- **Zero third-party packages:** Uses only the Python standard library.

## HTTP API

Default listen address: `127.0.0.1:8789`.

- `GET /v1/health` → `{"ok": true, "version": 1}`
- `POST /v1/push` (headers `X-TCube-Sync-Room`, `X-TCube-Sync-Auth`; JSON `{"messageId", "ciphertext"}`) → `{"ok": true, "seq": int, "epoch": str, "serverTime": int}`
- `GET /v1/poll?since={int|latest}&epoch={str}&wait={0..25}` (same auth headers) → `{"ok": true, "epoch": str, "reset": bool, "latestSeq": int, "items": [{"seq", "messageId", "ciphertext", "createdAt"}]}`

## Environment Variables & Defaults

| Variable | Default | Meaning |
| --- | --- | --- |
| `TCUBE_SYNC_HOST` | `127.0.0.1` | Bind host |
| `TCUBE_SYNC_PORT` | `8789` | Bind port |
| `TCUBE_SYNC_MAX_ITEMS_PER_ROOM` | `20` | Max buffered items per room |
| `TCUBE_SYNC_TTL_SECONDS` | `1800` | Item & idle room TTL in seconds (30 min) |
| `TCUBE_SYNC_MAX_GLOBAL_BYTES` | `33554432` | Global memory cap in bytes (32 MiB) |
| `TCUBE_SYNC_MAX_ROOMS` | `4000` | Max active rooms before LRU eviction |
| `TCUBE_SYNC_MAX_BODY_BYTES` | `131072` | Max HTTP request body bytes (128 KiB) |
| `TCUBE_SYNC_MAX_CIPHERTEXT_BYTES` | `98304` | Max Base64-decoded ciphertext bytes (96 KiB) |
| `TCUBE_SYNC_IP_PUSH_BURST` | `10` | Per-IP push token-bucket burst |
| `TCUBE_SYNC_IP_PUSH_RATE` | `2.0` | Per-IP sustained push rate (req/s) |
| `TCUBE_SYNC_ROOM_PUSH_PER_MIN` | `30` | Max pushes per room per minute |
| `TCUBE_SYNC_MAX_POLLS_PER_ROOM` | `8` | Max concurrent long-polls per room |
| `TCUBE_SYNC_MAX_POLLS_PER_IP` | `20` | Max concurrent long-polls per client IP |
| `TCUBE_SYNC_TRUST_PROXY` | `true` | Honor `X-Real-IP` / `X-Forwarded-For` from loopback proxy |

## Production Deploy (`tcube.gd306.cn`)

`deploy.sh` deploys independently from `website/deploy.sh` so static website updates never restart the relay or clear in-memory rooms.

1. Ensure the HTTPS server block in `/etc/nginx/t-cube-site.conf` contains `include /etc/nginx/t-cube-clipboard-sync*.conf;` (included in `website/nginx/t-cube-site-https.conf`).
2. Deploy via SSH:

```bash
TCUBE_SITE_HOST=root@your-server bash server/clipboard-sync/deploy.sh
```

## Self-Hosting

### Quick Local Run

```bash
python3 server/clipboard-sync/clipboard_sync_server.py
```

### Linux (systemd + Nginx)

1. Copy `clipboard_sync_server.py` to `/opt/t-cube-sync/clipboard_sync_server.py` (`chmod 755`).
2. Copy `t-cube-sync.service` to `/etc/systemd/system/t-cube-sync.service` (adjust `ExecStart` if your `python3` is at `/usr/bin/python3`). Optional overrides go in `/etc/t-cube-sync/env`.
3. Enable and start the service:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now t-cube-sync.service
```

4. Include `nginx-clipboard-sync.conf` inside your HTTPS `server { ... }` block, verify with `sudo nginx -t`, and reload Nginx (`sudo nginx -s reload`).
5. In T-Cube Settings → **Cross-Device Sync** → **Advanced Settings**, set the relay URL to `https://your-domain/api/clipboard-sync` (or `http://127.0.0.1:8789` for local loopback testing).

## Unit Tests

```bash
python3 -m unittest discover -s server/clipboard-sync/tests -v
```
