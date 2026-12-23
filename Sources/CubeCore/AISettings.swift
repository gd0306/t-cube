import Foundation

public enum AIProtocolKind: String, Codable, CaseIterable, Identifiable, Sendable {
    case openAICompatible
    case anthropic
    case gemini

    public var id: Self { self }

    public var displayName: String {
        switch self {
        case .openAICompatible: "OpenAI 兼容"
        case .anthropic: "Anthropic"
        case .gemini: "Google Gemini"
        }
    }
}

public enum AIProviderPreset: String, Codable, CaseIterable, Identifiable, Sendable {
    case openai
    case anthropic
    case gemini
    case deepseek
    case qwen
    case zhipu
    case kimi
    case openrouter
    case ollama
    case custom

    public var id: Self { self }

    public var displayName: String {
        switch self {
        case .openai: "OpenAI"
        case .anthropic: "Anthropic Claude"
        case .gemini: "Google Gemini"
        case .deepseek: "DeepSeek"
        case .qwen: "通义千问 Qwen"
        case .zhipu: "智谱 GLM"
        case .kimi: "Kimi (Moonshot)"
        case .openrouter: "OpenRouter"
        case .ollama: "本地 Ollama"
        case .custom: "自定义配置"
        }
    }

    public var defaultProtocolKind: AIProtocolKind {
        switch self {
        case .anthropic: .anthropic
        case .gemini: .gemini
        default: .openAICompatible
        }
    }

    public var defaultBaseURL: String {
        switch self {
        case .openai: "https://api.openai.com/v1"
        case .anthropic: "https://api.anthropic.com/v1"
        case .gemini: "https://generativelanguage.googleapis.com/v1beta"
        case .deepseek: "https://api.deepseek.com/v1"
        case .qwen: "https://dashscope.aliyuncs.com/compatible-mode/v1"
        case .zhipu: "https://open.bigmodel.cn/api/paas/v4"
        case .kimi: "https://api.moonshot.cn/v1"
        case .openrouter: "https://openrouter.ai/api/v1"
        case .ollama: "http://localhost:11434/v1"
        case .custom: ""
        }
    }

    public var defaultModel: String {
        switch self {
        case .openai: "gpt-4o-mini"
        case .anthropic: "claude-3-5-haiku-latest"
        case .gemini: "gemini-2.5-flash"
        case .deepseek: "deepseek-chat"
        case .qwen: "qwen-plus"
        case .zhipu: "glm-4-flash"
        case .kimi: "moonshot-v1-8k"
        case .openrouter: "openai/gpt-4o-mini"
        case .ollama: "qwen2.5:7b"
        case .custom: ""
        }
    }

    public var defaultRequiresAPIKey: Bool {
        self != .ollama
    }

    public func makeDefaultProfile(id: UUID = UUID()) -> AIProviderProfile {
        AIProviderProfile(
            id: id,
            name: displayName,
            preset: self,
            protocolKind: defaultProtocolKind,
            baseURL: defaultBaseURL,
            model: defaultModel,
            requiresAPIKey: defaultRequiresAPIKey,
            timeoutSeconds: 45
        )
    }
}

public enum AISettingsError: Error, Equatable, LocalizedError, Sendable {
    case unsupportedVersion(Int)
    case emptyProfileName
    case invalidEndpoint(String)
    case emptyModel
    case invalidTimeout(Int)
    case duplicateProfileID(UUID)
    case invalidSchedule
    case tooManyCustomActions
    case emptyCustomActionTitle
    case emptyCustomActionInstruction
    case duplicateCustomActionID(UUID)

    public var errorDescription: String? {
        switch self {
        case .unsupportedVersion(let version): "AI 设置版本 \(version) 暂不受支持，请更新 T-Cube。"
        case .emptyProfileName: "请填写模型配置名称。"
        case .invalidEndpoint(let detail): "接口地址无效：\(detail)"
        case .emptyModel: "请填写模型名称。"
        case .invalidTimeout(let seconds): "超时时间需在 15～180 秒之间（当前：\(seconds) 秒）。"
        case .duplicateProfileID: "存在重复的模型配置标识。"
        case .invalidSchedule: "每周汇总的时间设置无效。"
        case .tooManyCustomActions: "自定义 AI 快捷指令最多保存 \(AISettings.maxCustomActions) 条。"
        case .emptyCustomActionTitle: "请填写快捷指令名称。"
        case .emptyCustomActionInstruction: "请填写快捷指令提示词。"
        case .duplicateCustomActionID: "存在重复的自定义快捷指令标识。"
        }
    }
}

