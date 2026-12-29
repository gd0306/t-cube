import AppKit
@preconcurrency import AVFoundation
import CubeCore
import Foundation
@preconcurrency import Speech
import Testing
@testable import TCubeHost

@MainActor
private final class MockVoiceSpeechEngine: VoiceSpeechCapturing {
    var errorToThrow: Error?
    var partialTranscript = ""
    var finalTranscript = ""
    private(set) var startCount = 0
    private(set) var finishCount = 0
    private(set) var cancelCount = 0

    func startCapture(
        onPartialTranscript: @escaping @MainActor (String) -> Void,
        onAudioLevel: @escaping @MainActor (Float) -> Void
    ) async throws {
        startCount += 1
        if let errorToThrow {
            throw errorToThrow
        }
        onAudioLevel(0.45)
        if !partialTranscript.isEmpty {
            onPartialTranscript(partialTranscript)
        }
    }

    func finishCapture() async -> String {
        finishCount += 1
        return finalTranscript
    }

    func cancelCapture() {
        cancelCount += 1
    }
}

private final class MockVoiceTransport: AIChatTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var replies: [String]
    private(set) var callCount = 0

    init(replies: [String]) {
        self.replies = replies
    }

    func send(profile: AIProviderProfile, apiKey: String?, request: AIChatRequest) async throws -> AIChatResponse {
        let reply = lock.withLock {
            callCount += 1
            if replies.count > 1 { return replies.removeFirst() }
            return replies.first ?? ""
        }
        return AIChatResponse(text: reply, model: profile.model)
    }
}

@MainActor
@Suite(.serialized)
struct VoiceCommandIntegrationTests {
    private func waitUntil(timeoutMs: Int = 2000, condition: @MainActor () -> Bool) async {
        let deadline = Date().addingTimeInterval(Double(timeoutMs) / 1000)
        while !condition() && Date() < deadline {
            try? await Task.sleep(for: .milliseconds(15))
        }
    }

