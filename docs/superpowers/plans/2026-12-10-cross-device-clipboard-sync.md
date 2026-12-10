# Cross-Device Encrypted Clipboard Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver opt-in, zero-account, end-to-end encrypted plain-text clipboard synchronization between macOS and Windows via a lightweight asyncio blind relay (`https://tcube.gd306.cn/api/clipboard-sync`, with custom self-hosted URL support), complete with source-device badges, clear bilingual README documentation, and a refreshed product website with an interactive sync demo.

**Architecture:** Both macOS (Swift 6 `CryptoKit` + `URLSession`) and Windows (Node `node:crypto` + `fetch`) derive domain-separated `roomId`, `authToken`, and local-only `encKey` via HKDF-SHA256 from a shared >=16-char sync key, seal UTF-8 payloads with AES-256-GCM + room AAD, and exchange ciphertexts over HTTPS `POST /v1/push` and 25s long-poll `GET /v1/poll?since=...&epoch=...` against a single-file, zero-dependency, in-memory Python `asyncio` relay. Incoming items write to history with `sourceDeviceName` and optionally apply to the local clipboard using existing self-write suppression so echo loops never occur.

**Tech Stack:** Python 3.10+ stdlib (`asyncio`, `hashlib`, `hmac`, `json`, `unittest`), Swift 6 (`CryptoKit`, `Foundation`, `SwiftUI`, `AppKit`, Swift Testing), TypeScript / Electron / Node 22+ (`node:crypto`, `fetch`, `node:test`), Nginx + systemd, vanilla HTML/CSS/JS (`website/`).

