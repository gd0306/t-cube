# Cross-Device Encrypted Clipboard Sync Verification Record

- **Date**: 2026-12-10
- **Branch**: `feat/cross-device-clipboard-sync` (forked from `master` at `125617295e778c1a13be1e9ffa830e3ecffcf756`)
- **Design Spec**: [2026-12-10-cross-device-clipboard-sync-design.md](../superpowers/specs/2026-12-10-cross-device-clipboard-sync-design.md)
- **Implementation Plan**: [2026-12-10-cross-device-clipboard-sync.md](../superpowers/plans/2026-12-10-cross-device-clipboard-sync.md)

## Implemented Components

1. **Zero-Dependency Python `asyncio` Blind Relay (`server/clipboard-sync/`)**:
   - `clipboard_sync_server.py`: in-memory only, zero disk writes, zero body/token logging, `GET /v1/health`, `POST /v1/push` (idempotent per `messageId`), `GET /v1/poll?since&epoch&wait` (swap-on-notify long-poll, room `epoch` reset recovery, `hmac.compare_digest` SHA-256 auth binding, 20 items/room, 30-min TTL, 32 MiB / 4,000-room LRU eviction, IP & room rate/concurrency limits, idle keep-alive silent close, bounded chunked trailers).
   - Independent deployment assets (`t-cube-sync.service`, `nginx-clipboard-sync.conf`, `deploy.sh`, `README.md`) plus optional `include /etc/nginx/t-cube-clipboard-sync*.conf;` in `website/nginx/t-cube-site-https.conf`.
2. **macOS Client (`Sources/CubeCore/` & `Sources/TCube/`)**:
   - `ClipboardSyncCrypto.swift` (HKDF-SHA256 + AES-256-GCM + room AAD, verified byte-for-byte against canonical cross-platform vector), `ClipboardSyncStore.swift` (isolated `clipboard-sync-settings.json` + `0o600` `clipboard-sync-secret.json`, excluded from `ConfigurationArchive`), `ClipboardHistoryEntry.sourceDeviceName` & backward-compatible `ClipboardArchive`.
   - `ClipboardSyncClient.swift` & `ClipboardSyncModel.swift` (ephemeral `URLSession`, redirect rejection, 4 MiB response cap, anti-loop `markSelfWrite()` + 3s echo guard, UUID `deviceId` filtering, 200-item `messageId` LRU, `429 Retry-After` backoff up to 60s, sleep/wake lifecycle, sensitive-text guard & manual send, history pause coupling).
   - `ClipboardSyncSettingsView.swift`, `EditorView.swift` (`.clipboardSync` tab), `ClipboardHistoryView.swift` & `ClipboardQuickView.swift` (source-device badges, device-name search, manual send with sensitive confirmation).
3. **Windows Client (`windows/src/`)**:
   - `clipboard-sync.ts`, `clipboard-sync-core.ts` (byte-for-byte identical HKDF-SHA256 / AES-256-GCM canonical vector), `clipboard-sync-stores.ts` (DPAPI `SecretCipher` + `0o600` fallback, corrupt-file preservation, excluded from `ConfigurationArchiveStore`), `sourceDeviceName` across history & archive.
   - `clipboard-sync-service.ts` (`NodeFetchClipboardSyncTransport`, anti-loop `performOwnWrite` + 3s echo guard, suspend/resume, generation cancellation), `feature-ipc.ts` strict role authorization, `office-services.ts` `!isDestroyed()` guarded broadcasts.
   - `clipboard-sync-settings.ts` (focus-protected via `shouldDeferFormRender`), `settings.html`/`settings.ts`/`settings.css` (`data-page="sync"`), `clipboard-history.ts` & `clipboard-quick.ts` (device badges, device-name search, manual sync push with `SENSITIVE_CONFIRM_REQUIRED:` inline confirmation), `scripts/smoke.ts` sidebar count updated (`7 -> 8`).
4. **Documentation & Website (`README.md`, `README-CN.md`, `windows/README.md`, `docs/images/cross-device-sync-flow.svg`, `website/`)**:
   - Bilingual 3-step setup guide, privacy/security boundaries, self-hosting pointer, and flow diagram (preserving existing `0.25.1` published download table without pointing at unpublished installers).
   - Dedicated interactive Mac ↔ Windows encrypted sync demo on the website (sample payloads, sensitive-key guard & manual override, auto-apply vs history-only toggle, zh/en, light/dark, reduced-motion, no-JS fallback) and site-wide typography/layout polish.

## Automated Verification (Fresh Runs on Final Code)

| Check | Result |
| :--- | :--- |
| `python3 -m unittest discover -s server/clipboard-sync/tests -v` | Passed (`16/16` OK, 0 failures) |
| `bash -n server/clipboard-sync/deploy.sh` | Passed (exit 0) |
| `swift build --scratch-path .build/app` | Passed (exit 0) |
| `swift test --scratch-path .build/tests --no-parallel` | Passed (`199` CubeCore tests in 38 suites + all `TCubeTests` Swift Testing & XCTest suites, 0 failures; opt-in preview captures skipped) |
| `npm --prefix windows run typecheck` | Passed (0 TypeScript errors) |
| `npm --prefix windows run build` | Passed (exit 0) |
| `npm --prefix windows test` | Passed (`373` passed, 0 failed, `3` Windows-only native tests skipped on macOS) |
| Website checks (`node --check website/app.js`, 170/170 `data-i18n` parity, SVG XML, `website/tests/feedback-browser.cjs`, Playwright 4-viewport/theme/demo check) | Passed (0 errors, 0 horizontal overflow) |
| `git diff --check` | Passed (0 whitespace issues) |
| Whole-branch review + final fix wave scoped re-review (`babdfc2..f3e1924`) | Approved (`6/6` Important findings verified fixed, 0 Critical/Important open) |

## Pending External / Manual Verification

- **Production VPS deployment (`82.156.8.14`)**: Not yet executed (awaiting maintainer approval to run `server/clipboard-sync/deploy.sh` over SSH, reload Nginx with `/api/clipboard-sync/`, and verify live `https://tcube.gd306.cn/api/clipboard-sync/v1/health` + isolated E2EE push/poll smoke test).
- **Physical Mac ↔ Windows desktop test**: Bidirectional `⌘C` → `Ctrl+V` / `Ctrl+C` → `⌘V`, device badges, auto-apply toggle, and sleep/wake recovery on real macOS + Windows machines pending after branch integration/build and relay deployment.
