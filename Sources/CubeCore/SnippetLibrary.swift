import Foundation

public struct SnippetField: Identifiable, Codable, Equatable, Sendable {
    public var id: UUID
    public var label: String
    public var value: String

    public init(id: UUID = UUID(), label: String = "", value: String = "") {
        self.id = id
        self.label = label
        self.value = value
    }
}

public struct TextSnippet: Identifiable, Codable, Equatable, Sendable {
    public var id: UUID
    public var title: String
    public var group: String
    public var body: String
    public var fields: [SnippetField]
    public var isFavorite: Bool
    public var isTemplate: Bool
    public var updatedAt: Date?

    public init(id: UUID = UUID(), title: String = "", group: String = "", body: String = "",
                fields: [SnippetField] = [], isFavorite: Bool = false, isTemplate: Bool = false,
                updatedAt: Date? = nil) {
        self.id = id
        self.title = title
        self.group = group
        self.body = body
        self.fields = fields
        self.isFavorite = isFavorite
        self.isTemplate = isTemplate
        self.updatedAt = updatedAt
    }

    private enum CodingKeys: String, CodingKey { case id, title, group, body, fields, isFavorite, isTemplate, updatedAt }

    private static func parseUpdatedAtString(_ raw: String) -> Date? {
        let withFrac = ISO8601DateFormatter()
        withFrac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = withFrac.date(from: raw) { return date }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: raw)
    }

    private static func formatUpdatedAtString(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(UUID.self, forKey: .id)
        title = try values.decode(String.self, forKey: .title)
        group = try values.decode(String.self, forKey: .group)
        body = try values.decode(String.self, forKey: .body)
        fields = try values.decode([SnippetField].self, forKey: .fields)
        isFavorite = try values.decode(Bool.self, forKey: .isFavorite)
        isTemplate = try values.decodeIfPresent(Bool.self, forKey: .isTemplate) ?? false
        if let iso = try? values.decodeIfPresent(String.self, forKey: .updatedAt) {
            updatedAt = Self.parseUpdatedAtString(iso)
        } else {
            updatedAt = try values.decodeIfPresent(Date.self, forKey: .updatedAt)
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(id, forKey: .id)
        try container.encode(title, forKey: .title)
        try container.encode(group, forKey: .group)
        try container.encode(body, forKey: .body)
        try container.encode(fields, forKey: .fields)
        try container.encode(isFavorite, forKey: .isFavorite)
        try container.encode(isTemplate, forKey: .isTemplate)
        if let updatedAt {
            try container.encode(Self.formatUpdatedAtString(updatedAt), forKey: .updatedAt)
        }
    }

    public var fullText: String {
        var parts = body.snippetIsBlank ? [] : [body]
        parts.append(contentsOf: fields.filter { !$0.value.snippetIsBlank }.map { "\($0.label)：\($0.value)" })
        return parts.joined(separator: "\n")
    }
}

public enum SnippetLibraryError: Error, Equatable, Sendable, LocalizedError {
    case unsupportedVersion(Int)
    case duplicateSnippetID(UUID)
    case duplicateFieldID(UUID)
    case emptyTitle
    case emptyContent
    case emptyFieldLabel
    case portableFileTooLarge
    case portableTooManyItems
    case portableIncompatibleItem(String)

    public var errorDescription: String? {
        switch self {
        case .unsupportedVersion(let version): "资料库版本 \(version) 暂不受支持，请使用更新版本的 T-Cube。"
        case .duplicateSnippetID: "资料库中存在重复的内容标识。"
        case .duplicateFieldID: "资料库中存在重复的字段标识。"
        case .emptyTitle: "请填写内容标题。"
        case .emptyContent: "请填写正文或至少一个字段的值。"
        case .emptyFieldLabel: "有值的字段需要填写名称。"
        case .portableFileTooLarge: "跨平台内容库文件不能超过 8 MiB。现有内容仍可使用，也可通过配置备份完整保存。"
        case .portableTooManyItems: "跨平台内容库最多包含 2000 条。现有内容仍可使用，也可通过配置备份完整保存。"
        case .portableIncompatibleItem(let title):
            "「\(title)」超出跨平台格式限制：最多 64 个字段，标题、分组与字段名最多 256 个 UTF-16 码元，单条文字最多 262144 个 UTF-16 码元，且不能含空字符。可拆分或通过配置备份完整保存。"
        }
    }
}

public struct SnippetLibrary: Codable, Equatable, Sendable {
    public static let portableFileLimit = 8 * 1024 * 1024
    public var version: Int = 1
    public var items: [TextSnippet]

    public init(items: [TextSnippet] = []) {
        self.items = items
    }

