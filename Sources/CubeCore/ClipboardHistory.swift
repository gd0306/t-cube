import Foundation

public struct ClipboardHistoryEntry: Identifiable, Equatable, Sendable {
    public let id: UUID
    public let text: String
    public let capturedAt: Date
    public let isPinned: Bool
    public let category: String?
    public let categorySource: ClipboardCategorySource?
    public let sourceDeviceName: String?

    public init(id: UUID = UUID(), text: String, capturedAt: Date = Date(), isPinned: Bool = false,
                category: String? = nil, categorySource: ClipboardCategorySource? = nil,
                sourceDeviceName: String? = nil) {
        self.id = id
        self.text = text
        self.capturedAt = capturedAt
        self.isPinned = isPinned
        self.category = category
        self.categorySource = categorySource
        self.sourceDeviceName = sourceDeviceName
    }
}

public struct ClipboardHistoryImage: Identifiable, Equatable, Sendable {
    public let id: UUID
    public let pngData: Data
    public let thumbnailPNG: Data
    public let width: Int
    public let height: Int
    public let capturedAt: Date
    public let isPinned: Bool

    public init(id: UUID = UUID(), pngData: Data, thumbnailPNG: Data, width: Int, height: Int,
                capturedAt: Date = Date(), isPinned: Bool = false) {
        self.id = id
        self.pngData = pngData
        self.thumbnailPNG = thumbnailPNG
        self.width = width
        self.height = height
        self.capturedAt = capturedAt
        self.isPinned = isPinned
    }
}

/// Session-only text and image history. Intentionally has no persistence or archive conformance.
public struct ClipboardHistory: Equatable, Sendable {
    public static let maximumEntryCount = 100
    public static let maximumEntryUTF8Bytes = 64 * 1024
    public static let maximumTotalUTF8Bytes = 2 * 1024 * 1024
    public private(set) var entries: [ClipboardHistoryEntry] = []
    public private(set) var totalUTF8Bytes = 0
    public private(set) var recordingBlockedByPins = false

    public static let maximumImageCount = 10
    public static let maximumImageBytes = 8 * 1024 * 1024
    public static let maximumTotalImageBytes = 32 * 1024 * 1024
    public static let maximumImagePixels = 16_000_000
    public static let maximumThumbnailBytes = 256 * 1024
    public private(set) var images: [ClipboardHistoryImage] = []
    public private(set) var totalImageBytes = 0

    public init() {}

    /// Selection order is always the visible newest-first history order.
    /// Transforms affect the preview/output only, never the recorded entries.
    public func mergedText(selectedIDs: Set<UUID>, query: String, trimLines: Bool, collapseBlankLines: Bool) -> String? {
        let chosen = filtered(query: query).filter { selectedIDs.contains($0.id) }
        guard !chosen.isEmpty else { return nil }
        var output = chosen.map(\.text).joined(separator: "\n")
        if trimLines || collapseBlankLines {
            var lines = output.replacingOccurrences(of: "\r\n", with: "\n")
                .replacingOccurrences(of: "\r", with: "\n").components(separatedBy: .newlines)
            if trimLines { lines = lines.map { $0.trimmingCharacters(in: .whitespaces) } }
            if collapseBlankLines {
                var previousBlank = false
                lines = lines.filter { line in
                    let blank = line.trimmingCharacters(in: .whitespaces).isEmpty
                    defer { previousBlank = blank }
                    return !blank || !previousBlank
                }
            }
            output = lines.joined(separator: "\n")
        }
        return Self.accepts(output) ? output : nil
    }

