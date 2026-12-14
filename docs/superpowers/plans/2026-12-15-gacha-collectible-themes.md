# T-Cube 5-Tier Sci-Fi Gacha Collectible Themes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the unfinished single-layer collectible theme prototype with a dual-platform (macOS RealityKit + Windows Three.js) 4-layer 3D sci-fi collectible theme system across five rarity tiers (`R < SR < SSR < UR < SP`), complete with a one-time free starter draw, dual-anchor anti-reinstall protection, gacha reveal ceremony, collection gallery, permanent equipping, and strict `0 Hz` idle power saving.

**Architecture:** Both platforms share an identical domain model (`CollectibleState` v1 in isolated `collectibles.json`), a five-tier catalog (`quantumFrost`, `fusionCore`, `arcOverdrive`, `astralPrism`, `eventHorizon` with `42/30/16/9/3` drop weights), and a dual-anchor `EntitlementLedger` (macOS `UserDefaults` suite `local.tcube.launcher.collectibles`; Windows Registry `HKCU\Software\T-Cube\Collectibles`) that prevents duplicate starter draws across reinstalls/upgrades without triggering ad-hoc Keychain prompts. On the rendering side, both RealityKit and Three.js assemble a four-layer 3D scene tree per theme (`outer-halo`, `inner-core`, translucent `energy-shell`, and `orbital-rings` / SP `floating-wings` / batched `floating-particles`) strictly bounded within `r <= 0.92` so nothing clips at the viewport edge or interferes with 4-slot launcher icons, freezing to `0 Hz` immediately when idle.

**Tech Stack:** Swift 6, AppKit, SwiftUI, RealityKit, Metal, Swift Testing / XCTest (macOS 15+); Electron, TypeScript, Three.js (WebGL2), Node test runner (Windows x64).

**Spec:** `docs/superpowers/specs/2026-12-15-gacha-collectible-themes-design.md`

## Global Constraints

- **Rarity order:** strictly `R < SR < SSR < UR < SP` (`quantumFrost`, `fusionCore`, `arcOverdrive`, `astralPrism`, `eventHorizon`).
- **Drop weights:** `R = 42%`, `SR = 30%`, `SSR = 16%`, `UR = 9%`, `SP = 3%` (total `100`), sampled with CSPRNG (`SystemRandomNumberGenerator` on macOS, `crypto.randomInt` on Windows).
- **Viewport envelope:** camera `z = 3.45`, `FOV = 32°` (`z = 0` half-height `≈ 0.989`); all overflowing rings, halos, wings, and floating particles must stay strictly within `r <= 0.92`.
- **Strict idle power saving:** when `hovered == false && interacting == false && awakening == false && (idlePowerSaving == true || autoRotatesWhenIdle == false)`, macOS suspends rendering (`0` Metal submissions) and Windows drops cadence to `0 Hz` (`0` new frames over `600 ms`).
- **Memory & window discipline:** no full-screen Bloom post-processing on Windows; no extra Electron window for the gacha ceremony (embed in Settings window); lazy-create collectible 3D resources only when visible and active, reuse across repeated theme switches, and dispose immediately when unequipped or hidden/occluded.
- **Anti-reinstall & data safety:** `collectibles.json` is isolated from `configuration.json` and backups; macOS secondary anchor uses `UserDefaults(suiteName: "local.tcube.launcher.collectibles")` (never Keychain); Windows secondary anchor uses `HKCU\Software\T-Cube\Collectibles` via `execFile('reg.exe', ..., { windowsHide: true })`; corrupt or unsupported `collectibles.json` stays strictly read-only without overwriting or granting tickets; draw ticket deduction and ownership persistence commit atomically before any animation plays.
- **Launcher & reduced motion preservation:** all 6-face 4-slot curved icons render on top with center dimming during hover; hit testing ignores outer rings/particles; `reduceMotion` skips burst animations and renders hero resting poses immediately.
- **Test hygiene:** unit tests always inject temporary directories and in-memory/temporary `EntitlementLedger` instances; never mutate real `~/Library/Application Support/T-Cube/`, real `UserDefaults`, or real Windows Registry.

## Review Focus

1. **Unowned equip attempt (IPC or hand-edited `collectibles.json`):** `equip` must reject unowned IDs; loading a file whose `equippedThemeId` is not in `owned` must resolve effective equipped theme to `null` without deleting owned records (pinned in Tasks 1 & 4).
2. **Double-click / concurrent draw invocation:** rapid duplicate calls when `drawTickets == 1` must be serialized/guarded so only one draw succeeds and `drawTickets` never drops below `0` (pinned in Tasks 1, 3, & 4).
3. **10s unowned preview while another collectible is equipped:** stopping or expiring preview must restore the previously equipped collectible theme rather than clearing `equippedThemeId` or falling back to classic glass (pinned in Tasks 3 & 6).
4. **Switching to classic theme, enabling theme cycle, or resetting appearance:** must clear `equippedThemeId` to `null` and cancel active preview while preserving `owned`, `drawTickets`, `starterGrant`, and `history` (pinned in Tasks 3 & 6).
5. **Anchor write failure or split-brain recovery:** if secondary OS anchor write fails on first launch, fail closed without granting `drawTickets = 1`; if `collectibles.json` was deleted while OS anchor exists, reconcile to `starterGrant.issued = true, drawTickets = 0`; if `collectibles.json` is corrupt, stay strictly read-only while still allowing non-persistent 10s preview (pinned in Tasks 1, 3, & 4).

