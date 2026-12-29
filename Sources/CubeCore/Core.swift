import Foundation

public enum ConfigurationError: Error, Equatable, Sendable, LocalizedError {
    case groupFull, duplicateItem, invalidSlot, emptySlot, occupiedSlot, invalidName, invalidSlotCount
    case invalidGroups, invalidItem, invalidScale, invalidPosition, invalidAppearance
    case invalidThemeCycle, invalidHover
    case unsupportedVersion(Int)

    public var errorDescription: String? {
        switch self {
        case .groupFull: "分组已满，每组最多四个入口。"
        case .duplicateItem: "此分组已有相同入口。"
        case .invalidSlot: "入口位置无效。"
        case .emptySlot: "此位置没有入口。"
        case .occupiedSlot: "此位置已有入口，请选择重新选择目标来替换。"
        case .invalidName: "名称不能为空。"
        case .invalidSlotCount: "每组必须有四个位置。"
        case .invalidGroups: "配置必须包含六个分组。"
        case .invalidItem: "请选择有效的本地应用、文件夹、文件、HTTP(S) 网址、系统设置或内置功能。"
        case .invalidScale: "立方体尺寸超出允许范围。"
        case .invalidPosition: "窗口位置无效。"
        case .invalidAppearance: "主题颜色或光晕强度无效。"
        case .invalidThemeCycle: "请选择至少两种不同的轮换主题，间隔为 10 秒或 20 秒。"
        case .invalidHover: "悬停放大倍率应为 1.1～4.0，悬停延迟应为 0～1.5 秒。"
        case .unsupportedVersion(let version): "不支持的配置版本：\(version)。"
        }
    }
}

public struct LauncherItem: Identifiable, Codable, Equatable, Sendable {
    public enum Kind: String, Codable, CaseIterable, Sendable {
        case application, folder, file, website, systemSettings, action

        public var isLocal: Bool { self == .application || self == .folder || self == .file }
        public var title: String {
            switch self {
            case .application: "应用"
            case .folder: "文件夹"
            case .file: "文件"
            case .website: "网页"
            case .systemSettings: "系统设置"
            case .action: "内置功能"
            }
        }
    }
    public let id: UUID
    public var url: URL
    public var name: String
    public var kind: Kind
    public var bookmark: Data?

    public init(id: UUID = UUID(), url: URL, name: String, kind: Kind, bookmark: Data? = nil) {
        self.id = id
        self.url = url
        self.name = name
        self.kind = kind
        self.bookmark = bookmark
    }

    fileprivate var targetPath: String {
        guard !kind.isLocal else { return url.standardizedFileURL.path }
        if kind == .action {
            if let ai = AIActionTarget.match(url) { return ai.url.absoluteString }
            if let builtIn = BuiltInActionTarget.match(url) { return builtIn.url.absoluteString }
        }
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return url.absoluteString }
        components.scheme = components.scheme?.lowercased()
        components.host = components.host?.lowercased()
        if kind == .website {
            if components.path.isEmpty { components.path = "/" }
            if (components.scheme == "https" && components.port == 443) ||
               (components.scheme == "http" && components.port == 80) { components.port = nil }
        }
        return components.string ?? url.absoluteString
    }

    /// Bounded single-line artwork; full name remains available for tooltips and editing.
    public var websiteDisplayTitle: String? {
        guard kind == .website else { return nil }
        return String(name.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(120))
    }

    public var isBatchLaunchable: Bool {
        guard kind == .action else { return true }
        if BuiltInActionTarget.match(url) == .hideCube { return false }
        if AIActionTarget.match(url) != nil { return false }
        return true
    }

    public var targetDescription: String {
        switch kind {
        case .action:
            if let ai = AIActionTarget.match(url) {
                return ai.isCustom ? "自定义 AI 指令" : "AI 快捷指令"
            }
            return "T-Cube 内置功能"
        case .systemSettings:
            return "系统设置"
        default:
            return kind.isLocal ? url.path : url.absoluteString
        }
    }
    public func validate() throws {
        switch kind {
        case .application, .folder, .file:
            guard url.isFileURL, url.host == nil || url.host == "" || url.host == "localhost" else {
                throw ConfigurationError.invalidItem
            }
        case .website:
            guard WebsiteTarget.isValid(url) else { throw ConfigurationError.invalidItem }
        case .systemSettings:
            guard SystemSettingsTarget.allCases.contains(where: { $0.url == url }) else {
                throw ConfigurationError.invalidItem
            }
        case .action:
            guard BuiltInActionTarget.match(url) != nil || AIActionTarget.match(url) != nil else {
                throw ConfigurationError.invalidItem
            }
        }
        guard !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw ConfigurationError.invalidName
        }
    }
}

