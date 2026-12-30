import AppKit
import Combine
import CubeCore
import Foundation
import Testing
@testable import TCubeHost

private final class MockAIChatTransport: AIChatTransport, @unchecked Sendable {
    struct Call: Sendable {
        let profile: AIProviderProfile
        let apiKey: String?
        let request: AIChatRequest
    }

    private let lock = NSLock()
    private var _calls: [Call] = []
    var calls: [Call] { lock.withLock { _calls } }
    private let handler: @Sendable (AIProviderProfile, String?, AIChatRequest) async throws -> AIChatResponse

    init(handler: @escaping @Sendable (AIProviderProfile, String?, AIChatRequest) async throws -> AIChatResponse) {
        self.handler = handler
    }

    func send(profile: AIProviderProfile, apiKey: String?, request: AIChatRequest) async throws -> AIChatResponse {
        lock.withLock { _calls.append(Call(profile: profile, apiKey: apiKey, request: request)) }
        return try await handler(profile, apiKey, request)
    }
}

@MainActor
struct AIAssistantModelTests {
    private func makeTempDir() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("TCubeAIAssistantModelTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func makeFixture(
        dir: URL,
        handler: @escaping @Sendable (AIProviderProfile, String?, AIChatRequest) async throws -> AIChatResponse
    ) -> (AIAssistantModel, ClipboardHistoryModel, SnippetLibraryModel, MockAIChatTransport) {
        let settingsStore = AISettingsStore(url: dir.appendingPathComponent("ai-settings.json"))
        let credStore = AICredentialsStore(url: dir.appendingPathComponent("ai-credentials.json"))
        let archiveStore = ClipboardArchiveStore(url: dir.appendingPathComponent("clipboard-archive.json"))
        let digestStore = WeeklyDigestStore(url: dir.appendingPathComponent("weekly-digests.json"))
        let snippetStore = SnippetStore(url: dir.appendingPathComponent("content-library.json"))

        let pasteboard = NSPasteboard(name: NSPasteboard.Name("tcube-ai-test-\(UUID().uuidString)"))
        let history = ClipboardHistoryModel(pasteboard: pasteboard, schedulesPolling: false)
        let library = SnippetLibraryModel(store: snippetStore)
        let transport = MockAIChatTransport(handler: handler)
        let assistant = AIAssistantModel(
            settingsStore: settingsStore,
            credentialsStore: credStore,
            archiveStore: archiveStore,
            digestStore: digestStore,
            transport: transport,
            history: history,
            library: library,
            schedulesTimers: false
        )
        return (assistant, history, library, transport)
    }

    @Test func profileSaveMasksKeyAndDraftConnectionTestReusesStoredKey() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let (assistant, _, _, transport) = makeFixture(dir: dir) { profile, _, _ in
            AIChatResponse(text: "OK", model: profile.model)
        }

        let profile = AIProviderPreset.deepseek.makeDefaultProfile()
        #expect(assistant.saveProfile(profile, newAPIKey: "sk-deepseek-test-4321", clearAPIKey: false))
        #expect(assistant.settings.activeProfileID == profile.id)
        #expect(assistant.maskedKey(for: profile.id) == "••••4321")