---

### Task 1: macOS Core Collectible Catalog, Gacha Engine & Dual-Anchor Store (`CubeCore`)

**Files:**
- Create: `Sources/CubeCore/CollectibleCatalog.swift`
- Create: `Sources/CubeCore/CollectibleStore.swift`
- Test: `Tests/CubeCoreTests/CollectibleStoreTests.swift`

**Interfaces:**
- Produces in `CubeCore`:
  - `public enum CollectibleRarity: String, Codable, CaseIterable, Comparable, Sendable` (`r = "R"`, `sr = "SR"`, `ssr = "SSR"`, `ur = "UR"`, `sp = "SP"`, ordered `r < sr < ssr < ur < sp`)
  - `public enum CollectibleThemeID: String, Codable, CaseIterable, Hashable, Sendable` (`quantumFrost`, `fusionCore`, `arcOverdrive`, `astralPrism`, `eventHorizon`)
  - `public struct CollectibleThemeSpec: Equatable, Sendable` (`id`, `rarity`, `displayName`, `englishName`, `summary`, `dropWeight`, `hasInnerCore`, `hasOrbitalRings`, `hasParticles`, `hasFloatingWings`)
  - `public enum CollectibleCatalog` (`all: [CollectibleThemeSpec]`, `spec(for: CollectibleThemeID) -> CollectibleThemeSpec`, `draw(using: inout some RandomNumberGenerator) -> CollectibleThemeSpec`)
  - `public struct CollectibleState: Codable, Equatable, Sendable` (`version: Int`, `starterGrant: StarterGrantRecord`, `drawTickets: Int`, `equippedThemeId: CollectibleThemeID?`, `owned: [String: CollectibleOwnership]`, `stats: CollectibleStats`, `history: [CollectibleDrawRecord]`)
  - `public protocol CollectibleEntitlementLedger: Sendable` (`readStarterGrant() throws -> StarterGrantAnchor?`, `recordStarterGrant(_ anchor: StarterGrantAnchor) throws`)
  - `public struct UserDefaultsEntitlementLedger: CollectibleEntitlementLedger` (suiteName default `"local.tcube.launcher.collectibles"`)
  - `public enum CollectibleStoreError: Error, Equatable, LocalizedError, Sendable` (`unsupportedVersion(Int)`, `corruptFile`, `noTicketsAvailable`, `themeNotOwned(CollectibleThemeID)`, `ledgerUnavailable(String)`, `readOnlyProtected`)
  - `public final class CollectibleStore: @unchecked Sendable` (`init(url: URL = defaultURL, ledger: any CollectibleEntitlementLedger = UserDefaultsEntitlementLedger())`, `loadOrBootstrap() -> Result<CollectibleState, Error>`, `draw(using:) throws -> (state: CollectibleState, record: CollectibleDrawRecord)`, `equip(_ themeID: CollectibleThemeID?) throws -> CollectibleState`, `reload() -> Result<CollectibleState, Error>`)

- [ ] **Step 1: Write failing tests in `Tests/CubeCoreTests/CollectibleStoreTests.swift`**

Write Swift Testing (`@Test`, `#expect`) cases covering:
- `rarityOrderAndDropWeights`: `CollectibleRarity.allCases == [.r, .sr, .ssr, .ur, .sp]`, strictly increasing `<`, catalog weights sum to `100` (`42, 30, 16, 9, 3`), deterministic draw boundaries hit each exact theme.
- `firstLaunchGrantsSingleStarterTicketAndWritesBothAnchors`: fresh temp file + empty in-memory ledger → `starterGrant.issued == true`, `drawTickets == 1`, file written on disk, ledger anchor recorded with matching `grantId`.
- `reinstallWithDeletedFileDoesNotRegrantStarterTicket`: ledger already contains anchor, `collectibles.json` deleted → `loadOrBootstrap()` reconciles to `starterGrant.issued == true`, `drawTickets == 0`, preserving original `grantId`.
- `upgradeWithExistingFileBackfillsMissingLedgerAnchor`: file has `starterGrant.issued == true`, ledger empty → does not add tickets and backfills ledger anchor.
- `ledgerWriteFailureFailsClosedWithoutGrantingTicket`: throwing ledger on first launch → fails closed, does not write `drawTickets = 1`.
- `corruptOrUnsupportedFileStaysReadOnlyAndUnmodified`: corrupt JSON and `version: 99` return failure, original bytes remain untouched on disk, `draw()` and `equip()` throw `readOnlyProtected`.
- `drawAtomicallyPersistsTicketDecrementAndOwnership`: drawing decrements `drawTickets` to `0`, records ownership + history + `totalDraws == 1` on disk immediately; a second `draw()` throws `noTicketsAvailable` and leaves `drawTickets == 0`.
- `equipRejectsUnownedAndSanitizesHandEditedEquippedID`: `equip(.eventHorizon)` when unowned throws `themeNotOwned`; loading JSON with `equippedThemeId: "eventHorizon"` while unowned resolves effective equipped theme to `nil` without erasing `owned`.

