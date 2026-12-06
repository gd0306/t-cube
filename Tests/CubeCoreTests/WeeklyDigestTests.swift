import CubeCore
import Foundation
import Testing

struct WeeklyDigestTests {
    private var utcMondayCalendar: Calendar {
        var cal = Calendar(identifier: .iso8601)
        cal.timeZone = TimeZone(secondsFromGMT: 8 * 3600)!
        cal.firstWeekday = 2
        cal.minimumDaysInFirstWeek = 4
        return cal
    }

    private func makeDate(_ year: Int, _ month: Int, _ day: Int, _ hour: Int = 12, _ minute: Int = 0) -> Date {
        utcMondayCalendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour, minute: minute))!
    }

    private func makeTempDirectory() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("TCubeWeeklyDigestTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    @Test func weekRangeComputesMondayToSundayAndArchiveExpiry() {
        // 2026-12-06 is Sunday; its ISO week is 2026-11-30 (Mon) to 2026-12-06 (Sun)
        let sunday = makeDate(2026, 12, 6, 15, 0)
        let current = CalendarWeekRange.current(for: sunday, calendar: utcMondayCalendar)
        let expectedStart = makeDate(2026, 11, 30, 0, 0)
        #expect(current.start == expectedStart)
        #expect(utcMondayCalendar.component(.weekday, from: current.start) == 2)
        #expect(utcMondayCalendar.component(.weekday, from: current.end) == 1)
        #expect(!current.weekKey.isEmpty)

        let previous = CalendarWeekRange.previous(for: sunday, calendar: utcMondayCalendar)
        #expect(previous.end < current.start)
        #expect(!current.isArchiveExpired(relativeTo: sunday))

        let tenDaysLater = sunday.addingTimeInterval(10 * 86_400)
        #expect(current.isArchiveExpired(relativeTo: tenDaysLater))
    }

    @Test func sourceBundleDeduplicatesFiltersSecretsAndRespectsBudget() {
        let now = makeDate(2026, 12, 6, 18, 0)
        let week = CalendarWeekRange.current(for: now, calendar: utcMondayCalendar)
        let inWeek = makeDate(2026, 12, 4, 10, 0)
        let lastWeek = makeDate(2026, 11, 25, 10, 0)

        let sessionEntries = [
            ClipboardHistoryEntry(text: "重复文本", capturedAt: inWeek, category: "沟通与文档"),
            ClipboardHistoryEntry(text: "sk-proj-1234567890abcdef1234567890", capturedAt: inWeek),
            ClipboardHistoryEntry(text: "https://developer.apple.com/documentation/swift", capturedAt: inWeek, category: "链接与资料")
        ]
        var archivedEntries = [
            ArchivedClipboardEntry(text: "重复文本", capturedAt: inWeek.addingTimeInterval(-60)),
            ArchivedClipboardEntry(text: "上周条目不应纳入", capturedAt: lastWeek)
        ]
        for i in 0..<80 {
            archivedEntries.append(ArchivedClipboardEntry(
                text: "长条目\(i)：" + String(repeating: "内容", count: 400),
                capturedAt: inWeek.addingTimeInterval(Double(i)),
                category: i % 3 == 0 ? "开发与代码" : nil
            ))
        }
        let snippets = [
            TextSnippet(title: "本周新增模板", group: "工作", body: "会议纪要框架", updatedAt: inWeek),
            TextSnippet(title: "敏感密钥", group: "运维", body: "ghp_1234567890abcdefghij1234567890abcd", updatedAt: inWeek),
            TextSnippet(title: "旧条目", group: "归档", body: "很久以前", updatedAt: lastWeek)
        ]

        let bundle = WeeklyDigestPlanner.buildSourceBundle(
            week: week,
            sessionEntries: sessionEntries,
            archivedEntries: archivedEntries,
            snippets: snippets,
            includeSnippetOverviewIfEmpty: false
        )

        #expect(bundle.skippedSensitiveCount == 2)
        #expect(bundle.snippetItemCount == 1)
        #expect(bundle.clipboardContext.count + bundle.snippetContext.count <= WeeklyDigestPlanner.maximumTotalContextChars + 512)
        #expect(!bundle.clipboardContext.contains("sk-proj-"))
        #expect(!bundle.snippetContext.contains("ghp_"))
        #expect(!bundle.clipboardContext.contains("上周条目不应纳入"))
        #expect(bundle.clipboardContext.contains("https://developer.apple.com/documentation/swift"))
        #expect(bundle.truncatedClipboardCount > 0)
    }

    @Test func crossWeekSchedulerHandlesWeekendMondayAndMissedSundayCatchUp() {
        // Sunday 20:00 schedule, checked Sunday 20:30 -> current week
        let sunSchedule = WeeklyDigestSchedule(mode: .reminder, weekday: 1, hour: 20, lastTriggeredWeekKey: nil)
        let sun2030 = makeDate(2026, 12, 6, 20, 30)
        let targetSun = WeeklyDigestPlanner.scheduledTargetWeek(
            schedule: sunSchedule,
            existingWeekKeys: [],
            hasContentForWeek: { _ in true },
            now: sun2030,
            calendar: utcMondayCalendar
        )
        #expect(targetSun?.weekKey == CalendarWeekRange.current(for: sun2030, calendar: utcMondayCalendar).weekKey)

        // Missed Sunday -> opened Monday 10:00 -> catches up previous week
        let mon1000 = makeDate(2026, 12, 7, 10, 0)
        let prevWeekKey = CalendarWeekRange.previous(for: mon1000, calendar: utcMondayCalendar).weekKey
        let catchUp = WeeklyDigestPlanner.scheduledTargetWeek(
            schedule: sunSchedule,
            existingWeekKeys: [],
            hasContentForWeek: { $0.weekKey == prevWeekKey },
            now: mon1000,
            calendar: utcMondayCalendar
        )
        #expect(catchUp?.weekKey == prevWeekKey)

        // Already triggered once -> must not repeat
        var triggeredSchedule = sunSchedule
        triggeredSchedule.lastTriggeredWeekKey = prevWeekKey
        let repeated = WeeklyDigestPlanner.scheduledTargetWeek(
            schedule: triggeredSchedule,
            existingWeekKeys: [],
            hasContentForWeek: { _ in true },
            now: mon1000,
            calendar: utcMondayCalendar
        )
        #expect(repeated == nil)

        // Monday 09:00 schedule checked Monday 09:15 -> targets previous week
        let monSchedule = WeeklyDigestSchedule(mode: .autoGenerate, weekday: 2, hour: 9, lastTriggeredWeekKey: nil)
        let mon0915 = makeDate(2026, 12, 7, 9, 15)
        let monTarget = WeeklyDigestPlanner.scheduledTargetWeek(
            schedule: monSchedule,
            existingWeekKeys: [],
            hasContentForWeek: { _ in true },
            now: mon0915,
            calendar: utcMondayCalendar
        )
        #expect(monTarget?.weekKey == prevWeekKey)

        // Manual mode never schedules
        let manual = WeeklyDigestSchedule(mode: .manual, weekday: 1, hour: 20)
        #expect(WeeklyDigestPlanner.scheduledTargetWeek(
            schedule: manual,
            existingWeekKeys: [],
            hasContentForWeek: { _ in true },
            now: sun2030,
            calendar: utcMondayCalendar
        ) == nil)
    }

    @Test func storeCapsAt52RecordsAndUpsertsByWeekKey() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let url = dir.appendingPathComponent("weekly-digests.json")
        let store = WeeklyDigestStore(url: url)

        let base = makeDate(2026, 1, 5, 12, 0)
        for i in 0..<55 {
            let date = base.addingTimeInterval(Double(i) * 7 * 86_400)
            let week = CalendarWeekRange.current(for: date, calendar: utcMondayCalendar)
            let record = WeeklyDigestRecord(
                weekKey: week.weekKey,
                weekStart: week.start,
                weekEnd: week.end,
                generatedAt: date,
                profileName: "DeepSeek",
                model: "deepseek-chat",
                clipboardItemCount: i,
                snippetItemCount: 1,
                skippedSensitiveCount: 0,
                summaryMarkdown: "## 本周概览\n第 \(i) 周"
            )
            try store.upsert(record)
        }

        let loaded = try store.load()
        #expect(loaded.count == WeeklyDigestStore.maximumRecordCount)

        // Upserting existing weekKey replaces rather than duplicates
        var updated = loaded[0]
        updated.summaryMarkdown = "## 本周概览\n重新生成内容"
        try store.upsert(updated)
        let afterUpsert = try store.load()
        #expect(afterUpsert.count == WeeklyDigestStore.maximumRecordCount)
        #expect(afterUpsert.first(where: { $0.weekKey == updated.weekKey })?.summaryMarkdown.contains("重新生成内容") == true)

        try store.delete(id: updated.id)
        #expect(try store.load().count == WeeklyDigestStore.maximumRecordCount - 1)
    }
}
