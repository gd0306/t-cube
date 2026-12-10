import Foundation

public enum ClipboardCategorySource: String, Codable, Equatable, Sendable {
    case ai
    case manual
}

public struct ArchivedClipboardEntry: Identifiable, Codable, Equatable, Sendable {
    public var id: UUID
    public var text: String
    public var capturedAt: Date
    public var isPinned: Bool
    public var category: String?
    public var categorySource: ClipboardCategorySource?
    public var categorizedAt: Date?
    public var sourceDeviceName: String?

    public init(
        id: UUID = UUID(),
        text: String,
        capturedAt: Date = Date(),
        isPinned: Bool = false,
        category: String? = nil,
        categorySource: ClipboardCategorySource? = nil,
        categorizedAt: Date? = nil,
        sourceDeviceName: String? = nil
    ) {
        self.id = id
        self.text = text
        self.capturedAt = capturedAt
        self.isPinned = isPinned
        self.category = category
        self.categorySource = categorySource
        self.categorizedAt = categorizedAt
        self.sourceDeviceName = sourceDeviceName
    }
}

public enum ClipboardArchiveError: Error, Equatable, LocalizedError, Sendable {
    case unsupportedVersion(Int)

    public var errorDescription: String? {
        switch self {
        case .unsupportedVersion(let version):
            "剪贴板归档版本 \(version) 暂不受支持，请更新 T-Cube。"
        }
    }
}

/// Optional opt-in 7-day local text archive (never includes images or sensitive credentials).
public struct ClipboardArchive: Codable, Equatable, Sendable {
    public static let currentVersion = 1
    public static let retentionDays = 7
    public static let maximumEntryCount = 500
    public static let maximumTotalUTF8Bytes = 4 * 1024 * 1024

    public var version: Int
    public private(set) var entries: [ArchivedClipboardEntry]

    public init(version: Int = ClipboardArchive.currentVersion, entries: [ArchivedClipboardEntry] = []) {
        self.version = version
        self.entries = entries
    }

    public var totalUTF8Bytes: Int {
        entries.reduce(0) { $0 + $1.text.utf8.count }
    }

    public mutating func pruneExpired(now: Date = Date()) {
        let cutoff = now.addingTimeInterval(-Double(Self.retentionDays) * 86_400)
        entries.removeAll { $0.capturedAt < cutoff }
        enforceCapacity()
    }

    @discardableResult
    public mutating func record(
        id: UUID? = nil,
        text: String,
        at date: Date = Date(),
        isPinned: Bool = false,
        category: String? = nil,
        categorySource: ClipboardCategorySource? = nil,
        categorizedAt: Date? = nil,
        sourceDeviceName: String? = nil
    ) -> Bool {
        guard ClipboardHistory.accepts(text), !SensitiveTextFilter.isSensitive(text) else { return false }
        let resolvedSourceDeviceName = ClipboardHistory.normalizedSourceDeviceName(sourceDeviceName)
        let existingIndex = entries.firstIndex { $0.text.utf8.elementsEqual(text.utf8) }
        let resolvedID: UUID
        let resolvedPin: Bool
        let resolvedCategory: String?
        let resolvedSource: ClipboardCategorySource?
        let resolvedCategorizedAt: Date?

        if let existingIndex {
            let old = entries.remove(at: existingIndex)
            resolvedID = id ?? old.id
            resolvedPin = isPinned || old.isPinned
            resolvedCategory = category ?? old.category
            resolvedSource = categorySource ?? old.categorySource
            resolvedCategorizedAt = categorizedAt ?? old.categorizedAt
        } else {
            resolvedID = id ?? UUID()
            resolvedPin = isPinned
            resolvedCategory = category
            resolvedSource = categorySource
            resolvedCategorizedAt = categorizedAt
        }

        let entry = ArchivedClipboardEntry(
            id: resolvedID,
            text: text,
            capturedAt: date,
            isPinned: resolvedPin,
            category: resolvedCategory,
            categorySource: resolvedSource,
            categorizedAt: resolvedCategorizedAt,
            sourceDeviceName: resolvedSourceDeviceName
        )
        entries.append(entry)
        sortEntries()
        enforceCapacity()
        return true
    }

