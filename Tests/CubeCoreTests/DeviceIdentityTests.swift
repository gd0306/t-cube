import CubeCore
import Foundation
import Testing

@Suite("Device Identity & Remote Grants")
struct DeviceIdentityTests {
    private final class MockLedger: CollectibleEntitlementLedger, @unchecked Sendable {
        var anchor: StarterGrantAnchor?
        func readStarterGrant() throws -> StarterGrantAnchor? { anchor }
        func recordStarterGrant(_ anchor: StarterGrantAnchor) throws { self.anchor = anchor }
    }

    @Test("Cross-platform test vectors match Python and Windows bit-for-bit")
    func crossPlatformVectors() {
        let macID = DeviceIdentity.derive(
            platform: .macos,
            rawHardwareID: "8F1A2B3C-4D5E-6F70-8192-A3B4C5D6E7F8"
        )
        let winID = DeviceIdentity.derive(
            platform: .windows,
            rawHardwareID: "8f1a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8"
        )

        #expect(macID == "TC-M-AQD5-N770-KYT3-N")
        #expect(winID == "TC-W-6P4A-HZF9-DHX7-E")
        #expect(DeviceIdentity.derive(platform: .macos, rawHardwareID: "  8f1a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8 \n") == macID)
        #expect(DeviceIdentity.derive(platform: .macos, rawHardwareID: "   ") == nil)
    }

    @Test("Normalization and check-digit validation catch typos and invalid platforms")
    func validationRejectsTampering() {
        let valid = "TC-M-AQD5-N770-KYT3-N"
        let parsed = DeviceIdentity.normalizeAndValidate("  tc-m-aqd5-n770-kyt3-n  ")
        #expect(parsed?.deviceID == valid)
        #expect(parsed?.platform == .macos)

        #expect(DeviceIdentity.normalizeAndValidate("TC-M-AQD5-N770-KYT3-0") == nil)
        #expect(DeviceIdentity.normalizeAndValidate("TC-X-AQD5-N770-KYT3-N") == nil)
        #expect(DeviceIdentity.normalizeAndValidate("TC-M-IQD5-N770-KYT3-N") == nil)
        #expect(DeviceIdentity.normalizeAndValidate("not-a-device-id") == nil)
    }