- [ ] **Step 2: Run tests to verify failure**

Run: `swift test --scratch-path .build/tests --no-parallel --filter CollectibleStoreTests`
Expected: FAIL (types not defined).

- [ ] **Step 3: Implement `Sources/CubeCore/CollectibleCatalog.swift` and `Sources/CubeCore/CollectibleStore.swift`**

- Implement `CollectibleRarity`, `CollectibleThemeID`, `CollectibleThemeSpec`, `CollectibleCatalog` with exact Chinese/English names and drop weights from Spec §5.1 & §6.1.
- Implement `CollectibleState` v1 matching the exact JSON field names in Spec §6.2, `StarterGrantAnchor`, `UserDefaultsEntitlementLedger`, and `CollectibleStore` with lock-serialized mutations, atomic file writes (`Data.write(to:options:.atomic)`), write-ledger-first starter bootstrap, corruption guard, and `effectiveEquippedThemeID` helper that validates membership in `owned`.

- [ ] **Step 4: Run tests to verify pass**

Run: `swift test --scratch-path .build/tests --no-parallel --filter CollectibleStoreTests`
Expected: PASS (all `CollectibleStoreTests` green).

- [ ] **Step 5: Commit**

```bash
git add Sources/CubeCore/CollectibleCatalog.swift Sources/CubeCore/CollectibleStore.swift Tests/CubeCoreTests/CollectibleStoreTests.swift
git commit -m "feat(core): add 5-tier collectible catalog and anti-reinstall store"
```

---

### Task 2: macOS 4-Layer 3D Sci-Fi Collectible Renderer (`RealityKit` + Metal)

**Files:**
- Replace: `Sources/TCube/CollectibleShader.swift`
- Replace: `Sources/TCube/CollectibleShell.swift`
- Modify: `Sources/TCube/CubeView.swift`
- Modify: `Sources/TCube/CubeSurfaceView.swift`
- Replace: `Tests/TCubeTests/CollectibleThemeTests.swift`
- Modify: `Tests/TCubeTests/ThemePresentationLifecycleTests.swift`

**Interfaces:**
- Consumes: `CollectibleThemeID`, `CollectibleRarity`, `CollectibleCatalog` from `CubeCore`.
- Produces in `TCube`:
  - `struct ActiveCollectiblePresentation: Equatable` (`theme: CollectibleThemeID`, `awakeningStart: TimeInterval`, `isPreview: Bool`, `func phase(at: TimeInterval, reducedMotion: Bool) -> Float` using `3.4` s awakening duration)
  - `@MainActor final class CollectibleShell`:
    - `let entity: Entity` (root container with child entities `outer-halo`, `inner-core`, `energy-shell`, `orbital-rings`, `floating-wings`, `floating-particles`)
    - `private(set) var submissions: Int` (Metal compute submission count for 0 Hz verification)
    - `static let maxEnvelopeRadius: Float` (`<= 0.92`)
    - `func draw(theme: CollectibleThemeID, phase: Float, time: Float, orientation: simd_quatf, hovered: Bool, contact: SIMD3<Float>?) throws`
    - `func currentEnvelopeRadius(for theme: CollectibleThemeID) -> Float`

- [ ] **Step 1: Write failing tests in `Tests/TCubeTests/CollectibleThemeTests.swift`**

Write tests covering:
- `allFiveTiersStayWithinViewportEnvelope`: for each of the 5 `CollectibleThemeID` cases, instantiate `CollectibleShell`, draw at `phase = 0.5` and `phase = 1.0`, assert `currentEnvelopeRadius(for:) <= 0.92`, assert expected child layer visibility (`quantumFrost` shell only; `fusionCore` enables `inner-core`; `arcOverdrive` enables `outer-halo` + `inner-core` + 1 ring + particles; `astralPrism` enables 2 rings + particles; `eventHorizon` enables black-hole core + 2 rings + `floating-wings` + particles).
- `idleFreezeStopsMetalSubmissionsAfterAwakening`: draw at `phase = 1.0` with identical resting inputs repeatedly → `submissions` increments once and stays constant (`0` additional submissions).
- `repeatedSwitchesReuseShellWithoutLeakingEntities`: switch across all 5 themes 80 times on a single `CollectibleShell` → child entity count stays constant, `entity.children.count` bounded.
- `occludedOrHiddenPresentationDefersShellCreation` (in `ThemePresentationLifecycleTests.swift`): switching collectible themes 80 times while occluded creates zero `CollectibleShell`; showing applies the latest theme and freezes cleanly.
- Preview export helper gated by `TCUBE_RENDER_PREVIEWS=1` to render awakening, desktop-idle (`164×164`), and hovered-with-icons PNGs for all 5 tiers into `.build/collectible-previews/macos/`.

- [ ] **Step 2: Run tests to verify failure**

Run: `swift test --scratch-path .build/tests --no-parallel --filter CollectibleThemeTests`
Expected: FAIL (missing new `CollectibleThemeID` API / 4-layer entities).

- [ ] **Step 3: Implement `Sources/TCube/CollectibleShader.swift` and `Sources/TCube/CollectibleShell.swift`**

