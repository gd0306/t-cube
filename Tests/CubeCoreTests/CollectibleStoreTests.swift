import CubeCore
import Foundation
import Testing

private final class InMemoryEntitlementLedger: CollectibleEntitlementLedger, @unchecked Sendable {
    private let lock = NSLock()
    var storedAnchor: StarterGrantAnchor?
    var readError: Error?
    var writeError: Error?
    private(set) var readCount = 0
    private(set) var writeCount = 0

    init(anchor: StarterGrantAnchor? = nil) {
        self.storedAnchor = anchor
    }

    func readStarterGrant() throws -> StarterGrantAnchor? {
        lock.lock()
        defer { lock.unlock() }
        readCount += 1
        if let readError {
            throw readError
        }
        return storedAnchor
    }

    func recordStarterGrant(_ anchor: StarterGrantAnchor) throws {
        lock.lock()
        defer { lock.unlock() }
        writeCount += 1
        if let writeError {
            throw writeError
        }
        storedAnchor = anchor
    }
}

private struct FixedRollRNG: RandomNumberGenerator {
    private let word: UInt64

    init(roll: UInt64, upperBound: UInt64 = UInt64(CollectibleCatalog.totalDropWeight)) {
        precondition(upperBound > 0 && roll < upperBound)
        // Pick `word = floor(((roll + 1) * 2^64 - 1) / upperBound)` so
        // `(word * upperBound) >> 64 == roll` and `(word * upperBound) mod 2^64 >= 2^64 - upperBound`,
        // avoiding Lemire rejection inside `RandomNumberGenerator.next(upperBound:)`.
        let (quotient, _) = upperBound.dividingFullWidth((high: roll, low: UInt64.max))
        self.word = quotient
    }

    mutating func next() -> UInt64 {
        word
    }
}

