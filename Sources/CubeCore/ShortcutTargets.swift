import Foundation

public enum WebsiteTarget {
    public static func isValid(_ url: URL) -> Bool {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let scheme = components.scheme?.lowercased(), ["http", "https"].contains(scheme),
              let host = components.host, !host.isEmpty,
              !host.contains(where: { $0.isWhitespace || $0 == "/" || $0 == "\\" }),
              components.user == nil, components.password == nil else { return false }
        if let port = components.port, !(1...65535).contains(port) { return false }
        return true
    }

    public static func normalizedAddress(_ address: String) -> String {
        let text = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !text.contains("://"),
              !text.lowercased().hasPrefix("http:"), !text.lowercased().hasPrefix("https:"),
              !text.contains(where: \.isWhitespace) else { return text }
        if text.contains(".") || text.lowercased().hasPrefix("localhost") {
            return "https://" + text
        }
        return text
    }

    public static func item(title: String, address: String) throws -> LauncherItem {
        let text = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: text) else { throw ConfigurationError.invalidItem }
        let item = LauncherItem(url: url, name: title.trimmingCharacters(in: .whitespacesAndNewlines), kind: .website)
        try item.validate()
        return item
    }
}

/// Built-in T-Cube actions that can be pinned directly onto a cube slot.
public enum BuiltInActionTarget: String, CaseIterable, Identifiable, Sendable {
    case contentLibrary, clipboardHistory, weeklyDigest, settings, hideCube
    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .contentLibrary: "常用内容"
        case .clipboardHistory: "剪贴板历史"
        case .weeklyDigest: "每周汇总"
        case .settings: "T-Cube 设置"
        case .hideCube: "隐藏立方体"
        }
    }
    public var symbol: String {
        switch self {
        case .contentLibrary: "text.bubble.fill"
        case .clipboardHistory: "clipboard.fill"
        case .weeklyDigest: "doc.text.magnifyingglass"
        case .settings: "slider.horizontal.3"
        case .hideCube: "eye.slash.fill"
        }
    }
    public var url: URL {
        URL(string: "tcube://action/\(rawValue)")!
    }
    public var item: LauncherItem { LauncherItem(url: url, name: title, kind: .action) }
    public static func match(_ url: URL) -> BuiltInActionTarget? {
        allCases.first { $0.url == url }
    }
}

/// AI quick actions that can be pinned directly onto cube slots without storing prompts in configuration.json.
public enum AIActionTarget: Equatable, Hashable, Sendable {
    case builtIn(BuiltInAITextAction)
    case captureTemplate
    case custom(UUID)

    public static let builtInCases: [AIActionTarget] = [
        .builtIn(.translate),
        .builtIn(.polish),
        .builtIn(.summarize),
        .builtIn(.extractActions),
        .builtIn(.analyzeLog),
        .builtIn(.incidentBrief),
        .builtIn(.outline),
        .captureTemplate
    ]

    public static let communicationFacePreset: [AIActionTarget] = [
        .builtIn(.translate),
        .builtIn(.polish),
        .builtIn(.extractActions),
        .captureTemplate
    ]

    public var defaultTitle: String {
        switch self {
        case .builtIn(.translate): "中英互译"
        case .builtIn(.polish): "润色改写"
        case .builtIn(.summarize): "提炼要点"
        case .builtIn(.extractActions): "提取待办"
        case .builtIn(let action): action.title
        case .captureTemplate: "整理成模板"
        case .custom: "自定义 AI 指令"
        }
    }

    public var symbol: String {
        switch self {
        case .builtIn(.translate): "character.bubble.fill"
        case .builtIn(.polish): "wand.and.stars"
        case .builtIn(.summarize): "list.bullet.rectangle.portrait.fill"
        case .builtIn(.extractActions): "checklist"
        case .builtIn(let action): action.symbol
        case .captureTemplate: "doc.badge.plus"
        case .custom: "sparkles"
        }
    }

    public var isCustom: Bool {
        if case .custom = self { return true }
        return false
    }

    public var url: URL {
        switch self {
        case .builtIn(let action):
            URL(string: "tcube://action/ai/\(action.rawValue)")!
        case .captureTemplate:
            URL(string: "tcube://action/ai/capture-template")!
        case .custom(let id):
            URL(string: "tcube://action/ai/custom/\(id.uuidString)")!
        }
    }