- `CollectibleShader.swift`: rewrite the Metal compute kernel for `256×256` per face (`768×512` atlas) outputting RGBA with physical translucent alpha (`0.22–0.72` depending on tier & Fresnel angle; SP center near-clear `~0.10` to showcase the black hole inside) for all 5 themes (`0 = quantumFrost`, `1 = fusionCore`, `2 = arcOverdrive`, `3 = astralPrism`, `4 = eventHorizon`), including crisp Fresnel rims, flowing energy circuits/arcs/caustics, SP collapse-then-burst wave (`phase < 0.28` inward pull, then outward burst), and strong hover center-dimming so launcher icons stay crisp.
- `CollectibleShell.swift`: assemble the 4-layer RealityKit `Entity` hierarchy sharing pre-built procedural `MeshResource`s:
  - `outer-halo`: camera-facing soft radial Additive glow plane behind cube (SSR/UR/SP, `r <= 0.90`).
  - `inner-core`: procedural 3D meshes (`fusionCore` octahedron + inner glow sphere; `arcOverdrive` plasma core + crossed inner arc hoops; `astralPrism` faceted star polyhedron + 4-point flare blades; `eventHorizon` matte-black singularity sphere + tilted golden/violet accretion torus/disk + lensing rim).
  - `energy-shell`: curved superellipsoid atlas mesh using `UnlitMaterial` with `blending = .transparent(opacity: .init(scale: 1.0))` and alpha channel from the Metal `LowLevelTexture`.
  - `orbital-rings`: tilted glowing torus/ribbon rings (`r = 0.78–0.88`, 1 ring for SSR, 2 crossed rings for UR/SP) with procedural radial/sweep streak textures.
  - `floating-wings`: 4 slender diamond energy wing meshes around SP diagonals (`r <= 0.90`).
  - `floating-particles`: single pre-merged billboard-quad `MeshResource` per density tier (SSR 22, UR 42, SP 72 particles in `r ∈ [0.60, 0.92]`) with radial glow sprite texture so all particles draw in 1 draw call.
- Ensure resting hero pose at `phase = 1.0, time = 0` is visually balanced and freezes identically across frames (`Frame` equality check skips Metal dispatch when inputs are unchanged).

- [ ] **Step 4: Wire `Sources/TCube/CubeView.swift` and `Sources/TCube/CubeSurfaceView.swift`**

- Update `CubeView` to read `model.activeCollectiblePresentation` (preview overrides equipped), track `collectibleTime` only while active (`hovered || interacting || awakening || (!idlePowerSavingEnabled && autoRotatesWhenIdle)`), freeze `collectibleTime` at `0` when idle-frozen, enable pointer contact only for `.arcOverdrive`, keep `panels` (curved launcher icons) unaffected and on top, and dispose `collectible` when `activeCollectiblePresentation == nil`.

- [ ] **Step 5: Run tests to verify pass**