    private func makeFixture(
        configuredAI: Bool = true,
        replies: [String] = []
    ) throws -> (
        dir: URL,
        appModel: AppModel,
        aiAssistant: AIAssistantModel,
        cubeAIAction: CubeAIActionController,
        voiceController: VoiceCommandController,
        speech: MockVoiceSpeechEngine,
        transport: MockVoiceTransport,
        pasteboard: NSPasteboard
    ) {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("TCubeVoiceTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)

        let appModel = AppModel(store: ConfigurationStore(url: dir.appendingPathComponent("configuration.json")))
        appModel.applyWorkFace(.operations, to: .right)

        let pasteboard = NSPasteboard(name: NSPasteboard.Name("tcube-voice-\(UUID().uuidString)"))
        let history = ClipboardHistoryModel(pasteboard: pasteboard, schedulesPolling: false)
        let library = SnippetLibraryModel(store: SnippetStore(url: dir.appendingPathComponent("content-library.json")))
        let transport = MockVoiceTransport(replies: replies)
        let aiAssistant = AIAssistantModel(
            settingsStore: AISettingsStore(url: dir.appendingPathComponent("ai-settings.json")),
            credentialsStore: AICredentialsStore(url: dir.appendingPathComponent("ai-credentials.json")),
            archiveStore: ClipboardArchiveStore(url: dir.appendingPathComponent("clipboard-archive.json")),
            digestStore: WeeklyDigestStore(url: dir.appendingPathComponent("weekly-digests.json")),
            transport: transport,
            history: history,
            library: library,
            schedulesTimers: false
        )
        if configuredAI {
            let profile = AIProviderPreset.deepseek.makeDefaultProfile()
            #expect(aiAssistant.saveProfile(profile, newAPIKey: "sk-voice-test-1234", clearAPIKey: false))
        }

        let cubeAIAction = CubeAIActionController(
            aiAssistant: aiAssistant,
            library: library,
            pasteboard: pasteboard
        )
        let speech = MockVoiceSpeechEngine()
        let voiceController = VoiceCommandController(
            appModel: appModel,
            aiAssistant: aiAssistant,
            speechEngine: speech,
            pasteboard: pasteboard,
            autoDismissDelay: .seconds(10),
            registersSystemHotKeys: false
        )
        return (dir, appModel, aiAssistant, cubeAIAction, voiceController, speech, transport, pasteboard)
    }

    @Test func localVoiceCommandsExecuteImmediatelyWithoutCallingAI() async throws {
        let fixture = try makeFixture(configuredAI: false)
        defer { fixture.voiceController.stop(); fixture.cubeAIAction.stop(); try? FileManager.default.removeItem(at: fixture.dir) }

        var executed: [VoiceCommandAction] = []
        fixture.voiceController.onExecuteAction = { executed.append($0) }
        fixture.speech.finalTranscript = "打开运维面"

        fixture.voiceController.beginListening(anchorFrame: NSRect(x: 200, y: 200, width: 164, height: 164), presentPanel: false)
        await waitUntil {
            if case .listening = fixture.voiceController.phase { return true }
            return false
        }
        fixture.voiceController.finishListening()
        await waitUntil { !executed.isEmpty }

        #expect(executed == [.expandFace(.right)])
        #expect(fixture.transport.callCount == 0)
    }

    @Test func freeformClipboardVoiceInstructionRoutesThroughAIAndRespectsSensitiveGuard() async throws {
        let fixture = try makeFixture(
            configuredAI: true,
            replies: [
                #"{"kind":"adHocClipboardAI","title":"改写商务英文","instruction":"将输入文本改写为礼貌简洁的英文邮件"}"#,
                "Hello team, please find the updated schedule attached."
            ]
        )
        defer { fixture.voiceController.stop(); fixture.cubeAIAction.stop(); try? FileManager.default.removeItem(at: fixture.dir) }

        fixture.pasteboard.clearContents()
        fixture.pasteboard.setString("大家好，更新后的排期已经整理好了，请查收。", forType: .string)

        fixture.voiceController.onExecuteAction = { action in
            if case .adHocClipboardAI(let instruction, let title) = action {
                fixture.cubeAIAction.triggerAdHoc(
                    instruction: instruction,
                    title: title,
                    anchorFrame: NSRect(x: 200, y: 200, width: 164, height: 164),
                    presentPanel: false
                )
            }
        }
        fixture.speech.finalTranscript = "帮我把刚才复制的内容改成礼貌简洁的英文邮件"
        fixture.voiceController.beginListening(anchorFrame: NSRect(x: 200, y: 200, width: 164, height: 164), presentPanel: false)
        await waitUntil {
            if case .listening = fixture.voiceController.phase { return true }
            return false
        }
        fixture.voiceController.finishListening()
        await waitUntil { fixture.cubeAIAction.phase == .readyText }

        #expect(fixture.cubeAIAction.actionTitle == "改写商务英文")
        #expect(fixture.cubeAIAction.resultText == "Hello team, please find the updated schedule attached.")
        #expect(fixture.transport.callCount == 2)

        // Sensitive clipboard content must pause for confirmation even via voice ad-hoc action
        fixture.pasteboard.clearContents()
        fixture.pasteboard.setString("OPENAI_API_KEY=sk-1234567890abcdef1234567890abcdef", forType: .string)
        fixture.cubeAIAction.triggerAdHoc(
            instruction: "总结这段配置",
            title: "总结配置",
            anchorFrame: NSRect(x: 200, y: 200, width: 164, height: 164),
            presentPanel: false
        )
        #expect(fixture.cubeAIAction.phase == .confirmingSensitive)
        #expect(fixture.transport.callCount == 2)
    }

    @Test func permissionDeniedShowsPrivacySettingsAction() async throws {
        let fixture = try makeFixture(configuredAI: false)
        defer { fixture.voiceController.stop(); try? FileManager.default.removeItem(at: fixture.dir) }

        fixture.speech.errorToThrow = VoiceCaptureError.microphoneDenied
        fixture.voiceController.beginListening(anchorFrame: NSRect(x: 200, y: 200, width: 164, height: 164), presentPanel: false)
        await waitUntil {
            if case .permissionDenied = fixture.voiceController.phase { return true }
            return false
        }
        if case .permissionDenied(_, let url) = fixture.voiceController.phase {
            #expect(url?.absoluteString.contains("Privacy_Microphone") == true)
        } else {
            Issue.record("Expected permissionDenied phase")
        }
    }

    @Test func unconfiguredAIShowsNeedsConfigForFreeformTranscript() async throws {
        let fixture = try makeFixture(configuredAI: false)
        defer { fixture.voiceController.stop(); try? FileManager.default.removeItem(at: fixture.dir) }

        fixture.speech.finalTranscript = "把刚才复制的话总结成三点发给客户"
        fixture.voiceController.beginListening(anchorFrame: NSRect(x: 200, y: 200, width: 164, height: 164), presentPanel: false)
        await waitUntil {
            if case .listening = fixture.voiceController.phase { return true }
            return false
        }
        fixture.voiceController.finishListening()
        await waitUntil {
            if case .needsAIConfig = fixture.voiceController.phase { return true }
            return false
        }
        #expect(fixture.voiceController.phase == .needsAIConfig(transcript: "把刚才复制的话总结成三点发给客户"))
    }

    @Test func cubeViewLongPressActivatesVoiceWithoutTriggeringClickOrDrag() async throws {
        _ = NSApplication.shared
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = ConfigurationStore(url: directory.appendingPathComponent("configuration.json"))
        let model = AppModel(store: store)
        let view = CubeView(model: model)
        view.voiceHoldDuration = 0.08
        view.voiceHoldEnabledProvider = { true }

        let window = NSPanel(contentRect: NSRect(x: 200, y: 200, width: 164, height: 164), styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = view
        window.orderFrontRegardless()
        defer { window.orderOut(nil) }
        try await Task.sleep(for: .milliseconds(120))

        var started = 0
        var ended = 0
        var expanded = 0
        view.voiceHoldStarted = { started += 1 }
        view.voiceHoldEnded = { ended += 1 }
        view.faceRequested = { _, _ in expanded += 1 }

        let center = CGPoint(x: 82, y: 82)
        let down = try #require(NSEvent.mouseEvent(with: .leftMouseDown, location: center, modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: 1))
        let up = try #require(NSEvent.mouseEvent(with: .leftMouseUp, location: center, modifierFlags: [], timestamp: 0.2, windowNumber: window.windowNumber, context: nil, eventNumber: 2, clickCount: 1, pressure: 0))

        view.mouseDown(with: down)
        for _ in 0..<150 {
            if started == 1 { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(started == 1)
        #expect(ended == 0)

        view.mouseUp(with: up)
        #expect(ended == 1)
        #expect(expanded == 0)

        // Control + left press (moveOnly) must not trigger voice hold
        let startOrigin = window.frame.origin
        view.beginPrimaryDrag(atScreenPoint: NSPoint(x: startOrigin.x + 82, y: startOrigin.y + 82), moveOnly: true)
        try await Task.sleep(for: .milliseconds(160))
        #expect(started == 1)
        view.cancelPrimaryDrag()
    }

    @Test func audioTapBlockExecutesSafelyOnBackgroundRealtimeQueue() async throws {
        @MainActor final class LevelCollector {
            var levels: [Float] = []
        }
        final class UncheckedTapInvocation: @unchecked Sendable {
            let block: AVAudioNodeTapBlock
            let buffer: AVAudioPCMBuffer
            let time: AVAudioTime
            init(block: @escaping AVAudioNodeTapBlock, buffer: AVAudioPCMBuffer, time: AVAudioTime) {
                self.block = block
                self.buffer = buffer
                self.time = time
            }
            func invoke() { block(buffer, time) }
        }

        let format = try #require(AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 1))
        let buffer = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 512))
        buffer.frameLength = 512
        if let samples = buffer.floatChannelData?[0] {
            for i in 0..<512 {
                samples[i] = 0.12
            }
        }
        let time = AVAudioTime(sampleTime: 0, atRate: 44_100)
        let request = SFSpeechAudioBufferRecognitionRequest()

        let collector = LevelCollector()
        let tapBlock = VoiceAudioBridge.makeTapBlock(request: request) { level in
            Task { @MainActor in
                collector.levels.append(level)
            }
        }
        let invocation = UncheckedTapInvocation(block: tapBlock, buffer: buffer, time: time)

        // Invoke off the main actor just like AVAudioEngine's RealtimeMessenger.mServiceQueue.
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                invocation.invoke()
                continuation.resume()
            }
        }

        await waitUntil { !collector.levels.isEmpty }
        #expect(collector.levels.count == 1)
        #expect(collector.levels[0] > 0.4)
    }

