import CubeCore
import Foundation
import Testing

struct ClipboardArchiveTests {
    private func makeTempDirectory() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("TCubeClipboardArchiveTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    @Test func archivePrunesEntriesOlderThan7DaysAndRespectsCapWithPins() throws {
        let baseDate = Date(timeIntervalSince1970: 1_800_000_000)
        var archive = ClipboardArchive()
        let oldDate = baseDate.addingTimeInterval(-8 * 86_400)
        let recentDate = baseDate.addingTimeInterval(-2 * 86_400)

        let oldID = UUID()
        let recentID = UUID()
        let recordedOld = archive.record(id: oldID, text: "八天前的记录", at: oldDate)
        let recordedRecent = archive.record(id: recentID, text: "两天前的记录", at: recentDate)
        #expect(recordedOld)
        #expect(recordedRecent)
        archive.pruneExpired(now: baseDate)

        #expect(archive.entries.map(\.id) == [recentID])

        // Test 500-entry cap keeps pinned entries
        let pinnedID = UUID()
        let recordedPinned = archive.record(id: pinnedID, text: "重要置顶项", at: baseDate.addingTimeInterval(-1000))
        let toggledPin = archive.togglePin(pinnedID)
        #expect(recordedPinned)
        #expect(toggledPin)
        for i in 0..<510 {
            let added = archive.record(text: "条目 \(i)", at: baseDate.addingTimeInterval(Double(i)))
            #expect(added)
        }
        #expect(archive.entries.count == ClipboardArchive.maximumEntryCount)
        #expect(archive.entries.contains(where: { $0.id == pinnedID && $0.isPinned }))
    }

    @Test func archiveRejectsSensitiveTextAndRemovesWhenEditedToSensitive() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        var archive = ClipboardArchive()
        let rejected = archive.record(text: "sk-proj-1234567890abcdef1234567890", at: now)
        #expect(!rejected)
        #expect(archive.entries.isEmpty)

        let id = UUID()
        let added = archive.record(id: id, text: "普通会议记录", at: now)
        let categorized = archive.setCategory("沟通与文档", source: .ai, for: id, at: now)
        #expect(added)
        #expect(categorized)
        #expect(archive.entries.first?.category == "沟通与文档")

        // Editing to normal text clears stale category
        let updated = archive.updateText(id: id, text: "更新后的普通文本")
        #expect(updated)
        #expect(archive.entries.first?.text == "更新后的普通文本")
        #expect(archive.entries.first?.category == nil)

        // Editing to sensitive text removes it from archive
        let updatedSensitive = archive.updateText(id: id, text: "ghp_1234567890abcdefghij1234567890abcd")
        #expect(!updatedSensitive)
        #expect(archive.entries.isEmpty)
    }

    @Test func archiveStoreRoundTripsAndRefusesToOverwriteCorruptFile() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let url = dir.appendingPathComponent("clipboard-archive.json")
        let store = ClipboardArchiveStore(url: url)
        let now = Date(timeIntervalSince1970: 1_800_000_000)

        var archive = ClipboardArchive()
        let id = UUID()
        archive.record(id: id, text: "https://apple.com", at: now)
        archive.setCategory("链接与资料", source: .ai, for: id, at: now)
        try store.save(archive)

        let loaded = try store.load(pruningAt: now.addingTimeInterval(3600))
        #expect(loaded.entries.count == 1)
        #expect(loaded.entries[0].category == "链接与资料")
        #expect(loaded.entries[0].categorySource == .ai)

        try store.removeFile()
        #expect(!FileManager.default.fileExists(atPath: url.path))

        try Data("{broken".utf8).write(to: url)
        #expect(throws: Error.self) { try store.save(ClipboardArchive()) }
    }

    @Test func historySupportsCategoriesAndRestoresUpTo100ArchivedEntries() {
        var history = ClipboardHistory()
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        var archived: [ArchivedClipboardEntry] = []
        for i in 0..<120 {
            archived.append(ArchivedClipboardEntry(
                text: "记录 \(i)",
                capturedAt: now.addingTimeInterval(Double(i)),
                isPinned: i == 0,
                category: i % 2 == 0 ? "开发与代码" : nil,
                categorySource: i % 2 == 0 ? .ai : nil
            ))
        }
        history.restoreArchived(archived)
        #expect(history.entries.count == ClipboardHistory.maximumEntryCount)
        #expect(history.entries.first?.isPinned == true)
        #expect(history.entries.first?.text == "记录 0")

        let codeOnly = history.filtered(query: "", category: "开发与代码")
        #expect(!codeOnly.isEmpty)
        #expect(codeOnly.allSatisfy { $0.category == "开发与代码" })

        let uncategorized = history.filtered(query: "", category: "")
        #expect(!uncategorized.isEmpty)
        #expect(uncategorized.allSatisfy { $0.category == nil })

        let targetID = uncategorized[0].id
        let updatedCat = history.setCategory("待办与灵感", source: .manual, for: targetID)
        #expect(updatedCat)
        #expect(history.entries.first(where: { $0.id == targetID })?.category == "待办与灵感")
    }

    @Test func snippetUpdatedAtDecodesBackwardCompatiblyAndWeeklyDigestActionMatches() throws {
        let legacyJSON = Data("""
        {
          "version": 1,
          "items": [
            {
              "id": "11111111-1111-1111-1111-111111111111",
              "title": "旧版常用内容",
              "group": "工作",
              "body": "正文内容",
              "fields": [],
              "isFavorite": false
            }
          ]
        }
        """.utf8)
        let decodedLegacy = try SnippetLibrary.decodePortable(legacyJSON)
        #expect(decodedLegacy.items.count == 1)
        #expect(decodedLegacy.items[0].updatedAt == nil)

        let timestamp = Date(timeIntervalSince1970: 1_800_000_000)
        let modern = SnippetLibrary(items: [
            TextSnippet(title: "新版内容", group: "效率", body: "带时间戳", updatedAt: timestamp)
        ])
        let portable = try modern.portableData()
        let portableText = String(decoding: portable, as: UTF8.self)
        #expect(portableText.contains("\"updatedAt\":\"2027-"))
        let roundTripped = try SnippetLibrary.decodePortable(portable)
        #expect(roundTripped.items[0].updatedAt == timestamp)

        // Legacy numeric Swift Apple-reference-date encoding still decodes cleanly
        let numericJSON = Data("""
        {
          "version": 1,
          "items": [
            {
              "id": "22222222-2222-2222-2222-222222222222",
              "title": "旧数字时间",
              "group": "工作",
              "body": "正文内容",
              "fields": [],
              "isFavorite": false,
              "updatedAt": \(timestamp.timeIntervalSinceReferenceDate)
            }
          ]
        }
        """.utf8)
        let decodedNumeric = try SnippetLibrary.decodePortable(numericJSON)
        #expect(decodedNumeric.items[0].updatedAt == timestamp)

        let action = BuiltInActionTarget.weeklyDigest
        #expect(BuiltInActionTarget.match(action.url) == .weeklyDigest)
        #expect(action.title == "每周汇总")
    }
}
