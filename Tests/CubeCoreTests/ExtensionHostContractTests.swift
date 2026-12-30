import Foundation
import Testing
@testable import CubeCore

@Suite("Extension Host & Dual-Distribution Contract")
struct ExtensionHostContractTests {
    @Test func communityAndOfficialDistributionsIsolateAllIdentifiersAndPaths() {
        let base = URL(fileURLWithPath: "/tmp/tcube-app-support-test", isDirectory: true)
        let community = AppDistribution.community
        let official = AppDistribution.official

        #expect(community.channel == .community)
        #expect(community.appName == "T-Cube Community")
        #expect(community.bundleIdentifier == "local.tcube.launcher.community")
        #expect(community.dataDirectoryName == "T-Cube-Community")
        #expect(community.installedBundlePath == "/Applications/T-Cube Community.app")
        #expect(community.officialUpdatesEnabled == false)
        #expect(community.requiredFeatures.isEmpty)

        #expect(official.channel == .official)
        #expect(official.appName == "T-Cube")
        #expect(official.bundleIdentifier == "local.tcube.launcher")
        #expect(official.dataDirectoryName == "T-Cube")
        #expect(official.installedBundlePath == "/Applications/T-Cube.app")
        #expect(official.officialUpdatesEnabled == true)
        #expect(official.requiredFeatures == [.collectibles, .mascots])

        let communityDir = community.dataDirectory(under: base)
        let officialDir = official.dataDirectory(under: base)
        #expect(communityDir != officialDir)
        #expect(communityDir.lastPathComponent == "T-Cube-Community")
        #expect(officialDir.lastPathComponent == "T-Cube")

        // Every independent store default URL must live inside the active distribution's data directory.
        let communityURLs = AppDistribution.withCurrent(.community) {
            [
                ConfigurationStore.defaultURL,
                AICredentialsStore.defaultURL,
                AISettingsStore.defaultURL,
                ClipboardSyncSettingsStore.defaultURL,
                ClipboardSyncSecretStore.defaultURL,
                ClipboardArchiveStore.defaultURL,
                SnippetStore.defaultURL,
                WeeklyDigestStore.defaultURL,
                ReleaseGuideStateStore.defaultURL,
                DesktopPositionStore.defaultURL,
            ]
        }
        let officialURLs = AppDistribution.withCurrent(.official) {
            [
                ConfigurationStore.defaultURL,
                AICredentialsStore.defaultURL,
                AISettingsStore.defaultURL,
                ClipboardSyncSettingsStore.defaultURL,
                ClipboardSyncSecretStore.defaultURL,
                ClipboardArchiveStore.defaultURL,
                SnippetStore.defaultURL,
                WeeklyDigestStore.defaultURL,
                ReleaseGuideStateStore.defaultURL,
                DesktopPositionStore.defaultURL,
            ]
        }

        for (cURL, oURL) in zip(communityURLs, officialURLs) {
            #expect(cURL.path.contains("/T-Cube-Community/"))
            #expect(oURL.path.contains("/T-Cube/"))
            #expect(!oURL.path.contains("/T-Cube-Community/"))
            #expect(cURL != oURL)
        }
    }

    @Test func extensionManifestValidationAcceptsValidBuildsAndRejectsMissingOrIncompatibleModules() throws {
        let communityManifest = ExtensionManifest(
            hostApiVersion: ExtensionCapabilities.hostAPIVersion,
            extensionApiVersion: ExtensionCapabilities.extensionAPIVersion,
            distribution: .community,
            platform: .macos,
            features: []
        )
        try ExtensionCapabilities.validate(manifest: communityManifest, loadedFeatures: [])

        let officialManifest = ExtensionManifest(
            hostApiVersion: ExtensionCapabilities.hostAPIVersion,
            extensionApiVersion: ExtensionCapabilities.extensionAPIVersion,
            distribution: .official,
            platform: .macos,
            features: [.collectibles, .mascots]
        )
        try ExtensionCapabilities.validate(manifest: officialManifest, loadedFeatures: [.collectibles, .mascots])

        // Missing required module in official build MUST fail.
        #expect(throws: ExtensionContractError.self) {
            try ExtensionCapabilities.validate(manifest: officialManifest, loadedFeatures: [.collectibles])
        }

