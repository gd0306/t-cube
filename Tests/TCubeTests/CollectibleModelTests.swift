import AppKit
import CubeCore
import Foundation
import SwiftUI
import Testing
@testable import TCube

@MainActor
private final class TestClock {
    var value: TimeInterval

    init(_ value: TimeInterval) {
        self.value = value
    }
}

private final class TestEntitlementLedger: CollectibleEntitlementLedger, @unchecked Sendable {
    private let lock = NSLock()
    private var anchor: StarterGrantAnchor?

    init(anchor: StarterGrantAnchor? = nil) {
        self.anchor = anchor
    }

    func readStarterGrant() throws -> StarterGrantAnchor? {
        lock.lock()
        defer { lock.unlock() }
        return anchor
    }

    func recordStarterGrant(_ anchor: StarterGrantAnchor) throws {
        lock.lock()
        defer { lock.unlock() }
        self.anchor = anchor
    }
}

@MainActor
private final class CollectibleMenuTarget: NSObject {
    var invokedTitles: [String] = []

    @objc func handleAction(_ sender: NSMenuItem) {
        invokedTitles.append(sender.title)
    }
}

@MainActor
struct CollectibleModelTests {
    private func makeTempDirectory() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("TCubeCollectibleModelTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func writeSeededState(
        to url: URL,
        ownedThemes: [CollectibleThemeID],
        equippedThemeId: CollectibleThemeID? = nil,
        drawTickets: Int = 0
    ) throws {
        let now = Date(timeIntervalSince1970: 1_765_756_800)
        var owned: [String: CollectibleOwnership] = [:]
        var history: [CollectibleDrawRecord] = []
        for theme in ownedThemes {
            owned[theme.rawValue] = CollectibleOwnership(firstObtainedAt: now, count: 1)
            history.append(
                CollectibleDrawRecord(
                    themeId: theme,
                    rarity: CollectibleCatalog.spec(for: theme).rarity,
                    source: CollectibleDrawRecord.starterSource,
                    drawnAt: now
                )
            )
        }
        let state = CollectibleState(
            version: CollectibleState.currentVersion,
            starterGrant: StarterGrantRecord(
                issued: true,
                grantId: UUID().uuidString.lowercased(),
                issuedAt: now
            ),
            drawTickets: drawTickets,
            equippedThemeId: equippedThemeId,
            owned: owned,
            stats: CollectibleStats(totalDraws: ownedThemes.count, pityCounter: 0),
            history: history
        )
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        encoder.dateEncodingStrategy = .iso8601
        let data = try encoder.encode(state)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }

    @Test func starterTicketIsAvailableAndDrawUpdatesOwnership() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }

        let clock = TestClock(500)
        let store = CollectibleStore(
            url: dir.appendingPathComponent("collectibles.json"),
            ledger: TestEntitlementLedger()
        )
        let model = CollectibleModel(store: store, now: { clock.value })

        #expect(!model.isReadOnlyProtected)
        #expect(model.loadErrorMessage == nil)
        #expect(model.drawTickets == 3)
        #expect(model.state.starterGrant.issued == true)
        #expect(model.state.owned.isEmpty)
        #expect(model.activePresentation == nil)

        clock.value = 512.5
        let record = try model.performDraw()

        #expect(model.drawTickets == 2)
        #expect(model.state.isOwned(record.themeId))
        #expect(model.state.stats.totalDraws == 1)
        #expect(model.state.history == [record])
        #expect(model.awakeningEpoch == 512.5)
        #expect(model.activePresentation?.theme == record.themeId)
        #expect(model.activePresentation?.isAwakening(at: 512.5, reducedMotion: false) == true)

        _ = try model.performDraw()
        _ = try model.performDraw()
        #expect(throws: CollectibleStoreError.noTicketsAvailable) {
            _ = try model.performDraw()
        }
        #expect(model.drawTickets == 0)
    }

    @Test func rapidDrawsNeverExceedStarterGrantOrDropBelowZero() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }

        let store = CollectibleStore(
            url: dir.appendingPathComponent("collectibles.json"),
            ledger: TestEntitlementLedger()
        )
        let model = CollectibleModel(store: store)
        #expect(model.drawTickets == 3)

        var successes = 0
        var failures = 0
        for _ in 0..<4 {
            do {
                _ = try model.performDraw()
                successes += 1
            } catch {
                failures += 1
            }
        }

        #expect(successes == 3)
        #expect(failures == 1)
        #expect(model.drawTickets == 0)
        #expect(model.state.stats.totalDraws == 3)
    }

    @Test func previewingUnownedThemeRestoresPreviouslyEquippedCollectible() async throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }

        let fileURL = dir.appendingPathComponent("collectibles.json")
        try writeSeededState(to: fileURL, ownedThemes: [.quantumFrost], equippedThemeId: nil, drawTickets: 0)

        let clock = TestClock(100)
        let store = CollectibleStore(url: fileURL, ledger: TestEntitlementLedger())
        let model = CollectibleModel(store: store, previewDuration: .milliseconds(70), now: { clock.value })

        model.equip(.quantumFrost)
        #expect(model.state.equippedThemeId == .quantumFrost)
        #expect(model.activePresentation?.theme == .quantumFrost)
        #expect(model.activePresentation?.isPreview == false)

        // Manual stop restores equipped collectible A (never falling back to classic glass).
        clock.value = 110
        model.previewTheme(.eventHorizon)
        #expect(!model.state.isOwned(.eventHorizon))
        #expect(model.activePresentation?.theme == .eventHorizon)
        #expect(model.activePresentation?.isPreview == true)
        #expect(model.state.equippedThemeId == .quantumFrost)

        model.previewTheme(nil)
        #expect(model.preview == nil)
        #expect(model.activePresentation?.theme == .quantumFrost)
        #expect(model.activePresentation?.isPreview == false)
        #expect(model.state.equippedThemeId == .quantumFrost)

        // Automatic timer expiry also restores equipped collectible A.
        clock.value = 120
        model.previewTheme(.astralPrism)
        #expect(model.activePresentation?.theme == .astralPrism)
        #expect(model.activePresentation?.isPreview == true)

        try await Task.sleep(for: .milliseconds(160))
        #expect(model.preview == nil)
        #expect(model.activePresentation?.theme == .quantumFrost)
        #expect(model.activePresentation?.isPreview == false)
        #expect(model.state.equippedThemeId == .quantumFrost)
    }

    @Test func selectingClassicThemeOrResettingAppearanceClearsEquippedWithoutLosingOwned() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }

        let configURL = dir.appendingPathComponent("configuration.json")
        let collectiblesURL = dir.appendingPathComponent("collectibles.json")
        try writeSeededState(to: collectiblesURL, ownedThemes: [.arcOverdrive], equippedThemeId: .arcOverdrive, drawTickets: 0)

        let collectibleStore = CollectibleStore(url: collectiblesURL, ledger: TestEntitlementLedger())
        let collectibleModel = CollectibleModel(store: collectibleStore)
        let appModel = AppModel(store: ConfigurationStore(url: configURL), collectibles: collectibleModel)
        defer { appModel.stopThemeCycle() }

        #expect(appModel.activeCollectiblePresentation?.theme == .arcOverdrive)

        // 1. Applying classic theme preset clears equipped & preview while preserving owned/grant.
        collectibleModel.previewTheme(.eventHorizon)
        #expect(appModel.activeCollectiblePresentation?.theme == .eventHorizon)

        appModel.applyThemePreset(.ocean)
        #expect(collectibleModel.state.equippedThemeId == nil)
        #expect(collectibleModel.preview == nil)
        #expect(appModel.activeCollectiblePresentation == nil)
        #expect(collectibleModel.state.isOwned(.arcOverdrive))
        #expect(collectibleModel.state.starterGrant.issued == true)
        #expect(collectibleModel.state.history.count == 1)

        // 2. Changing cube scale does NOT unequip collectible.
        collectibleModel.equip(.arcOverdrive)
        appModel.change { $0.scale = 1.2 }
        #expect(collectibleModel.state.equippedThemeId == .arcOverdrive)
        #expect(appModel.activeCollectiblePresentation?.theme == .arcOverdrive)

        // 3. Changing custom material/color clears equipped collectible.
        appModel.change { $0.appearance.material = .slime }
        #expect(collectibleModel.state.equippedThemeId == nil)
        #expect(appModel.activeCollectiblePresentation == nil)
        #expect(collectibleModel.state.isOwned(.arcOverdrive))

        // 4. Enabling classic theme cycle clears equipped collectible.
        collectibleModel.equip(.arcOverdrive)
        appModel.change { $0.themeCycle.isEnabled = true }
        #expect(collectibleModel.state.equippedThemeId == nil)
        #expect(appModel.activeCollectiblePresentation == nil)

        // 5. Resetting appearance clears equipped collectible and preview while preserving owned & grant.
        collectibleModel.equip(.arcOverdrive)
        collectibleModel.previewTheme(.astralPrism)
        appModel.resetAppearance()
        #expect(collectibleModel.state.equippedThemeId == nil)
        #expect(collectibleModel.preview == nil)
        #expect(appModel.activeCollectiblePresentation == nil)
        #expect(collectibleModel.state.isOwned(.arcOverdrive))
        #expect(collectibleModel.state.starterGrant.issued == true)
        #expect(collectibleModel.state.history.count == 1)
    }

    @Test func corruptStoreEntersReadOnlyModeButAllowsTenSecondPreview() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }

        let fileURL = dir.appendingPathComponent("collectibles.json")
        let corruptBytes = Data("{corrupt-json".utf8)
        try corruptBytes.write(to: fileURL)

        var revealedURL: URL?
        let store = CollectibleStore(url: fileURL, ledger: TestEntitlementLedger())
        let model = CollectibleModel(store: store, revealInFinder: { revealedURL = $0 })

        #expect(model.isReadOnlyProtected == true)
        #expect(model.drawTickets == 0)
        #expect(model.loadErrorMessage != nil)
        #expect(model.storagePath == fileURL.path)

        #expect(throws: CollectibleStoreError.readOnlyProtected) {
            _ = try model.performDraw()
        }
        model.equip(.eventHorizon)
        #expect(model.state.equippedThemeId == nil)
        #expect(try Data(contentsOf: fileURL) == corruptBytes)

        // Non-persistent 10s preview must still work without writing disk.
        model.previewTheme(.eventHorizon)
        #expect(model.preview?.theme == .eventHorizon)
        #expect(model.preview?.isPreview == true)
        #expect(model.activePresentation?.theme == .eventHorizon)
        #expect(try Data(contentsOf: fileURL) == corruptBytes)

        model.revealStorageInFinder()
        #expect(revealedURL == fileURL)

        // Fixing file and reloading recovers from read-only protection.
        try writeSeededState(to: fileURL, ownedThemes: [.fusionCore], equippedThemeId: .fusionCore, drawTickets: 0)
        model.reload()
        #expect(model.isReadOnlyProtected == false)
        #expect(model.loadErrorMessage == nil)
        #expect(model.state.effectiveEquippedThemeID == .fusionCore)
    }

    @Test func statusMenuOmitsFreeDrawPromptItem() throws {
        _ = NSApplication.shared
        let target = CollectibleMenuTarget()
        let action = #selector(CollectibleMenuTarget.handleAction(_:))
        let menu = StatusMenuLayout.make(
            target: target,
            actions: .init(
                toggleCube: action,
                contentLibrary: action,
                clipboardHistory: action,
                pauseClipboard: action,
                settings: action,
                collectibleGacha: action,
                checkUpdates: action,
                changeSize: action,
                quit: action
            ),
            placementMenu: CubePlacementMenu(selection: { _ in })
        )

        #expect(menu.items.allSatisfy { !$0.title.contains("星穹祈愿") })
    }

    @Test func galleryAndEditorLayoutRenderCleanlyWithIsolatedStore() throws {
        _ = NSApplication.shared
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }

        let appModel = AppModel(store: ConfigurationStore(url: dir.appendingPathComponent("configuration.json")))
        defer { appModel.stopThemeCycle() }

        #expect(appModel.collectibles.drawTickets == 3)

        let navigation = SettingsNavigation()
        navigation.select(.appearance)
        #expect(navigation.selection == .appearance)

        let editor = NSHostingView(rootView: EditorView(model: appModel, navigation: navigation))
        editor.frame = NSRect(x: 0, y: 0, width: 980, height: 640)
        editor.layoutSubtreeIfNeeded()
        #expect(editor.fittingSize.width > 0 && editor.fittingSize.height > 0)
    }

    @Test func deferredDrawPreviewPersistsImmediatelyAndStartsOnReveal() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }

        let fileURL = dir.appendingPathComponent("collectibles.json")
        let store = CollectibleStore(url: fileURL, ledger: TestEntitlementLedger())
        let model = CollectibleModel(store: store, previewDuration: .seconds(10))

        #expect(model.isStarterFreeDrawAvailable == true)
        let record = try model.performDraw(previewImmediately: false)
        #expect(model.drawTickets == 2)
        #expect(model.isStarterFreeDrawAvailable == false)
        #expect(model.state.isOwned(record.themeId))
        #expect(model.preview == nil)
        #expect(model.activePresentation == nil)

        model.previewTheme(record.themeId)
        #expect(model.preview?.theme == record.themeId)
        #expect(model.activePresentation?.theme == record.themeId)
    }

    private actor MockDeviceGrantClient: DeviceGrantClientProtocol {
        var pendingGrants: [RemoteCollectibleGrant] = []
        var ackedGrantIDs: [[String]] = []
        var lastClaimAppliedIDs: [String] = []
        var shouldFailAck = false

        func setPending(_ grants: [RemoteCollectibleGrant]) {
            pendingGrants = grants
        }

        func appendPending(_ grant: RemoteCollectibleGrant) {
            pendingGrants.append(grant)
        }

        func setShouldFailAck(_ value: Bool) {
            shouldFailAck = value
        }

        func claim(
            deviceID: String,
            appVersion: String?,
            appliedGrantIDs: [String]
        ) async throws -> [RemoteCollectibleGrant] {
            lastClaimAppliedIDs = appliedGrantIDs
            let applied = Set(appliedGrantIDs)
            return pendingGrants.filter { !applied.contains($0.grantId) }
        }

        func ack(deviceID: String, grantIDs: [String]) async throws {
            if shouldFailAck {
                throw DeviceGrantClientError.httpStatus(503, "temp")
            }
            ackedGrantIDs.append(grantIDs)
            let acked = Set(grantIDs)
            pendingGrants.removeAll { acked.contains($0.grantId) }
        }
    }

    @Test func syncRemoteGrantsCreditsTicketsIdempotentlyAndSelfHealsLostAck() async throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }

        let fileURL = dir.appendingPathComponent("collectibles.json")
        let store = CollectibleStore(url: fileURL, ledger: TestEntitlementLedger())
        let mockClient = MockDeviceGrantClient()
        await mockClient.setPending([
            RemoteCollectibleGrant(grantId: "grt_alpha", type: "draw_tickets", amount: 3, reason: "VIP")
        ])
        await mockClient.setShouldFailAck(true)

        let model = CollectibleModel(
            store: store,
            deviceID: "TC-M-AQD5-N770-KYT3-N",
            grantClient: mockClient
        )
        #expect(model.drawTickets == 3) // Starter grant

        // First sync: credits +3 locally even though ack fails, and activates unseen grant red dot.
        let added1 = await model.syncRemoteGrants(silent: false)
        #expect(added1 == 3)
        #expect(model.drawTickets == 6)
        #expect(model.hasUnseenGrantBadge == true)
        #expect(model.state.appliedGrantIds == ["grt_alpha"])
        #expect(model.grantSyncIsError == false)
        #expect(model.grantSyncStatus?.contains("+3") == true)

        // Clicking「星穹祈愿」clears the red dot durably.
        model.markGrantBadgeSeen()
        #expect(model.hasUnseenGrantBadge == false)

        // Second sync with ack now working: sends appliedGrantIds, does not double-credit or re-enable badge!
        await mockClient.setShouldFailAck(false)
        let added2 = await model.syncRemoteGrants(silent: false)
        #expect(added2 == 0)
        #expect(model.drawTickets == 6)
        #expect(model.hasUnseenGrantBadge == false)
        #expect(await mockClient.lastClaimAppliedIDs == ["grt_alpha"])
        #expect(model.grantSyncStatus == "当前暂无新的下发权益")

        // Third sync with a brand-new grant: credits +2, acks cleanly, and re-enables badge.
        await mockClient.appendPending(
            RemoteCollectibleGrant(grantId: "grt_beta", type: "draw_tickets", amount: 2, reason: "Event")
        )
        let added3 = await model.syncRemoteGrants(silent: true)
        #expect(added3 == 2)
        #expect(model.drawTickets == 8)
        #expect(model.hasUnseenGrantBadge == true)
        #expect(await mockClient.ackedGrantIDs.last == ["grt_beta"])
    }

    @Test func tenDrawAtomicallyDeductsTenTicketsAndRejectsWhenInsufficient() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }

        let fileURL = dir.appendingPathComponent("collectibles.json")
        try writeSeededState(to: fileURL, ownedThemes: [], equippedThemeId: nil, drawTickets: 9)
        let store = CollectibleStore(url: fileURL, ledger: TestEntitlementLedger())
        let model = CollectibleModel(store: store)

        // 9 tickets must fail a 10-draw without mutating ticket count.
        #expect(throws: CollectibleStoreError.noTicketsAvailable) {
            _ = try model.performDraws(count: 10, previewImmediately: false)
        }
        #expect(model.drawTickets == 9)

        // Grant +2 tickets -> 11 total -> 10-draw succeeds atomically leaving 1 ticket.
        _ = try store.applyRemoteGrants([
            RemoteCollectibleGrant(grantId: "grt_ten", type: "draw_tickets", amount: 2)
        ])
        model.reload()
        #expect(model.drawTickets == 11)

        let records = try model.performDraws(count: 10, previewImmediately: false)
        #expect(records.count == 10)
        #expect(model.drawTickets == 1)
        #expect(model.state.stats.totalDraws == 10)
        #expect(model.preview == nil)
    }

    @Test @MainActor func syncRemoteGrantsAppliesResetCollectionAndRestoresClassicPresentation() async throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }

        let fileURL = dir.appendingPathComponent("collectibles.json")
        try writeSeededState(
            to: fileURL,
            ownedThemes: [.quantumFrost, .eventHorizon],
            equippedThemeId: .eventHorizon,
            drawTickets: 4
        )
        let store = CollectibleStore(url: fileURL, ledger: TestEntitlementLedger())
        let mockClient = MockDeviceGrantClient()
        await mockClient.setPending([
            RemoteCollectibleGrant(grantId: "grt_remote_reset", type: "reset_collection", clearTickets: true),
            RemoteCollectibleGrant(grantId: "grt_remote_topup", type: "draw_tickets", amount: 50)
        ])

        var presentationChanges = 0
        let model = CollectibleModel(
            store: store,
            deviceID: "TC-M-AQD5-N770-KYT3-N",
            grantClient: mockClient
        )
        model.onPresentationChange = { presentationChanges += 1 }
        #expect(model.state.effectiveEquippedThemeID == .eventHorizon)
        #expect(model.state.owned.count == 2)

        let added = await model.syncRemoteGrants(silent: false)
        #expect(added == 50)
        #expect(model.state.owned.isEmpty)
        #expect(model.state.effectiveEquippedThemeID == nil)
        #expect(model.drawTickets == 50)
        #expect(model.hasUnseenGrantBadge == true)
        #expect(presentationChanges >= 1)
        #expect(model.grantSyncStatus?.contains("已重置图鉴") == true)
        #expect(await mockClient.ackedGrantIDs.last == ["grt_remote_reset", "grt_remote_topup"])
    }

    @Test @MainActor func syncRemoteGrantsCapsClaimAppliedIDsTo500AndBatchesAckTo200() async throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }

        let fileURL = dir.appendingPathComponent("collectibles.json")
        let store = CollectibleStore(url: fileURL, ledger: TestEntitlementLedger())
        let historical = (0..<520).map { index in
            RemoteCollectibleGrant(grantId: String(format: "grt_old_%04d", index), type: "draw_tickets", amount: 1)
        }
        _ = try store.applyRemoteGrants(historical)

        let incoming = (0..<205).map { index in
            RemoteCollectibleGrant(grantId: String(format: "grt_new_%04d", index), type: "draw_tickets", amount: 1)
        }
        let mockClient = MockDeviceGrantClient()
        await mockClient.setPending(incoming)

        let model = CollectibleModel(
            store: store,
            deviceID: "TC-M-AQD5-N770-KYT3-N",
            grantClient: mockClient
        )
        let added = await model.syncRemoteGrants(silent: true)
        #expect(added == 205)
        #expect(model.state.appliedGrantIds.count == 725)

        let sentClaim = await mockClient.lastClaimAppliedIDs
        #expect(sentClaim.count == 500)
        #expect(sentClaim.first == "grt_old_0020")
        #expect(sentClaim.last == "grt_old_0519")

        let ackBatches = await mockClient.ackedGrantIDs
        #expect(ackBatches.map(\.count) == [200, 5])
        #expect(ackBatches.flatMap { $0 }.count == 205)
    }

    @Test func ceremonyGalleryMaskHidesNewDrawUntilAnimationCompletes() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }

        let fileURL = dir.appendingPathComponent("collectibles.json")
        let store = CollectibleStore(url: fileURL, ledger: TestEntitlementLedger())
        let model = CollectibleModel(store: store)
        #expect(model.state.owned.isEmpty)
        #expect(model.galleryState.owned.isEmpty)

        // Freeze background gallery before draw while persisting atomically to state.
        model.beginCeremonyGalleryMask()
        let records = try model.performDraws(count: 1, previewImmediately: false)
        #expect(records.count == 1)
        #expect(model.state.isOwned(records[0].themeId))
        #expect(model.galleryState.owned.isEmpty)
        #expect(model.galleryState.drawTickets == 3)

        // Once the opening ceremony ends (or is skipped), galleryState exposes the drawn theme.
        model.commitCeremonyGalleryReveal()
        #expect(model.galleryState.isOwned(records[0].themeId))
        #expect(model.galleryState.drawTickets == 2)
    }
}