        // Edit draft model/URL without re-entering API key -> testConnection reuses saved key
        var editedDraft = profile
        editedDraft.model = "deepseek-reasoner"
        let result = await assistant.testConnection(profile: editedDraft, draftAPIKey: "", clearAPIKey: false)
        switch result {
        case .success(let latencyMs):
            #expect(latencyMs >= 0)
        case .failure(let error):
            Issue.record("Expected connection test success, got \(error)")
        }
        #expect(transport.calls.count == 1)
        #expect(transport.calls[0].profile.model == "deepseek-reasoner")
        #expect(transport.calls[0].apiKey == "sk-deepseek-test-4321")
    }

    @Test func archiveSyncRestoresAcrossShutdownRemovesEditedSecretsAndClearsWithUserClear() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let (assistant, history, _, _) = makeFixture(dir: dir) { profile, _, _ in
            AIChatResponse(text: "OK", model: profile.model)
        }

        assistant.setClipboardArchiveEnabled(true, clearExistingArchive: false)
        history.recordTextForTesting("第一条工作记录")
        history.recordTextForTesting("sk-proj-1234567890abcdef1234567890")
        #expect(history.entries.count == 2)

        let normalID = try #require(history.entries.first(where: { $0.text == "第一条工作记录" })?.id)
        #expect(history.setCategory("沟通与文档", source: .manual, for: normalID))

        // App shutdown must clear memory ONLY, keeping 7-day disk archive intact
        history.shutdown()
        #expect(history.entries.isEmpty)

        // Recreate models to simulate restart -> normal record & category restored, secret absent
        let (assistant2, history2, _, _) = makeFixture(dir: dir) { profile, _, _ in
            AIChatResponse(text: "OK", model: profile.model)
        }
        _ = assistant2
        #expect(history2.entries.count == 1)
        #expect(history2.entries[0].text == "第一条工作记录")
        #expect(history2.entries[0].category == "沟通与文档")

        // Editing to sensitive text removes it from disk archive
        let restoredID = history2.entries[0].id
        #expect(history2.updateText(id: restoredID, text: "ghp_1234567890abcdefghij1234567890abcd"))
        let archiveStore = ClipboardArchiveStore(url: dir.appendingPathComponent("clipboard-archive.json"))
        #expect(try archiveStore.load().entries.isEmpty)

        // Explicit user clearText clears both memory and disk archive
        history2.recordTextForTesting("另一条普通内容")
        #expect(try archiveStore.load().entries.count == 1)
        history2.clearText()
        #expect(history2.entries.isEmpty)
        #expect(try archiveStore.load().entries.isEmpty)
    }

    @Test func categorizeClipboardAndSnippetGroupsAndStructuredDraftAndTextActions() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let (assistant, history, library, transport) = makeFixture(dir: dir) { profile, _, request in
            if request.systemPrompt.contains("剪贴板文本分类") {
                // Extract UUIDs from prompt and assign categories
                let regex = try NSRegularExpression(pattern: #"[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}"#, options: .caseInsensitive)
                let range = NSRange(request.userPrompt.startIndex..., in: request.userPrompt)
                let ids = regex.matches(in: request.userPrompt, range: range).compactMap {
                    Range($0.range, in: request.userPrompt).map { String(request.userPrompt[$0]) }
                }
                let items = ids.map { "{\"id\":\"\($0)\",\"category\":\"开发与代码\"}" }.joined(separator: ",")
                return AIChatResponse(text: "[\(items)]", model: profile.model)
            }
            if request.systemPrompt.contains("常用内容库整理") {
                let regex = try NSRegularExpression(pattern: #"[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}"#, options: .caseInsensitive)
                let range = NSRange(request.userPrompt.startIndex..., in: request.userPrompt)
                let ids = regex.matches(in: request.userPrompt, range: range).compactMap {
                    Range($0.range, in: request.userPrompt).map { String(request.userPrompt[$0]) }
                }
                let items = ids.map { "{\"id\":\"\($0)\",\"group\":\"研发常用\"}" }.joined(separator: ",")
                return AIChatResponse(text: "[\(items)]", model: profile.model)
            }
            if request.systemPrompt.contains("常用内容入库助手") {
                return AIChatResponse(text: #"{"title":"部署命令","group":"研发常用","body":"ssh {{主机}}","fields":[],"isTemplate":true}"#, model: profile.model)
            }
            return AIChatResponse(text: "Translated result", model: profile.model)
        }

        let profile = AIProviderPreset.openai.makeDefaultProfile()
        #expect(assistant.saveProfile(profile, newAPIKey: "sk-openai-valid-1234", clearAPIKey: false))

        // Clipboard categorize skips secrets and updates normal entries
        history.recordTextForTesting("git status && swift test")
        history.recordTextForTesting("sk-proj-1234567890abcdef1234567890")
        let catResult = await assistant.categorizeUncategorizedClipboardEntries()
        let summary = try catResult.get()
        #expect(summary.categorizedCount == 1)
        #expect(summary.skippedSensitiveCount == 1)
        #expect(history.entries.first(where: { $0.text == "git status && swift test" })?.category == "开发与代码")

        // Snippet grouping returns preview without mutating library until applied
        let normalSnippet = TextSnippet(title: "Git 清理脚本", group: "", body: "git clean -fd")
        let secretSnippet = TextSnippet(title: "生产 Token", group: "", body: "ghp_1234567890abcdefghij1234567890abcd")
        #expect(library.save(normalSnippet))
        #expect(library.save(secretSnippet))

        let preview = try await assistant.suggestSnippetGroups(onlyUngrouped: true).get()
        #expect(preview.skippedSensitiveCount == 1)
        #expect(preview.suggestions.count == 1)
        #expect(preview.suggestions[0].suggestedGroup == "研发常用")
        #expect(library.items.first(where: { $0.id == normalSnippet.id })?.group == "")

        let appliedCount = assistant.applySnippetGroupSuggestions([normalSnippet.id: "研发常用"])
        #expect(appliedCount == 1)
        #expect(library.items.first(where: { $0.id == normalSnippet.id })?.group == "研发常用")

        // AI structured snippet & text action
        let draft = try await assistant.generateStructuredSnippet(from: "ssh prod-server").get()
        #expect(draft.title == "部署命令")
        #expect(draft.isTemplate == true)

        let processed = try await assistant.runTextAction(.translate, on: "你好世界").get()
        #expect(processed == "Translated result")
        #expect(transport.calls.count == 4)
    }

    @Test func weeklyDigestGenerationAndAutoScheduleWorkEndToEnd() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let (assistant, history, _, _) = makeFixture(dir: dir) { profile, _, _ in
            AIChatResponse(text: "## 本周概览\n本周重点完成 AI 助手设计。", model: profile.model)
        }

        let profile = AIProviderPreset.deepseek.makeDefaultProfile()
        #expect(assistant.saveProfile(profile, newAPIKey: "sk-deepseek-valid-9999", clearAPIKey: false))
        assistant.setClipboardArchiveEnabled(true, clearExistingArchive: false)
        history.recordTextForTesting("https://swift.org")
        history.recordTextForTesting("周报事项：完成本地大模型配置")
        history.recordTextForTesting("设计评审通过")

        let currentWeek = CalendarWeekRange.current()
        let record = try await assistant.generateWeeklyDigest(for: currentWeek, includeSnippetOverview: false).get()
        #expect(record.weekKey == currentWeek.weekKey)
        #expect(record.clipboardItemCount == 3)
        #expect(record.summaryMarkdown.contains("本周概览"))
        #expect(assistant.digests.count == 1)

        // Reminder check when digest already exists for current week should not trigger reminder
        assistant.checkWeeklySchedule(now: currentWeek.end)
        #expect(assistant.pendingReminderWeek == nil)
    }

    @Test func disabledArchiveKeepingFileIsNeverSentInWeeklyDigestSourceBundle() throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let (assistant, history, _, _) = makeFixture(dir: dir) { profile, _, _ in
            AIChatResponse(text: "OK", model: profile.model)
        }

        assistant.setClipboardArchiveEnabled(true, clearExistingArchive: false)
        history.recordTextForTesting("仅存在于磁盘归档的历史内容")
        history.shutdown()
        #expect(history.entries.isEmpty)

        // Disable archive while keeping the file on disk
        assistant.setClipboardArchiveEnabled(false, clearExistingArchive: false)

        let bundle = assistant.sourceBundle(for: CalendarWeekRange.current(), includeSnippetOverview: false)
        #expect(bundle.clipboardItemCount == 0)
        #expect(!bundle.clipboardContext.contains("仅存在于磁盘归档的历史内容"))
    }

    @Test func corruptCredentialsReportsLoadErrorOnInitAndSaveProfileDoesNotSplitState() throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let credURL = dir.appendingPathComponent("ai-credentials.json")
        try Data("{corrupt-creds".utf8).write(to: credURL)

        let (assistant, _, _, _) = makeFixture(dir: dir) { profile, _, _ in
            AIChatResponse(text: "OK", model: profile.model)
        }
        #expect(assistant.credentialsLoadError != nil)

        let profile = AIProviderPreset.deepseek.makeDefaultProfile()
        #expect(!assistant.saveProfile(profile, newAPIKey: "sk-new-1234", clearAPIKey: false))
        // Settings file must NOT have been mutated when credentials save failed
        let persistedSettings = try AISettingsStore(url: dir.appendingPathComponent("ai-settings.json")).load()
        #expect(persistedSettings.profiles.isEmpty)
        #expect(assistant.settings.profiles.isEmpty)
    }
}