public struct FaceGroup: Codable, Equatable, Sendable {
    public private(set) var name: String
    public private(set) var slots: [LauncherItem?]

    public init(name: String, slots: [LauncherItem?] = Array(repeating: nil, count: 4)) throws {
        self.name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        self.slots = slots
        try validate()
    }

    fileprivate func validate() throws {
        guard slots.count == 4 else { throw ConfigurationError.invalidSlotCount }
        guard !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw ConfigurationError.invalidName
        }
        let items = slots.compactMap { $0 }
        for item in items { try item.validate() }
        guard Set(items.map(\.targetPath)).count == items.count,
              Set(items.map(\.id)).count == items.count else { throw ConfigurationError.duplicateItem }
    }

    fileprivate mutating func rename(to name: String) throws {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw ConfigurationError.invalidName }
        self.name = trimmed
    }

    fileprivate mutating func add(_ item: LauncherItem) throws {
        try item.validate()
        guard !slots.compactMap({ $0 }).contains(where: { $0.targetPath == item.targetPath || $0.id == item.id }) else {
            throw ConfigurationError.duplicateItem
        }
        guard let slot = slots.firstIndex(where: { $0 == nil }) else { throw ConfigurationError.groupFull }
        slots[slot] = item
    }

    fileprivate mutating func place(_ item: LauncherItem, slot: Int, replacing: Bool) throws {
        guard slots.indices.contains(slot) else { throw ConfigurationError.invalidSlot }
        guard replacing || slots[slot] == nil else { throw ConfigurationError.occupiedSlot }
        var candidate = self
        candidate.slots[slot] = item
        try candidate.validate()
        self = candidate
    }

    fileprivate mutating func remove(slot: Int) throws {
        guard slots.indices.contains(slot) else { throw ConfigurationError.invalidSlot }
        guard slots[slot] != nil else { throw ConfigurationError.emptySlot }
        slots[slot] = nil
    }

    fileprivate mutating func move(from source: Int, to destination: Int) throws {
        guard slots.indices.contains(source), slots.indices.contains(destination) else {
            throw ConfigurationError.invalidSlot
        }
        guard slots[source] != nil else { throw ConfigurationError.emptySlot }
        let moved = slots.remove(at: source)
        slots.insert(moved, at: destination)
    }

    fileprivate mutating func renameItem(slot: Int, to name: String) throws {
        guard slots.indices.contains(slot) else { throw ConfigurationError.invalidSlot }
        guard var item = slots[slot] else { throw ConfigurationError.emptySlot }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw ConfigurationError.invalidName }
        item.name = trimmed
        try item.validate()
        slots[slot] = item
    }

    private enum CodingKeys: String, CodingKey { case name, slots }
    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        try self.init(name: container.decode(String.self, forKey: .name),
                      slots: container.decode([LauncherItem?].self, forKey: .slots))
    }
}

public struct WindowPosition: Codable, Equatable, Sendable {
    public var x: Double
    public var y: Double
    public init(x: Double, y: Double) { self.x = x; self.y = y }
}

