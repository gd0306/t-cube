# Hardware-Bound Device Identity & Extensible Admin Grant API Design

**Date:** 2026-12-15  
**Scope:** Deterministic hardware-bound device identity code (macOS + Windows), zero-dependency persistent Python admin/grant API (`server/device-admin/`), idempotent client ticket claiming, and Settings → Startup & Updates UI.

## 1. Device Identity Code (`TC-{M|W}-XXXX-XXXX-XXXX-C`)

- **Hardware Anchors (zero permission prompts, stable across reinstalls and data-folder wipes):**
  - **macOS:** IOKit `IOPlatformExpertDevice` → `IOPlatformUUID` (fallback: persisted UUID in isolated `UserDefaults` suite `local.tcube.launcher.collectibles` under `FallbackHardwareUUID`).
  - **Windows:** Read-only registry `HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid` via `reg.exe` (no admin rights required; fallback: `HKCU\Software\T-Cube\DeviceIdentity\FallbackHardwareId`).
- **Privacy-Preserving Deterministic Derivation (identical in Swift, TypeScript, and Python):**
  1. `normalized = rawHardwareID.trim().uppercased()`
  2. `platformTag = "M"` (macOS) or `"W"` (Windows)
  3. `digest = SHA256("tcube:device-id:v1:" + platformTag + ":" + normalized)`
  4. Encode first 60 bits of `digest` into 12 Crockford Base32 characters (`0123456789ABCDEFGHJKMNPQRSTVWXYZ`).
  5. Compute 1-char check digit `C = ALPHABET[sum(val[i] * (i + 1) for i in 0..<13) % 32]` over `[platformTagValue (M=1, W=2)] + 12 Base32 indices`.
  6. Format: `TC-{M|W}-{4}-{4}-{4}-{C}` (e.g. `TC-M-8K4P-9W2N-6H3Q-7`). Raw hardware UUIDs are never displayed or transmitted.

## 2. Backend Management API (`server/device-admin/`)

- **Stack:** Zero-dependency Python 3.8+ stdlib (`ThreadingHTTPServer` + `sqlite3` WAL + `hmac.compare_digest`), listens on `127.0.0.1:8790`, proxied at `https://tcube.gd306.cn/api/manage/`.
- **Admin Auth:** Constant-time `Authorization: Bearer <TCUBE_MANAGE_ADMIN_TOKEN>` loaded only from server environment (`/etc/t-cube-manage/env`, `chmod 600`); admin routes fail closed (`503`) if unconfigured.
- **Endpoints (v1):**
  - `GET /v1/health`
  - `POST /v1/admin/grants` — issue `draw_tickets` (`amount: 1..100`) or `reset_collection` (optional `clearTickets: boolean`, default `false`), with optional `reason` and `idempotencyKey`, to a checksum-validated `deviceId`; extensible schema (`grant_type`, `payload_json`) for future rewards/limited-edition SP serials.
  - `GET /v1/admin/devices/{deviceId}` — inspect device metadata, pending/claimed totals, and grant records.
  - `GET /v1/admin/grants` — list grants with optional `deviceId`, `status`, `limit` filters.
  - `POST /v1/admin/grants/{grantId}/revoke` — revoke a `pending` grant before claim (`409` if already claimed).
  - `POST /v1/client/claim` — client submits `{deviceId, appVersion, appliedGrantIds}`; auto-reconciles already-applied IDs and returns pending grants.
  - `POST /v1/client/ack` — client acknowledges `{deviceId, grantIds}` after atomic local disk commit.

## 3. Client Idempotency & UX

- `CollectibleState` adds optional backward-compatible `appliedGrantIds: [String]` (default `[]`). Remote grants are credited atomically under store lock with deduplication by `grantId` before calling `/v1/client/ack`; read-only corrupt stores refuse remote writes.
- **UI:** Settings → **启动与更新** displays a **设备标识** section with the device code, **复制标识码**, and **刷新下发权益** (with inline feedback). Opening **开启星穹抽卡** also runs one silent non-blocking claim refresh so newly issued tickets appear immediately without background polling.
