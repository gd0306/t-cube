import AppKit
import CubeCore
import Foundation
import Testing
@testable import TCubeHost

private final class SequenceMockTransport: AIChatTransport, @unchecked Sendable {
    struct Reply {
        let delayMs: UInt64
        let text: String
    }

    private let lock = NSLock()
    private var replies: [Reply]
    private(set) var callCount = 0
    private(set) var receivedPrompts: [String] = []

    init(replies: [Reply]) {
        self.replies = replies
    }

    func send(profile: AIProviderProfile, apiKey: String?, request: AIChatRequest) async throws -> AIChatResponse {
        let next: Reply = lock.withLock {
            callCount += 1
            receivedPrompts.append(request.userPrompt)
            if replies.count > 1 {
                return replies.removeFirst()
            }
            return replies.first ?? Reply(delayMs: 0, text: "OK")
        }
        if next.delayMs > 0 {
            try await Task.sleep(for: .milliseconds(next.delayMs))
        }
        try Task.checkCancellation()
        return AIChatResponse(text: next.text, model: profile.model)
    }
}

@MainActor
struct CubeAIActionTests {
    private func makeFixture(
        configured: Bool = true,
        replies: [SequenceMockTransport.Reply] = [.init(delayMs: 0, text: "翻译后的反馈内容")],
        accessibilityTrusted: Bool = false
    ) throws -> (
        dir: URL,
        controller: CubeAIActionController,
        assistant: AIAssistantModel,
        library: SnippetLibraryModel,
        pasteboard: NSPasteboard,
        transport: SequenceMockTransport,
        state: FixtureCallbacks
    ) {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("TCubeAIActionTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)

        let pasteboard = NSPasteboard(name: NSPasteboard.Name("tcube-cube-ai-\(UUID().uuidString)"))
        let history = ClipboardHistoryModel(pasteboard: pasteboard, schedulesPolling: false)
        let library = SnippetLibraryModel(store: SnippetStore(url: dir.appendingPathComponent("content-library.json")))
        let transport = SequenceMockTransport(replies: replies)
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
        if configured {
            let profile = AIProviderPreset.deepseek.makeDefaultProfile()
            #expect(assistant.saveProfile(profile, newAPIKey: "sk-cube-ai-test-9999", clearAPIKey: false))
        }

        let callbacks = FixtureCallbacks()
        let controller = CubeAIActionController(
            aiAssistant: assistant,
            library: library,
            pasteboard: pasteboard,
            markSelfWrite: { callbacks.selfWriteCount += 1 },
            capturePasteSnapshot: { ExternalPasteSnapshot(app: nil, field: nil) },
            openSettings: { callbacks.openedSettingsCount += 1 },
            openLibraryCapture: { callbacks.capturedTexts.append($0) },
            openLibraryDraft: { callbacks.openedDrafts.append($0) },
            isAccessibilityTrusted: { accessibilityTrusted },
            requestAccessibilityPrompt: { callbacks.accessibilityPromptCount += 1 },
            postPasteCommand: { pid in callbacks.pastedPIDs.append(pid); return true }
        )
        return (dir, controller, assistant, library, pasteboard, transport, callbacks)
    }

    @MainActor
    private final class FixtureCallbacks {
        var selfWriteCount = 0
        var openedSettingsCount = 0
        var accessibilityPromptCount = 0
        var capturedTexts: [String] = []
        var openedDrafts: [TextSnippet] = []
        var pastedPIDs: [pid_t] = []
    }

    private func waitUntil(timeoutMs: Int = 2000, condition: @MainActor () -> Bool) async {
        let deadline = Date().addingTimeInterval(Double(timeoutMs) / 1000)
        while !condition() && Date() < deadline {
            try? await Task.sleep(for: .milliseconds(15))
        }
    }

    @Test func panelLayoutPrefersRightSideFlipsLeftAtEdgeAndClampsVertically() {
        let screen = NSRect(x: 0, y: 0, width: 1440, height: 900)
        let leftCube = NSRect(x: 100, y: 400, width: 164, height: 164)
        let rightFrame = CubeAIActionLayout.panelFrame(cubeFrame: leftCube, visibleFrame: screen)
        #expect(rightFrame.minX == leftCube.maxX + CubeAIActionLayout.gap)
        #expect(rightFrame.maxX <= screen.maxX - CubeAIActionLayout.margin)

        let rightCube = NSRect(x: 1240, y: 400, width: 164, height: 164)
        let flippedFrame = CubeAIActionLayout.panelFrame(cubeFrame: rightCube, visibleFrame: screen)
        #expect(flippedFrame.maxX == rightCube.minX - CubeAIActionLayout.gap)
        #expect(flippedFrame.minX >= screen.minX + CubeAIActionLayout.margin)

        let topCube = NSRect(x: 100, y: 820, width: 164, height: 164)
        let clampedFrame = CubeAIActionLayout.panelFrame(cubeFrame: topCube, visibleFrame: screen)
        #expect(clampedFrame.maxY <= screen.maxY - CubeAIActionLayout.margin)
        #expect(clampedFrame.minY >= screen.minY + CubeAIActionLayout.margin)
    }

    @Test func unconfiguredAndMissingCustomActionStatesExposeRecovery() throws {
        let (dir, controller, _, _, _, transport, callbacks) = try makeFixture(configured: false)
        defer { try? FileManager.default.removeItem(at: dir) }

        controller.trigger(target: .builtIn(.translate), slotTitle: "中英互译", anchorFrame: .zero, presentPanel: false)
        #expect(controller.phase == .notConfigured)
        #expect(transport.callCount == 0)
        controller.openAISettings()
        #expect(callbacks.openedSettingsCount == 1)

        let (dir2, controller2, _, _, _, transport2, _) = try makeFixture(configured: true)
        defer { try? FileManager.default.removeItem(at: dir2) }
        controller2.trigger(target: .custom(UUID()), slotTitle: "已删除指令", anchorFrame: .zero, presentPanel: false)
        #expect(controller2.phase == .missingCustomAction)
        #expect(transport2.callCount == 0)
    }

    @Test func emptyClipboardManualInputTruncationAndSensitiveGuard() async throws {
        let (dir, controller, _, _, pasteboard, transport, _) = try makeFixture(
            replies: [.init(delayMs: 0, text: "已处理结果")]
        )
        defer { try? FileManager.default.removeItem(at: dir) }

        pasteboard.clearContents()
        controller.trigger(target: .builtIn(.polish), slotTitle: "润色邮件", anchorFrame: .zero, presentPanel: false)
        #expect(controller.phase == .awaitingInput)
        #expect(controller.isSourceExpanded == true)
        #expect(transport.callCount == 0)

        // Sensitive text entered manually is still intercepted before calling the model.
        controller.sourceText = "api_key = sk-1234567890abcdefghijklmnop"
        controller.runFromEditedSource()
        #expect(controller.phase == .confirmingSensitive)
        #expect(transport.callCount == 0)

        controller.confirmSensitiveAndRun()
        await waitUntil { controller.phase == .readyText }
        #expect(controller.resultText == "已处理结果")
        #expect(transport.callCount == 1)

        // Oversized clipboard text truncates cleanly to maxSourceCharacters.
        let huge = String(repeating: "A", count: CubeAIActionController.maxSourceCharacters + 500)
        pasteboard.clearContents()
        pasteboard.setString(huge, forType: .string)
        controller.rereadClipboardAndRun()
        #expect(controller.sourceWasTruncated == true)
        #expect(controller.sourceText.count == CubeAIActionController.maxSourceCharacters)
        await waitUntil { controller.phase == .readyText }
    }

    @Test func editCopyPasteFallbackAndRapidSwitchCancellation() async throws {
        let (dir, controller, assistant, _, pasteboard, transport, callbacks) = try makeFixture(
            replies: [
                .init(delayMs: 250, text: "旧翻译"),
                .init(delayMs: 10, text: "群通报：登录服务已恢复")
            ],
            accessibilityTrusted: false
        )
        defer { try? FileManager.default.removeItem(at: dir) }

        let custom = AICustomTextAction(title: "故障通报", instruction: "把这段故障描述改成群里能直接发的通报")
        #expect(assistant.saveCustomAction(custom))

        pasteboard.clearContents()
        pasteboard.setString("Login latency spiked for 3 minutes, now mitigated.", forType: .string)

        controller.trigger(target: .builtIn(.translate), slotTitle: "中英互译", anchorFrame: .zero, presentPanel: false)
        #expect(controller.phase == .loading)

        // Immediately switch to another AI slot; stale translate response must be ignored.
        controller.trigger(target: .custom(custom.id), slotTitle: "故障通报", anchorFrame: .zero, presentPanel: false)
        await waitUntil { controller.phase == .readyText }
        #expect(controller.actionTitle == "故障通报")
        #expect(controller.resultText == "群通报：登录服务已恢复")
        #expect(transport.callCount == 2)

        // User edits output, then pastes without Accessibility permission -> copies & shows fallback status.
        controller.resultText = "【已恢复】登录服务抖动已处理完成。"
        #expect(controller.pasteResult() == true)
        #expect(pasteboard.string(forType: .string) == "【已恢复】登录服务抖动已处理完成。")
        #expect(callbacks.selfWriteCount == 1)
        #expect(callbacks.accessibilityPromptCount == 1)
        #expect(controller.statusMessage?.contains("辅助功能") == true)

        // Copy writes edited text cleanly.
        controller.resultText = "最终确认通报"
        #expect(controller.copyResult() == true)
        #expect(pasteboard.string(forType: .string) == "最终确认通报")
        #expect(callbacks.selfWriteCount == 2)
    }

    @Test func captureTemplateValidatesSavesWithUpdatedAtAndHandsOffDraft() async throws {
        let jsonReply = """
        {
          "title": "故障通报模板",
          "group": "沟通模板",
          "body": "【{{服务名}}故障通报】影响范围：{{影响}}，当前状态：已恢复。",
          "fields": [
            {"label": "负责人", "value": "值班同学"}
          ],
          "isTemplate": true
        }
        """
        let (dir, controller, _, library, pasteboard, _, callbacks) = try makeFixture(
            replies: [.init(delayMs: 0, text: jsonReply)]
        )
        defer { try? FileManager.default.removeItem(at: dir) }

        pasteboard.clearContents()
        pasteboard.setString("支付服务出现 502 错误，已回滚恢复。", forType: .string)
        controller.trigger(target: .captureTemplate, slotTitle: "整理成模板", anchorFrame: .zero, presentPanel: false)
        await waitUntil { controller.phase == .readyTemplate }

        #expect(controller.draftTitle == "故障通报模板")
        #expect(controller.draftGroup == "沟通模板")
        #expect(controller.draftIsTemplate == true)
        #expect(controller.detectedTemplateVariables == ["服务名", "影响"])

        // Invalid field row (blank label + non-blank value) must block save and show message.
        controller.draftFields.append(SnippetField(label: "", value: "漏填字段名的值"))
        #expect(controller.saveTemplateToLibrary() == false)
        #expect(controller.statusMessage?.contains("字段名称") == true)
        #expect(library.items.isEmpty)

        // Open in full editor preserves structured draft.
        controller.draftFields.removeLast()
        controller.openDraftInFullEditor()
        #expect(callbacks.openedDrafts.count == 1)
        #expect(callbacks.openedDrafts.first?.title == "故障通报模板")
        #expect(callbacks.openedDrafts.first?.fields.count == 1)

        // Direct save persists to library with updatedAt stamped for weekly digest.
        #expect(controller.saveTemplateToLibrary() == true)
        #expect(library.items.count == 1)
        #expect(library.items.first?.title == "故障通报模板")
        #expect(library.items.first?.isTemplate == true)
        #expect(library.items.first?.updatedAt != nil)
    }

    @Test func appModelPresetPinAndLaunchAllSkipAIActions() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("TCubeAppModelAITests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let model = AppModel(store: ConfigurationStore(url: dir.appendingPathComponent("configuration.json")))
        var launchedAI: [AIActionTarget] = []
        var launchedBuiltIn: [BuiltInActionTarget] = []
        model.onAIAction = { target, _ in launchedAI.append(target) }
        model.onBuiltInAction = { target in launchedBuiltIn.append(target) }

        model.applyWorkFace(.communication, to: .front)
        #expect(model.configuration.group(for: .front).name == "沟通面")
        #expect(model.launchAll(in: .front) == 0)
        #expect(launchedAI.isEmpty)

        // Single slot click dispatches AI action cleanly.
        model.launch(slot: 0, face: .front)
        #expect(launchedAI == [.builtIn(.translate)])

        // Pin custom AI action onto another face alongside a regular built-in action.
        let customID = UUID()
        #expect(model.pinAIAction(.custom(customID), title: "故障通报", to: .right) == true)
        model.add(BuiltInActionTarget.clipboardHistory.item, to: .right)
        #expect(model.launchAll(in: .right) == 1)
        #expect(launchedBuiltIn == [.clipboardHistory])
        #expect(launchedAI == [.builtIn(.translate)])
    }
}

extension CubeAIActionTests {
    @Test func privateCopyIsNeverReadByCubeAndTruncationSurvivesRetry() async throws {
        let (dir, controller, _, _, board, transport, _) = try makeFixture()
        defer { try? FileManager.default.removeItem(at: dir) }
        let history = ClipboardHistoryModel(pasteboard: board, schedulesPolling: false)
        #expect(history.copyTextWithoutRecording("custom pairing secret"))
        controller.trigger(target: .builtIn(.translate), slotTitle: "", anchorFrame: .zero, presentPanel: false)
        #expect(controller.phase == .awaitingInput)
        #expect(controller.sourceText.isEmpty)
        controller.rereadClipboardAndRun()
        #expect(controller.phase == .awaitingInput)
        #expect(transport.callCount == 0)
        board.clearContents()
        board.setString(String(repeating: "字", count: 12_001), forType: .string)
        controller.rereadClipboardAndRun()
        await waitUntil { controller.phase == .readyText }
        controller.regenerate()
        #expect(controller.sourceWasTruncated)
        controller.sourceText = "修改后的原文"
        controller.runFromEditedSource()
        #expect(!controller.sourceWasTruncated)
        controller.dismiss()
    }
}

extension CubeAIActionTests {
    @Test func ollamaBadgeReportsActualDestinationAndPreservesCustomNames() throws {
        let fixture = try makeFixture(configured: false)
        defer { try? FileManager.default.removeItem(at: fixture.dir) }
        var profile = AIProviderPreset.ollama.makeDefaultProfile()
        try #require(fixture.assistant.saveProfile(profile, newAPIKey: "", clearAPIKey: false))
        #expect(fixture.controller.activeProfileBadge == "本机 · Ollama")
        profile.baseURL = "https://example.invalid/v1"
        try #require(fixture.assistant.saveProfile(profile, newAPIKey: "", clearAPIKey: false))
        #expect(fixture.controller.activeProfileBadge == "远端 · Ollama")
        profile.name = "工作站"
        try #require(fixture.assistant.saveProfile(profile, newAPIKey: "", clearAPIKey: false))
        #expect(fixture.controller.activeProfileBadge == "远端 · 工作站")
    }