Run: `swift test --scratch-path .build/tests --no-parallel --filter "CollectibleThemeTests|ThemePresentationLifecycleTests"`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add Sources/TCube/CollectibleShader.swift Sources/TCube/CollectibleShell.swift Sources/TCube/CubeView.swift Sources/TCube/CubeSurfaceView.swift Tests/TCubeTests/CollectibleThemeTests.swift Tests/TCubeTests/ThemePresentationLifecycleTests.swift
git commit -m "feat(macos): build 4-layer 3D sci-fi collectible renderer across 5 tiers"
```

---

### Task 3: macOS Gacha Model, Reveal Ceremony, Gallery UI & Menu Discovery

**Files:**
- Create: `Sources/TCube/CollectibleModel.swift`
- Create: `Sources/TCube/CollectibleGalleryView.swift`
- Modify: `Sources/TCube/AppModel.swift`
- Modify: `Sources/TCube/AppearanceSettingsView.swift`
- Modify: `Sources/TCube/EditorView.swift`
- Modify: `Sources/TCube/StatusMenuLayout.swift`
- Modify: `Sources/TCube/TCubeApp.swift`
- Test: `Tests/TCubeTests/CollectibleModelTests.swift`

**Interfaces:**
- Consumes: `CollectibleStore`, `CollectibleCatalog`, `CollectibleState`, `CollectibleThemeID` (Task 1); `ActiveCollectiblePresentation` (Task 2).
- Produces in `TCube`:
  - `@MainActor final class CollectibleModel: ObservableObject`:
    - `@Published private(set) var state: CollectibleState`
    - `@Published private(set) var loadErrorMessage: String?`
    - `@Published private(set) var preview: ActiveCollectiblePresentation?`
    - `@Published private(set) var awakeningEpoch: TimeInterval`
    - `var isReadOnlyProtected: Bool`
    - `var drawTickets: Int`
    - `var activePresentation: ActiveCollectiblePresentation?`
    - `func performDraw() throws -> CollectibleDrawRecord`
    - `func equip(_ theme: CollectibleThemeID?)`
    - `func previewTheme(_ theme: CollectibleThemeID?)` (10s auto-expiry, restores equipped theme on end)
    - `func replayAwakening()`
    - `func reload()`
    - `func revealStorageInFinder()`

- [ ] **Step 1: Write failing tests in `Tests/TCubeTests/CollectibleModelTests.swift`**

Write tests covering:
- `starterTicketIsAvailableAndDrawUpdatesOwnership`: bootstrap grants 1 ticket; `performDraw()` decrements to 0, unlocks returned theme, starts awakening presentation; second `performDraw()` throws `noTicketsAvailable`.
- `previewingUnownedThemeRestoresPreviouslyEquippedCollectible`: equip owned theme A → preview unowned theme B → `activePresentation?.theme == B` → call `previewTheme(nil)` → `activePresentation?.theme == A` and `state.equippedThemeId == A`.
- `selectingClassicThemeOrResettingAppearanceClearsEquippedWithoutLosingOwned`: equip owned theme A → call `appModel.applyThemePreset(.ocean)` and `appModel.resetAppearance()` → `collectibleModel.state.equippedThemeId == nil` while `owned` still contains A and `starterGrant.issued == true`.
- `corruptStoreEntersReadOnlyModeButAllowsTenSecondPreview`: corrupt file → `isReadOnlyProtected == true`, `drawTickets == 0`, `performDraw()` throws, `previewTheme(.eventHorizon)` still sets `preview` without writing disk.
- `statusMenuShowsStarterDrawEntryOnlyWhenTicketsPositive`: verify `StatusMenuLayout.updateCollectibleEntry(in:tickets:)` shows `星穹抽卡（免费 1 次）` when `tickets == 1` and hides it when `tickets == 0`.

- [ ] **Step 2: Run tests to verify failure**

Run: `swift test --scratch-path .build/tests --no-parallel --filter CollectibleModelTests`
Expected: FAIL (`CollectibleModel` not defined).

- [ ] **Step 3: Implement `CollectibleModel.swift`, `CollectibleGalleryView.swift`, and wire `AppModel` / `AppearanceSettingsView` / `EditorView` / `StatusMenuLayout` / `TCubeApp`**

- `CollectibleModel.swift`: single `@MainActor` coordinator with in-flight draw guard, 10s preview cancellation timer, `onPresentationChange` hook into `AppModel`/`CubeView`, and `NSWorkspace.shared.activateFileViewerSelecting([store.url])` for Reveal in Finder.
- `AppModel.swift`: hold `collectibles: CollectibleModel` (defaulting to production store, injectable for tests), expose `activeCollectiblePresentation`, and clear `collectibles.clearEquippedForClassicAppearance()` whenever a classic preset, custom color, theme cycle enable, or `resetAppearance()` is applied.
- `CollectibleGalleryView.swift`:
  - Section card in `AppearanceSettingsView`: header `星穹抽卡 · 科幻收藏主题`, glowing ticket pill `免费首抽 × N`, primary button `开启星穹抽卡`, corrupt-file read-only banner with file path + `在访达中显示` + `重新读取`;
  - 5-tier gallery cards (`R / SR / SSR / UR / SP`) with distinct rarity color accents, descriptions, `佩戴` / `已佩戴` / `试看 10 秒` buttons, plus `卸下收藏主题（恢复经典外观）` and `重播桌面觉醒特效`;
  - Embedded SwiftUI `.sheet` gacha ceremony (`2.6s` energy convergence + rarity burst; instant reveal under `accessibilityDisplayShouldReduceMotion`), triggering desktop cube awakening simultaneously and offering `立即佩戴` & `放入图鉴`.
- `EditorView.swift`, `StatusMenuLayout.swift`, `TCubeApp.swift`: show subtle glowing `1` badge on sidebar `外观` item when `model.collectibles.drawTickets > 0`; add menu-bar item `星穹抽卡（免费 1 次）` (hidden when `0`) that opens Settings directly to `.appearance`.

- [ ] **Step 4: Run macOS unit tests to verify pass**

Run: `swift test --scratch-path .build/tests --no-parallel`
Expected: PASS (all `CubeCoreTests` and `TCubeTests` green).

- [ ] **Step 5: Commit**

```bash
git add Sources/TCube/CollectibleModel.swift Sources/TCube/CollectibleGalleryView.swift Sources/TCube/AppModel.swift Sources/TCube/AppearanceSettingsView.swift Sources/TCube/EditorView.swift Sources/TCube/StatusMenuLayout.swift Sources/TCube/TCubeApp.swift Tests/TCubeTests/CollectibleModelTests.swift
git commit -m "feat(macos): add gacha reveal ceremony, collection gallery, and starter draw entry"
```

---

### Task 4: Windows Core Collectible Catalog, Registry-Anchored Store & IPC Contracts

**Files:**
- Create: `windows/src/shared/collectibles.ts`
- Create: `windows/src/core/collectible-catalog.ts`
- Create: `windows/src/main/collectible-store.ts`
- Modify: `windows/src/shared/contracts.ts`
- Modify: `windows/src/main/application.ts`
- Modify: `windows/src/main/ipc.ts`
- Modify: `windows/src/preload/index.ts`
- Test: `windows/tests/collectible-store.test.ts`
- Modify: `windows/tests/host.test.ts`
- Modify: `windows/tests/ipc.test.ts`

**Interfaces:**
- Produces in `windows/src/shared/collectibles.ts`:
  - `CollectibleRarity = 'R' | 'SR' | 'SSR' | 'UR' | 'SP'`
  - `CollectibleThemeId = 'quantumFrost' | 'fusionCore' | 'arcOverdrive' | 'astralPrism' | 'eventHorizon'`
  - `CollectiblePresentation = { theme: CollectibleThemeId; startedAt: number; isPreview: boolean }`
  - `CollectibleState`, `CollectibleSnapshot` (`state`, `readOnlyError: string | null`, `storagePath: string`, `effectiveEquippedThemeId: CollectibleThemeId | null`), `CollectibleDrawResult` (`snapshot`, `record`), `CollectibleBridge` (`getCollectibles()`, `drawCollectible()`, `equipCollectible(themeId: CollectibleThemeId | null)`, `previewCollectible(themeId: CollectibleThemeId | null)`, `replayCollectibleAwakening()`, `reloadCollectibles()`, `revealCollectiblesFile()`, `onCollectibles(cb)`)
- Produces in `windows/src/main/collectible-store.ts`:
  - `interface EntitlementLedger { readStarterGrant(): Promise<StarterGrantAnchor | null>; recordStarterGrant(anchor: StarterGrantAnchor): Promise<void> }`
  - `class WindowsRegistryEntitlementLedger implements EntitlementLedger` (queries/writes `HKCU\Software\T-Cube\Collectibles` via `execFile('reg.exe', ..., { windowsHide: true })`; on non-Windows returns injectable/no-op fallback only in non-win32 dev mode)
  - `class CollectibleStore` (exact parity with macOS Task 1: serialized queue preventing concurrent double-draw, write-ledger-first bootstrap, corruption read-only protection, atomic write via `atomicWriteJSON`, equip validation)

- [ ] **Step 1: Write failing tests in `windows/tests/collectible-store.test.ts` and update `windows/tests/ipc.test.ts` & `windows/tests/host.test.ts`**

Write Node test cases covering:
- 5-tier rarity order & `42/30/16/9/3` weights + deterministic roll boundaries;
- First launch grants 1 ticket and writes both ledger + `collectibles.json`;
- Reinstall (deleted `collectibles.json` + existing ledger anchor) reconciles to `issued: true, drawTickets: 0`;
- Upgrade (existing `collectibles.json` + missing ledger) backfills ledger without extra tickets;
- Ledger write failure fails closed without granting ticket;
- Corrupt JSON or unsupported version enters read-only protection without modifying file bytes;
- Concurrent `Promise.all([store.draw(), store.draw()])` with 1 ticket yields exactly 1 success and 1 `noTicketsAvailable` rejection (`drawTickets === 0`);
- `equip` rejects unowned theme; hand-edited unowned `equippedThemeId` resolves `effectiveEquippedThemeId` to `null`;
- IPC validation rejects unknown theme IDs and non-settings senders on collectible mutation channels.

- [ ] **Step 2: Run tests to verify failure**

Run: `npm --prefix windows test`
Expected: FAIL (missing `collectibles.ts` / `collectible-store.ts`).

- [ ] **Step 3: Implement `collectibles.ts`, `collectible-catalog.ts`, `collectible-store.ts`, and wire `contracts.ts`, `application.ts`, `ipc.ts`, `preload/index.ts`**

- Keep `ViewState.collectible?: CollectiblePresentation` (replacing old `preview?: ThemePreview`) so the widget renderer renders either active 10s preview or permanently equipped collectible seamlessly.
- In `ApplicationHost` (`application.ts`): manage 10s preview expiry timer that restores the previously equipped collectible; clear equipped collectible (without losing `owned`) whenever `applyConfiguration` modifies appearance presets/colors or enables classic `themeCycle`; expose `drawTickets` count for tray menu updates.
- In `ipc.ts` & `preload/index.ts`: validate all channels strictly (`['settings']` sender gate for draw/equip/preview/reload/reveal; allow `'settings'` & `'widget'` for read/state).

- [ ] **Step 4: Run typecheck and tests to verify pass**

Run: `npm --prefix windows run typecheck && npm --prefix windows test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add windows/src/shared/collectibles.ts windows/src/core/collectible-catalog.ts windows/src/main/collectible-store.ts windows/src/shared/contracts.ts windows/src/main/application.ts windows/src/main/ipc.ts windows/src/preload/index.ts windows/tests/collectible-store.test.ts windows/tests/host.test.ts windows/tests/ipc.test.ts
git commit -m "feat(windows): add 5-tier collectible store, registry anchor, and IPC bridge"
```

---

### Task 5: Windows 4-Layer 3D Sci-Fi Collectible Renderer (`Three.js` WebGL2) & Updated Theme Lab

**Files:**
- Replace: `windows/src/renderer/collectible-shader.ts`
- Replace: `windows/src/renderer/collectible.ts`
- Modify: `windows/src/renderer/widget.ts`
- Modify: `windows/scripts/theme-lab/index.html`
- Modify: `windows/scripts/theme-lab/preview.js`
- Modify: `windows/scripts/theme-lab/lab-material.js`
- Modify: `windows/scripts/theme-lab/verify.mjs`
- Modify: `windows/scripts/theme-lab/verify-widget.mjs`
- Test: `windows/tests/collectible-renderer.test.ts`

**Interfaces:**
- Consumes: `CollectiblePresentation`, `CollectibleThemeId` from `windows/src/shared/collectibles.ts`; `createBodyGeometry` from `windows/src/core/geometry.ts`.
- Produces in `windows/src/renderer/collectible.ts`:
  - `export const COLLECTIBLE_MAX_ENVELOPE = 0.92`
  - `export class CollectibleShell`:
    - `readonly root: THREE.Group` (children: `outer-halo`, `inner-core`, `energy-shell`, `orbital-rings`, `floating-wings`, `floating-particles`)
    - `update(presentation: CollectiblePresentation, hovered: boolean, reduced: boolean, activeTime: number, contact: THREE.Vector3 | null, cameraQuaternion: THREE.Quaternion): boolean` (returns `true` while `phase < 1`)
    - `envelopeRadius(theme: CollectibleThemeId): number`
    - `dispose(): void` (disposes all materials & owned geometries; does NOT dispose borrowed `body` geometry)

- [ ] **Step 1: Write failing tests in `windows/tests/collectible-renderer.test.ts`**

Write tests covering:
- All 5 themes assemble exact expected layer visibility (`quantumFrost` shell only; `fusionCore` inner core; `arcOverdrive` halo + core + 1 ring + particles; `astralPrism` halo + core + 2 rings + particles; `eventHorizon` halo + black hole + 2 rings + 4 wings + particles).
- Every owned vertex/ring/wing/particle radius across all 5 themes is `<= 0.92`.
- `update()` returns `true` for `phase < 1`, `false` once `phase >= 1` or `reduced === true`; idle `animationCadence` drops to `0` once awakening ends.
- Switching all 5 themes 80 times reuses child pools with zero unbounded object growth; `dispose()` frees owned geometries/materials without disposing the borrowed `body` geometry.

- [ ] **Step 2: Run tests to verify failure**

Run: `npm --prefix windows test`
Expected: FAIL (`CollectibleShell` missing new API / `root` / 5-tier support).

- [ ] **Step 3: Implement `collectible-shader.ts`, `collectible.ts`, and update `widget.ts`**

- `collectible-shader.ts`:
  - Translucent sci-fi `energy-shell` GLSL (`transparent: true, depthWrite: false`) for all 5 tiers matching macOS Metal shader palettes, Fresnel glow, flowing energy patterns, SP collapse-then-burst wave, and hover center dimming;
  - Lightweight radial soft-glow shader for `outer-halo` (Additive, `depthWrite: false`, zero post-processing Bloom);
  - Flowing streak shader for `orbital-rings` & SP `accretion-disk`;
  - Soft glowing circular-spark point shader for `THREE.Points` `floating-particles`.
- `collectible.ts`: build reusable 4-layer `THREE.Group` with `renderOrder` explicitly ordered (`outer-halo: 1`, `inner-core: 2`, `energy-shell: 3`, `orbital-rings / floating-wings / floating-particles: 4`, leaving `faceMeshes` launcher icons at `renderOrder: 10` on top!).
- `widget.ts`: integrate `state.collectible`, track `collectibleActiveTime` only when actively animating, freeze strictly at `cadence === 0` when idle, enable `contactRay` only for `arcOverdrive`, and call `collectible.dispose()` on unequip and `pagehide`.

- [ ] **Step 4: Update `windows/scripts/theme-lab/` to showcase all 5 new sci-fi tiers**

- Update `index.html`, `preview.js`, `lab-material.js`, `verify.mjs`, and `verify-widget.mjs` to display the 5 new tiers (`R 量子冰晶` → `SP 视界奇点`) using the real `CollectibleShell` (not stale flat shaders), supporting 1–5 switching, awakening replay, hover icons, small desktop size (`164px`), reduced motion, and 0 Hz idle freeze verification. Remove unused `windows/scripts/theme-lab/dragon.png`.

- [ ] **Step 5: Run typecheck, build, and tests to verify pass**

Run: `npm --prefix windows run typecheck && npm --prefix windows run build && npm --prefix windows test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add windows/src/renderer/collectible-shader.ts windows/src/renderer/collectible.ts windows/src/renderer/widget.ts windows/scripts/theme-lab/ windows/tests/collectible-renderer.test.ts
git commit -m "feat(windows): build 4-layer 3D sci-fi collectible renderer and 5-tier theme lab"
```

---

### Task 6: Windows Gacha Ceremony, Collection Gallery UI & Tray Discovery

**Files:**
- Create: `windows/src/renderer/collectibles-ui.ts`
- Modify: `windows/src/renderer/settings.html`
- Modify: `windows/src/renderer/settings.css`
- Modify: `windows/src/renderer/settings.ts`
- Modify: `windows/src/main/desktop.ts`
- Test: `windows/tests/collectibles-ui.test.ts`

**Interfaces:**
- Consumes: `CollectibleBridge`, `CollectibleSnapshot`, `COLLECTIBLE_CATALOG` from `windows/src/shared/collectibles.ts` & `windows/src/core/collectible-catalog.ts`.
- Produces:
  - `renderCollectiblesSection(container, snapshot, api)` & `updateAppearanceNavBadge(tickets)` in `windows/src/renderer/collectibles-ui.ts`
  - `desktop.ts`: tray menu item `星穹抽卡（免费 1 次）` shown only when `drawTickets > 0`, opening Settings window directly to `appearance` page (`#appearance` or IPC navigation message) without creating any extra Electron window.