public struct AIProviderProfile: Identifiable, Codable, Equatable, Sendable {
    public static let minimumTimeoutSeconds = 15
    public static let maximumTimeoutSeconds = 180

    public var id: UUID
    public var name: String
    public var preset: AIProviderPreset
    public var protocolKind: AIProtocolKind
    public var baseURL: String
    public var model: String
    public var requiresAPIKey: Bool
    public var timeoutSeconds: Int

    public init(
        id: UUID = UUID(),
        name: String,
        preset: AIProviderPreset = .custom,
        protocolKind: AIProtocolKind = .openAICompatible,
        baseURL: String,
        model: String,
        requiresAPIKey: Bool = true,
        timeoutSeconds: Int = 45
    ) {
        self.id = id
        self.name = name
        self.preset = preset
        self.protocolKind = protocolKind
        self.baseURL = baseURL
        self.model = model
        self.requiresAPIKey = requiresAPIKey
        self.timeoutSeconds = timeoutSeconds
    }

    public var normalizedBaseURL: String {
        var trimmed = baseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        while trimmed.hasSuffix("/") {
            trimmed.removeLast()
        }
        return trimmed
    }

    public func sharesCredentialScope(with other: AIProviderProfile) -> Bool {
        id == other.id && preset == other.preset && protocolKind == other.protocolKind
            && normalizedBaseURL == other.normalizedBaseURL
    }

    public var isLoopbackEndpoint: Bool {
        guard let components = URLComponents(string: normalizedBaseURL),
              let host = components.host?.lowercased() else { return false }
        return Self.isLoopbackHost(host)
    }

    public static func isLoopbackHost(_ host: String) -> Bool {
        let lower = host.lowercased()
        return lower == "localhost" || lower == "127.0.0.1" || lower == "::1" || lower == "[::1]"
    }

    public func validate() throws {
        guard !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw AISettingsError.emptyProfileName
        }
        let cleanedURL = normalizedBaseURL
        guard !cleanedURL.isEmpty,
              let components = URLComponents(string: cleanedURL),
              let scheme = components.scheme?.lowercased(),
              let host = components.host, !host.isEmpty,
              !host.contains(where: { $0.isWhitespace }),
              components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil, !cleanedURL.contains("\\") else {
            throw AISettingsError.invalidEndpoint("请填写完整的 HTTPS 地址（或本地 http://localhost 地址）。")
        }
        if let port = components.port, !(1...65535).contains(port) {
            throw AISettingsError.invalidEndpoint("端口号无效。")
        }
        if scheme == "https" {
            // Allowed for all hosts
        } else if scheme == "http" {
            guard Self.isLoopbackHost(host) else {
                throw AISettingsError.invalidEndpoint("为保护 API Key，非本机地址必须使用 HTTPS。")
            }
        } else {
            throw AISettingsError.invalidEndpoint("仅支持 HTTPS 或本机 HTTP 地址。")
        }
        guard !model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw AISettingsError.emptyModel
        }
        guard (Self.minimumTimeoutSeconds...Self.maximumTimeoutSeconds).contains(timeoutSeconds) else {
            throw AISettingsError.invalidTimeout(timeoutSeconds)
        }
    }
}

public enum WeeklyDigestMode: String, Codable, CaseIterable, Identifiable, Sendable {
    case manual
    case reminder
    case autoGenerate

    public var id: Self { self }

    public var displayName: String {
        switch self {
        case .manual: "仅手动生成"
        case .reminder: "每周提醒（推荐）"
        case .autoGenerate: "每周自动生成"
        }
    }
}

public struct WeeklyDigestSchedule: Codable, Equatable, Sendable {
    public var mode: WeeklyDigestMode
    /// 1 = 周日, 2 = 周一, ..., 7 = 周六（与 Foundation Calendar.weekday 一致）
    public var weekday: Int
    public var hour: Int
    public var lastTriggeredWeekKey: String?

    public init(mode: WeeklyDigestMode = .reminder, weekday: Int = 1, hour: Int = 20, lastTriggeredWeekKey: String? = nil) {
        self.mode = mode
        self.weekday = weekday
        self.hour = hour
        self.lastTriggeredWeekKey = lastTriggeredWeekKey
    }

    public func validate() throws {
        guard (1...7).contains(weekday), (0...23).contains(hour) else {
            throw AISettingsError.invalidSchedule
        }
    }
}

public struct AICustomTextAction: Identifiable, Codable, Equatable, Sendable {
    public var id: UUID
    public var title: String
    public var instruction: String

    public init(id: UUID = UUID(), title: String, instruction: String) {
        self.id = id
        self.title = title
        self.instruction = instruction
    }

