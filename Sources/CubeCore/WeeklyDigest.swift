import Foundation

public struct CalendarWeekRange: Equatable, Sendable {
    public let weekKey: String
    public let start: Date
    public let end: Date

    public init(weekKey: String, start: Date, end: Date) {
        self.weekKey = weekKey
        self.start = start
        self.end = end
    }

    public var displayLabel: String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.dateFormat = "yyyy-MM-dd"
        return "\(formatter.string(from: start)) ~ \(formatter.string(from: end))"
    }

    public var shortLabel: String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.dateFormat = "MM/dd"
        return "\(formatter.string(from: start)) ~ \(formatter.string(from: end))"
    }

    public func contains(_ date: Date) -> Bool {
        date >= start && date <= end
    }

    public func isArchiveExpired(relativeTo now: Date = Date()) -> Bool {
        now.timeIntervalSince(end) > Double(ClipboardArchive.retentionDays) * 86_400
    }

    public static func isoMondayCalendar(basedOn calendar: Calendar = .current) -> Calendar {
        var copy = Calendar(identifier: .iso8601)
        copy.timeZone = calendar.timeZone
        copy.firstWeekday = 2
        copy.minimumDaysInFirstWeek = 4
        return copy
    }

    public static func current(for date: Date = Date(), calendar: Calendar = .current) -> CalendarWeekRange {
        let cal = isoMondayCalendar(basedOn: calendar)
        let components = cal.dateComponents([.yearForWeekOfYear, .weekOfYear], from: date)
        let startOfWeek = cal.date(from: DateComponents(
            weekday: 2,
            weekOfYear: components.weekOfYear,
            yearForWeekOfYear: components.yearForWeekOfYear
        )) ?? cal.startOfDay(for: date)
        let nextWeekStart = cal.date(byAdding: .day, value: 7, to: startOfWeek) ?? startOfWeek.addingTimeInterval(7 * 86_400)
        let endOfWeek = nextWeekStart.addingTimeInterval(-1)
        let year = components.yearForWeekOfYear ?? cal.component(.year, from: startOfWeek)
        let weekNum = components.weekOfYear ?? 1
        let key = String(format: "%04d-W%02d", year, weekNum)
        return CalendarWeekRange(weekKey: key, start: startOfWeek, end: endOfWeek)
    }

    public static func previous(for date: Date = Date(), calendar: Calendar = .current) -> CalendarWeekRange {
        let cal = isoMondayCalendar(basedOn: calendar)
        let currentWeek = current(for: date, calendar: cal)
        let prevAnchor = cal.date(byAdding: .day, value: -3, to: currentWeek.start) ?? currentWeek.start.addingTimeInterval(-3 * 86_400)
        return current(for: prevAnchor, calendar: cal)
    }
}

public struct WeeklyDigestSourceBundle: Equatable, Sendable {
    public let week: CalendarWeekRange
    public let clipboardContext: String
    public let snippetContext: String
    public let clipboardItemCount: Int
    public let snippetItemCount: Int
    public let skippedSensitiveCount: Int
    public let truncatedClipboardCount: Int

    public var isEmpty: Bool {
        clipboardItemCount == 0 && snippetItemCount == 0
    }
}

public struct WeeklyDigestRecord: Identifiable, Codable, Equatable, Sendable {
    public var id: UUID
    public var weekKey: String
    public var weekStart: Date
    public var weekEnd: Date
    public var generatedAt: Date
    public var profileName: String
    public var model: String
    public var clipboardItemCount: Int
    public var snippetItemCount: Int
    public var skippedSensitiveCount: Int
    public var summaryMarkdown: String

    public init(
        id: UUID = UUID(),
        weekKey: String,
        weekStart: Date,
        weekEnd: Date,
        generatedAt: Date = Date(),
        profileName: String,
        model: String,
        clipboardItemCount: Int,
        snippetItemCount: Int,
        skippedSensitiveCount: Int,
        summaryMarkdown: String
    ) {
        self.id = id
        self.weekKey = weekKey
        self.weekStart = weekStart
        self.weekEnd = weekEnd
        self.generatedAt = generatedAt
        self.profileName = profileName
        self.model = model
        self.clipboardItemCount = clipboardItemCount
        self.snippetItemCount = snippetItemCount
        self.skippedSensitiveCount = skippedSensitiveCount
        self.summaryMarkdown = summaryMarkdown
    }

    public var weekRange: CalendarWeekRange {
        CalendarWeekRange(weekKey: weekKey, start: weekStart, end: weekEnd)
    }
}

public enum WeeklyDigestError: Error, Equatable, LocalizedError, Sendable {
    case unsupportedVersion(Int)

    public var errorDescription: String? {
        switch self {
        case .unsupportedVersion(let version):
            "周报存档版本 \(version) 暂不受支持，请更新 T-Cube。"
        }
    }
}