extension AIAssistantModelTests {
    @Test func changedServiceCannotReuseSavedKeyAndAnonymousRequestsOmitIt() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let (ai, _, _, transport) = makeFixture(dir: dir) { profile, _, _ in
            AIChatResponse(text: "OK", model: profile.model)
        }
        let profile = AIProviderPreset.openai.makeDefaultProfile()
        #expect(ai.saveProfile(profile, newAPIKey: "test-original", clearAPIKey: false))
        var changed = profile
        changed.baseURL = "https://example.org/v1"
        let result = await ai.testConnection(profile: changed, draftAPIKey: "", clearAPIKey: false)
        #expect(result == .failure(.missingAPIKey))
        #expect(transport.calls.isEmpty)
        #expect(!ai.saveProfile(changed, newAPIKey: "", clearAPIKey: false))
        #expect(ai.settings.activeProfile == profile)
        #expect(ai.saveProfile(changed, newAPIKey: "test-new", clearAPIKey: false))
        _ = await ai.testConnection(profile: changed, draftAPIKey: "", clearAPIKey: false)
        #expect(transport.calls.last?.apiKey == "test-new")
        changed.requiresAPIKey = false
        _ = await ai.testConnection(profile: changed, draftAPIKey: "ignored", clearAPIKey: false)
        #expect(transport.calls.last?.apiKey == nil)
        #expect(ai.saveProfile(changed, newAPIKey: "", clearAPIKey: false))
        _ = await ai.runTextAction(.translate, on: "hello")
        #expect(transport.calls.last?.apiKey == nil)
    }

    @Test func batchProcessingExcludesRemoteHistoryAndSensitiveSnippetMetadata() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let (ai, history, _, transport) = makeFixture(dir: dir) { profile, _, _ in
            AIChatResponse(text: "[]", model: profile.model)
        }
        #expect(ai.saveProfile(AIProviderPreset.ollama.makeDefaultProfile(), newAPIKey: "", clearAPIKey: false))
        ai.setClipboardArchiveEnabled(true, clearExistingArchive: false)
        history.enable()
        #expect(history.receiveRemoteText("remote only", sourceDeviceName: "demo", writeToPasteboard: false))
        history.recordTextForTesting("local only")
        _ = await ai.categorizeUncategorizedClipboardEntries()
        let prompt = try #require(transport.calls.first?.request.userPrompt)
        #expect(prompt.contains("local only") && !prompt.contains("remote only"))
        let source = ai.sourceBundle(for: .current())
        #expect(source.clipboardItemCount == 1 && !source.clipboardContext.contains("remote only"))
        let secret = ClipboardSyncCrypto.generateSyncKey()
        #expect(SensitiveTextFilter.isSensitive(secret))
        #expect(SensitiveTextFilter.isSensitive(TextSnippet(title: secret, body: "normal")))
        #expect(SensitiveTextFilter.isSensitive(TextSnippet(title: "normal", group: secret, body: "normal")))
        #expect(SensitiveTextFilter.isSensitive(TextSnippet(body: "normal", fields: [.init(label: secret, value: "v")])))
        #expect(!AIPromptBuilder.structuredSnippetRequest(text: "test", existingGroups: [secret]).systemPrompt.contains(secret))
        #expect(!AIPromptBuilder.snippetGroupRequest(snippets: [], existingGroups: [secret]).systemPrompt.contains(secret))
    }

    @Test func delayedCategoriesRespectEditsAndManualAssignments() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let (ai, history, _, transport) = makeFixture(dir: dir) { profile, _, request in
            try await Task.sleep(for: .milliseconds(120))
            let ids = request.userPrompt.matches(of: /[0-9A-F-]{36}/).map { String($0.output) }
            let data = try JSONSerialization.data(withJSONObject: ids.map { ["id": $0, "category": "开发与代码"] })
            return AIChatResponse(text: String(decoding: data, as: UTF8.self), model: profile.model)
        }
        #expect(ai.saveProfile(AIProviderPreset.ollama.makeDefaultProfile(), newAPIKey: "", clearAPIKey: false))
        for item in ["git status", "git diff", "git log"] { history.recordTextForTesting(item) }
        let ids = history.entries.map(\.id)
        let task = Task { await ai.categorizeUncategorizedClipboardEntries() }
        for _ in 0..<100 where transport.calls.isEmpty { try await Task.sleep(for: .milliseconds(5)) }
        #expect(history.updateText(id: ids[0], text: "明天开会"))
        #expect(history.setCategory("其他", source: .manual, for: ids[1]))
        let summary = try await task.value.get()
        #expect(summary.categorizedCount == 1)
        #expect(history.entries[0].category == nil)
        #expect(history.entries[1].categorySource == .manual)
        #expect(history.entries[2].categorySource == .ai)
    }

    @Test func failedAutoDigestKeepsReminderAndAllowsNextCheckToRetry() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let (ai, history, _, transport) = makeFixture(dir: dir) { _, _, _ in throw AIError.networkUnavailable }
        #expect(ai.saveProfile(AIProviderPreset.ollama.makeDefaultProfile(), newAPIKey: "", clearAPIKey: false))
        ai.updateWeeklySchedule(.init(mode: .autoGenerate, weekday: 6, hour: 0))
        for item in ["A", "B", "C"] { history.recordTextForTesting(item) }
        let week = CalendarWeekRange.current()
        for count in 1...2 {
            let time = week.end.addingTimeInterval(Double(count - 3) * 1800)
            ai.checkWeeklySchedule(now: time)
            ai.checkWeeklySchedule(now: time)
            for _ in 0..<100 where transport.calls.count < count { try await Task.sleep(for: .milliseconds(5)) }
            #expect(transport.calls.count == count)
            #expect(ai.settings.weeklyDigestSchedule.lastTriggeredWeekKey == nil)
            #expect(ai.pendingReminderWeek?.weekKey == week.weekKey)
        }
    }

    @Test func automaticBatchesOnlyIncludeNewEntriesAndResumeAfterForegroundWork() async throws {
        for busy in [false, true] {
            let dir = try makeTempDir()
            defer { try? FileManager.default.removeItem(at: dir) }
            let (ai, history, _, transport) = makeFixture(dir: dir) { profile, _, _ in
                try await Task.sleep(for: .milliseconds(80))
                return AIChatResponse(text: "[]", model: profile.model)
            }
            try #require(ai.saveProfile(AIProviderPreset.ollama.makeDefaultProfile(), newAPIKey: "", clearAPIKey: false))
            ai.setClipboardArchiveEnabled(true, clearExistingArchive: false)
            history.recordTextForTesting("before opt in")
            ai.setAutoCategorizeEnabled(true)
            if busy {
                Task { _ = await ai.runTextAction(.translate, on: "foreground") }
                for _ in 0..<100 where !ai.isWorking { try await Task.sleep(for: .milliseconds(5)) }
                try #require(ai.isWorking)
            }
            for n in 1...5 { history.recordTextForTesting("after opt in \(n)") }
            for _ in 0..<150 where transport.calls.count < (busy ? 2 : 1) || ai.isWorking {
                try await Task.sleep(for: .milliseconds(5))
            }
            let batches = transport.calls.filter { $0.request.userPrompt.contains("after opt in") }
            #expect(batches.count == 1)
            #expect(!batches.contains { $0.request.userPrompt.contains("before opt in") })
        }
    }

    @Test func disablingClassificationDiscardsQueuedIDs() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let (ai, history, _, transport) = makeFixture(dir: dir) { profile, _, _ in
            AIChatResponse(text: "[]", model: profile.model)
        }
        try #require(ai.saveProfile(AIProviderPreset.ollama.makeDefaultProfile(), newAPIKey: "", clearAPIKey: false))
        ai.setClipboardArchiveEnabled(true, clearExistingArchive: false)
        ai.setAutoCategorizeEnabled(true)
        for n in 1...4 { history.recordTextForTesting("withdrawn \(n)") }
        ai.setAutoCategorizeEnabled(false)
        ai.setAutoCategorizeEnabled(true)
        for n in 1...5 { history.recordTextForTesting("approved \(n)") }
        for _ in 0..<100 where transport.calls.isEmpty { try await Task.sleep(for: .milliseconds(5)) }
        let prompt = try #require(transport.calls.first?.request.userPrompt)
        #expect(!prompt.contains("withdrawn"))
        #expect(prompt.contains("approved"))
    }
}

