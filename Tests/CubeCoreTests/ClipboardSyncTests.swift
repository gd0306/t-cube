import CryptoKit
import CubeCore
import Foundation
import Testing

struct ClipboardSyncTests {
    private static let canonicalSyncKey = "tcube-7k9m2x-p4q8n3-v6w2r9-b5c8t4"
    private static let canonicalNonceHex = "000102030405060708090a0b"
    private static let canonicalPlaintextJSON = #"{"v":1,"messageId":"550e8400-e29b-41d4-a716-446655440000","deviceId":"8f2a9c10-1111-4222-8333-444455556666","deviceName":"MacBook","text":"hello cross-device","sentAt":1765296000000}"#
    private static let canonicalRoomID = "fed43669a27e61120a4ef5a02f86fd54eeba29c941c4d56fb022d961eadffeb8"
    private static let canonicalAuthToken = "f723d92e03bad25bae65a1a0b62955bd7d327c70d0020fa1632a904c9645db42"
    private static let canonicalEncKeyHex = "b56fd54bbbee2cb7f3be8c4ea4c51f18a319f00a23e14ff2b776825c3ae73922"
    private static let canonicalSealedBase64 = "AAECAwQFBgcICQoLBgKWhF/5fYzK/Cto+SCuCdHaCHymUMvK1umZdcJNIHP09rgDVKPzRVf1gi2IidF6cSXsfR4AMRltDYlZZHfp6Jn1rP32Qw1/uSUjnXbRV/PDJsWXU4qATdRlBFmUtdx8HoKLi/28gLvuzRJZuRM5XQDxfw2dMTjF8FX7b0qfR5f4TPqvH/IFEuKdnRTsF/H7pY9Vdv+PeCHgviOnW/GtmcOnYnwSf5pWzyQNj70IbplLdG90KICaaP7zm5z8UAxf/rGXZrTi"

    private func makeTempDirectory() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("TCubeClipboardSyncTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func dataFromHex(_ hex: String) -> Data {
        var data = Data()
        data.reserveCapacity(hex.count / 2)
        var index = hex.startIndex
        while index < hex.endIndex {
            let nextIndex = hex.index(index, offsetBy: 2)
            let byte = UInt8(hex[index..<nextIndex], radix: 16)!
            data.append(byte)
            index = nextIndex
        }
        return data
    }

    private func hexString(_ data: Data) -> String {
        data.map { String(format: "%02x", $0) }.joined()
    }