public struct CubeConfiguration: Codable, Equatable, Sendable {
    public static let currentVersion = 1
    public static let scaleRange: ClosedRange<Double> = 0.65...1.6
    public let version: Int
    public private(set) var groups: [CubeFace: FaceGroup]
    public var themeID: String
    public var appearance: CubeAppearance
    public var themeCycle: CubeThemeCycle
    public var hover: CubeHoverSettings
    public var expandsFacesOnClick: Bool
    public var autoRotatesWhenIdle: Bool
    public var scale: Double
    /// AppKit screen coordinates, at the panel's bottom-left corner. Nil means center on first launch.
    public var windowPosition: WindowPosition?
    /// Lossless passthrough for whitelisted extension configuration flags (never treated as entitlements).
    public var preservedExtensionBooleans: [String: Bool]

    public static let whitelistedExtensionBooleanKeys: [String] = ["mascotEnabled"]

    public init() {
        version = Self.currentVersion
        groups = Dictionary(uniqueKeysWithValues: zip(CubeFace.allCases, ["常用", "开发", "设计", "办公", "文件夹", "更多"]).map {
            ($0.0, try! FaceGroup(name: $0.1))
        })
        themeID = "graphite"
        appearance = CubeAppearance()
        themeCycle = CubeThemeCycle()
        hover = CubeHoverSettings()
        expandsFacesOnClick = true
        autoRotatesWhenIdle = true
        scale = 1
        windowPosition = nil
        preservedExtensionBooleans = [:]
    }

    public func group(for face: CubeFace) -> FaceGroup { groups[face]! }
    public mutating func add(_ item: LauncherItem, to face: CubeFace) throws { try groups[face]!.add(item) }
    /// Sets only the requested slot; rejected changes preserve every original slot.
    public mutating func place(_ item: LauncherItem, to face: CubeFace, slot: Int, replacing: Bool = false) throws {
        try groups[face]!.place(item, slot: slot, replacing: replacing)
    }
    public mutating func remove(from face: CubeFace, slot: Int) throws { try groups[face]!.remove(slot: slot) }
    /// Remove and insert a slot, shifting intervening slots and preserving empty positions.
    public mutating func move(in face: CubeFace, from source: Int, to destination: Int) throws {
        try groups[face]!.move(from: source, to: destination)
    }
    public mutating func renameItem(in face: CubeFace, slot: Int, to name: String) throws {
        try groups[face]!.renameItem(slot: slot, to: name)
    }
    /// Moves an item to another face (first empty slot, or swaps when targetSlot is occupied).
    public mutating func moveItem(from sourceFace: CubeFace, slot sourceSlot: Int, to targetFace: CubeFace, slot targetSlot: Int? = nil) throws {
        guard (0..<4).contains(sourceSlot) else { throw ConfigurationError.invalidSlot }
        if sourceFace == targetFace {
            guard let targetSlot else { return }
            try move(in: sourceFace, from: sourceSlot, to: targetSlot)
            return
        }
        var candidate = self
        guard let moving = candidate.groups[sourceFace]?.slots[sourceSlot] else {
            throw ConfigurationError.emptySlot
        }
        if let targetSlot {
            guard (0..<4).contains(targetSlot) else { throw ConfigurationError.invalidSlot }
            let displaced = candidate.groups[targetFace]?.slots[targetSlot]
            try candidate.groups[sourceFace]!.remove(slot: sourceSlot)
            try candidate.groups[targetFace]!.place(moving, slot: targetSlot, replacing: true)
            if let displaced {
                try candidate.groups[sourceFace]!.place(displaced, slot: sourceSlot, replacing: true)
            }
        } else {
            try candidate.groups[targetFace]!.add(moving)
            try candidate.groups[sourceFace]!.remove(slot: sourceSlot)
        }
        try candidate.validate()
        self = candidate
    }
    public mutating func rename(_ face: CubeFace, to name: String) throws { try groups[face]!.rename(to: name) }
    /// Atomically replaces a face's name and all four slots so presets never collide with existing slot positions.
    public mutating func replaceGroup(_ face: CubeFace, name: String, slots: [LauncherItem?]) throws {
        groups[face] = try FaceGroup(name: name, slots: slots)
    }