    @discardableResult
    public mutating func recordImage(pngData: Data, thumbnailPNG: Data, width: Int, height: Int, at date: Date = Date()) -> Bool {
        recordingBlockedByPins = false
        guard !pngData.isEmpty, pngData.count <= Self.maximumImageBytes,
              !thumbnailPNG.isEmpty, thumbnailPNG.count <= Self.maximumThumbnailBytes,
              width > 0, height > 0, width <= Self.maximumImagePixels / height else { return false }
        let id: UUID
        let pinned: Bool
        if let duplicate = images.firstIndex(where: { $0.pngData == pngData }) {
            let previous = images.remove(at: duplicate)
            totalImageBytes -= previous.pngData.count
            id = previous.id
            pinned = previous.isPinned
        } else {
            if images.count >= Self.maximumImageCount || totalImageBytes + pngData.count > Self.maximumTotalImageBytes {
                let pinnedImages = images.filter(\.isPinned)
                if pinnedImages.count >= Self.maximumImageCount ||
                    pinnedImages.reduce(pngData.count, { $0 + $1.pngData.count }) > Self.maximumTotalImageBytes {
                    recordingBlockedByPins = true
                    return false
                }
            }
            id = UUID()
            pinned = false
        }
        let insertionIndex = pinned ? 0 : (images.firstIndex(where: { !$0.isPinned }) ?? images.count)
        images.insert(ClipboardHistoryImage(id: id, pngData: pngData, thumbnailPNG: thumbnailPNG,
            width: width, height: height, capturedAt: date, isPinned: pinned), at: insertionIndex)
        totalImageBytes += pngData.count
        while images.count > Self.maximumImageCount || totalImageBytes > Self.maximumTotalImageBytes {
            let victimIndex = images.lastIndex(where: { !$0.isPinned }) ?? (images.count - 1)
            totalImageBytes -= images.remove(at: victimIndex).pngData.count
        }
        return true
    }

    @discardableResult
    public mutating func toggleImagePin(_ id: UUID) -> Bool {
        guard let index = images.firstIndex(where: { $0.id == id }) else { return false }
        let old = images[index]
        images[index] = ClipboardHistoryImage(id: old.id, pngData: old.pngData, thumbnailPNG: old.thumbnailPNG,
            width: old.width, height: old.height, capturedAt: old.capturedAt, isPinned: !old.isPinned)
        images.sort { lhs, rhs in
            if lhs.isPinned != rhs.isPinned { return lhs.isPinned }
            return lhs.capturedAt > rhs.capturedAt
        }
        return true
    }

    @discardableResult
    public mutating func deleteImage(_ id: UUID) -> Bool {
        guard let index = images.firstIndex(where: { $0.id == id }) else { return false }
        totalImageBytes -= images.remove(at: index).pngData.count
        return true
    }

    public mutating func clearImages() {
        images.removeAll()
        totalImageBytes = 0
    }

    public mutating func clearText() {
        entries.removeAll()
        totalUTF8Bytes = 0
    }