    @Test func handsFreeListeningCommitsOnReturnAndCancelsOnEscape() async throws {
        let fixture = try makeFixture(configuredAI: false)
        defer { fixture.voiceController.stop(); fixture.cubeAIAction.stop(); try? FileManager.default.removeItem(at: fixture.dir) }

        var executed: [VoiceCommandAction] = []
        fixture.voiceController.onExecuteAction = { executed.append($0) }
        fixture.speech.finalTranscript = "打开剪切板"

        // 1. Long-press starts listening; releasing mouse button calls focusForKeyboard and keeps listening alive
        fixture.voiceController.beginListening(anchorFrame: NSRect(x: 200, y: 200, width: 164, height: 164), presentPanel: true)
        await waitUntil {
            if case .listening = fixture.voiceController.phase { return true }
            return false
        }
        fixture.voiceController.focusForKeyboard()
        #expect(fixture.voiceController.isActive == true)
        #expect(executed.isEmpty)

        // 2. Pressing Return executes the spoken command
        let panel = try #require(NSApp.windows.compactMap { $0 as? VoiceCommandPanel }.first)
        let returnEvent = try #require(NSEvent.keyEvent(
            with: .keyDown,
            location: .zero,
            modifierFlags: [],
            timestamp: 0,
            windowNumber: panel.windowNumber,
            context: nil,
            characters: "\r",
            charactersIgnoringModifiers: "\r",
            isARepeat: false,
            keyCode: 36
        ))
        panel.sendEvent(returnEvent)
        await waitUntil { !executed.isEmpty }
        #expect(executed == [.builtInAction(.clipboardHistory)])

        // 3. Pressing Escape cancels an active listening session without executing
        fixture.voiceController.beginListening(anchorFrame: NSRect(x: 200, y: 200, width: 164, height: 164), presentPanel: true)
        await waitUntil {
            if case .listening = fixture.voiceController.phase { return true }
            return false
        }
        let escEvent = try #require(NSEvent.keyEvent(
            with: .keyDown,
            location: .zero,
            modifierFlags: [],
            timestamp: 0,
            windowNumber: panel.windowNumber,
            context: nil,
            characters: "\u{1B}",
            charactersIgnoringModifiers: "\u{1B}",
            isARepeat: false,
            keyCode: 53
        ))
        panel.sendEvent(escEvent)
        #expect(fixture.voiceController.phase == .idle)
        #expect(executed.count == 1)
    }

    @Test func automaticEndOfSpeechPauseRespectsSettingAndWaitsByDefault() async throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("TCubeVoiceAutoCommit-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let appModel = AppModel(store: ConfigurationStore(url: dir.appendingPathComponent("configuration.json")))
        appModel.applyWorkFace(.operations, to: .right)
        let pasteboard = NSPasteboard(name: NSPasteboard.Name("tcube-voice-auto-\(UUID().uuidString)"))
        let history = ClipboardHistoryModel(pasteboard: pasteboard, schedulesPolling: false)
        let library = SnippetLibraryModel(store: SnippetStore(url: dir.appendingPathComponent("content-library.json")))
        let aiAssistant = AIAssistantModel(
            settingsStore: AISettingsStore(url: dir.appendingPathComponent("ai-settings.json")),
            credentialsStore: AICredentialsStore(url: dir.appendingPathComponent("ai-credentials.json")),
            archiveStore: ClipboardArchiveStore(url: dir.appendingPathComponent("clipboard-archive.json")),
            digestStore: WeeklyDigestStore(url: dir.appendingPathComponent("weekly-digests.json")),
            transport: MockVoiceTransport(replies: []),
            history: history,
            library: library,
            schedulesTimers: false
        )

        let speech = MockVoiceSpeechEngine()
        speech.partialTranscript = "打开运维面"
        speech.finalTranscript = "打开运维面"

        let controller = VoiceCommandController(
            appModel: appModel,
            aiAssistant: aiAssistant,
            speechEngine: speech,
            autoDismissDelay: .seconds(10),
            endDetector: VoiceSpeechEndDetector(
                quietCommitDelay: 0.18,
                stagnantCommitDelay: 0.35,
                speechLevelThreshold: 0.08,
                initialSilenceTimeout: 5.0
            ),
            registersSystemHotKeys: false
        )
        defer { controller.stop() }

        var executed: [VoiceCommandAction] = []
        controller.onExecuteAction = { executed.append($0) }

        // Default (voiceAutoSubmitEnabled == false): never cuts off the speaker automatically
        #expect(aiAssistant.settings.voiceAutoSubmitEnabled == false)
        controller.beginListening(anchorFrame: NSRect(x: 200, y: 200, width: 164, height: 164), presentPanel: false)
        try await Task.sleep(for: .milliseconds(450))
        #expect(executed.isEmpty)
        #expect(controller.isActive == true)
        controller.cancelListening()

        // When explicitly enabled in settings, quiet pause commits automatically
        aiAssistant.setVoiceAutoSubmitEnabled(true)
        controller.beginListening(anchorFrame: NSRect(x: 200, y: 200, width: 164, height: 164), presentPanel: false)
        await waitUntil(timeoutMs: 2500) { !executed.isEmpty }
        #expect(executed == [.expandFace(.right)])
    }

    @Test func voiceControllerPredictsClipboardSuggestionsAndExecutesOnClick() async throws {
        let fixture = try makeFixture(configuredAI: true)
        defer { fixture.voiceController.stop(); fixture.cubeAIAction.stop(); try? FileManager.default.removeItem(at: fixture.dir) }

        fixture.pasteboard.clearContents()
        fixture.pasteboard.setString("Please translate this weekly release summary into concise Chinese.", forType: .string)

        var executed: [VoiceCommandAction] = []
        fixture.voiceController.onExecuteAction = { executed.append($0) }

        fixture.voiceController.beginListening(anchorFrame: NSRect(x: 200, y: 200, width: 164, height: 164), presentPanel: false)
        await waitUntil {
            if case .listening = fixture.voiceController.phase { return true }
            return false
        }

        let prediction = try #require(fixture.voiceController.clipboardPrediction)
        #expect(prediction.categoryBadge == "英文文本")
        let firstSuggestion = try #require(prediction.suggestions.first)
        #expect(firstSuggestion.action == .aiAction(.builtIn(.translate), title: "中英互译"))

        fixture.voiceController.executeSuggestion(firstSuggestion)
        #expect(executed == [.aiAction(.builtIn(.translate), title: "中英互译")])
        #expect(fixture.speech.cancelCount >= 1)
    }
}