extension AIAssistantModelTests {
    @Test func savingAndActivatingAProfileInvalidatesTheOldDigestPreview() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let (ai, history, _, transport) = makeFixture(dir: dir) { profile, _, _ in
            AIChatResponse(text: "summary", model: profile.model)
        }
        let first = AIProviderPreset.ollama.makeDefaultProfile()
        let second = AIProviderPreset.ollama.makeDefaultProfile()
        try #require(ai.saveProfile(first, newAPIKey: "", clearAPIKey: false))
        try #require(ai.saveProfile(second, newAPIKey: "", clearAPIKey: false))
        #expect(ai.settings.activeProfileID == first.id)
        history.recordTextForTesting("first note")
        let week = CalendarWeekRange.current()
        let preview = try #require(ai.digestPreview(for: week))
        #expect(preview.source.clipboardItemCount == 1)
        try #require(ai.saveProfile(second, newAPIKey: "", clearAPIKey: false, activate: true))
        #expect(ai.settings.activeProfileID == second.id)
        _ = await ai.generateWeeklyDigest(for: week, preview: preview)
        let next = try #require(ai.digestPreview(for: week))
        history.recordTextForTesting("second note")
        _ = await ai.generateWeeklyDigest(for: week, preview: next)
        #expect(transport.calls.isEmpty)
        let latest = try #require(ai.digestPreview(for: week))
        let record = try await ai.generateWeeklyDigest(for: week, preview: latest).get()
        #expect(record.clipboardItemCount == 2)
    }
}

