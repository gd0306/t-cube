import AppKit
import CubeCore
import Foundation
import Testing
@testable import TCubeHost

private final class DelayedMockTransport: AIChatTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var _callCount = 0
    var callCount: Int { lock.withLock { _callCount } }
    let delayMs: UInt64
    let reply: String

    init(delayMs: UInt64 = 0, reply: String = "AI Processed Output") {
        self.delayMs = delayMs
        self.reply = reply
    }

    func send(profile: AIProviderProfile, apiKey: String?, request: AIChatRequest) async throws -> AIChatResponse {
        lock.withLock { _callCount += 1 }
        if delayMs > 0 {
            try await Task.sleep(for: .milliseconds(delayMs))
        }
        try Task.checkCancellation()
        return AIChatResponse(text: reply, model: profile.model)
    }
}

@MainActor
struct ClipboardQuickAITests {
    private func makeFixture(delayMs: UInt64 = 0, reply: String = "AI Processed Output") throws -> (
        URL, ClipboardQuickController, ClipboardHistoryModel, AIAssistantModel, DelayedMockTransport
    ) {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("TCubeClipboardQuickAITests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)

        let pasteboard = NSPasteboard(name: NSPasteboard.Name("tcube-quick-ai-\(UUID().uuidString)"))
        let history = ClipboardHistoryModel(pasteboard: pasteboard, schedulesPolling: false)
        let library = SnippetLibraryModel(store: SnippetStore(url: dir.appendingPathComponent("content-library.json")))
        let transport = DelayedMockTransport(delayMs: delayMs, reply: reply)
        let assistant = AIAssistantModel(
            settingsStore: AISettingsStore(url: dir.appendingPathComponent("ai-settings.json")),
            credentialsStore: AICredentialsStore(url: dir.appendingPathComponent("ai-credentials.json")),
            archiveStore: ClipboardArchiveStore(url: dir.appendingPathComponent("clipboard-archive.json")),
            digestStore: WeeklyDigestStore(url: dir.appendingPathComponent("weekly-digests.json")),
            transport: transport,
            history: history,
            library: library,
            schedulesTimers: false
        )
        let profile = AIProviderPreset.deepseek.makeDefaultProfile()
        #expect(assistant.saveProfile(profile, newAPIKey: "sk-test-quick-1234", clearAPIKey: false))

        let controller = ClipboardQuickController(
            history: history,
            copyText: { _ in true },
            copyImage: { _ in true },
            openManager: {},
            pasteText: { _ in true },
            saveSnippet: { _ in },
            saveSnippetWithAI: { _ in },
            aiAssistant: assistant
        )
        return (dir, controller, history, assistant, transport)
    }

    @Test func categoryFilterFiltersOrderedRows() throws {
        let (dir, controller, history, _, _) = try makeFixture()
        defer { try? FileManager.default.removeItem(at: dir) }

        history.recordTextForTesting("swift test")
        history.recordTextForTesting("普通待办记录")
        let codeID = try #require(history.entries.first(where: { $0.text == "swift test" })?.id)
        let todoID = try #require(history.entries.first(where: { $0.text == "普通待办记录" })?.id)
        #expect(history.setCategory("开发与代码", source: .ai, for: codeID))

        #expect(controller.orderedRowIDs().count == 2)

        controller.selectedCategory = "开发与代码"
        #expect(controller.orderedRowIDs() == [codeID])

        controller.selectedCategory = ""
        #expect(controller.orderedRowIDs() == [todoID])

        controller.selectedCategory = nil
        #expect(controller.orderedRowIDs().count == 2)
    }

    @Test func aiTextActionTransformsPreviewWithoutMutatingOriginalEntry() async throws {
        let (dir, controller, history, _, transport) = try makeFixture(reply: "Hello World")
        defer { try? FileManager.default.removeItem(at: dir) }

        history.recordTextForTesting("你好世界")
        let id = try #require(history.entries.first?.id)

        controller.beginAIProcessing(id, action: .translate)
        for _ in 0..<50 where controller.isAIProcessing {
            try await Task.sleep(for: .milliseconds(10))
        }

        #expect(controller.processingID == id)
        #expect(controller.processingDraft == "Hello World")
        #expect(controller.aiProcessingError == nil)
        #expect(history.entries.first(where: { $0.id == id })?.text == "你好世界")
        #expect(transport.callCount == 1)
    }

    @Test func escapeDuringInFlightAIActionDiscardsLateCallback() async throws {
        let (dir, controller, history, _, _) = try makeFixture(delayMs: 120, reply: "Late Reply")
        defer { try? FileManager.default.removeItem(at: dir) }

        history.recordTextForTesting("需要润色的段落")
        let id = try #require(history.entries.first?.id)

        controller.beginAIProcessing(id, action: .polish)
        #expect(controller.isAIProcessing)
        #expect(controller.processingID == id)

        // User hits Escape while request is still in flight
        controller.handleEscape()
        #expect(controller.processingID == nil)
        #expect(!controller.isAIProcessing)

        // Wait past the mock delay to confirm stale callback never mutates state
        try await Task.sleep(for: .milliseconds(180))
        #expect(controller.processingID == nil)
        #expect(controller.processingDraft.isEmpty)
        #expect(!controller.isAIProcessing)
    }

    @Test func sensitiveTextRequiresExplicitConfirmationBeforeSending() async throws {
        let (dir, controller, history, _, transport) = try makeFixture(reply: "Summary")
        defer { try? FileManager.default.removeItem(at: dir) }

        history.recordTextForTesting("sk-proj-1234567890abcdef1234567890")
        let id = try #require(history.entries.first?.id)

        controller.beginAIProcessing(id, action: .summarize)
        #expect(controller.pendingSensitiveConfirmation != nil)
        #expect(transport.callCount == 0)

        controller.confirmPendingSensitiveAction()
        for _ in 0..<50 where controller.isAIProcessing {
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(controller.pendingSensitiveConfirmation == nil)
        #expect(transport.callCount == 1)
        #expect(controller.processingDraft == "Summary")
    }

    @Test func clearingLastCategoryResetsSelectedCategorySoListNeverLocksEmpty() throws {
        let (dir, controller, history, _, _) = try makeFixture()
        defer { try? FileManager.default.removeItem(at: dir) }

        history.recordTextForTesting("swift build")
        history.recordTextForTesting("普通笔记")
        let codeID = try #require(history.entries.first(where: { $0.text == "swift build" })?.id)
        #expect(history.setCategory("开发与代码", source: .manual, for: codeID))

        controller.selectedCategory = "开发与代码"
        history.selectedCategory = "开发与代码"
        #expect(controller.orderedRowIDs() == [codeID])
        #expect(history.visibleEntries.map(\.id) == [codeID])

        // Removing the category from the last categorized entry must auto-reset filters back to nil ("全部")
        #expect(history.setCategory(nil, source: nil, for: codeID))
        #expect(history.selectedCategory == nil)
        #expect(controller.selectedCategory == nil)
        #expect(controller.orderedRowIDs().count == 2)
    }
}