public struct WeeklyDigestStore: Sendable {
    public static let currentVersion = 1
    public static let maximumRecordCount = 52

    private struct Document: Codable, Equatable {
        var version: Int = WeeklyDigestStore.currentVersion
        var records: [WeeklyDigestRecord] = []
    }

    public let url: URL

    public init(url: URL = WeeklyDigestStore.defaultURL) {
        self.url = url
    }

    public static var defaultURL: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("T-Cube", isDirectory: true)
            .appendingPathComponent("weekly-digests.json")
    }

    public func load() throws -> [WeeklyDigestRecord] {
        try loadDocument().records
    }

    public func save(_ records: [WeeklyDigestRecord]) throws {
        _ = try loadDocument()
        var sorted = records.sorted { lhs, rhs in
            if lhs.weekStart != rhs.weekStart { return lhs.weekStart > rhs.weekStart }
            return lhs.generatedAt > rhs.generatedAt
        }
        if sorted.count > Self.maximumRecordCount {
            sorted = Array(sorted.prefix(Self.maximumRecordCount))
        }
        let doc = Document(version: Self.currentVersion, records: sorted)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        encoder.dateEncodingStrategy = .iso8601
        let data = try encoder.encode(doc)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }

    public func upsert(_ record: WeeklyDigestRecord) throws {
        var existing = try load()
        existing.removeAll { $0.weekKey == record.weekKey || $0.id == record.id }
        existing.append(record)
        try save(existing)
    }

    public func delete(id: UUID) throws {
        var existing = try load()
        existing.removeAll { $0.id == id }
        try save(existing)
    }

    private func loadDocument() throws -> Document {
        let data: Data
        do {
            data = try Data(contentsOf: url)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return Document()
        }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        let doc = try decoder.decode(Document.self, from: data)
        guard doc.version == Self.currentVersion else {
            throw WeeklyDigestError.unsupportedVersion(doc.version)
        }
        return doc
    }
}

public enum WeeklyDigestPlanner {
    public static let maximumItemChars = 500
    public static let maximumTotalContextChars = 16_000
    public static let maximumSnippetContextChars = 3_500

    public static func buildSourceBundle(
        week: CalendarWeekRange,
        sessionEntries: [ClipboardHistoryEntry],
        archivedEntries: [ArchivedClipboardEntry],
        snippets: [TextSnippet],
        includeSnippetOverviewIfEmpty: Bool = false
    ) -> WeeklyDigestSourceBundle {
        var skippedSensitive = 0

        struct Candidate {
            let text: String
            let capturedAt: Date
            let category: String?
            let hasURL: Bool
        }

        // Merge session + archived entries inside target week, deduplicating by exact UTF-8 text.
        var mergedByText: [String: Candidate] = [:]
        var countedSensitiveTexts = Set<String>()

        func ingest(text: String, capturedAt: Date, category: String?) {
            guard week.contains(capturedAt) else { return }
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return }
            if SensitiveTextFilter.isSensitive(trimmed) {
                if countedSensitiveTexts.insert(trimmed).inserted {
                    skippedSensitive += 1
                }
                return
            }
            let hasURL = trimmed.contains("http://") || trimmed.contains("https://")
            if let existing = mergedByText[trimmed] {
                let newerDate = max(existing.capturedAt, capturedAt)
                let chosenCategory = existing.category ?? category
                mergedByText[trimmed] = Candidate(text: trimmed, capturedAt: newerDate, category: chosenCategory, hasURL: hasURL)
            } else {
                mergedByText[trimmed] = Candidate(text: trimmed, capturedAt: capturedAt, category: category, hasURL: hasURL)
            }
        }

        for entry in sessionEntries {
            ingest(text: entry.text, capturedAt: entry.capturedAt, category: entry.category)
        }
        for entry in archivedEntries {
            ingest(text: entry.text, capturedAt: entry.capturedAt, category: entry.category)
        }

        // Process snippets updated in target week.
        var snippetLines: [String] = []
        var snippetBudget = 0
        var snippetCount = 0

        let weekSnippets = snippets.filter { snippet in
            guard let updatedAt = snippet.updatedAt else { return false }
            return week.contains(updatedAt)
        }

        for snippet in weekSnippets {
            if SensitiveTextFilter.isSensitive(snippet) {
                skippedSensitive += 1
                continue
            }
            let groupLabel = snippet.group.isEmpty ? "未分组" : snippet.group
            let preview = truncate(snippet.fullText, maxChars: maximumItemChars)
            let line = "- [\(groupLabel)] \(snippet.title)：\(preview)"
            if snippetBudget + line.count <= maximumSnippetContextChars {
                snippetLines.append(line)
                snippetBudget += line.count + 1
                snippetCount += 1
            }
        }