    public static func accepts(_ text: String) -> Bool {
        text.utf8.count <= maximumEntryUTF8Bytes && !text.utf8.contains(0) &&
            !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    public static func normalizedSourceDeviceName(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    @discardableResult
    public mutating func record(_ text: String, at date: Date = Date(), sourceDeviceName: String? = nil) -> Bool {
        recordingBlockedByPins = false
        guard Self.accepts(text) else { return false }
        let resolvedSourceDeviceName = Self.normalizedSourceDeviceName(sourceDeviceName)
        // Swift String equality normalizes Unicode. History deduplicates exact bytes.
        let duplicate = entries.firstIndex { $0.text.utf8.elementsEqual(text.utf8) }
        let id: UUID
        let pinned: Bool
        let category: String?
        let categorySource: ClipboardCategorySource?
        if let duplicate {
            let previous = entries.remove(at: duplicate)
            totalUTF8Bytes -= previous.text.utf8.count
            id = previous.id
            pinned = previous.isPinned
            category = previous.category
            categorySource = previous.categorySource
        } else {
            if entries.count >= Self.maximumEntryCount || totalUTF8Bytes + text.utf8.count > Self.maximumTotalUTF8Bytes {
                let pinnedEntries = entries.filter(\.isPinned)
                if pinnedEntries.count >= Self.maximumEntryCount ||
                    pinnedEntries.reduce(text.utf8.count, { $0 + $1.text.utf8.count }) > Self.maximumTotalUTF8Bytes {
                    recordingBlockedByPins = true
                    return false
                }
            }
            id = UUID()
            pinned = false
            category = nil
            categorySource = nil
        }
        let insertionIndex = pinned ? 0 : (entries.firstIndex(where: { !$0.isPinned }) ?? entries.count)
        entries.insert(ClipboardHistoryEntry(id: id, text: text, capturedAt: date, isPinned: pinned,
                                             category: category, categorySource: categorySource,
                                             sourceDeviceName: resolvedSourceDeviceName), at: insertionIndex)
        totalUTF8Bytes += text.utf8.count
        while entries.count > Self.maximumEntryCount || totalUTF8Bytes > Self.maximumTotalUTF8Bytes {
            let victimIndex = entries.lastIndex(where: { !$0.isPinned }) ?? (entries.count - 1)
            totalUTF8Bytes -= entries.remove(at: victimIndex).text.utf8.count
        }
        return true
    }

    @discardableResult
    public mutating func togglePin(_ id: UUID) -> Bool {
        guard let index = entries.firstIndex(where: { $0.id == id }) else { return false }
        let old = entries[index]
        entries[index] = ClipboardHistoryEntry(id: old.id, text: old.text, capturedAt: old.capturedAt,
                                               isPinned: !old.isPinned, category: old.category,
                                               categorySource: old.categorySource,
                                               sourceDeviceName: old.sourceDeviceName)
        entries.sort { lhs, rhs in
            if lhs.isPinned != rhs.isPinned { return lhs.isPinned }
            return lhs.capturedAt > rhs.capturedAt
        }
        return true
    }

    @discardableResult
    public mutating func setCategory(_ category: String?, source: ClipboardCategorySource?, for id: UUID) -> Bool {
        guard let index = entries.firstIndex(where: { $0.id == id }) else { return false }
        let old = entries[index]
        let normalized = category.map(ClipboardCategory.normalized)
        entries[index] = ClipboardHistoryEntry(
            id: old.id,
            text: old.text,
            capturedAt: old.capturedAt,
            isPinned: old.isPinned,
            category: normalized,
            categorySource: normalized == nil ? nil : (source ?? .manual),
            sourceDeviceName: old.sourceDeviceName
        )
        return true
    }

    public mutating func restoreArchived(_ archived: [ArchivedClipboardEntry]) {
        clearText()
        let ordered = archived
            .filter { Self.accepts($0.text) }
            .sorted { lhs, rhs in
                if lhs.isPinned != rhs.isPinned { return lhs.isPinned }
                return lhs.capturedAt > rhs.capturedAt
            }
        var seenIDs = Set<UUID>()
        for item in ordered {
            guard entries.count < Self.maximumEntryCount else { break }
            let byteCount = item.text.utf8.count
            guard totalUTF8Bytes + byteCount <= Self.maximumTotalUTF8Bytes else { continue }
            guard seenIDs.insert(item.id).inserted else { continue }
            entries.append(ClipboardHistoryEntry(
                id: item.id,
                text: item.text,
                capturedAt: item.capturedAt,
                isPinned: item.isPinned,
                category: item.category,
                categorySource: item.categorySource,
                sourceDeviceName: Self.normalizedSourceDeviceName(item.sourceDeviceName)
            ))
            totalUTF8Bytes += byteCount
        }
    }

    public func filtered(query: String, category: String? = nil) -> [ClipboardHistoryEntry] {
        let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return entries.filter { entry in
            if let category {
                if category.isEmpty {
                    guard entry.category == nil else { return false }
                } else {
                    guard entry.category == category else { return false }
                }
            }
            guard !query.isEmpty else { return true }
            if entry.text.range(of: query, options: [.caseInsensitive, .diacriticInsensitive]) != nil {
                return true
            }
            if let sourceDeviceName = entry.sourceDeviceName,
               sourceDeviceName.range(of: query, options: [.caseInsensitive, .diacriticInsensitive]) != nil {
                return true
            }
            return false
        }
    }

    /// Editing is session-only and never evicts an unrelated record to make room.
    @discardableResult
    public mutating func updateText(id: UUID, text: String) -> Bool {
        guard Self.accepts(text), let index = entries.firstIndex(where: { $0.id == id }) else { return false }
        let previous = entries[index]
        let bytes = totalUTF8Bytes - previous.text.utf8.count + text.utf8.count
        guard bytes <= Self.maximumTotalUTF8Bytes else { return false }
        entries[index] = ClipboardHistoryEntry(id: id, text: text, capturedAt: previous.capturedAt,
                                               isPinned: previous.isPinned, category: nil, categorySource: nil,
                                               sourceDeviceName: previous.sourceDeviceName)
        totalUTF8Bytes = bytes
        return true
    }

    @discardableResult
    public mutating func delete(_ id: UUID) -> Bool {
        guard let index = entries.firstIndex(where: { $0.id == id }) else { return false }
        totalUTF8Bytes -= entries.remove(at: index).text.utf8.count
        return true
    }

    public mutating func clear() {
        clearText()
        clearImages()
    }
}