    public func validate() throws {
        guard version == Self.currentVersion else { throw ConfigurationError.unsupportedVersion(version) }
        guard Set(groups.keys) == Set(CubeFace.allCases) else { throw ConfigurationError.invalidGroups }
        for group in groups.values { try group.validate() }
        try appearance.validate()
        try themeCycle.validate()
        try hover.validate()
        guard scale.isFinite, Self.scaleRange.contains(scale) else { throw ConfigurationError.invalidScale }
        if let position = windowPosition, !position.x.isFinite || !position.y.isFinite {
            throw ConfigurationError.invalidPosition
        }
    }

    private enum CodingKeys: String, CodingKey { case version, groups, themeID, appearance, themeCycle, hover, expandsFacesOnClick, autoRotatesWhenIdle, scale, windowPosition }
    private struct DynamicCodingKey: CodingKey {
        var stringValue: String
        var intValue: Int? { nil }
        init?(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { nil }
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        version = try container.decode(Int.self, forKey: .version)
        guard version == Self.currentVersion else { throw ConfigurationError.unsupportedVersion(version) }
        groups = try container.decode([CubeFace: FaceGroup].self, forKey: .groups)
        themeID = try container.decode(String.self, forKey: .themeID)
        appearance = try container.decodeIfPresent(CubeAppearance.self, forKey: .appearance) ?? CubeAppearance()
        themeCycle = try container.decodeIfPresent(CubeThemeCycle.self, forKey: .themeCycle) ?? CubeThemeCycle()
        hover = try container.decodeIfPresent(CubeHoverSettings.self, forKey: .hover) ?? CubeHoverSettings()
        expandsFacesOnClick = try container.decodeIfPresent(Bool.self, forKey: .expandsFacesOnClick) ?? true
        autoRotatesWhenIdle = try container.decodeIfPresent(Bool.self, forKey: .autoRotatesWhenIdle) ?? true
        scale = try container.decode(Double.self, forKey: .scale)
        windowPosition = try container.decodeIfPresent(WindowPosition.self, forKey: .windowPosition)
        let dynamic = try decoder.container(keyedBy: DynamicCodingKey.self)
        var preserved: [String: Bool] = [:]
        for keyName in Self.whitelistedExtensionBooleanKeys {
            if let dynamicKey = DynamicCodingKey(stringValue: keyName),
               let value = try dynamic.decodeIfPresent(Bool.self, forKey: dynamicKey) {
                preserved[keyName] = value
            }
        }
        preservedExtensionBooleans = preserved
        try validate()
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(version, forKey: .version)
        try container.encode(groups, forKey: .groups)
        try container.encode(themeID, forKey: .themeID)
        try container.encode(appearance, forKey: .appearance)
        try container.encode(themeCycle, forKey: .themeCycle)
        try container.encode(hover, forKey: .hover)
        try container.encode(expandsFacesOnClick, forKey: .expandsFacesOnClick)
        try container.encode(autoRotatesWhenIdle, forKey: .autoRotatesWhenIdle)
        try container.encode(scale, forKey: .scale)
        try container.encodeIfPresent(windowPosition, forKey: .windowPosition)
        if !preservedExtensionBooleans.isEmpty {
            var dynamic = encoder.container(keyedBy: DynamicCodingKey.self)
            for keyName in Self.whitelistedExtensionBooleanKeys {
                if let value = preservedExtensionBooleans[keyName],
                   let dynamicKey = DynamicCodingKey(stringValue: keyName) {
                    try dynamic.encode(value, forKey: dynamicKey)
                }
            }
        }
    }
}

public struct ConfigurationStore: Sendable {
    public let url: URL
    public init(url: URL) { self.url = url }

    public static var defaultURL: URL {
        AppDistribution.current.dataFile("configuration.json")
    }

    public func load() throws -> CubeConfiguration {
        do { return try JSONDecoder().decode(CubeConfiguration.self, from: Data(contentsOf: url)) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile { return CubeConfiguration() }
    }

    /// Existing malformed/unsupported data blocks saving, even after an earlier failed load.
    /// The caller must explicitly move that file aside before starting a new configuration.
    public func save(_ configuration: CubeConfiguration) throws {
        try configuration.validate()
        _ = try load()
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(configuration)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }
}