    @discardableResult
    public mutating func updateText(id: UUID, text: String) -> Bool {
        guard let index = entries.firstIndex(where: { $0.id == id }) else { return false }
        if !ClipboardHistory.accepts(text) || SensitiveTextFilter.isSensitive(text) {
            entries.remove(at: index)
            return false
        }
        entries[index].text = text
        entries[index].category = nil
        entries[index].categorySource = nil
        entries[index].categorizedAt = nil
        enforceCapacity()
        return entries.contains(where: { $0.id == id })
    }

    @discardableResult
    public mutating func togglePin(_ id: UUID) -> Bool {
        guard let index = entries.firstIndex(where: { $0.id == id }) else { return false }
        entries[index].isPinned.toggle()
        sortEntries()
        return true
    }

    @discardableResult
    public mutating func setPinned(_ pinned: Bool, for id: UUID) -> Bool {
        guard let index = entries.firstIndex(where: { $0.id == id }) else { return false }
        entries[index].isPinned = pinned
        sortEntries()
        return true
    }

    @discardableResult
    public mutating func setCategory(_ category: String?, source: ClipboardCategorySource?, for id: UUID, at date: Date = Date()) -> Bool {
        guard let index = entries.firstIndex(where: { $0.id == id }) else { return false }
        if let category {
            let normalized = ClipboardCategory.normalized(category)
            entries[index].category = normalized
            entries[index].categorySource = source ?? .manual
            entries[index].categorizedAt = date
        } else {
            entries[index].category = nil
            entries[index].categorySource = nil
            entries[index].categorizedAt = nil
        }
        return true
    }

    @discardableResult
    public mutating func delete(_ id: UUID) -> Bool {
        guard let index = entries.firstIndex(where: { $0.id == id }) else { return false }
        entries.remove(at: index)
        return true
    }

    public mutating func clear() {
        entries.removeAll()
    }

    public func validate() throws {
        guard version == Self.currentVersion else {
            throw ClipboardArchiveError.unsupportedVersion(version)
        }
    }

    private mutating func sortEntries() {
        entries.sort { lhs, rhs in
            if lhs.isPinned != rhs.isPinned { return lhs.isPinned }
            return lhs.capturedAt > rhs.capturedAt
        }
    }

    private mutating func enforceCapacity() {
        var bytes = totalUTF8Bytes
        while entries.count > Self.maximumEntryCount || bytes > Self.maximumTotalUTF8Bytes {
            let victimIndex = entries.lastIndex(where: { !$0.isPinned }) ?? (entries.count - 1)
            bytes -= entries.remove(at: victimIndex).text.utf8.count
        }
    }
}

public struct ClipboardArchiveStore: Sendable {
    public let url: URL

    public init(url: URL = ClipboardArchiveStore.defaultURL) {
        self.url = url
    }

    public static var defaultURL: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("T-Cube", isDirectory: true)
            .appendingPathComponent("clipboard-archive.json")
    }

    public func load(pruningAt now: Date? = Date()) throws -> ClipboardArchive {
        let data: Data
        do {
            data = try Data(contentsOf: url)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return ClipboardArchive()
        }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        var archive = try decoder.decode(ClipboardArchive.self, from: data)
        try archive.validate()
        if let now {
            archive.pruneExpired(now: now)
        }
        return archive
    }

    public func save(_ archive: ClipboardArchive) throws {
        try archive.validate()
        // Refuse to overwrite damaged or unsupported archive silently.
        _ = try load(pruningAt: nil)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        encoder.dateEncodingStrategy = .iso8601
        let data = try encoder.encode(archive)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }

    public func removeFile() throws {
        do {
            try FileManager.default.removeItem(at: url)
        } catch let error as CocoaError where error.code == .fileNoSuchFile {
            return
        }
    }
}