extension AIAssistantModelTests {
    @Test func classificationPublishesOneConsistentSnapshotAndPersistsAllMatches() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let (ai, history, _, _) = makeFixture(dir: dir) { profile, _, request in
            let ids = request.userPrompt.matches(of: /[0-9A-F-]{36}/).map { String($0.output) }
            let data = try JSONSerialization.data(withJSONObject: ids.map { ["id": $0, "category": "开发与代码"] })
            return AIChatResponse(text: String(decoding: data, as: UTF8.self), model: profile.model)
        }
        try #require(ai.saveProfile(AIProviderPreset.ollama.makeDefaultProfile(), newAPIKey: "", clearAPIKey: false))
        ai.setClipboardArchiveEnabled(true, clearExistingArchive: false)
        for n in 1...30 { history.recordTextForTesting("sample code change \(n)") }
        var snapshots: [Int] = []
        let subscription = history.$entries.dropFirst().sink { entries in
            snapshots.append(entries.filter { $0.categorySource == .ai }.count)
        }
        defer { subscription.cancel() }
        let result = try await ai.categorizeUncategorizedClipboardEntries().get()
        #expect(result.categorizedCount == 30)
        #expect(snapshots == [30])
        let store = ClipboardArchiveStore(url: dir.appendingPathComponent("clipboard-archive.json"))
        let saved = try store.load()
        #expect(saved.entries.filter { $0.categorySource == .ai }.count == 30)
    }

    @Test func clearingArchiveOrReplacingActiveKeyDiscardsWaitingEntries() async throws {
        for replaceKey in [false, true] {
            let dir = try makeTempDir()
            defer { try? FileManager.default.removeItem(at: dir) }
            let (ai, history, _, transport) = makeFixture(dir: dir) { profile, _, _ in
                AIChatResponse(text: "[]", model: profile.model)
            }
            let profile = AIProviderPreset.openai.makeDefaultProfile()
            try #require(ai.saveProfile(profile, newAPIKey: "demo-a", clearAPIKey: false))
            ai.setClipboardArchiveEnabled(true, clearExistingArchive: false)
            ai.setAutoCategorizeEnabled(true)
            for n in 1...4 { history.recordTextForTesting("withdrawn text \(n)") }
            if replaceKey {
                try #require(ai.saveProfile(profile, newAPIKey: "demo-b", clearAPIKey: false))
            } else {
                ai.clearClipboardArchive()
            }
            for n in 1...5 { history.recordTextForTesting("approved text \(n)") }
            for _ in 0..<100 where transport.calls.isEmpty { try await Task.sleep(for: .milliseconds(5)) }
            let prompt = try #require(transport.calls.first?.request.userPrompt)
            #expect(!prompt.contains("withdrawn text"))
            #expect(prompt.contains("approved text 5"))
        }
    }

    @Test func readyBacklogDrainsShortTailAfterThirtyItems() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let (ai, history, _, transport) = makeFixture(dir: dir) { profile, _, _ in
            AIChatResponse(text: "[]", model: profile.model)
        }
        try #require(ai.saveProfile(AIProviderPreset.ollama.makeDefaultProfile(), newAPIKey: "", clearAPIKey: false))
        ai.setClipboardArchiveEnabled(true, clearExistingArchive: false)
        ai.setAutoCategorizeEnabled(true)
        for n in 1...32 { history.recordTextForTesting("burst clip \(n)") }
        for _ in 0..<100 where transport.calls.count < 2 { try await Task.sleep(for: .milliseconds(5)) }
        let sizes = transport.calls.map { $0.request.userPrompt.matches(of: /burst clip/).count }
        #expect(sizes == [30, 2])
    }
}