    public func validate() throws {
        guard !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw AISettingsError.emptyCustomActionTitle
        }
        guard !instruction.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw AISettingsError.emptyCustomActionInstruction
        }
    }
}

public struct AISettings: Codable, Equatable, Sendable {
    public static let currentVersion = 1
    public static let maxCustomActions = 20

    public var version: Int
    public var activeProfileID: UUID?
    public var profiles: [AIProviderProfile]
    public var clipboardArchiveEnabled: Bool
    public var autoCategorizeEnabled: Bool
    public var weeklyDigestSchedule: WeeklyDigestSchedule
    public var customTextActions: [AICustomTextAction]
    public var voiceControlEnabled: Bool
    public var voiceAutoSubmitEnabled: Bool

    public init(
        version: Int = AISettings.currentVersion,
        activeProfileID: UUID? = nil,
        profiles: [AIProviderProfile] = [],
        clipboardArchiveEnabled: Bool = false,
        autoCategorizeEnabled: Bool = false,
        weeklyDigestSchedule: WeeklyDigestSchedule = WeeklyDigestSchedule(),
        customTextActions: [AICustomTextAction] = [],
        voiceControlEnabled: Bool = true,
        voiceAutoSubmitEnabled: Bool = false
    ) {
        self.version = version
        self.activeProfileID = activeProfileID
        self.profiles = profiles
        self.clipboardArchiveEnabled = clipboardArchiveEnabled
        self.autoCategorizeEnabled = autoCategorizeEnabled
        self.weeklyDigestSchedule = weeklyDigestSchedule
        self.customTextActions = customTextActions
        self.voiceControlEnabled = voiceControlEnabled
        self.voiceAutoSubmitEnabled = voiceAutoSubmitEnabled
    }

    private enum CodingKeys: String, CodingKey {
        case version
        case activeProfileID
        case profiles
        case clipboardArchiveEnabled
        case autoCategorizeEnabled
        case weeklyDigestSchedule
        case customTextActions
        case voiceControlEnabled
        case voiceAutoSubmitEnabled
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        version = try container.decode(Int.self, forKey: .version)
        activeProfileID = try container.decodeIfPresent(UUID.self, forKey: .activeProfileID)
        profiles = try container.decode([AIProviderProfile].self, forKey: .profiles)
        clipboardArchiveEnabled = try container.decode(Bool.self, forKey: .clipboardArchiveEnabled)
        autoCategorizeEnabled = try container.decode(Bool.self, forKey: .autoCategorizeEnabled)
        weeklyDigestSchedule = try container.decode(WeeklyDigestSchedule.self, forKey: .weeklyDigestSchedule)
        customTextActions = try container.decode([AICustomTextAction].self, forKey: .customTextActions)
        voiceControlEnabled = try container.decodeIfPresent(Bool.self, forKey: .voiceControlEnabled) ?? true
        voiceAutoSubmitEnabled = try container.decodeIfPresent(Bool.self, forKey: .voiceAutoSubmitEnabled) ?? false
    }

    public var activeProfile: AIProviderProfile? {
        if let activeProfileID, let matched = profiles.first(where: { $0.id == activeProfileID }) {
            return matched
        }
        return profiles.first
    }

    public func validate() throws {
        guard version == Self.currentVersion else {
            throw AISettingsError.unsupportedVersion(version)
        }
        var seenProfiles = Set<UUID>()
        for profile in profiles {
            guard seenProfiles.insert(profile.id).inserted else {
                throw AISettingsError.duplicateProfileID(profile.id)
            }
            try profile.validate()
        }
        try weeklyDigestSchedule.validate()
        guard customTextActions.count <= Self.maxCustomActions else {
            throw AISettingsError.tooManyCustomActions
        }
        var seenActions = Set<UUID>()
        for action in customTextActions {
            guard seenActions.insert(action.id).inserted else {
                throw AISettingsError.duplicateCustomActionID(action.id)
            }
            try action.validate()
        }
    }
}

public struct AISettingsStore: Sendable {
    public let url: URL

    public init(url: URL = AISettingsStore.defaultURL) {
        self.url = url
    }

    public static var defaultURL: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("T-Cube", isDirectory: true)
            .appendingPathComponent("ai-settings.json")
    }

    public func load() throws -> AISettings {
        let data: Data
        do {
            data = try Data(contentsOf: url)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return AISettings()
        }
        let settings = try JSONDecoder().decode(AISettings.self, from: data)
        try settings.validate()
        return settings
    }

    public func save(_ settings: AISettings) throws {
        try settings.validate()
        // Refuse to overwrite damaged or future-version data silently.
        _ = try load()
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        let data = try encoder.encode(settings)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }
}