    @Test func canonicalCrossPlatformVectorMatchesByteForByte() throws {
        let derived = try ClipboardSyncCrypto.deriveKeys(syncKey: Self.canonicalSyncKey)
        #expect(derived.roomId == Self.canonicalRoomID)
        #expect(derived.authToken == Self.canonicalAuthToken)
        #expect(hexString(derived.encKeyData) == Self.canonicalEncKeyHex)

        // Trimming whitespace around syncKey derives the exact same keys
        let trimmedDerived = try ClipboardSyncCrypto.deriveKeys(syncKey: "  \(Self.canonicalSyncKey)\n")
        #expect(trimmedDerived == derived)

        let nonce = dataFromHex(Self.canonicalNonceHex)
        let plaintextData = Data(Self.canonicalPlaintextJSON.utf8)
        let sealedFromRaw = try ClipboardSyncCrypto.sealPlaintextData(
            plaintextData,
            syncKey: Self.canonicalSyncKey,
            nonce: nonce
        )
        #expect(sealedFromRaw == Self.canonicalSealedBase64)

        let expectedPayload = ClipboardSyncWirePayload(
            v: 1,
            messageId: "550e8400-e29b-41d4-a716-446655440000",
            deviceId: "8f2a9c10-1111-4222-8333-444455556666",
            deviceName: "MacBook",
            text: "hello cross-device",
            sentAt: 1_765_296_000_000
        )
        let openedCanonical = try ClipboardSyncCrypto.open(
            ciphertextBase64: Self.canonicalSealedBase64,
            syncKey: Self.canonicalSyncKey
        )
        #expect(openedCanonical == expectedPayload)

        let sealedFromPayload = try ClipboardSyncCrypto.seal(
            expectedPayload,
            syncKey: Self.canonicalSyncKey,
            nonce: nonce
        )
        let reopened = try ClipboardSyncCrypto.open(
            ciphertextBase64: sealedFromPayload,
            syncKey: Self.canonicalSyncKey
        )
        #expect(reopened == expectedPayload)

        // Random-nonce seal still opens cleanly and produces distinct ciphertexts
        let randomSealedA = try ClipboardSyncCrypto.seal(expectedPayload, syncKey: Self.canonicalSyncKey)
        let randomSealedB = try ClipboardSyncCrypto.seal(expectedPayload, syncKey: Self.canonicalSyncKey)
        #expect(randomSealedA != randomSealedB)
        #expect(try ClipboardSyncCrypto.open(ciphertextBase64: randomSealedA, syncKey: Self.canonicalSyncKey) == expectedPayload)
        #expect(try ClipboardSyncCrypto.open(ciphertextBase64: randomSealedB, syncKey: Self.canonicalSyncKey) == expectedPayload)

        // Invalid payload or nonce length rejects on seal
        #expect(throws: Error.self) {
            try ClipboardSyncCrypto.seal(expectedPayload, syncKey: Self.canonicalSyncKey, nonce: Data([0x01, 0x02]))
        }
        let blankTextPayload = ClipboardSyncWirePayload(
            v: 1,
            messageId: "550e8400-e29b-41d4-a716-446655440000",
            deviceId: "8f2a9c10-1111-4222-8333-444455556666",
            deviceName: "MacBook",
            text: "   \n ",
            sentAt: 1_765_296_000_000
        )
        #expect(throws: Error.self) {
            try ClipboardSyncCrypto.seal(blankTextPayload, syncKey: Self.canonicalSyncKey)
        }
    }

    @Test func tamperedCiphertextWrongKeyAndWrongAADFailsToDecrypt() throws {
        guard var combined = Data(base64Encoded: Self.canonicalSealedBase64) else {
            Issue.record("Canonical sealed Base64 should decode")
            return
        }

        // Tamper ciphertext byte
        var tamperedCipher = combined
        tamperedCipher[14] ^= 0x01
        #expect(throws: Error.self) {
            try ClipboardSyncCrypto.open(
                ciphertextBase64: tamperedCipher.base64EncodedString(),
                syncKey: Self.canonicalSyncKey
            )
        }

        // Tamper authentication tag byte
        var tamperedTag = combined
        tamperedTag[tamperedTag.count - 1] ^= 0x80
        #expect(throws: Error.self) {
            try ClipboardSyncCrypto.open(
                ciphertextBase64: tamperedTag.base64EncodedString(),
                syncKey: Self.canonicalSyncKey
            )
        }

        // Truncated / malformed Base64
        #expect(throws: Error.self) {
            try ClipboardSyncCrypto.open(ciphertextBase64: "not-valid-base64!", syncKey: Self.canonicalSyncKey)
        }
        let truncated = combined.prefix(20).base64EncodedString()
        #expect(throws: Error.self) {
            try ClipboardSyncCrypto.open(ciphertextBase64: truncated, syncKey: Self.canonicalSyncKey)
        }

        // Wrong sync key
        #expect(throws: Error.self) {
            try ClipboardSyncCrypto.open(
                ciphertextBase64: Self.canonicalSealedBase64,
                syncKey: "tcube-aaaaaa-bbbbbb-cccccc-dddddd"
            )
        }

        // Wrong AAD using the same encKey must fail open()
        let derived = try ClipboardSyncCrypto.deriveKeys(syncKey: Self.canonicalSyncKey)
        let wrongAAD = Data("t-cube-clip-v1:0000000000000000000000000000000000000000000000000000000000000000".utf8)
        let box = try AES.GCM.seal(
            Data(Self.canonicalPlaintextJSON.utf8),
            using: SymmetricKey(data: derived.encKeyData),
            nonce: try AES.GCM.Nonce(data: dataFromHex(Self.canonicalNonceHex)),
            authenticating: wrongAAD
        )
        let wrongAADBase64 = box.combined!.base64EncodedString()
        #expect(throws: Error.self) {
            try ClipboardSyncCrypto.open(ciphertextBase64: wrongAADBase64, syncKey: Self.canonicalSyncKey)
        }
        _ = combined.popLast()
    }

    @Test func syncKeyGenerationAndValidationRules() throws {
        let pattern = #"^tcube-[a-z0-9]{6}(-[a-z0-9]{6}){3}$"#
        var generated = Set<String>()
        for _ in 0..<20 {
            let key = ClipboardSyncCrypto.generateSyncKey()
            #expect(key.range(of: pattern, options: .regularExpression) != nil)
            #expect(try ClipboardSyncCrypto.validateSyncKey(key) == key)
            generated.insert(key)
        }
        #expect(generated.count == 20)

        // Valid custom boundary lengths (16 and 128)
        let minKey = String(repeating: "a", count: 16)
        let maxKey = String(repeating: "z", count: 128)
        #expect(try ClipboardSyncCrypto.validateSyncKey("  \(minKey)  ") == minKey)
        #expect(try ClipboardSyncCrypto.validateSyncKey(maxKey) == maxKey)

        // Rejected invalid keys
        let invalidKeys = [
            "",
            "   \n\t ",
            "short-key",
            String(repeating: "a", count: 15),
            String(repeating: "a", count: 129),
            "12345678\n90123456",
            "12345678\090123456"
        ]
        for bad in invalidKeys {
            #expect(throws: Error.self) {
                try ClipboardSyncCrypto.validateSyncKey(bad)
            }
        }
    }

    @Test func relayURLValidationAcceptsSecureAndLoopbackAndRejectsUnsafe() throws {
        let official = try ClipboardSyncCrypto.validateRelayURL("https://tcube.gd306.cn/api/clipboard-sync")
        #expect(official.absoluteString == "https://tcube.gd306.cn/api/clipboard-sync")

        let trailingSlash = try ClipboardSyncCrypto.validateRelayURL("  https://sync.example.com/relay/// ")
        #expect(trailingSlash.absoluteString == "https://sync.example.com/relay")

        let loopbackIP = try ClipboardSyncCrypto.validateRelayURL("http://127.0.0.1:8789")
        #expect(loopbackIP.absoluteString == "http://127.0.0.1:8789")

        let loopbackHost = try ClipboardSyncCrypto.validateRelayURL("http://localhost:8789/sync")
        #expect(loopbackHost.absoluteString == "http://localhost:8789/sync")

        let loopbackV6 = try ClipboardSyncCrypto.validateRelayURL("http://[::1]:8789")
        #expect(loopbackV6.host == "::1")

        let invalidURLs = [
            "",
            "   ",
            "http://example.com/api/clipboard-sync",
            "http://192.168.1.10:8789",
            "ftp://tcube.gd306.cn/api",
            "https://user:pass@tcube.gd306.cn/api/clipboard-sync",
            "http://user@127.0.0.1:8789",
            "https://tcube.gd306.cn/api/clipboard-sync?token=1",
            "https://tcube.gd306.cn/api/clipboard-sync#section",
            "https://tcube.gd306.cn/api/clipboard-sync?",
            "not a url"
        ]
        for bad in invalidURLs {
            #expect(throws: Error.self) {
                try ClipboardSyncCrypto.validateRelayURL(bad)
            }
        }
    }

    @Test func settingsAndSecretStoresPersistSafelyPreserveCorruptAndStayExcludedFromArchive() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }

        let settingsURL = dir.appendingPathComponent("clipboard-sync-settings.json")
        let secretURL = dir.appendingPathComponent("clipboard-sync-secret.json")
        let settingsStore = ClipboardSyncSettingsStore(url: settingsURL)
        let secretStore = ClipboardSyncSecretStore(url: secretURL)

        let defaults = try settingsStore.load()
        #expect(defaults.version == ClipboardSyncSettings.currentVersion)
        #expect(defaults.enabled == false)
        #expect(!defaults.deviceId.isEmpty)
        #expect(!defaults.deviceName.isEmpty)
        #expect(defaults.deviceName.count <= 32)
        #expect(defaults.autoApplyToClipboard == true)
        #expect(defaults.skipSensitiveText == true)
        #expect(defaults.customServerURL == "")
        #expect(try defaults.resolvedRelayURL().absoluteString == ClipboardSyncCrypto.defaultRelayURLString)

        let updatedSettings = ClipboardSyncSettings(
            enabled: true,
            deviceId: "8f2a9c10-1111-4222-8333-444455556666",
            deviceName: "MacBook-Studio",
            autoApplyToClipboard: false,
            skipSensitiveText: true,
            customServerURL: "http://127.0.0.1:8789"
        )
        try settingsStore.save(updatedSettings)
        #expect(try settingsStore.load() == updatedSettings)
        #expect(try updatedSettings.resolvedRelayURL().absoluteString == "http://127.0.0.1:8789")

        // Secret store uses 0600 permissions and write-only mask
        #expect(try secretStore.syncKey() == nil)
        #expect(try secretStore.hasSyncKey() == false)
        #expect(try secretStore.maskedSyncKey() == nil)

        try secretStore.setSyncKey(Self.canonicalSyncKey)
        try secretStore.validateReadable()
        let attrs = try FileManager.default.attributesOfItem(atPath: secretURL.path)
        let perms = (attrs[.posixPermissions] as? NSNumber)?.intValue
        #expect(perms == 0o600)
        #expect(try secretStore.syncKey() == Self.canonicalSyncKey)
        #expect(try secretStore.hasSyncKey() == true)
        #expect(try secretStore.maskedSyncKey() == "••••c8t4")
        #expect(ClipboardSyncSecretStore.mask("abcd") == "••••")

        #expect(ClipboardSyncSettings.normalizeDeviceName("My-MacBook.local") == "My-MacBook")
        #expect(ClipboardSyncSettings.normalizeDeviceName("   ") == "Mac")
        #expect(ClipboardSyncSettings.normalizeDeviceName(String(repeating: "x", count: 40)).count == 32)

        #expect(throws: Error.self) {
            try secretStore.setSyncKey("short")
        }
        #expect(throws: Error.self) {
            try secretStore.setSyncKey("   ")
        }

        // ConfigurationArchive must never include sync settings or sync secret
        let configURL = dir.appendingPathComponent("configuration.json")
        let libraryURL = dir.appendingPathComponent("content-library.json")
        try ConfigurationStore(url: configURL).save(CubeConfiguration())
        try SnippetStore(url: libraryURL).save(SnippetLibrary())
        let archiveStore = ConfigurationArchiveStore(configurationURL: configURL, contentLibraryURL: libraryURL)
        let archiveJSON = String(decoding: try archiveStore.currentArchive().encoded(), as: UTF8.self)
        #expect(!archiveJSON.contains(Self.canonicalSyncKey))
        #expect(!archiveJSON.contains("MacBook-Studio"))
        #expect(!archiveJSON.contains("clipboard-sync"))

        try secretStore.clearSyncKey()
        #expect(try secretStore.syncKey() == nil)
        #expect(try secretStore.hasSyncKey() == false)

        // Corrupt settings and secret files must never be overwritten
        try Data("{broken-settings".utf8).write(to: settingsURL)
        #expect(throws: Error.self) { try settingsStore.load() }
        #expect(throws: Error.self) { try settingsStore.save(ClipboardSyncSettings()) }
        #expect(try String(contentsOf: settingsURL, encoding: .utf8) == "{broken-settings")

        try Data("{broken-secret".utf8).write(to: secretURL)
        #expect(throws: Error.self) { try secretStore.syncKey() }
        #expect(throws: Error.self) { try secretStore.validateReadable() }
        #expect(throws: Error.self) { try secretStore.setSyncKey(Self.canonicalSyncKey) }
        #expect(throws: Error.self) { try secretStore.clearSyncKey() }
        #expect(try String(contentsOf: secretURL, encoding: .utf8) == "{broken-secret")

        // Unsupported future version must not be overwritten either
        let futureSettings = #"{"version":99,"enabled":false,"deviceId":"id","deviceName":"Mac","autoApplyToClipboard":true,"skipSensitiveText":true,"customServerURL":""}"#
        try Data(futureSettings.utf8).write(to: settingsURL)
        #expect(throws: Error.self) { try settingsStore.load() }
        #expect(throws: Error.self) { try settingsStore.save(ClipboardSyncSettings()) }
        #expect(try String(contentsOf: settingsURL, encoding: .utf8) == futureSettings)
    }

    @Test func clipboardHistoryAndArchiveSupportSourceDeviceNameAndLegacyJSON() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        var history = ClipboardHistory()
        #expect(history.record("local note", at: now) == true)
        #expect(history.entries[0].sourceDeviceName == nil)

        #expect(history.record("SELECT * FROM orders;", at: now.addingTimeInterval(1), sourceDeviceName: "Office-PC") == true)
        #expect(history.entries[0].sourceDeviceName == "Office-PC")

        // Blank sourceDeviceName normalizes to nil
        #expect(history.record("blank device", at: now.addingTimeInterval(2), sourceDeviceName: "   ") == true)
        #expect(history.entries[0].sourceDeviceName == nil)

        // Filtering matches sourceDeviceName as well as text
        let byDevice = history.filtered(query: "office")
        #expect(byDevice.map(\.text) == ["SELECT * FROM orders;"])
        let byText = history.filtered(query: "local")
        #expect(byText.map(\.text) == ["local note"])

        // Pinning, categorizing, and editing preserve sourceDeviceName
        let remoteID = byDevice[0].id
        #expect(history.togglePin(remoteID) == true)
        #expect(history.entries.first(where: { $0.id == remoteID })?.sourceDeviceName == "Office-PC")
        #expect(history.setCategory("开发与代码", source: .manual, for: remoteID) == true)
        #expect(history.entries.first(where: { $0.id == remoteID })?.sourceDeviceName == "Office-PC")
        #expect(history.filtered(query: "office", category: "开发与代码").map(\.id) == [remoteID])
        #expect(history.updateText(id: remoteID, text: "SELECT * FROM orders LIMIT 10;") == true)
        #expect(history.entries.first(where: { $0.id == remoteID })?.sourceDeviceName == "Office-PC")

        // Duplicate promotion updates sourceDeviceName to the latest event's source
        #expect(history.record("local note", at: now.addingTimeInterval(5), sourceDeviceName: "Win-Laptop") == true)
        #expect(history.entries.first(where: { $0.text == "local note" })?.sourceDeviceName == "Win-Laptop")
        #expect(history.record("local note", at: now.addingTimeInterval(6), sourceDeviceName: nil) == true)
        #expect(history.entries.first(where: { $0.text == "local note" })?.sourceDeviceName == nil)

        // ClipboardArchive round-trips sourceDeviceName and restores into ClipboardHistory
        var archive = ClipboardArchive()
        let archivedID = UUID()
        #expect(archive.record(id: archivedID, text: "from windows", at: now, sourceDeviceName: "Surface-Pro") == true)
        #expect(archive.entries.first?.sourceDeviceName == "Surface-Pro")

        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let archiveURL = dir.appendingPathComponent("clipboard-archive.json")
        let archiveStore = ClipboardArchiveStore(url: archiveURL)
        try archiveStore.save(archive)
        let loadedArchive = try archiveStore.load(pruningAt: now.addingTimeInterval(60))
        #expect(loadedArchive.entries.first?.sourceDeviceName == "Surface-Pro")

        var restoredHistory = ClipboardHistory()
        restoredHistory.restoreArchived(loadedArchive.entries)
        #expect(restoredHistory.entries.first?.sourceDeviceName == "Surface-Pro")

        // Legacy ClipboardArchive JSON without sourceDeviceName decodes cleanly
        let legacyJSON = Data("""
        {
          "version": 1,
          "entries": [
            {
              "id": "11111111-1111-1111-1111-111111111111",
              "text": "legacy item",
              "capturedAt": "2027-01-15T00:00:00Z",
              "isPinned": false
            }
          ]
        }
        """.utf8)
        try legacyJSON.write(to: archiveURL)
        let decodedLegacy = try archiveStore.load(pruningAt: nil)
        #expect(decodedLegacy.entries.count == 1)
        #expect(decodedLegacy.entries[0].text == "legacy item")
        #expect(decodedLegacy.entries[0].sourceDeviceName == nil)
    }
}