    public func filtered(query: String, group: String? = nil, favoritesOnly: Bool = false) -> [TextSnippet] {
        let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let matches = items.filter { snippet in
            guard group == nil || snippet.group == group else { return false }
            guard !favoritesOnly || snippet.isFavorite else { return false }
            guard !query.isEmpty else { return true }
            let searchable = [snippet.title, snippet.body, snippet.group] + snippet.fields.flatMap { [$0.label, $0.value] }
            return searchable.contains { $0.range(of: query, options: [.caseInsensitive, .diacriticInsensitive]) != nil }
        }
        return matches.filter(\.isFavorite) + matches.filter { !$0.isFavorite }
    }

    public func merging(_ incoming: SnippetLibrary) throws -> (library: SnippetLibrary, added: Int, skipped: Int) {
        try validate()
        try incoming.validate()
        var merged = items
        var existingIDs = Set(merged.map(\.id))
        var existingFieldIDs = Set(merged.flatMap { $0.fields.map(\.id) })
        var added = 0
        var skipped = 0
        for var snippet in incoming.items {
            if !existingIDs.insert(snippet.id).inserted {
                skipped += 1
                continue
            }
            snippet.fields = snippet.fields.map { field in
                var copy = field
                if !existingFieldIDs.insert(copy.id).inserted {
                    copy.id = UUID()
                    existingFieldIDs.insert(copy.id)
                }
                return copy
            }
            merged.append(snippet)
            added += 1
        }
        let result = SnippetLibrary(items: merged)
        try result.validate()
        return (result, added, skipped)
    }

    public func validate() throws {
        guard version == 1 else { throw SnippetLibraryError.unsupportedVersion(version) }
        var snippetIDs = Set<UUID>()
        var fieldIDs = Set<UUID>()
        for snippet in items {
            guard snippetIDs.insert(snippet.id).inserted else { throw SnippetLibraryError.duplicateSnippetID(snippet.id) }
            guard !snippet.title.snippetIsBlank else { throw SnippetLibraryError.emptyTitle }
            guard !snippet.body.snippetIsBlank || snippet.fields.contains(where: { !$0.value.snippetIsBlank }) else {
                throw SnippetLibraryError.emptyContent
            }
            for field in snippet.fields {
                guard fieldIDs.insert(field.id).inserted else { throw SnippetLibraryError.duplicateFieldID(field.id) }
                guard field.value.snippetIsBlank || !field.label.snippetIsBlank else { throw SnippetLibraryError.emptyFieldLabel }
            }
        }
    }

    public func portableData() throws -> Data {
        try validatePortableItems()
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let data = try encoder.encode(self)
        guard data.count <= Self.portableFileLimit else { throw SnippetLibraryError.portableFileTooLarge }
        return data
    }

    public static func decodePortable(_ data: Data) throws -> Self {
        guard data.count <= portableFileLimit else { throw SnippetLibraryError.portableFileTooLarge }
        let library = try JSONDecoder().decode(Self.self, from: data)
        try library.validatePortableItems()
        return library
    }

    private func validatePortableItems() throws {
        // Keep these transfer limits aligned with windows/src/core/snippet-library.ts.
        // The local Swift store still accepts existing libraries outside these limits.
        try validate()
        guard items.count <= 2000 else { throw SnippetLibraryError.portableTooManyItems }
        func fits(_ text: String, within max: Int) -> Bool {
            text.utf16.count <= max && !text.utf8.contains(0)
        }
        for item in items {
            guard item.fields.count <= 64, fits(item.title, within: 256), fits(item.group, within: 256),
                  fits(item.body, within: 262144), fits(item.fullText, within: 262144),
                  item.fields.allSatisfy({ fits($0.label, within: 256) && fits($0.value, within: 262144) }) else {
                throw SnippetLibraryError.portableIncompatibleItem(String(item.title.prefix(60)))
            }
        }
    }
}

public struct SnippetStore: Sendable {
    public let url: URL

    public init(url: URL) {
        self.url = url
    }

    public static var defaultURL: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("T-Cube", isDirectory: true)
            .appendingPathComponent("content-library.json")
    }

    public func load() throws -> SnippetLibrary {
        let data: Data
        do {
            data = try Data(contentsOf: url)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return SnippetLibrary()
        }
        let library = try JSONDecoder().decode(SnippetLibrary.self, from: data)
        try library.validate()
        return library
    }

    public func save(_ library: SnippetLibrary) throws {
        try library.validate()
        // Refuse to replace damaged data or a format this app cannot understand.
        _ = try load()
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(library)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }
}

private extension String {
    var snippetIsBlank: Bool { trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
}