    public func item(title: String? = nil) -> LauncherItem {
        let trimmed = title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return LauncherItem(url: url, name: trimmed.isEmpty ? defaultTitle : trimmed, kind: .action)
    }

    public static func match(_ url: URL) -> AIActionTarget? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.scheme?.lowercased() == "tcube",
              components.host?.lowercased() == "action",
              components.user == nil,
              components.password == nil,
              components.port == nil,
              components.query == nil,
              components.fragment == nil else {
            return nil
        }
        let path = components.path
        guard path.hasPrefix("/"), !path.hasSuffix("/"), !path.contains("//") else {
            return nil
        }
        let segments = path.dropFirst().split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard segments.first == "ai" else { return nil }
        if segments.count == 2 {
            if segments[1] == "capture-template" {
                return .captureTemplate
            }
            return BuiltInAITextAction(rawValue: segments[1]).map(Self.builtIn)
        }
        if segments.count == 3, segments[1] == "custom", let uuid = UUID(uuidString: segments[2]) {
            return .custom(uuid)
        }
        return nil
    }
}

/// Fixed macOS 15+ settings destinations. Values match the system's settings extension IDs.
public enum SystemSettingsTarget: String, CaseIterable, Identifiable, Sendable {
    case wifi, bluetooth, network, displays, sound, battery, appearance, notifications, privacy, accessibility, keyboard, storage, loginItems
    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .wifi: "Wi-Fi"
        case .bluetooth: "蓝牙"
        case .network: "网络"
        case .displays: "显示器"
        case .sound: "声音"
        case .battery: "电池"
        case .appearance: "外观"
        case .notifications: "通知"
        case .privacy: "隐私与安全性"
        case .accessibility: "辅助功能"
        case .keyboard: "键盘"
        case .storage: "存储空间"
        case .loginItems: "登录项与扩展"
        }
    }
    public var symbol: String {
        switch self {
        case .wifi: "wifi"
        case .bluetooth: "antenna.radiowaves.left.and.right"
        case .network: "network"
        case .displays: "display"
        case .sound: "speaker.wave.2.fill"
        case .battery: "battery.100percent"
        case .appearance: "circle.lefthalf.filled"
        case .notifications: "bell.badge.fill"
        case .privacy: "hand.raised.fill"
        case .accessibility: "accessibility"
        case .keyboard: "keyboard"
        case .storage: "internaldrive"
        case .loginItems: "person.badge.key.fill"
        }
    }
    public var url: URL {
        let identifier: String = switch self {
        case .wifi: "com.apple.wifi-settings-extension"
        case .bluetooth: "com.apple.BluetoothSettings"
        case .network: "com.apple.Network-Settings.extension"
        case .displays: "com.apple.Displays-Settings.extension"
        case .sound: "com.apple.Sound-Settings.extension"
        case .battery: "com.apple.Battery-Settings.extension"
        case .appearance: "com.apple.Appearance-Settings.extension"
        case .notifications: "com.apple.Notifications-Settings.extension"
        case .privacy: "com.apple.settings.PrivacySecurity.extension"
        case .accessibility: "com.apple.Accessibility-Settings.extension"
        case .keyboard: "com.apple.Keyboard-Settings.extension"
        case .storage: "com.apple.settings.Storage"
        case .loginItems: "com.apple.LoginItems-Settings.extension"
        }
        return URL(string: "x-apple.systempreferences:\(identifier)")!
    }
    public var item: LauncherItem { LauncherItem(url: url, name: title, kind: .systemSettings) }
}

/// Presets expand to ordinary slots. No provider, credential or prompt is stored on a face.
public enum AIWorkFace: String, CaseIterable, Sendable {
    case office, operations, writing, communication

    public var title: String {
        switch self {
        case .office: "办公面"
        case .operations: "运维面"
        case .writing: "写作面"
        case .communication: "沟通面"
        }
    }

    public var actions: [AIActionTarget] {
        switch self {
        case .office: [.builtIn(.summarize), .builtIn(.extractActions), .builtIn(.polish), .captureTemplate]
        case .operations: [.builtIn(.analyzeLog), .builtIn(.incidentBrief), .builtIn(.extractActions), .builtIn(.summarize)]
        case .writing: [.builtIn(.outline), .builtIn(.polish), .builtIn(.summarize), .builtIn(.translate)]
        case .communication: AIActionTarget.communicationFacePreset
        }
    }
}