    @Test("macOS hardware resolution stays deterministic across calls and uses fallback when hardware ID is unavailable")
    func macOSResolutionAndFallback() {
        let derived = DeviceIdentity.resolveCurrentMacOS(
            hardwareIDProvider: { "8F1A2B3C-4D5E-6F70-8192-A3B4C5D6E7F8" }
        )
        #expect(derived == "TC-M-AQD5-N770-KYT3-N")

        // Real host resolution should always yield a valid TC-M-* identity code.
        let hostID = DeviceIdentity.resolveCurrentMacOS()
        let validated = DeviceIdentity.normalizeAndValidate(hostID)
        #expect(validated?.platform == .macos)
        #expect(validated?.deviceID == hostID)

        // Fallback suite stays stable across repeated resolutions.
        let suite = "local.tcube.tests.device-id.\(UUID().uuidString)"
        defer { UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite) }
        let firstFallback = DeviceIdentity.resolveCurrentMacOS(
            hardwareIDProvider: { nil },
            fallbackSuiteName: suite
        )
        let secondFallback = DeviceIdentity.resolveCurrentMacOS(
            hardwareIDProvider: { nil },
            fallbackSuiteName: suite
        )
        #expect(firstFallback == secondFallback)
        #expect(DeviceIdentity.normalizeAndValidate(firstFallback)?.platform == .macos)
    }

    @Test("Legacy v1 collectibles.json without appliedGrantIds decodes seamlessly and applies remote grants idempotently")
    func legacyDecodeAndIdempotentRemoteGrants() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("tcube-device-grant-tests-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)

        let url = dir.appendingPathComponent("collectibles.json")
        let legacyJSON = """
        {
          "drawTickets": 0,
          "equippedThemeId": null,
          "history": [],
          "owned": {},
          "starterGrant": {
            "grantId": "starter-legacy-1",
            "issued": true,
            "issuedAt": "2026-01-01T00:00:00Z"
          },
          "stats": {
            "pityCounter": 0,
            "totalDraws": 1
          },
          "version": 1
        }
        """
        try Data(legacyJSON.utf8).write(to: url)

        let ledger = MockLedger()
        let store = CollectibleStore(url: url, ledger: ledger)
        let loaded = try store.loadOrBootstrap().get()
        #expect(loaded.appliedGrantIds.isEmpty)
        #expect(loaded.drawTickets == 0)

        let grant1 = RemoteCollectibleGrant(grantId: "grt_001", type: "draw_tickets", amount: 3, reason: "VIP")
        let grant2 = RemoteCollectibleGrant(grantId: "grt_002", type: "draw_tickets", amount: 2, reason: "Bonus")
        let unsupported = RemoteCollectibleGrant(grantId: "grt_003", type: "unknown_type", amount: 5)

        // Apply batch containing duplicates and an unsupported future grant type.
        let first = try store.applyRemoteGrants([grant1, grant1, grant2, unsupported])
        #expect(first.addedTickets == 5)
        #expect(first.newlyAppliedGrantIds == ["grt_001", "grt_002"])
        #expect(first.state.drawTickets == 5)
        #expect(first.state.appliedGrantIds == ["grt_001", "grt_002"])

        // Re-applying already processed grants is a pure no-op.
        let second = try store.applyRemoteGrants([grant1, grant2])
        #expect(second.addedTickets == 0)
        #expect(second.newlyAppliedGrantIds.isEmpty)
        #expect(second.state.drawTickets == 5)

        // Reloading from disk preserves appliedGrantIds and tickets.
        let reloaded = try store.reload().get()
        #expect(reloaded.drawTickets == 5)
        #expect(reloaded.appliedGrantIds == ["grt_001", "grt_002"])
    }

    @Test func applyRemoteGrantsSupportsResetCollectionAndOrdering() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("tcube-device-reset-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let url = dir.appendingPathComponent("collectibles.json")
        let store = CollectibleStore(url: url, ledger: MockLedger())
        _ = try store.loadOrBootstrap().get()
        let drawRes = try store.draw()
        _ = try store.equip(drawRes.record.themeId)

        let before = try store.reload().get()
        #expect(before.owned.count == 1)
        #expect(before.equippedThemeId == drawRes.record.themeId)
        #expect(before.drawTickets == 2)

        // Reset with clearTickets: false preserves remaining tickets while clearing collection.
        let resetOnly = try store.applyRemoteGrants([
            RemoteCollectibleGrant(grantId: "grt_reset_1", type: "reset_collection", clearTickets: false)
        ])
        #expect(resetOnly.didResetCollection == true)
        #expect(resetOnly.addedTickets == 0)
        #expect(resetOnly.newlyAppliedGrantIds == ["grt_reset_1"])
        #expect(resetOnly.state.owned.isEmpty)
        #expect(resetOnly.state.history.isEmpty)
        #expect(resetOnly.state.stats == CollectibleStats(totalDraws: 0, pityCounter: 0))
        #expect(resetOnly.state.equippedThemeId == nil)
        #expect(resetOnly.state.drawTickets == 2)
        #expect(resetOnly.state.starterGrant.issued == true)

        // Draw again, then apply reset(clearTickets: true) followed by draw_tickets(10) in one batch.
        _ = try store.draw()
        let batch = try store.applyRemoteGrants([
            RemoteCollectibleGrant(grantId: "grt_reset_2", type: "reset_collection", clearTickets: true),
            RemoteCollectibleGrant(grantId: "grt_tickets_2", type: "draw_tickets", amount: 10)
        ])
        #expect(batch.didResetCollection == true)
        #expect(batch.addedTickets == 10)
        #expect(batch.newlyAppliedGrantIds == ["grt_reset_2", "grt_tickets_2"])
        #expect(batch.state.owned.isEmpty)
        #expect(batch.state.drawTickets == 10)
        #expect(batch.state.hasUnseenGrantBadge == true)

        // Re-applying the same reset grant ID is a strict no-op after subsequent draws.
        _ = try store.draw()
        let replay = try store.applyRemoteGrants([
            RemoteCollectibleGrant(grantId: "grt_reset_2", type: "reset_collection", clearTickets: true)
        ])
        #expect(replay.didResetCollection == false)
        #expect(replay.newlyAppliedGrantIds.isEmpty)
        #expect(replay.state.owned.count == 1)
        #expect(replay.state.drawTickets == 10)
    }

    @Test func firstDrawAfterResetPreservesGrantedTicketsOnce() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = CollectibleStore(url: dir.appendingPathComponent("collectibles.json"), ledger: MockLedger())
        _ = try store.loadOrBootstrap().get()
        _ = try store.draw()
        let grants = [
            RemoteCollectibleGrant(grantId: "reset", type: "reset_collection", clearTickets: true)
        ] + (1...3).map { RemoteCollectibleGrant(grantId: "grant-\($0)", type: "draw_tickets", amount: 100) }
        _ = try store.applyRemoteGrants(grants)
        #expect(try store.reload().get().drawTickets == 300)
        #expect(try store.draw().state.drawTickets == 300)
        _ = try store.reload().get()
        _ = try store.applyRemoteGrants(grants)
        #expect(try store.draw().state.drawTickets == 299)
        #expect(try store.reload().get().stats.totalDraws == 2)

        _ = try store.applyRemoteGrants([
            RemoteCollectibleGrant(grantId: "reset-ten", type: "reset_collection", clearTickets: true),
            RemoteCollectibleGrant(grantId: "nine", type: "draw_tickets", amount: 9)
        ])
        _ = try store.reload().get()
        let ten = try store.draw(count: 10)
        #expect(ten.records.count == 10)
        #expect(ten.state.drawTickets == 0)
        #expect(throws: CollectibleStoreError.noTicketsAvailable) { _ = try store.draw() }
        _ = try store.applyRemoteGrants([
            RemoteCollectibleGrant(grantId: "more", type: "draw_tickets", amount: 1)
        ])
        #expect(try store.draw().state.drawTickets == 0)
    }

    @Test func independentFreeDrawWorksWithNoTickets() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = CollectibleStore(url: dir.appendingPathComponent("collectibles.json"), ledger: MockLedger())
        _ = try store.loadOrBootstrap().get()
        _ = try store.applyRemoteGrants([
            RemoteCollectibleGrant(grantId: "reset", type: "reset_collection", clearTickets: true)
        ])
        #expect(try store.reload().get().hasResetFreeDraw)
        #expect(throws: CollectibleStoreError.noTicketsAvailable) { _ = try store.draw(count: 10) }
        #expect(try store.draw().state.drawTickets == 0)
        #expect(throws: CollectibleStoreError.noTicketsAvailable) { _ = try store.draw() }
    }
}