- [ ] **Step 1: Write failing tests in `windows/tests/collectibles-ui.test.ts`**

Write tests covering:
- Badge helper renders `1` when `drawTickets === 1` and hides badge when `drawTickets === 0`;
- Gallery renders all 5 tiers in exact `R < SR < SSR < UR < SP` order with owned/equipped/preview states;
- Clicking draw calls `drawCollectible()` once (in-flight lock prevents double-click), displays rarity reveal card, and wires `立即佩戴` / `放入图鉴`;
- Read-only corrupt state disables draw/equip, shows file path + `在资源管理器中显示` + `重新读取`, and keeps 10s preview button enabled;
- Closing Settings window still destroys its renderer process per `v0.27.2` memory optimization.

- [ ] **Step 2: Run tests to verify failure**

Run: `npm --prefix windows test`
Expected: FAIL (`collectibles-ui.ts` not defined).

- [ ] **Step 3: Implement `collectibles-ui.ts` and integrate into `settings.html`, `settings.css`, `settings.ts`, and `desktop.ts`**

- Build the Appearance page collectible card + 5-tier grid + in-page gacha ceremony modal overlay (strict CSP compliant: no inline scripts/styles, pure DOM + CSS transitions/keyframes, `@media (prefers-reduced-motion: reduce)` fast reveal).
- Wire sidebar `appearance` button badge (`<span class="nav-badge" hidden>`) and `desktop.ts` tray item + `showSettings('appearance')` route so clicking the tray starter-draw entry opens directly to Appearance.
- Ensure clicking any classic preset, custom color, theme cycle toggle, or Reset Appearance in `settings.ts` clears equipped collectible without touching owned items.