        if snippetCount == 0, includeSnippetOverviewIfEmpty {
            for snippet in snippets {
                if SensitiveTextFilter.isSensitive(snippet) {
                    continue
                }
                let groupLabel = snippet.group.isEmpty ? "未分组" : snippet.group
                let line = "- [\(groupLabel)] \(snippet.title)"
                if snippetBudget + line.count <= 1500 {
                    snippetLines.append(line)
                    snippetBudget += line.count + 1
                    snippetCount += 1
                }
            }
        }

        let snippetContext = snippetLines.joined(separator: "\n")
        let clipboardBudget = max(4_000, maximumTotalContextChars - snippetContext.count)

        // Prioritize categorized entries, URL entries, and newer entries when fitting into budget.
        let prioritized = mergedByText.values.sorted { lhs, rhs in
            let lhsScore = (lhs.category != nil ? 2 : 0) + (lhs.hasURL ? 1 : 0)
            let rhsScore = (rhs.category != nil ? 2 : 0) + (rhs.hasURL ? 1 : 0)
            if lhsScore != rhsScore { return lhsScore > rhsScore }
            return lhs.capturedAt > rhs.capturedAt
        }

        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.dateFormat = "MM-dd HH:mm"

        var clipboardLines: [String] = []
        var usedChars = 0
        var includedClipboard = 0

        for candidate in prioritized {
            let tag = candidate.category ?? "未分类"
            let timeLabel = formatter.string(from: candidate.capturedAt)
            let body = truncate(candidate.text, maxChars: maximumItemChars)
            let line = "- [\(tag) | \(timeLabel)] \(body)"
            if usedChars + line.count + 1 > clipboardBudget {
                continue
            }
            clipboardLines.append(line)
            usedChars += line.count + 1
            includedClipboard += 1
        }

        let truncatedCount = max(0, prioritized.count - includedClipboard)
        return WeeklyDigestSourceBundle(
            week: week,
            clipboardContext: clipboardLines.joined(separator: "\n"),
            snippetContext: snippetContext,
            clipboardItemCount: includedClipboard,
            snippetItemCount: snippetCount,
            skippedSensitiveCount: skippedSensitive,
            truncatedClipboardCount: truncatedCount
        )
    }

    public static func scheduledTargetWeek(
        schedule: WeeklyDigestSchedule,
        existingWeekKeys: Set<String>,
        hasContentForWeek: (CalendarWeekRange) -> Bool,
        now: Date = Date(),
        calendar: Calendar = .current
    ) -> CalendarWeekRange? {
        guard schedule.mode != .manual else { return nil }
        let cal = CalendarWeekRange.isoMondayCalendar(basedOn: calendar)
        let currentWeek = CalendarWeekRange.current(for: now, calendar: cal)
        let previousWeek = CalendarWeekRange.previous(for: now, calendar: cal)

        func isEligible(_ week: CalendarWeekRange) -> Bool {
            guard !existingWeekKeys.contains(week.weekKey) else { return false }
            guard schedule.lastTriggeredWeekKey != week.weekKey else { return false }
            return hasContentForWeek(week)
        }

        let isWeekendSchedule = schedule.weekday == 6 || schedule.weekday == 7 || schedule.weekday == 1
        let triggerDateThisWeek = scheduledDateInWeek(currentWeek, weekday: schedule.weekday, hour: schedule.hour, calendar: cal)

        if isWeekendSchedule {
            if now >= triggerDateThisWeek {
                return isEligible(currentWeek) ? currentWeek : nil
            }
            // Catch up on previous week if user missed weekend trigger and opened Mon-Wed.
            let currentWeekday = cal.component(.weekday, from: now)
            if currentWeekday == 2 || currentWeekday == 3 || currentWeekday == 4 {
                return isEligible(previousWeek) ? previousWeek : nil
            }
            return nil
        } else {
            // Monday-Thursday schedule targets the just-finished previous week.
            if now >= triggerDateThisWeek {
                return isEligible(previousWeek) ? previousWeek : nil
            }
            return nil
        }
    }

    private static func scheduledDateInWeek(_ week: CalendarWeekRange, weekday: Int, hour: Int, calendar: Calendar) -> Date {
        // Offset from Monday (weekday 2): Mon=0, Tue=1, Wed=2, Thu=3, Fri=4, Sat=5, Sun=6
        let offsetDays = (weekday + 5) % 7
        let dayStart = calendar.date(byAdding: .day, value: offsetDays, to: week.start) ?? week.start
        return calendar.date(byAdding: .hour, value: hour, to: dayStart) ?? dayStart
    }

    private static func truncate(_ text: String, maxChars: Int) -> String {
        let singleLine = text.replacingOccurrences(of: "\r\n", with: "\n")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard singleLine.count > maxChars else { return singleLine }
        return String(singleLine.prefix(maxChars)) + "…"
    }
}
