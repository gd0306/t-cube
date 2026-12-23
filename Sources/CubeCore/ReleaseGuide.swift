import Foundation

public enum ReleaseGuideAction: String, Codable, Equatable, Sendable {
    case openAISettings
}

public struct ReleaseGuidePage: Identifiable, Equatable, Sendable {
    public let id: String
    public let symbol: String
    public let accentHex: String
    public let title: String
    public let summary: String
    public let tip: String
    public let actionTitle: String?
    public let action: ReleaseGuideAction?

    public init(
        id: String,
        symbol: String,
        accentHex: String,
        title: String,
        summary: String,
        tip: String,
        actionTitle: String? = nil,
        action: ReleaseGuideAction? = nil
    ) {
        self.id = id
        self.symbol = symbol
        self.accentHex = accentHex
        self.title = title
        self.summary = summary
        self.tip = tip
        self.actionTitle = actionTitle
        self.action = action
    }
}

public struct ReleaseGuideEntry: Identifiable, Equatable, Sendable {
    public let version: ReleaseVersion
    public let badge: String
    public let heading: String
    public let pages: [ReleaseGuidePage]

    public var id: String { version.description }

    public init(
        version: ReleaseVersion,
        badge: String,
        heading: String,
        pages: [ReleaseGuidePage]
    ) {
        self.version = version
        self.badge = badge
        self.heading = heading
        self.pages = pages
    }
}

/// Centralized What's New guide catalog.
/// When a future release adds user-facing features, append a new entry with that release version.
/// Patch / bugfix releases without a new entry will never interrupt users with a guide popup.
public enum ReleaseGuideCatalog {
    public static let entries: [ReleaseGuideEntry] = [
        ReleaseGuideEntry(
            version: ReleaseVersion("0.31.0")!,
            badge: "新功能向导",
            heading: "语音直达与剪贴板预测",
            pages: [
                ReleaseGuidePage(
                    id: "voice-direct",
                    symbol: "mic.fill",
                    accentHex: "#2563EB",
                    title: "长按立方体，开口直达一切",
                    summary: "在立方体上原地长按左键约 0.4 秒唤起语音输入，松开左键即可自由说话，说完直接按回车立即执行（按 Esc 随时取消）。",
                    tip: "试试说：“打开运维面” · “打开剪贴板” · “中英互译”"
                ),
                ReleaseGuidePage(
                    id: "clipboard-predict",
                    symbol: "sparkles.rectangle.stack",
                    accentHex: "#0D9488",
                    title: "剪贴板内容实时预测",
                    summary: "复制报错日志、英文段落、会议纪要或结构化信息后再长按立方体，浮层会在本地实时预测 3 个最可能的操作建议。",
                    tip: "既可以照着胶囊说出来，也可以直接点一下立即执行"
                ),
                ReleaseGuidePage(
                    id: "ad-hoc-ai-privacy",
                    symbol: "wand.and.stars",
                    accentHex: "#7C3AED",
                    title: "自由口述处理，隐私全程把关",
                    summary: "复制文本后可直接口述自由需求（如“把这段改成礼貌的英文邮件”），自动走 AI 浮层卡片并保留敏感密钥二次确认。也可以在设置里按需开启「说完停顿自动执行」。",
                    tip: "提示：可随时在「设置 → 启动与更新」重新查看本向导",
                    actionTitle: "前往 AI 与语音设置",
                    action: .openAISettings
                )
            ]
        )
    ]
}

public enum ReleaseGuidePlanner {
    /// Returns the newest guide entry whose version is `<= currentVersion`.
    public static func latestGuide(
        for currentVersion: ReleaseVersion,
        in entries: [ReleaseGuideEntry] = ReleaseGuideCatalog.entries
    ) -> ReleaseGuideEntry? {
        entries
            .filter { !$0.pages.isEmpty && $0.version <= currentVersion }
            .max(by: { $0.version < $1.version })
    }

    /// Returns the guide to show automatically on launch, or `nil` if already seen.
    public static func pendingGuide(
        currentVersion: ReleaseVersion,
        lastSeenVersion: ReleaseVersion?,
        in entries: [ReleaseGuideEntry] = ReleaseGuideCatalog.entries
    ) -> ReleaseGuideEntry? {
        guard let latest = latestGuide(for: currentVersion, in: entries) else { return nil }
        if let lastSeenVersion, latest.version <= lastSeenVersion {
            return nil
        }
        return latest
    }
}

public struct ReleaseGuideStateStore: Sendable {
    private struct Document: Codable {
        var version: Int = 1
        var lastSeenGuideVersion: String?
    }

    public let url: URL

    public init(url: URL = ReleaseGuideStateStore.defaultURL) {
        self.url = url
    }

    public static var defaultURL: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("T-Cube", isDirectory: true)
            .appendingPathComponent("release-guide-state.json")
    }

    public func loadLastSeenVersion() -> ReleaseVersion? {
        guard let data = try? Data(contentsOf: url),
              let doc = try? JSONDecoder().decode(Document.self, from: data),
              let raw = doc.lastSeenGuideVersion else {
            return nil
        }
        return ReleaseVersion(raw)
    }

    public func saveLastSeenVersion(_ version: ReleaseVersion) throws {
        let doc = Document(version: 1, lastSeenGuideVersion: version.description)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(doc)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }
}