struct CollectibleStoreTests {
    private func makeTempDirectory() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("TCubeCollectibleTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    @Test func rarityOrderAndDropWeights() {
        #expect(CollectibleRarity.allCases == [.r, .sr, .ssr, .ur, .sp])
        #expect(CollectibleRarity.r < .sr)
        #expect(CollectibleRarity.sr < .ssr)
        #expect(CollectibleRarity.ssr < .ur)
        #expect(CollectibleRarity.ur < .sp)
        #expect(!(CollectibleRarity.sp < .r))

        let specs = CollectibleCatalog.all
        #expect(specs.count == 19)
        #expect(specs.map(\.dropWeight) == [
            5080, 5080, 5080, 5080, 5080, 5080,
            1520, 1520, 1520, 1520, 1520,
            405, 405, 405, 405,
            80, 80, 80,
            60
        ])
        #expect(specs.reduce(0) { $0 + $1.dropWeight } == 40000)

        let boundaries: [(UInt64, CollectibleThemeID, CollectibleRarity)] = [
            (0, .quantumFrost, .r),
            (5079, .quantumFrost, .r),
            (5080, .emeraldVine, .r),
            (10159, .emeraldVine, .r),
            (10160, .sakuraMist, .r),
            (15239, .sakuraMist, .r),
            (15240, .abyssalTide, .r),
            (20319, .abyssalTide, .r),
            (20320, .amberHoney, .r),
            (25399, .amberHoney, .r),
            (25400, .cloudMochi, .r),
            (30479, .cloudMochi, .r),
            (30480, .fusionCore, .sr),
            (31999, .fusionCore, .sr),
            (32000, .floraHeart, .sr),
            (33519, .floraHeart, .sr),
            (33520, .coralPearl, .sr),
            (35039, .coralPearl, .sr),
            (35040, .starlightPlush, .sr),
            (36559, .starlightPlush, .sr),
            (36560, .frostmoonRelic, .sr),
            (38079, .frostmoonRelic, .sr),
            (38080, .arcOverdrive, .ssr),
            (38484, .arcOverdrive, .ssr),
            (38485, .sylvanBloom, .ssr),
            (38889, .sylvanBloom, .ssr),
            (38890, .leviathanSurge, .ssr),
            (39294, .leviathanSurge, .ssr),
            (39295, .crimsonPhoenix, .ssr),
            (39699, .crimsonPhoenix, .ssr),
            (39700, .astralPrism, .ur),
            (39779, .astralPrism, .ur),
            (39780, .celestialSakura, .ur),
            (39859, .celestialSakura, .ur),
            (39860, .solarisCrown, .ur),
            (39939, .solarisCrown, .ur),
            (39940, .eventHorizon, .sp),
            (39999, .eventHorizon, .sp)
        ]

        for roll in UInt64(0)..<UInt64(CollectibleCatalog.totalDropWeight) {
            var rng = FixedRollRNG(roll: roll)
            #expect(Int.random(in: 0..<CollectibleCatalog.totalDropWeight, using: &rng) == Int(roll))
        }

        for (roll, expectedID, expectedRarity) in boundaries {
            var rng = FixedRollRNG(roll: roll)
            let drawn = CollectibleCatalog.draw(using: &rng)
            #expect(drawn.id == expectedID)
            #expect(drawn.rarity == expectedRarity)
        }
    }

    @Test func firstLaunchGrantsSingleStarterTicketAndWritesBothAnchors() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let fileURL = dir.appendingPathComponent("collectibles.json")
        let ledger = InMemoryEntitlementLedger()
        let store = CollectibleStore(url: fileURL, ledger: ledger)

        let state = try store.loadOrBootstrap().get()
        #expect(state.version == 1)
        #expect(state.starterGrant.issued == true)
        #expect(state.starterGrant.grantId != nil)
        #expect(state.starterGrant.grantId?.isEmpty == false)
        #expect(state.drawTickets == 3)
        #expect(state.equippedThemeId == nil)
        #expect(state.effectiveEquippedThemeID == nil)
        #expect(state.owned.isEmpty)
        #expect(state.stats == CollectibleStats(totalDraws: 0, pityCounter: 0))
        #expect(state.history.isEmpty)

        #expect(FileManager.default.fileExists(atPath: fileURL.path))
        #expect(ledger.storedAnchor?.issued == true)
        #expect(ledger.storedAnchor?.grantId == state.starterGrant.grantId)
        #expect(ledger.writeCount == 1)

        // Verify exact JSON schema keys on disk (Spec §6.2)
        let data = try Data(contentsOf: fileURL)
        let jsonObject = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(jsonObject["version"] as? Int == 1)
        #expect(jsonObject["drawTickets"] as? Int == 3)
        #expect(jsonObject["equippedThemeId"] is NSNull)
        #expect(jsonObject["starterGrant"] is [String: Any])
        #expect(jsonObject["owned"] is [String: Any])
        #expect(jsonObject["stats"] is [String: Any])
        #expect(jsonObject["history"] is [Any])
    }

    @Test func reinstallWithDeletedFileDoesNotRegrantStarterTicket() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let fileURL = dir.appendingPathComponent("collectibles.json")
        let originalGrantID = UUID().uuidString.lowercased()
        let originalDate = Date(timeIntervalSince1970: 1_765_756_800)
        let ledger = InMemoryEntitlementLedger(
            anchor: StarterGrantAnchor(issued: true, grantId: originalGrantID, issuedAt: originalDate)
        )
        let store = CollectibleStore(url: fileURL, ledger: ledger)

        let state = try store.loadOrBootstrap().get()
        #expect(state.starterGrant.issued == true)
        #expect(state.starterGrant.grantId == originalGrantID)
        #expect(state.drawTickets == 0)
        #expect(FileManager.default.fileExists(atPath: fileURL.path))
    }

    @Test func upgradeWithExistingFileBackfillsMissingLedgerAnchor() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let fileURL = dir.appendingPathComponent("collectibles.json")
        let grantID = UUID().uuidString.lowercased()
        let existingJSON = """
        {
          "version": 1,
          "starterGrant": {
            "issued": true,
            "grantId": "\(grantID)",
            "issuedAt": "2026-12-15T00:00:00Z"
          },
          "drawTickets": 0,
          "equippedThemeId": "quantumFrost",
          "owned": {
            "quantumFrost": {
              "firstObtainedAt": "2026-12-15T00:05:00Z",
              "count": 1
            }
          },
          "stats": {
            "totalDraws": 1,
            "pityCounter": 0
          },
          "history": [
            {
              "id": "\(UUID().uuidString.lowercased())",
              "themeId": "quantumFrost",
              "rarity": "R",
              "source": "starter",
              "drawnAt": "2026-12-15T00:05:00Z"
            }
          ]
        }
        """
        try Data(existingJSON.utf8).write(to: fileURL)

        let ledger = InMemoryEntitlementLedger()
        let store = CollectibleStore(url: fileURL, ledger: ledger)
        let state = try store.loadOrBootstrap().get()

        #expect(state.starterGrant.issued == true)
        #expect(state.drawTickets == 0)
        #expect(state.effectiveEquippedThemeID == .quantumFrost)
        #expect(ledger.storedAnchor?.issued == true)
        #expect(ledger.storedAnchor?.grantId == grantID)
    }

    @Test func ledgerWriteFailureFailsClosedWithoutGrantingTicket() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let fileURL = dir.appendingPathComponent("collectibles.json")
        let ledger = InMemoryEntitlementLedger()
        ledger.writeError = CollectibleStoreError.ledgerUnavailable("permission denied")
        let store = CollectibleStore(url: fileURL, ledger: ledger)

        let result = store.loadOrBootstrap()
        switch result {
        case .success:
            Issue.record("Expected loadOrBootstrap to fail closed when ledger write fails")
        case .failure(let error):
            #expect(error as? CollectibleStoreError == .ledgerUnavailable("permission denied"))
        }
        #expect(!FileManager.default.fileExists(atPath: fileURL.path))
    }

    @Test func corruptOrUnsupportedFileStaysReadOnlyAndUnmodified() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }

        // 1. Corrupt JSON
        let corruptURL = dir.appendingPathComponent("corrupt.json")
        let corruptBytes = Data("{not valid json".utf8)
        try corruptBytes.write(to: corruptURL)
        let corruptStore = CollectibleStore(url: corruptURL, ledger: InMemoryEntitlementLedger())

        switch corruptStore.loadOrBootstrap() {
        case .success:
            Issue.record("Expected corrupt JSON to fail")
        case .failure(let error):
            #expect(error as? CollectibleStoreError == .corruptFile)
        }
        #expect(try Data(contentsOf: corruptURL) == corruptBytes)
        #expect(throws: CollectibleStoreError.readOnlyProtected) {
            _ = try corruptStore.draw()
        }
        #expect(throws: CollectibleStoreError.readOnlyProtected) {
            _ = try corruptStore.equip(.quantumFrost)
        }
        #expect(try Data(contentsOf: corruptURL) == corruptBytes)

        // 2. Unsupported future version
        let futureURL = dir.appendingPathComponent("future.json")
        let futureBytes = Data(#"{"version": 99, "future": true}"#.utf8)
        try futureBytes.write(to: futureURL)
        let futureStore = CollectibleStore(url: futureURL, ledger: InMemoryEntitlementLedger())

        switch futureStore.loadOrBootstrap() {
        case .success:
            Issue.record("Expected version 99 to fail")
        case .failure(let error):
            #expect(error as? CollectibleStoreError == .unsupportedVersion(99))
        }
        #expect(try Data(contentsOf: futureURL) == futureBytes)
        #expect(throws: CollectibleStoreError.readOnlyProtected) {
            _ = try futureStore.draw()
        }
        #expect(throws: CollectibleStoreError.readOnlyProtected) {
            _ = try futureStore.equip(nil)
        }
        #expect(try Data(contentsOf: futureURL) == futureBytes)
    }

    @Test func drawAtomicallyPersistsTicketDecrementAndOwnership() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let fileURL = dir.appendingPathComponent("collectibles.json")
        let ledger = InMemoryEntitlementLedger()
        let store = CollectibleStore(url: fileURL, ledger: ledger)

        _ = try store.loadOrBootstrap().get()
        var rng = FixedRollRNG(roll: 39995) // SP: eventHorizon
        let (updated, record) = try store.draw(using: &rng)

        #expect(record.themeId == .eventHorizon)
        #expect(record.rarity == .sp)
        #expect(record.source == "starter")
        #expect(updated.drawTickets == 2)
        #expect(updated.stats.totalDraws == 1)
        #expect(updated.owned[CollectibleThemeID.eventHorizon.rawValue]?.count == 1)
        #expect(updated.history == [record])

        // Verify persisted immediately on disk via a fresh store reload
        let reloaded = try CollectibleStore(url: fileURL, ledger: ledger).reload().get()
        #expect(reloaded == updated)

        // Exhaust the remaining 2 starter tickets; the 4th draw must fail without tickets and preserve state
        _ = try store.draw(using: &rng)
        _ = try store.draw(using: &rng)
        #expect(throws: CollectibleStoreError.noTicketsAvailable) {
            _ = try store.draw(using: &rng)
        }
        let afterFailedDraw = try CollectibleStore(url: fileURL, ledger: ledger).reload().get()
        #expect(afterFailedDraw.drawTickets == 0)
        #expect(afterFailedDraw.stats.totalDraws == 3)
    }

    @Test func equipRejectsUnownedAndSanitizesHandEditedEquippedID() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let fileURL = dir.appendingPathComponent("collectibles.json")
        let ledger = InMemoryEntitlementLedger()
        let store = CollectibleStore(url: fileURL, ledger: ledger)

        _ = try store.loadOrBootstrap().get()
        #expect(throws: CollectibleStoreError.themeNotOwned(.eventHorizon)) {
            _ = try store.equip(.eventHorizon)
        }

        // Draw quantumFrost (roll 0) and equip / unequip it
        var rng = FixedRollRNG(roll: 0)
        _ = try store.draw(using: &rng)
        let equipped = try store.equip(.quantumFrost)
        #expect(equipped.effectiveEquippedThemeID == .quantumFrost)
        let unequipped = try store.equip(nil)
        #expect(unequipped.effectiveEquippedThemeID == nil)
        #expect(unequipped.owned[CollectibleThemeID.quantumFrost.rawValue]?.count == 1)

        // Simulate hand-edited JSON with unowned equippedThemeId
        let handEditedJSON = """
        {
          "version": 1,
          "starterGrant": {
            "issued": true,
            "grantId": "\(UUID().uuidString.lowercased())",
            "issuedAt": "2026-12-15T00:00:00Z"
          },
          "drawTickets": 0,
          "equippedThemeId": "eventHorizon",
          "owned": {
            "quantumFrost": {
              "firstObtainedAt": "2026-12-15T00:05:00Z",
              "count": 1
            }
          },
          "stats": {
            "totalDraws": 1,
            "pityCounter": 0
          },
          "history": []
        }
        """
        try Data(handEditedJSON.utf8).write(to: fileURL)

        let reloaded = try store.reload().get()
        #expect(reloaded.effectiveEquippedThemeID == nil)
        #expect(reloaded.owned[CollectibleThemeID.quantumFrost.rawValue]?.count == 1)
    }

    @Test func concurrentDrawWithSingleTicketAllowsOnlyOneSuccess() async throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let fileURL = dir.appendingPathComponent("collectibles.json")
        let ledger = InMemoryEntitlementLedger()
        let store = CollectibleStore(url: fileURL, ledger: ledger)

        let initial = try store.loadOrBootstrap().get()
        #expect(initial.drawTickets == 3)

        let results: [Result<CollectibleDrawRecord, Error>] = await withTaskGroup(
            of: Result<CollectibleDrawRecord, Error>.self
        ) { group in
            for _ in 0..<4 {
                group.addTask {
                    do {
                        let (_, record) = try store.draw()
                        return .success(record)
                    } catch {
                        return .failure(error)
                    }
                }
            }

            var collected: [Result<CollectibleDrawRecord, Error>] = []
            for await outcome in group {
                collected.append(outcome)
            }
            return collected
        }

        let successes = results.compactMap { result -> CollectibleDrawRecord? in
            if case .success(let record) = result { return record }
            return nil
        }
        let failures = results.compactMap { result -> CollectibleStoreError? in
            if case .failure(let error) = result { return error as? CollectibleStoreError }
            return nil
        }

        #expect(successes.count == 3)
        #expect(failures == [.noTicketsAvailable])

        let persisted = try CollectibleStore(url: fileURL, ledger: ledger).reload().get()
        #expect(persisted.drawTickets == 0)
        #expect(persisted.stats.totalDraws == 3)
        #expect(persisted.history.count == 3)
    }

    @Test func userDefaultsLedgerRoundTripAndReinstallProtection() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }

        let suiteName = "local.tcube.launcher.collectibles.test.\(UUID().uuidString)"
        defer { UserDefaults(suiteName: suiteName)?.removePersistentDomain(forName: suiteName) }

        let ledger = UserDefaultsEntitlementLedger(suiteName: suiteName)
        #expect(try ledger.readStarterGrant() == nil)

        let fileURL = dir.appendingPathComponent("collectibles.json")
        let store = CollectibleStore(url: fileURL, ledger: ledger)
        let first = try store.loadOrBootstrap().get()
        #expect(first.drawTickets == 3)
        #expect(first.starterGrant.issued == true)

        let recorded = try #require(try ledger.readStarterGrant())
        #expect(recorded.issued == true)
        #expect(recorded.grantId == first.starterGrant.grantId)
        #expect(recorded.issuedAt == first.starterGrant.issuedAt)

        // Simulate reinstall by deleting collectibles.json while keeping UserDefaults anchor
        try FileManager.default.removeItem(at: fileURL)
        let reinstalled = try CollectibleStore(url: fileURL, ledger: ledger).loadOrBootstrap().get()
        #expect(reinstalled.starterGrant.issued == true)
        #expect(reinstalled.starterGrant.grantId == first.starterGrant.grantId)
        #expect(reinstalled.drawTickets == 0)
    }

    @Test func ownershipEditionMetadataDecodesBackwardCompatiblyAndValidatesBounds() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }

        let fileURL = dir.appendingPathComponent("collectibles.json")
        let dated = Date(timeIntervalSince1970: 1_765_800_000)

        // Legacy payload without serialNumber / editionLimit must still decode cleanly.
        let legacyJSON = """
        {
          "version": 1,
          "starterGrant": { "issued": true, "grantId": "g-1", "issuedAt": "2025-12-15T12:00:00Z" },
          "drawTickets": 0,
          "equippedThemeId": "eventHorizon",
          "owned": {
            "eventHorizon": { "firstObtainedAt": "2025-12-15T12:00:00Z", "count": 1 }
          },
          "stats": { "totalDraws": 1, "pityCounter": 0 },
          "history": []
        }
        """
        try Data(legacyJSON.utf8).write(to: fileURL)
        let legacyLoaded = try CollectibleStore(url: fileURL, ledger: InMemoryEntitlementLedger()).loadOrBootstrap().get()
        #expect(legacyLoaded.owned["eventHorizon"]?.serialNumber == nil)
        #expect(legacyLoaded.owned["eventHorizon"]?.editionLimit == nil)

        // Reserved limited-edition fields round-trip and reject invalid serial > limit.
        let limitedJSON = """
        {
          "version": 1,
          "starterGrant": { "issued": true, "grantId": "g-2", "issuedAt": "2025-12-15T12:00:00Z" },
          "drawTickets": 0,
          "equippedThemeId": "eventHorizon",
          "owned": {
            "eventHorizon": {
              "firstObtainedAt": "2025-12-15T12:00:00Z",
              "count": 1,
              "serialNumber": 7,
              "editionLimit": 50
            }
          },
          "stats": { "totalDraws": 1, "pityCounter": 0 },
          "history": []
        }
        """
        try Data(limitedJSON.utf8).write(to: fileURL)
        let limitedLoaded = try CollectibleStore(url: fileURL, ledger: InMemoryEntitlementLedger()).loadOrBootstrap().get()
        #expect(limitedLoaded.owned["eventHorizon"]?.serialNumber == 7)
        #expect(limitedLoaded.owned["eventHorizon"]?.editionLimit == 50)
        #expect(CollectibleOwnership(firstObtainedAt: dated, count: 1, serialNumber: 7, editionLimit: 50).serialNumber == 7)

        let invalidJSON = limitedJSON.replacingOccurrences(of: "\"serialNumber\": 7", with: "\"serialNumber\": 51")
        try Data(invalidJSON.utf8).write(to: fileURL)
        let invalidStore = CollectibleStore(url: fileURL, ledger: InMemoryEntitlementLedger())
        let invalidResult = invalidStore.loadOrBootstrap()
        if case .failure(let error) = invalidResult {
            #expect(error as? CollectibleStoreError == .corruptFile)
        } else {
            Issue.record("Expected corruptFile for serialNumber > editionLimit")
        }
    }
}