extension AIAssistantModelTests {
    @Test func clearedTextHistoryCannotTriggerAPrematureBatch() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let (ai, history, _, transport) = makeFixture(dir: dir) { profile, _, _ in
            AIChatResponse(text: "[]", model: profile.model)
        }
        try #require(ai.saveProfile(AIProviderPreset.ollama.makeDefaultProfile(), newAPIKey: "", clearAPIKey: false))
        ai.setClipboardArchiveEnabled(true, clearExistingArchive: false)
        ai.setAutoCategorizeEnabled(true)
        for n in 1...4 { history.recordTextForTesting("prior \(n)") }
        history.clearText()
        history.recordTextForTesting("first new clip")
        #expect(!ai.isWaitingToCategorize)
        for n in 1...4 { history.recordTextForTesting("subsequent \(n)") }
        for _ in 0..<100 where transport.calls.isEmpty { try await Task.sleep(for: .milliseconds(5)) }
        let prompt = try #require(transport.calls.first?.request.userPrompt)
        #expect(prompt.contains("first new clip"))
        #expect(prompt.contains("subsequent 4"))
    }
}

extension AIAssistantModelTests {
    @Test(.enabled(if: ProcessInfo.processInfo.environment["TCUBE_AI_BATCH_PROBE"] == "1"))
    func automaticClassificationPersistsFiveHundredClips() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let (ai, history, _, transport) = makeFixture(dir: dir) { profile, _, request in
            let items = request.userPrompt.matches(of: /[0-9A-F-]{36}/).map {
                ["id": String($0.output), "category": "开发与代码"]
            }
            let data = try JSONSerialization.data(withJSONObject: items)
            return AIChatResponse(text: String(decoding: data, as: UTF8.self), model: profile.model)
        }
        try #require(ai.saveProfile(AIProviderPreset.ollama.makeDefaultProfile(), newAPIKey: "", clearAPIKey: false))
        ai.setClipboardArchiveEnabled(true, clearExistingArchive: false)
        for n in 1...25 { history.recordTextForTesting("prior-\(n) sampled local note in existing history") }
        ai.setAutoCategorizeEnabled(true)