        // Host API version mismatch MUST fail.
        let badHostVersion = ExtensionManifest(
            hostApiVersion: ExtensionCapabilities.hostAPIVersion + 1,
            extensionApiVersion: ExtensionCapabilities.extensionAPIVersion,
            distribution: .official,
            platform: .macos,
            features: [.collectibles, .mascots]
        )
        #expect(throws: ExtensionContractError.self) {
            try ExtensionCapabilities.validate(manifest: badHostVersion, loadedFeatures: [.collectibles, .mascots])
        }

        // Extension API version mismatch MUST fail.
        let badExtVersion = ExtensionManifest(
            hostApiVersion: ExtensionCapabilities.hostAPIVersion,
            extensionApiVersion: ExtensionCapabilities.extensionAPIVersion + 1,
            distribution: .official,
            platform: .macos,
            features: [.collectibles, .mascots]
        )
        #expect(throws: ExtensionContractError.self) {
            try ExtensionCapabilities.validate(manifest: badExtVersion, loadedFeatures: [.collectibles, .mascots])
        }

        // Community build with private features declared MUST fail.
        let leakedCommunity = ExtensionManifest(
            hostApiVersion: ExtensionCapabilities.hostAPIVersion,
            extensionApiVersion: ExtensionCapabilities.extensionAPIVersion,
            distribution: .community,
            platform: .macos,
            features: [.collectibles]
        )
        #expect(throws: ExtensionContractError.self) {
            try ExtensionCapabilities.validate(manifest: leakedCommunity, loadedFeatures: [.collectibles])
        }
    }

    @Test func bidirectionalInstallOrdersKeepConfigsCredentialsSyncSecretsAndCollectibleSentinelsIsolated() throws {
        for order in ["official-then-community", "community-then-official"] {
            let tempRoot = FileManager.default.temporaryDirectory
                .appendingPathComponent("tcube-dual-\(order)-\(UUID().uuidString)", isDirectory: true)
            try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: tempRoot) }

            let officialDir = AppDistribution.official.dataDirectory(under: tempRoot)
            let communityDir = AppDistribution.community.dataDirectory(under: tempRoot)

            let officialCreds = AICredentialsStore(url: officialDir.appendingPathComponent("ai-credentials.json"))
            let communityCreds = AICredentialsStore(url: communityDir.appendingPathComponent("ai-credentials.json"))
            let officialSyncSecret = ClipboardSyncSecretStore(url: officialDir.appendingPathComponent("clipboard-sync-secret.json"))
            let communitySyncSecret = ClipboardSyncSecretStore(url: communityDir.appendingPathComponent("clipboard-sync-secret.json"))
            let officialConfigStore = ConfigurationStore(url: officialDir.appendingPathComponent("configuration.json"))
            let communityConfigStore = ConfigurationStore(url: communityDir.appendingPathComponent("configuration.json"))
            let officialCollectibleSentinel = officialDir.appendingPathComponent("collectibles.json")
            let sentinelPayload = Data("{\"sentinel\":\"official-only-\(order)\"}".utf8)

            let officialProfileID = UUID()
            let communityProfileID = UUID()

            func seedOfficial() throws {
                try FileManager.default.createDirectory(at: officialDir, withIntermediateDirectories: true)
                var cfg = CubeConfiguration()
                cfg.scale = 1.25
                try officialConfigStore.save(cfg)
                try officialCreds.setAPIKey("sk-official-\(order)", for: officialProfileID)
                try officialSyncSecret.setSyncKey("sync-key-official-0123456789-\(order)")
                try sentinelPayload.write(to: officialCollectibleSentinel, options: .atomic)
            }

            func seedCommunity() throws {
                try FileManager.default.createDirectory(at: communityDir, withIntermediateDirectories: true)
                var cfg = CubeConfiguration()
                cfg.scale = 0.85
                try communityConfigStore.save(cfg)
                try communityCreds.setAPIKey("sk-community-\(order)", for: communityProfileID)
                try communitySyncSecret.setSyncKey("sync-key-community-9876543210-\(order)")
            }

            if order == "official-then-community" {
                try seedOfficial()
                try seedCommunity()
            } else {
                try seedCommunity()
                try seedOfficial()
            }

            // Cross-isolation assertions
            #expect(try officialConfigStore.load().scale == 1.25)
            #expect(try communityConfigStore.load().scale == 0.85)
            #expect(try officialCreds.apiKey(for: officialProfileID) == "sk-official-\(order)")
            #expect(try officialCreds.apiKey(for: communityProfileID) == nil)
            #expect(try communityCreds.apiKey(for: communityProfileID) == "sk-community-\(order)")
            #expect(try communityCreds.apiKey(for: officialProfileID) == nil)
            #expect(try officialSyncSecret.syncKey() == "sync-key-official-0123456789-\(order)")
            #expect(try communitySyncSecret.syncKey() == "sync-key-community-9876543210-\(order)")
            #expect(try Data(contentsOf: officialCollectibleSentinel) == sentinelPayload)
            #expect(!FileManager.default.fileExists(atPath: communityDir.appendingPathComponent("collectibles.json").path))

            // Manual import of official config (with mascotEnabled=false) into community:
            // preserves mascotEnabled, falls back to classic appearance, and NEVER imports official secrets.
            var officialRaw = try #require(
                try JSONSerialization.jsonObject(with: Data(contentsOf: officialConfigStore.url)) as? [String: Any]
            )
            officialRaw["mascotEnabled"] = false
            let exportedBytes = try JSONSerialization.data(withJSONObject: officialRaw)
            let imported = try JSONDecoder().decode(CubeConfiguration.self, from: exportedBytes)
            try communityConfigStore.save(imported)

            let persistedCommunityRaw = try #require(
                try JSONSerialization.jsonObject(with: Data(contentsOf: communityConfigStore.url)) as? [String: Any]
            )
            #expect(persistedCommunityRaw["mascotEnabled"] as? Bool == false)
            #expect(try communityConfigStore.load().scale == 1.25)
            #expect(try communityCreds.apiKey(for: officialProfileID) == nil)
            #expect(try communitySyncSecret.syncKey() == "sync-key-community-9876543210-\(order)")

            // Uninstalling/removing community leaves official data untouched.
            try FileManager.default.removeItem(at: communityDir)
            #expect(try officialCreds.apiKey(for: officialProfileID) == "sk-official-\(order)")
            #expect(try officialSyncSecret.syncKey() == "sync-key-official-0123456789-\(order)")
            #expect(try Data(contentsOf: officialCollectibleSentinel) == sentinelPayload)
        }
    }

    @Test func configurationPreservesWhitelistedUnknownExtensionFieldsLosslessly() throws {
        let baseConfig = CubeConfiguration()
        let encoded = try JSONEncoder().encode(baseConfig)
        var raw = try #require(try JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        raw["mascotEnabled"] = false
        let injectedData = try JSONSerialization.data(withJSONObject: raw)

        let decoded = try JSONDecoder().decode(CubeConfiguration.self, from: injectedData)
        let reencoded = try JSONEncoder().encode(decoded)
        let roundTripped = try #require(try JSONSerialization.jsonObject(with: reencoded) as? [String: Any])

        #expect(roundTripped["mascotEnabled"] as? Bool == false)
    }
}
