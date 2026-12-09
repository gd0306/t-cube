import CubeCore
import Foundation
import Testing

struct AISettingsAndSecurityTests {
    private func makeTempDirectory() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("TCubeAISettingsTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    @Test func allPresetsProduceValidProfilesWithExpectedDefaults() throws {
        #expect(AIProviderPreset.allCases.count == 10)
        for preset in AIProviderPreset.allCases {
            let profile = preset.makeDefaultProfile()
            if preset == .custom {
                #expect(profile.baseURL.isEmpty)
                #expect(profile.model.isEmpty)
                #expect(profile.requiresAPIKey == true)
            } else {
                try profile.validate()
                if preset == .ollama {
                    #expect(profile.requiresAPIKey == false)
                    #expect(profile.normalizedBaseURL == "http://localhost:11434/v1")
                } else {
                    #expect(profile.requiresAPIKey == true)
                    #expect(profile.normalizedBaseURL.hasPrefix("https://"))
                }
            }
        }
        #expect(AIProviderPreset.anthropic.makeDefaultProfile().protocolKind == .anthropic)
        #expect(AIProviderPreset.gemini.makeDefaultProfile().protocolKind == .gemini)
        #expect(AIProviderPreset.deepseek.makeDefaultProfile().protocolKind == .openAICompatible)
    }

    @Test func profileValidationEnforcesEndpointAndBounds() throws {
        let validURLs = [
            "https://api.example.com/v1///",
            "http://localhost:11434/v1/",
            "http://127.0.0.1:8080/v1",
            "http://[::1]:11434/v1"
        ]
        for rawURL in validURLs {
            let profile = AIProviderProfile(name: "Test", preset: .custom, protocolKind: .openAICompatible, baseURL: rawURL, model: "gpt-4o-mini")
            try profile.validate()
            #expect(!profile.normalizedBaseURL.hasSuffix("/"))
        }

        let nonLoopbackHTTP = AIProviderProfile(name: "Unsafe", preset: .custom, protocolKind: .openAICompatible, baseURL: "http://example.com/v1", model: "m")
        #expect(throws: AISettingsError.self) { try nonLoopbackHTTP.validate() }

        let emptyModel = AIProviderProfile(name: "NoModel", preset: .custom, protocolKind: .openAICompatible, baseURL: "https://api.openai.com/v1", model: "  ")
        #expect(throws: AISettingsError.self) { try emptyModel.validate() }

        let shortTimeout = AIProviderProfile(name: "Fast", preset: .openai, protocolKind: .openAICompatible, baseURL: "https://api.openai.com/v1", model: "gpt-4o-mini", timeoutSeconds: 5)
        #expect(throws: AISettingsError.self) { try shortTimeout.validate() }

        let longTimeout = AIProviderProfile(name: "Slow", preset: .openai, protocolKind: .openAICompatible, baseURL: "https://api.openai.com/v1", model: "gpt-4o-mini", timeoutSeconds: 300)
        #expect(throws: AISettingsError.self) { try longTimeout.validate() }
    }

    @Test func settingsStorePersistsAndRefusesToOverwriteCorruptFile() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let url = dir.appendingPathComponent("ai-settings.json")
        let store = AISettingsStore(url: url)

        let initial = try store.load()
        #expect(initial.profiles.isEmpty)
        #expect(initial.clipboardArchiveEnabled == false)
        #expect(initial.autoCategorizeEnabled == false)
        #expect(initial.weeklyDigestSchedule.mode == .reminder)
        #expect(initial.weeklyDigestSchedule.weekday == 1)
        #expect(initial.weeklyDigestSchedule.hour == 20)

        let deepseek = AIProviderPreset.deepseek.makeDefaultProfile()
        var settings = AISettings(
            activeProfileID: deepseek.id,
            profiles: [deepseek],
            clipboardArchiveEnabled: true,
            autoCategorizeEnabled: true,
            weeklyDigestSchedule: WeeklyDigestSchedule(mode: .autoGenerate, weekday: 2, hour: 9, lastTriggeredWeekKey: "2026-W48"),
            customTextActions: [AICustomTextAction(title: "翻译日语", instruction: "翻译为地道日语")]
        )
        try store.save(settings)
        let loaded = try store.load()
        #expect(loaded == settings)