- [ ] **Step 4: Run typecheck, build, and full Windows test suite**

Run: `npm --prefix windows run typecheck && npm --prefix windows run build && npm --prefix windows test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add windows/src/renderer/collectibles-ui.ts windows/src/renderer/settings.html windows/src/renderer/settings.css windows/src/renderer/settings.ts windows/src/main/desktop.ts windows/tests/collectibles-ui.test.ts
git commit -m "feat(windows): add gacha reveal modal, collection gallery, and tray discovery"
```

---

### Task 7: Dual-Platform Native Visual Verification, Cleanup & Documentation Sync

**Files:**
- Remove obsolete prototype files: `docs/plans/2026-12-14-collectible-themes.md`, `docs/design/2026-12-14-collectible-themes.png`, stale 2-theme screenshots in `docs/images/collectibles/`
- Create fresh 5-tier comparison & verification captures in `docs/images/collectibles/`
- Modify: `README.md`, `README-CN.md`, `windows/README.md`, `AGENTS.md` (revert any accidental prototype edits in `AGENTS.md` and document final 5-tier collectible themes concisely per README style guidelines)

- [ ] **Step 1: Run macOS full build, tests, and native 5-tier visual + 0 Hz probe captures**

Run:
```bash
swift build --scratch-path .build/app
swift test --scratch-path .build/tests --no-parallel
env TCUBE_RENDER_PREVIEWS=1 swift test --scratch-path .build/tests --no-parallel --filter CollectibleThemeTests
```
Expected: all Swift tests pass and export all 5 tiers' awakening, desktop-idle, and hovered-with-icons PNGs.