    @Test func narrowSecondaryDisplayUsesFreeVerticalSpaceAndKeepsCardOnScreen() {
        let portrait = NSRect(x: -720, y: -180, width: 720, height: 1180)
        let main = NSRect(x: 0, y: 0, width: 1440, height: 900)
        for y in [-140, 800] {
            let cube = NSRect(x: -442, y: y, width: 164, height: 164)
            #expect(WindowPlacement.visibleScreen(for: cube, screens: [main, portrait]) == portrait)
            let card = CubeAIActionLayout.panelFrame(cubeFrame: cube, visibleFrame: portrait)
            #expect(portrait.contains(card))
            #expect(!cube.intersects(card))
            #expect(card.size == CubeAIActionLayout.defaultSize)
        }
        let compact = NSRect(x: -320, y: -300, width: 320, height: 300)
        let frame = CubeAIActionLayout.panelFrame(
            cubeFrame: NSRect(x: -200, y: -100, width: 64, height: 64), visibleFrame: compact)
        #expect(compact.contains(frame))
    }
}

extension CubeAIActionTests {
    @Test func workFacesReplaceOnlySelectedGroupAndNeverRunInBulk() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = ConfigurationStore(url: dir.appendingPathComponent("configuration.json"))
        try store.save(CubeConfiguration())
        let model = AppModel(store: store)
        defer { model.stopThemeCycle() }
        let untouched = model.configuration.group(for: .back)
        #expect(AIWorkFace.allCases.map(\.title) == ["办公面", "运维面", "写作面", "沟通面"])
        for preset in AIWorkFace.allCases {
            model.applyWorkFace(preset, to: .front)
            let saved = try store.load().group(for: .front)
            #expect(saved.name == preset.title)
            #expect(saved.slots.compactMap { $0.flatMap { AIActionTarget.match($0.url) } } == preset.actions)
            #expect(Set(preset.actions).count == 4)
            #expect(model.launchAll(in: .front) == 0)
            #expect(model.configuration.group(for: .back) == untouched)
        }
    }

    @Test func operationsCardsWaitForExplicitRunEvenAfterClipboardRefresh() throws {
        let (dir, controller, _, _, pasteboard, transport, _) = try makeFixture(configured: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        for action in [BuiltInAITextAction.analyzeLog, .incidentBrief] {
            pasteboard.clearContents()
            pasteboard.setString("Request timed out", forType: .string)
            controller.trigger(target: .builtIn(action), slotTitle: action.title, anchorFrame: .zero, presentPanel: false)
            #expect(controller.phase == .awaitingInput)
            #expect(controller.sourceText == "Request timed out")
            controller.rereadClipboardAndRun()
            #expect(controller.phase == .awaitingInput)
            #expect(transport.callCount == 0)
        }
    }
}