        // Exceed custom action cap
        settings.customTextActions = (0..<(AISettings.maxCustomActions + 1)).map { AICustomTextAction(title: "Action \($0)", instruction: "Do \($0)") }
        #expect(throws: AISettingsError.self) { try store.save(settings) }

        // Corrupt file must not be overwritten
        try Data("{corrupt".utf8).write(to: url)
        #expect(throws: Error.self) { try store.load() }
        #expect(throws: Error.self) { try store.save(AISettings()) }
        #expect(try String(contentsOf: url, encoding: .utf8) == "{corrupt")
    }

    @Test func credentialsStoreUses0600PermissionsMasksKeysAndIsolatesArchive() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let credURL = dir.appendingPathComponent("ai-credentials.json")
        let credStore = AICredentialsStore(url: credURL)
        let profileID = UUID()

        try credStore.setAPIKey("sk-secret-value-9876", for: profileID)
        let attrs = try FileManager.default.attributesOfItem(atPath: credURL.path)
        let perms = (attrs[.posixPermissions] as? NSNumber)?.intValue
        #expect(perms == 0o600)

        #expect(try credStore.apiKey(for: profileID) == "sk-secret-value-9876")
        #expect(try credStore.maskedKey(for: profileID) == "••••9876")
        #expect(try credStore.hasKey(for: profileID) == true)

        let shortID = UUID()
        try credStore.setAPIKey("abc", for: shortID)
        #expect(try credStore.maskedKey(for: shortID) == "••••")

        try credStore.removeAPIKey(for: profileID)
        #expect(try credStore.apiKey(for: profileID) == nil)
        #expect(try credStore.maskedKey(for: profileID) == nil)

        // ConfigurationArchive must never include credentials
        let configURL = dir.appendingPathComponent("configuration.json")
        let libraryURL = dir.appendingPathComponent("content-library.json")
        try ConfigurationStore(url: configURL).save(CubeConfiguration())
        try SnippetStore(url: libraryURL).save(SnippetLibrary())
        let archiveStore = ConfigurationArchiveStore(configurationURL: configURL, contentLibraryURL: libraryURL)
        let encoded = try archiveStore.currentArchive().encoded()
        let jsonString = String(decoding: encoded, as: UTF8.self)
        #expect(!jsonString.contains("sk-secret-value-9876"))
        #expect(!jsonString.contains("ai-credentials"))

        // Corrupt credentials file must not be silently replaced
        try Data("not-json".utf8).write(to: credURL)
        #expect(throws: Error.self) { try credStore.setAPIKey("sk-new", for: profileID) }
    }

    @Test func sensitiveTextFilterDetectsSecretsAndAllowsNormalText() {
        let secrets = [
            "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA...",
            "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjE...",
            "OPENAI_API_KEY=sk-proj-1234567890abcdef1234567890",
            "key: sk-ant-api03-abcdef1234567890abcdef",
            "token: ghp_1234567890abcdefghij1234567890abcd",
            "github_pat_11AAAAAA0123456789abcdef_0123456789abcdef",
            "aws_access_key_id=AKIAIOSFODNN7EXAMPLE",
            "AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGqe3",
            "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"
        ]
        for secret in secrets {
            #expect(SensitiveTextFilter.isSensitive(secret), "Expected sensitive: \(secret.prefix(32))")
        }

        let safeTexts = [
            "明天下午三点开产品评审会，记得带设计稿。",
            "https://github.com/apple/swift-evolution/blob/main/proposals/0302-concurrent-value-and-concurrent-closures.md",
            "swift test --scratch-path .build/tests --no-parallel",
            "sk-short",
            "{\"name\": \"T-Cube\", \"version\": \"0.23.3\"}"
        ]
        for safe in safeTexts {
            #expect(!SensitiveTextFilter.isSensitive(safe), "Expected safe: \(safe)")
        }

        let sensitiveSnippet = TextSnippet(title: "Prod Key", body: "备用", fields: [SnippetField(label: "Token", value: "ghp_1234567890abcdefghij1234567890abcd")])
        #expect(SensitiveTextFilter.isSensitive(sensitiveSnippet))

        let safeSnippet = TextSnippet(title: "开票信息", body: "公司抬头：示例科技", fields: [SnippetField(label: "税号", value: "91110108MA01234567")])
        #expect(!SensitiveTextFilter.isSensitive(safeSnippet))
    }
}