- [ ] **Step 2: Run Windows full build, tests, theme-lab verification, and Electron 5-tier widget captures**

Run:
```bash
npm --prefix windows run typecheck
npm --prefix windows run build
npm --prefix windows test
node windows/scripts/theme-lab/build.mjs
node windows/scripts/theme-lab/verify.mjs
node windows/scripts/theme-lab/verify-widget.mjs
```
Expected: all checks pass, 0 Hz idle freeze confirmed, zero console/WebGL errors, all 5 tiers rendered cleanly.

- [ ] **Step 3: Visually inspect all 5 tiers (`R / SR / SSR / UR / SP`) on both macOS and Windows**

Read the rendered PNGs directly using `read_file` to verify:
- Dramatic visual escalation from R → SR → SSR → UR → SP;
- Clear 3D internal cores (SR/SSR/UR/SP), overflowing orbital rings (SSR/UR/SP), floating wings (SP), and floating particles (SSR/UR/SP) with zero edge clipping;
- Crisp launcher icons during hover and high-contrast hero appearance on both light and dark backgrounds.
- If any tier looks weak or clipped, tune shader/geometry parameters and re-verify before proceeding.

- [ ] **Step 4: Clean up obsolete prototype artifacts, update docs, and run final `git diff --check`**

- Remove obsolete 2026-12-14 prototype files (`docs/plans/2026-12-14-collectible-themes.md`, `docs/design/2026-12-14-collectible-themes.png`, stale old screenshots) and keep curated fresh 5-tier native captures under `docs/images/collectibles/`.
- Sync `README.md`, `README-CN.md`, `windows/README.md`, and verify `AGENTS.md` stays clean.
- Run `git diff --check` and re-run both `swift test --scratch-path .build/tests --no-parallel` and `npm --prefix windows test`.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "docs(collectibles): update 5-tier visual captures and bilingual docs"
```