**Spec:** [docs/superpowers/specs/2026-12-10-cross-device-clipboard-sync-design.md](file:///Users/gd/git/t-cube/docs/superpowers/specs/2026-12-10-cross-device-clipboard-sync-design.md)

## Global Constraints

- Default OFF (`enabled = false`); zero telemetry; zero plaintext or key persistence on relay server.
- Default official relay URL: `https://tcube.gd306.cn/api/clipboard-sync`; custom URLs require `https://` or loopback `http://localhost` / `http://127.0.0.1` / `http://[::1]`.
- Sync key length: `16..128` trimmed UTF-8 chars; generator produces `tcube-` + 4 groups of 6 lowercase alphanumeric chars (128-bit entropy). Never exported in `ConfigurationArchive`.
- Text payload: plain UTF-8 only, non-blank, `<= 64 KiB` (`65536` bytes); device name trimmed `1..32` chars.
- HKDF-SHA256 salt: `t-cube-clipboard-sync-salt-v1`; info strings: `t-cube-clip-room-v1`, `t-cube-clip-enc-v1`; `roomId = hex(SHA256("id:" || roomKey))`; `authToken = hex(SHA256("auth:" || roomKey))`; AES-256-GCM AAD: `t-cube-clip-v1:<roomId>`; wire blob: `Base64(nonce[12] || ciphertext || tag[16])`.
- Canonical cross-platform vector (`syncKey = "tcube-7k9m2x-p4q8n3-v6w2r9-b5c8t4"`, `nonce = 000102030405060708090a0b`, plaintext = `{"v":1,"messageId":"550e8400-e29b-41d4-a716-446655440000","deviceId":"8f2a9c10-1111-4222-8333-444455556666","deviceName":"MacBook","text":"hello cross-device","sentAt":1765296000000}`):
  - `roomId`: `fed43669a27e61120a4ef5a02f86fd54eeba29c941c4d56fb022d961eadffeb8`
  - `authToken`: `f723d92e03bad25bae65a1a0b62955bd7d327c70d0020fa1632a904c9645db42`
  - `encKey`: `b56fd54bbbee2cb7f3be8c4ea4c51f18a319f00a23e14ff2b776825c3ae73922`
  - `sealed`: `AAECAwQFBgcICQoLBgKWhF/5fYzK/Cto+SCuCdHaCHymUMvK1umZdcJNIHP09rgDVKPzRVf1gi2IidF6cSXsfR4AMRltDYlZZHfp6Jn1rP32Qw1/uSUjnXbRV/PDJsWXU4qATdRlBFmUtdx8HoKLi/28gLvuzRJZuRM5XQDxfw2dMTjF8FX7b0qfR5f4TPqvH/IFEuKdnRTsF/H7pY9Vdv+PeCHgviOnW/GtmcOnYnwSf5pWzyQNj70IbplLdG90KICaaP7zm5z8UAxf/rGXZrTi`
- Zero third-party runtime dependencies on Python server, macOS Swift target, or Windows Electron host.
- Server hard caps: pure memory, 20 items/room, 30 min TTL, 32 MiB global buffer cap, 4,000 max rooms (LRU eviction), 128 KiB request cap / 96 KiB decoded ciphertext cap, IP push burst 10 / 2 req/s, room push 30/min, 8 concurrent polls/room, 20 concurrent polls/IP.
- Pausing clipboard history also pauses automatic outbound sync; inbound still obeys `autoApplyToClipboard`; manual single-item send remains available.
- Existing `README.md` / `README-CN.md` bilingual section order and `AGENTS.md` style rules must be preserved.

## Review Focus

- **Two devices with the exact same `deviceName` (e.g. both named `Work`)**: Filtering self-echo must use `deviceId` (UUID), never `deviceName`, so device B still receives messages from device A. Covered in Tasks 3 & 6.
- **Room recreated after 30-min idle expiry or server restart when new `latestSeq >= clientSince`**: Passing `epoch` on `/v1/poll` triggers `reset: true` and returns all un-expired items in the new epoch without silent drops. Covered in Tasks 1, 3 & 6.
- **Sync key changed while a long-poll request is in flight**: Changing/clearing the key or disabling sync must abort the in-flight poll immediately and discard any late response from the prior generation so stale messages never apply under the new key. Covered in Tasks 3 & 6.
- **Corrupt `clipboard-sync-settings.json` or `clipboard-sync-secret.json` on disk**: Must never overwrite or silently reset the file; block writes and surface a clear status error in Settings. Covered in Tasks 2 & 5.
- **Server-side malformed JSON, truncated Base64, oversized headers/body, or invalid `roomId`/`authToken`**: Server must reject cleanly with `400`/`403`/`413` without crashing the asyncio event loop or leaking stack traces/tokens in logs. Covered in Task 1.

---

### Task 1: Python Asyncio Blind Relay Server & Deployment Assets

**Files:**
- Create: `server/clipboard-sync/clipboard_sync_server.py`
- Create: `server/clipboard-sync/t-cube-sync.service`
- Create: `server/clipboard-sync/nginx-clipboard-sync.conf`
- Create: `server/clipboard-sync/deploy.sh`
- Create: `server/clipboard-sync/README.md`
- Create: `server/clipboard-sync/tests/test_clipboard_sync_server.py`
- Modify: `website/nginx/t-cube-site-https.conf:60-76`

**Interfaces:**
- Produces HTTP API on `127.0.0.1:8789` (configurable via `TCUBE_SYNC_HOST`, `TCUBE_SYNC_PORT`):
  - `GET /v1/health` -> `{"ok": true, "version": 1}`
  - `POST /v1/push` (headers `X-TCube-Sync-Room`, `X-TCube-Sync-Auth`; JSON `{"messageId", "ciphertext"}`) -> `{"ok": true, "seq": int, "epoch": str, "serverTime": int}`
  - `GET /v1/poll?since={int|latest}&epoch={str}&wait={0..25}` (same auth headers) -> `{"ok": true, "epoch": str, "reset": bool, "latestSeq": int, "items": [{"seq", "messageId", "ciphertext", "createdAt"}]}`

- [ ] **Step 1: Write failing unit tests for relay core and HTTP endpoints**
  Create `server/clipboard-sync/tests/test_clipboard_sync_server.py` covering:
  - `test_health_endpoint_returns_ok_version_1`
  - `test_push_and_poll_wakes_waiting_client_immediately` (poll with `wait=5` wakes in `< 0.5s` on push)
  - `test_first_poll_since_latest_returns_cursor_with_empty_items`
  - `test_duplicate_message_id_is_idempotent`
  - `test_wrong_auth_token_for_existing_room_returns_403`
  - `test_epoch_mismatch_after_room_reset_returns_reset_true_and_all_new_items`
  - `test_ttl_expiry_and_global_memory_lru_eviction` (small test budget: `max_global_bytes=2048`, `ttl_seconds=0.1`)
  - `test_oversized_body_returns_413_and_invalid_headers_return_400`
  - `test_rate_limits_and_concurrent_poll_caps_return_429`

- [ ] **Step 2: Run tests to verify failure**
  Run: `python3 -m unittest discover -s server/clipboard-sync/tests -v`
  Expected: FAIL (`ModuleNotFoundError: No module named 'clipboard_sync_server'`).

- [ ] **Step 3: Implement `server/clipboard-sync/clipboard_sync_server.py`**
  Implement `RelayConfig`, `RelayStore` (in-memory LRU rooms, `epoch`, `seq`, `messageId` idempotency, `asyncio.Event` waiters, SHA-256 `authToken` constant-time binding, TTL pruning, byte/room caps, token-bucket IP/room rate limiters, concurrent poll counters), and `RelayHTTPServer` (pure `asyncio.start_server` HTTP/1.1 parser enforcing `Content-Length <= max_body_bytes`, `Connection: close` or clean keep-alive, zero body/token logging).

- [ ] **Step 4: Run server tests and verify all pass**
  Run: `python3 -m unittest discover -s server/clipboard-sync/tests -v`
  Expected: all tests PASS in `< 3s`.

- [ ] **Step 5: Add deployment assets and wire optional Nginx include**
  - Create `server/clipboard-sync/t-cube-sync.service`, `server/clipboard-sync/nginx-clipboard-sync.conf`, `server/clipboard-sync/deploy.sh` (atomic deploy to `/opt/t-cube-sync`, independent of `website/deploy.sh`), and `server/clipboard-sync/README.md`.
  - Add `include /etc/nginx/t-cube-clipboard-sync*.conf;` inside `website/nginx/t-cube-site-https.conf` so `enable-https.sh` never wipes the sync route.
  - Validate shell syntax with `bash -n server/clipboard-sync/deploy.sh`.

- [ ] **Step 6: Commit**
  ```bash
  git add server/clipboard-sync website/nginx/t-cube-site-https.conf
  git commit -m "feat(server): add zero-dependency asyncio E2EE clipboard sync relay"
  ```

---

### Task 2: macOS `CubeCore` Crypto, Stores & History Source Device Support

**Files:**
- Create: `Sources/CubeCore/ClipboardSyncCrypto.swift`
- Create: `Sources/CubeCore/ClipboardSyncStore.swift`
- Modify: `Sources/CubeCore/ClipboardHistory.swift`
- Modify: `Sources/CubeCore/ClipboardArchive.swift`
- Create: `Tests/CubeCoreTests/ClipboardSyncTests.swift`

**Interfaces:**
- Produces in `CubeCore`:
  - `public struct ClipboardSyncDerivedKeys: Equatable, Sendable { public let roomId: String; public let authToken: String; public let encKeyData: Data }`
  - `public struct ClipboardSyncWirePayload: Codable, Equatable, Sendable { public let v: Int; public let messageId: String; public let deviceId: String; public let deviceName: String; public let text: String; public let sentAt: Int64 }`
  - `public enum ClipboardSyncCrypto`: `generateSyncKey() -> String`, `validateSyncKey(_ raw: String) throws -> String`, `deriveKeys(syncKey: String) throws -> ClipboardSyncDerivedKeys`, `seal(_ payload: ClipboardSyncWirePayload, syncKey: String, nonce: Data? = nil) throws -> String`, `open(ciphertextBase64: String, syncKey: String) throws -> ClipboardSyncWirePayload`, `validateRelayURL(_ raw: String) throws -> URL`
  - `public struct ClipboardSyncSettings: Codable, Equatable, Sendable` + `ClipboardSyncSettingsStore` + `ClipboardSyncSecretStore` (0600 file, never inside `ConfigurationArchive`)
  - `ClipboardHistoryEntry.sourceDeviceName: String?` (default `nil`), `ClipboardHistory.record(_ text: String, at: Date = Date(), sourceDeviceName: String? = nil) -> Bool`, backward-compatible `ClipboardArchiveEntry.sourceDeviceName: String?`.

- [ ] **Step 1: Write failing Swift Testing cases in `Tests/CubeCoreTests/ClipboardSyncTests.swift`**
  Cover:
  - Canonical cross-platform vector asserts exact `roomId`, `authToken`, `encKey`, `sealed` Base64, and round-trip `open(...)`.
  - Tampered ciphertext / wrong sync key / wrong AAD fails to decrypt.
  - `generateSyncKey()` matches `^tcube-[a-z0-9]{6}(-[a-z0-9]{6}){3}$`; short (<16) or blank keys reject.
  - `validateRelayURL` accepts `https://tcube.gd306.cn/api/clipboard-sync` and `http://127.0.0.1:8789`, rejects non-loopback `http://` and embedded credentials.
  - `ClipboardSyncSettingsStore` and `ClipboardSyncSecretStore` persist with `0600` secret permissions, refuse to overwrite corrupt files, and remain excluded from `ConfigurationArchive`.
  - `ClipboardHistory.record(_:sourceDeviceName:)` preserves `sourceDeviceName`, `filtered(query:)` matches device name too, and legacy `ClipboardArchive` JSON without `sourceDeviceName` decodes cleanly.

- [ ] **Step 2: Run targeted Swift test to verify failure**
  Run: `swift test --scratch-path .build/tests --filter ClipboardSyncTests`
  Expected: FAIL (types not defined).

- [ ] **Step 3: Implement `ClipboardSyncCrypto.swift`, `ClipboardSyncStore.swift`, and extend `ClipboardHistory.swift` / `ClipboardArchive.swift`**
  Use `CryptoKit` (`HKDF<SHA256>`, `SHA256`, `AES.GCM`). Keep all existing `ClipboardHistoryEntry` and `ClipboardArchiveEntry` initializers backward-compatible with `sourceDeviceName: String? = nil`.

- [ ] **Step 4: Run Swift tests to verify pass**
  Run: `swift test --scratch-path .build/tests --filter ClipboardSyncTests`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add Sources/CubeCore Tests/CubeCoreTests/ClipboardSyncTests.swift
  git commit -m "feat(macos): add CubeCore E2EE clipboard sync protocol, stores, and device badges"
  ```

---

### Task 3: macOS `TCube` Sync Client, Long-Poll Engine & Anti-Loop Integration

**Files:**
- Create: `Sources/TCube/ClipboardSyncClient.swift`
- Create: `Sources/TCube/ClipboardSyncModel.swift`
- Modify: `Sources/TCube/ClipboardHistoryModel.swift`
- Modify: `Sources/TCube/TCubeApp.swift`
- Create: `Tests/TCubeTests/ClipboardSyncModelTests.swift`

**Interfaces:**
- Consumes: `ClipboardSyncCrypto`, `ClipboardSyncSettingsStore`, `ClipboardSyncSecretStore`, `ClipboardHistoryModel` (`recordRemoteText`, `markSelfWrite`, `onLocalTextRecorded`, `isEnabled`).
- Produces:
  - `protocol ClipboardSyncTransport: Sendable` (`health`, `push`, `poll`) + `URLSessionClipboardSyncTransport`
  - `@MainActor final class ClipboardSyncModel: ObservableObject` exposing `settings`, `keyMask`, `connectionState`, `lastSyncedAt`, `lastError`, `statusHint`, `saveSettings(...)`, `clearSecret()`, `generateDraftKey()`, `testConnection()`, `pushLocalTextIfNeeded(_ text: String)`, `pushManual(text: String, confirmedSensitive: Bool) async throws`, `start()`, `stop()`, `handleSleep()`, `handleWake()`.

- [ ] **Step 1: Write failing tests in `Tests/TCubeTests/ClipboardSyncModelTests.swift`**
  Using a mock `ClipboardSyncTransport` and isolated temp stores:
  - Local text triggers encrypted `push`; sensitive text (`sk-...`, `BEGIN PRIVATE KEY`) is skipped when `skipSensitiveText == true` and updates `statusHint`; `pushManual(..., confirmedSensitive: true)` sends it.
  - Inbound poll applies remote text to history with `sourceDeviceName`, writes to pasteboard via `markSelfWrite()` when `autoApplyToClipboard == true`, and **does not echo back** when the pasteboard observer sees that text.
  - Same `deviceName` on two devices still receives messages because `deviceId` differs; own `deviceId` is ignored.
  - `epoch` mismatch (`reset: true`) updates `(epoch, seq)` cursor and applies all returned items with `messageId` deduplication.
  - Changing/clearing the sync key or disabling sync bumps generation and discards late in-flight poll responses.
  - Pausing clipboard history (`history.pause()`) stops outbound auto-push and surfaces pause notice on sync status.

- [ ] **Step 2: Run targeted test to verify failure**
  Run: `swift test --scratch-path .build/tests --filter ClipboardSyncModelTests`
  Expected: FAIL.

- [ ] **Step 3: Implement `ClipboardSyncClient.swift`, `ClipboardSyncModel.swift`, and wire into `ClipboardHistoryModel.swift` & `TCubeApp.swift`**
  - Add `onLocalTextCaptured: ((String) -> Void)?` and `receiveRemoteText(_ text: String, sourceDeviceName: String, at date: Date, writeToPasteboard: Bool)` on `ClipboardHistoryModel` (calling `recorder?.markSelfWrite()` before writing `NSPasteboard.general`).
  - Wire `NSWorkspace.willSleepNotification` / `didWakeNotification` in `TCubeApp.swift`.

- [ ] **Step 4: Run targeted tests to verify pass**
  Run: `swift test --scratch-path .build/tests --filter ClipboardSyncModelTests`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add Sources/TCube Tests/TCubeTests/ClipboardSyncModelTests.swift
  git commit -m "feat(macos): add encrypted clipboard sync service with anti-loop and sleep handling"
  ```

---

### Task 4: macOS Settings & Clipboard History UI Integration

**Files:**
- Create: `Sources/TCube/ClipboardSyncSettingsView.swift`
- Modify: `Sources/TCube/EditorView.swift`
- Modify: `Sources/TCube/ClipboardHistoryView.swift`
- Modify: `Sources/TCube/ClipboardQuickView.swift`

**Interfaces:**
- Consumes: `ClipboardSyncModel`, `ClipboardHistoryModel`, `ClipboardHistoryEntry.sourceDeviceName`.
- Produces: Sidebar tab `.clipboardSync`（「跨设备同步」）below `.aiAssistant` and above `.maintenance`; source-device badge pills in `ClipboardHistoryView` and `ClipboardQuickView`; per-entry 「发送到同步设备」 button with sensitive confirmation alert.

- [ ] **Step 1: Add `.clipboardSync` tab to `EditorView.swift` and build `ClipboardSyncSettingsView.swift`**
  Include: status indicator + last sync timestamp + 「测试连接」; master toggle; device name field; write-only sync key field with masked status + 「生成」 + draft「复制密钥」 + 「清除密钥」; 「自动写入本机剪贴板」 & 「自动跳过敏感文本」 toggles; collapsible 「高级设置」 custom relay URL + 「恢复默认」; privacy notice card.

- [ ] **Step 2: Render `sourceDeviceName` badges and manual send action in `ClipboardHistoryView.swift` and `ClipboardQuickView.swift`**
  Show compact pill `[deviceName]` when `entry.sourceDeviceName != nil`; add 「发送到同步设备」 button in `ClipboardHistoryView` when sync is enabled & configured, prompting confirmation if `AISensitiveFilter.isSensitiveText(entry.text)` is true.

- [ ] **Step 3: Build & run full macOS Swift tests**
  Run: `swift build --scratch-path .build/app && swift test --scratch-path .build/tests --no-parallel`
  Expected: Build succeeds and all Swift tests PASS (0 failures).

- [ ] **Step 4: Commit**
  ```bash
  git add Sources/TCube
  git commit -m "feat(macos): add cross-device sync settings page and device badges in clipboard UI"
  ```

---

### Task 5: Windows Core Crypto, DPAPI Secret Store & History Model

**Files:**
- Create: `windows/src/shared/clipboard-sync.ts`
- Create: `windows/src/core/clipboard-sync-core.ts`
- Create: `windows/src/core/clipboard-sync-stores.ts`
- Modify: `windows/src/shared/clipboard-history.ts`
- Modify: `windows/src/core/clipboard-history.ts`
- Modify: `windows/src/core/ai-stores.ts` (optional `sourceDeviceName` in `ClipboardArchiveStore` record)
- Create: `windows/tests/clipboard-sync-core.test.ts`

**Interfaces:**
- Produces:
  - `DEFAULT_CLIPBOARD_SYNC_RELAY_URL = 'https://tcube.gd306.cn/api/clipboard-sync'`
  - `ClipboardSyncSettings`, `ClipboardSyncState`, `ClipboardSyncBridge`, `SaveClipboardSyncSettingsRequest`
  - `generateSyncKey()`, `validateSyncKey()`, `deriveSyncKeys()`, `sealSyncPayload()`, `openSyncPayload()`, `validateSyncRelayURL()`
  - `ClipboardSyncSettingsStore`, `ClipboardSyncSecretStore` (reusing `SecretCipher` DPAPI abstraction; excluded from `ConfigurationArchiveStore`)
  - `ClipboardHistoryEntry.sourceDeviceName?: string`, `ClipboardHistory.record(text, copiedAt, sourceDeviceName?)`.

- [ ] **Step 1: Write failing tests in `windows/tests/clipboard-sync-core.test.ts`**
  Cover:
  - Exact canonical cross-platform test vector (`roomId`, `authToken`, `encKey`, `sealed`, round-trip `openSyncPayload`).
  - Tampered ciphertext / wrong key / wrong AAD throws.
  - Key validation (`<16` chars rejected, generator matches format) and URL validation.
  - `ClipboardSyncSettingsStore` & `ClipboardSyncSecretStore` DPAPI cipher round-trip, corrupt-file preservation/write-block, and exclusion from `ConfigurationArchiveStore`.
  - `ClipboardHistory` preserves `sourceDeviceName` and `ClipboardArchiveStore` round-trips optional `sourceDeviceName` while reading legacy records cleanly.

- [ ] **Step 2: Run test to verify failure**
  Run: `node --import tsx --test windows/tests/clipboard-sync-core.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement `clipboard-sync.ts`, `clipboard-sync-core.ts`, `clipboard-sync-stores.ts`, and update history/archive models**

- [ ] **Step 4: Run test and typecheck to verify pass**
  Run: `node --import tsx --test windows/tests/clipboard-sync-core.test.ts && npm --prefix windows run typecheck`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add windows/src/shared windows/src/core windows/tests/clipboard-sync-core.test.ts
  git commit -m "feat(windows): add E2EE clipboard sync core, DPAPI secret store, and device metadata"
  ```

---

### Task 6: Windows Main-Process Sync Service, Anti-Loop & IPC Bridge

**Files:**
- Create: `windows/src/main/clipboard-sync-service.ts`
- Modify: `windows/src/main/clipboard-history.ts`
- Modify: `windows/src/main/office-services.ts`
- Modify: `windows/src/main/desktop.ts`
- Modify: `windows/src/main/feature-ipc.ts`
- Modify: `windows/src/shared/feature-channels.ts`
- Modify: `windows/src/shared/contracts.ts`
- Modify: `windows/src/preload/index.ts`
- Create: `windows/tests/clipboard-sync-service.test.ts`

**Interfaces:**
- Consumes: `clipboard-sync-core.ts`, `clipboard-sync-stores.ts`, `ClipboardHistoryRecorder` (`performOwnWrite`, `recordRemoteText`, `setNewTextListener`, `state.isEnabled`).
- Produces IPC channels (`FEATURE_ROLES`):
  - `getClipboardSyncState`: `['settings', 'library', 'clipboard-quick']`
  - `saveClipboardSyncSettings`, `clearClipboardSyncSecret`, `generateClipboardSyncKey`, `testClipboardSyncConnection`: `['settings']`
  - `pushClipboardEntryToSync`: `['library', 'clipboard-quick']`
  - Event push channel `clipboardSyncStateChanged`.

- [ ] **Step 1: Write failing tests in `windows/tests/clipboard-sync-service.test.ts`**
  Using an injected `ClipboardSyncTransport`:
  - Local text pushes encrypted payload; sensitive text skipped when `skipSensitiveText` is true; `pushManual(id, confirmedSensitive: false)` throws `SENSITIVE_CONFIRM_REQUIRED:...` and `confirmedSensitive: true` sends it.
  - Inbound poll writes remote entry with `sourceDeviceName`, calls `applyToClipboard` via `performOwnWrite`, and never echoes back.
  - Same `deviceName` with different `deviceId` still receives; own `deviceId` ignored; `epoch` mismatch handles `reset: true` with `messageId` deduplication.
  - Key change / disable aborts in-flight poll and drops stale responses.
  - `FEATURE_ROLES` restricts sync settings mutations strictly to `settings` window and `pushClipboardEntryToSync` to `library`/`clipboard-quick`.

- [ ] **Step 2: Run test to verify failure**
  Run: `node --import tsx --test windows/tests/clipboard-sync-service.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement `clipboard-sync-service.ts` and wire into `clipboard-history.ts`, `office-services.ts`, `desktop.ts` (suspend/resume), `feature-ipc.ts`, `feature-channels.ts`, `contracts.ts`, `preload/index.ts`**

- [ ] **Step 4: Run Windows tests & typecheck**
  Run: `node --import tsx --test windows/tests/clipboard-sync-service.test.ts windows/tests/feature-ipc.test.ts && npm --prefix windows run typecheck`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add windows/src windows/tests/clipboard-sync-service.test.ts
  git commit -m "feat(windows): add clipboard sync service, anti-loop integration, and IPC bridge"
  ```

---

### Task 7: Windows Settings Page & Clipboard History UI Integration

**Files:**
- Create: `windows/src/renderer/clipboard-sync-settings.ts`
- Modify: `windows/src/renderer/settings.html`
- Modify: `windows/src/renderer/settings.ts`
- Modify: `windows/src/renderer/settings.css`
- Modify: `windows/src/renderer/clipboard-history.ts`
- Modify: `windows/src/renderer/clipboard-quick.ts`
- Modify: `windows/src/renderer/library.css`
- Modify: `windows/src/renderer/clipboard-quick.css`
- Modify: `windows/tests/renderer.test.ts`

**Interfaces:**
- Consumes: `window.tcube` clipboard sync bridge methods, `shouldDeferFormRender` from `windows/src/renderer/state.ts`.
- Produces: Sidebar nav item `data-page="sync"`（「跨设备同步」）between `ai` and `maintenance`; source-device badge pills in `clipboard-history.ts` & `clipboard-quick.ts`; manual「发送到同步设备」button with sensitive confirmation flow.

- [ ] **Step 1: Add failing renderer tests in `windows/tests/renderer.test.ts`**
  Verify `settings.html` includes `data-page="sync"`, `clipboard-sync-settings.ts` protects focused form inputs via `shouldDeferFormRender`, and `clipboard-history.ts`/`clipboard-quick.ts` render `sourceDeviceName` badges.

- [ ] **Step 2: Run test to verify failure**
  Run: `node --import tsx --test windows/tests/renderer.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement `clipboard-sync-settings.ts`, wire `settings.html`/`settings.ts`/`settings.css`, and add device badges + manual sync button in `clipboard-history.ts`/`clipboard-quick.ts`**
  Ensure focus protection (`shouldDeferFormRender`) on passive `onClipboardSyncStateChanged` pushes so typing/pasting the sync key never loses focus.

- [ ] **Step 4: Run full Windows typecheck, build, and test suite**
  Run: `npm --prefix windows run typecheck && npm --prefix windows run build && npm --prefix windows test`
  Expected: All tests PASS (0 failures, only Windows-only native tests skipped on macOS).

- [ ] **Step 5: Commit**
  ```bash
  git add windows/src/renderer windows/tests/renderer.test.ts
  git commit -m "feat(windows): add cross-device sync settings page and source device badges"
  ```

---

### Task 8: Bilingual README Usage Guide, Interactive Website Demo & Layout Polish

**Files:**
- Modify: `README.md`
- Modify: `README-CN.md`
- Modify: `windows/README.md`
- Modify: `website/index.html`
- Modify: `website/style.css`
- Modify: `website/app.js`
- Modify: `website/copy.json`
- Modify: `website/PRODUCT.md`

**Interfaces:**
- Preserves established bilingual README layout (`AGENTS.md`) and website dark/light theme, bilingual toggle, and no-JS fallback.
- Adds:
  - Clear 3-step cross-device sync setup & usage guide (default official E2EE relay + optional self-hosted `server/clipboard-sync/`, sensitive-text guard, `autoApplyToClipboard` toggle, device badges) in `README.md`, `README-CN.md`, and `windows/README.md`.
  - Dedicated Cross-Device Clipboard Sync showcase section on the website with an **interactive live-feeling demo** (simulated Mac `⌘C` → encrypted relay pulse → Windows `Ctrl+V` & `[MacBook]` history badge preview, respecting `prefers-reduced-motion` and keyboard controls).
  - Overall website typography, spacing, section rhythm, and card grid layout polish (keeping existing design language from `website/DESIGN.md` / `website/PRODUCT.md`).

- [ ] **Step 1: Audit `website/index.html` & `website/style.css` sections and update bilingual READMEs + `windows/README.md`**
  Update Core Features (clipboard group), Getting Started & Configuration (add concise numbered cross-device sync setup), and Local Data & Privacy (document opt-in E2EE blind relay, zero-disk 30-min TTL, and self-hosting link to `server/clipboard-sync/README.md`).

- [ ] **Step 2: Add cross-device sync section with interactive demo and polish website layout**
  - Update `website/index.html`, `website/style.css`, `website/app.js`, `website/copy.json`, and `website/PRODUCT.md`.
  - Keep every `data-i18n` key in sync across `index.html`, `copy.json`, and `app.js` (zero missing keys).

- [ ] **Step 3: Verify website JS syntax, JSON validity, and `data-i18n` coverage**
  Run: `node --check website/app.js && node -e "const fs=require('fs');const copy=JSON.parse(fs.readFileSync('website/copy.json','utf8'));const html=fs.readFileSync('website/index.html','utf8');const keys=[...html.matchAll(/data-i18n=\"([^\"]+)\"/g)].map(m=>m[1]);const missing=keys.filter(k=>!copy[k]);if(missing.length){console.error('Missing:',missing);process.exit(1);}console.log('Verified',keys.length,'i18n keys');"`
  Expected: `Verified <N> i18n keys`, exit 0.

- [ ] **Step 4: Commit**
  ```bash
  git add README.md README-CN.md windows/README.md website/
  git commit -m "docs: add cross-device sync guide, interactive demo, and website layout polish"
  ```

---

### Task 9: Relay Deployment on `82.156.8.14` & End-to-End Verification

**Files:**
- Create: `docs/verification/2026-12-10-cross-device-clipboard-sync.md`

- [ ] **Step 1: Run full local verification suite across all 3 components**
  Run:
  - `python3 -m unittest discover -s server/clipboard-sync/tests -v`
  - `swift test --scratch-path .build/tests --no-parallel`
  - `npm --prefix windows run typecheck && npm --prefix windows run build && npm --prefix windows test`
  - `git diff --check`
  Expected: All green.

- [ ] **Step 2: Deploy `t-cube-sync.service` and Nginx `/api/clipboard-sync/` to `82.156.8.14`** (requires user SSH access / explicit approval at execution time)
  - Deploy via `server/clipboard-sync/deploy.sh`, verify `nginx -t`, `systemctl is-active t-cube-sync`, and public `https://tcube.gd306.cn/api/clipboard-sync/v1/health` -> `{"ok": true, "version": 1}`.
  - Run an isolated live E2EE push/poll smoke test against a temporary test room and verify `200 OK` + clean decrypt.

- [ ] **Step 3: Record verification evidence and commit**
  Write `docs/verification/2026-12-10-cross-device-clipboard-sync.md` distinguishing automated checks, live relay checks, and physical Mac ↔ Windows manual checks.