        func usage() -> (cpuMS: Double, maxRSS: Int) {
            var value = rusage()
            getrusage(RUSAGE_SELF, &value)
            let seconds = Double(value.ru_utime.tv_sec + value.ru_stime.tv_sec)
            let micros = Double(value.ru_utime.tv_usec + value.ru_stime.tv_usec)
            return (seconds * 1000 + micros / 1000, value.ru_maxrss)
        }
        let before = usage()
        let start = ProcessInfo.processInfo.systemUptime
        var durations: [Double] = []
        for batch in 0..<100 {
            let batchStart = ProcessInfo.processInfo.systemUptime
            for n in 1...5 { history.recordTextForTesting("new-\(batch)-\(n) 记录部署窗口和应用服务信息") }
            while ai.isWorking || transport.calls.count <= batch {
                guard ProcessInfo.processInfo.systemUptime - batchStart < 5 else {
                    Issue.record("Batch \(batch) did not finish")
                    return
                }
                await Task.yield()
            }
            durations.append((ProcessInfo.processInfo.systemUptime - batchStart) * 1000)
        }
        let elapsed = (ProcessInfo.processInfo.systemUptime - start) * 1000
        let after = usage()
        let prompts = transport.calls.map { $0.request.userPrompt }
        print("AI batch probe", "totalMS", elapsed, "cpuMS", after.cpuMS - before.cpuMS,
              "rssMax", after.maxRSS, "p95MS", durations.sorted()[94],
              "promptBytes", prompts.reduce(0) { $0 + $1.utf8.count })
        #expect(prompts.count == 100)
        #expect(!prompts.contains { $0.contains("prior-") })
        let archive = try ClipboardArchiveStore(url: dir.appendingPathComponent("clipboard-archive.json")).load()
        #expect(archive.entries.count == 500)
        #expect(archive.entries.allSatisfy { $0.categorySource == .ai })
    }
}
