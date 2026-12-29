import AppKit
import CubeCore
import Foundation
import Testing
@testable import TCubeHost

@MainActor
struct SnippetAndDigestIntegrationTests {
    private func makeTempDir() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("TCubeSnippetDigestIntegration-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    @Test func applyGroupUpdatesOnlyModifiesCheckedSnippetsAndStampsUpdatedAt() throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = SnippetStore(url: dir.appendingPathComponent("content-library.json"))
        let model = SnippetLibraryModel(store: store)

        let first = TextSnippet(title: "接口文档", group: "", body: "https://api.example.com")
        let second = TextSnippet(title: "保留原分组", group: "财务", body: "税号 123")
        #expect(model.save(first))
        #expect(model.save(second))

        let changed = model.applyGroupUpdates([first.id: "研发资料"])
        #expect(changed == 1)

        let reloaded = try store.load().items
        let updatedFirst = try #require(reloaded.first(where: { $0.id == first.id }))
        let untouchedSecond = try #require(reloaded.first(where: { $0.id == second.id }))
        #expect(updatedFirst.group == "研发资料")
        #expect(updatedFirst.updatedAt != nil)
        #expect(untouchedSecond.group == "财务")
    }

    @Test func controllerNavigatesToWeeklyDigestAndCapturesAIRequest() throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let pasteboard = NSPasteboard(name: NSPasteboard.Name("tcube-digest-ctrl-\(UUID().uuidString)"))
        let history = ClipboardHistoryModel(pasteboard: pasteboard, schedulesPolling: false)
        let library = SnippetLibraryModel(store: SnippetStore(url: dir.appendingPathComponent("content-library.json")))
        let assistant = AIAssistantModel(
            settingsStore: AISettingsStore(url: dir.appendingPathComponent("ai-settings.json")),
            credentialsStore: AICredentialsStore(url: dir.appendingPathComponent("ai-credentials.json")),
            archiveStore: ClipboardArchiveStore(url: dir.appendingPathComponent("clipboard-archive.json")),
            digestStore: WeeklyDigestStore(url: dir.appendingPathComponent("weekly-digests.json")),
            history: history,
            library: library,
            schedulesTimers: false
        )
        let controller = SnippetLibraryController(
            pasteboard: pasteboard,
            history: history,
            model: library,
            aiAssistant: assistant
        )
        defer { controller.stop() }

        controller.showWeeklyDigest()
        #expect(controller.currentNavigationMode == .weeklyDigest)

        controller.captureWithAI("服务器地址：10.0.0.1\n端口：22")
        #expect(controller.currentNavigationMode == .library)
        #expect(library.pendingAICapture == "服务器地址：10.0.0.1\n端口：22")
    }

    @Test func expiredDigestCannotBeRegeneratedWhileRecentDigestCan() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let currentWeek = CalendarWeekRange.current(for: now)
        let oldDate = now.addingTimeInterval(-21 * 86_400)
        let oldWeek = CalendarWeekRange.current(for: oldDate)

        let recentRecord = WeeklyDigestRecord(
            weekKey: currentWeek.weekKey,
            weekStart: currentWeek.start,
            weekEnd: currentWeek.end,
            profileName: "DeepSeek",
            model: "deepseek-chat",
            clipboardItemCount: 5,
            snippetItemCount: 1,
            skippedSensitiveCount: 0,
            summaryMarkdown: "## 本周概览\n正常"
        )
        let expiredRecord = WeeklyDigestRecord(
            weekKey: oldWeek.weekKey,
            weekStart: oldWeek.start,
            weekEnd: oldWeek.end,
            profileName: "DeepSeek",
            model: "deepseek-chat",
            clipboardItemCount: 5,
            snippetItemCount: 1,
            skippedSensitiveCount: 0,
            summaryMarkdown: "## 本周概览\n历史"
        )

        #expect(!recentRecord.weekRange.isArchiveExpired(relativeTo: now))
        #expect(expiredRecord.weekRange.isArchiveExpired(relativeTo: now))
    }

    @Test func editorDraftIsolatesAutoFillFlagAndSettingsNavigationRoutesDirectly() {
        let secretSnippet = TextSnippet(title: "Prod", body: "sk-proj-1234567890abcdef1234567890")
        let aiDraft = SnippetEditorDraft(snippet: secretSnippet, autoFillWithAI: true, sensitivePreConfirmed: true)
        let normalDraft = SnippetEditorDraft(snippet: secretSnippet)
        #expect(aiDraft.autoFillWithAI == true)
        #expect(aiDraft.sensitivePreConfirmed == true)
        #expect(normalDraft.autoFillWithAI == false)
        #expect(normalDraft.sensitivePreConfirmed == false)

        let nav = SettingsNavigation()
        #expect(nav.selection == .launchers)
        nav.select(.aiAssistant)
        #expect(nav.selection == .aiAssistant)
    }
}
