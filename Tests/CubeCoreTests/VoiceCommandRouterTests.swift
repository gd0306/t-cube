import CubeCore
import Foundation
import Testing
import simd

struct VoiceCommandRouterTests {
    private func makeContext() throws -> (context: VoiceCommandContext, customActionID: UUID) {
        var config = CubeConfiguration()
        try config.replaceGroup(.right, name: "运维面", slots: AIWorkFace.operations.actions.map { $0.item() })
        try config.replaceGroup(.back, name: "沟通面", slots: AIWorkFace.communication.actions.map { $0.item() })
        try config.add(
            LauncherItem(url: URL(fileURLWithPath: "/Applications/Safari.app"), name: "Safari", kind: .application),
            to: .front
        )
        try config.add(
            LauncherItem(url: URL(string: "https://github.com")!, name: "GitHub", kind: .website),
            to: .front
        )
        let customID = UUID()
        let customActions = [
            AICustomTextAction(id: customID, title: "翻译日语", instruction: "将输入翻译为自然流畅的日语")
        ]
        return (VoiceCommandContext(configuration: config, customAIActions: customActions), customID)
    }

    @Test func holdGestureDistinguishesHoldClickAndDrag() {
        var gesture = VoiceHoldGesture(holdDuration: 0.4, movementTolerance: 5)

        // Disabled press does not arm
        #expect(gesture.beginPress(at: [100, 100], enabled: false) == nil)
        #expect(gesture.phase == .idle)

        // Quick click releases before timer fires
        let clickToken = gesture.beginPress(at: [100, 100], enabled: true)
        #expect(clickToken != nil)
        #expect(gesture.phase == .armed)
        #expect(gesture.endPress() == false)
        #expect(gesture.activateIfArmed(generation: clickToken!) == false)

        // Dragging cancels armed hold
        let dragToken = gesture.beginPress(at: [100, 100], enabled: true)
        #expect(gesture.pointerMoved(to: [102, 101]) == false)
        #expect(gesture.phase == .armed)
        #expect(gesture.pointerMoved(to: [108, 100]) == true)
        #expect(gesture.phase == .idle)
        #expect(gesture.activateIfArmed(generation: dragToken!) == false)

        // Stationary hold activates and releases as active
        let holdToken = gesture.beginPress(at: [50, 50], enabled: true)
        #expect(gesture.activateIfArmed(generation: holdToken!) == true)
        #expect(gesture.phase == .active)
        #expect(gesture.pointerMoved(to: [90, 90]) == false)
        #expect(gesture.endPress() == true)
        #expect(gesture.phase == .idle)
    }

    @Test func aiSettingsDecodesLegacyJSONWithVoiceControlEnabledByDefault() throws {
        let legacyJSON = """
        {
          "version": 1,
          "profiles": [],
          "clipboardArchiveEnabled": false,
          "autoCategorizeEnabled": false,
          "weeklyDigestSchedule": { "mode": "reminder", "weekday": 1, "hour": 20 },
          "customTextActions": []
        }
        """
        let decoded = try JSONDecoder().decode(AISettings.self, from: Data(legacyJSON.utf8))
        #expect(decoded.voiceControlEnabled == true)
        #expect(decoded.voiceAutoSubmitEnabled == false)

        var disabled = decoded
        disabled.voiceControlEnabled = false
        disabled.voiceAutoSubmitEnabled = true
        let encoded = try JSONEncoder().encode(disabled)
        let roundTripped = try JSONDecoder().decode(AISettings.self, from: encoded)
        #expect(roundTripped.voiceControlEnabled == false)
        #expect(roundTripped.voiceAutoSubmitEnabled == true)
    }

    @Test func localMatcherResolvesFacesBuiltInsAIActionsAndSlots() throws {
        let (context, customID) = try makeContext()

        #expect(VoiceCommandLocalMatcher.match(transcript: "打开运维面", context: context) == .expandFace(.right))
        #expect(VoiceCommandLocalMatcher.match(transcript: "帮我展开运维面一下", context: context) == .expandFace(.right))
        #expect(VoiceCommandLocalMatcher.match(transcript: "打开背面", context: context) == .expandFace(.back))

        #expect(VoiceCommandLocalMatcher.match(transcript: "打开剪切板", context: context) == .builtInAction(.clipboardHistory))
        #expect(VoiceCommandLocalMatcher.match(transcript: "看看剪贴板历史", context: context) == .builtInAction(.clipboardHistory))
        #expect(VoiceCommandLocalMatcher.match(transcript: "打开常用内容库", context: context) == .builtInAction(.contentLibrary))
        #expect(VoiceCommandLocalMatcher.match(transcript: "打开每周汇总", context: context) == .builtInAction(.weeklyDigest))
        #expect(VoiceCommandLocalMatcher.match(transcript: "隐藏立方体", context: context) == .builtInAction(.hideCube))

        #expect(VoiceCommandLocalMatcher.match(transcript: "打开中英互译", context: context) == .aiAction(.builtIn(.translate), title: "中英互译"))
        #expect(VoiceCommandLocalMatcher.match(transcript: "打开翻译功能", context: context) == .aiAction(.builtIn(.translate), title: "中英互译"))
        #expect(VoiceCommandLocalMatcher.match(transcript: "分析日志", context: context) == .aiAction(.builtIn(.analyzeLog), title: "分析日志"))
        #expect(VoiceCommandLocalMatcher.match(transcript: "翻译日语", context: context) == .aiAction(.custom(customID), title: "翻译日语"))

        #expect(VoiceCommandLocalMatcher.match(transcript: "打开 Safari", context: context) == .launchSlot(face: .front, slot: 0, itemName: "Safari"))
        #expect(VoiceCommandLocalMatcher.match(transcript: "打开GitHub", context: context) == .launchSlot(face: .front, slot: 1, itemName: "GitHub"))

        // Free-form clipboard instructions defer to AI router
        #expect(VoiceCommandLocalMatcher.match(transcript: "帮我把刚才复制的内容改成正式的英文邮件", context: context) == nil)
        #expect(VoiceCommandLocalMatcher.match(transcript: "把剪贴板里的报错信息翻译成中文并列出排查步骤", context: context) == nil)
    }

    @Test func aiPromptBuilderEncodesCatalogAndParsesAllRouteKinds() throws {
        let (context, customID) = try makeContext()
        let request = VoiceCommandPromptBuilder.routeRequest(transcript: "帮我把复制的内容改成周报", context: context)
        #expect(request.expectJSON == true)
        #expect(request.systemPrompt.contains("运维面"))
        #expect(request.systemPrompt.contains("Safari"))
        #expect(request.systemPrompt.contains(customID.uuidString))
        #expect(request.userPrompt.contains("帮我把复制的内容改成周报"))

        #expect(
            try VoiceCommandPromptBuilder.parseRouteResponse(#"{"kind":"expandFace","face":"right"}"#, context: context)
                == .expandFace(.right)
        )
        #expect(
            try VoiceCommandPromptBuilder.parseRouteResponse(#"{"kind":"launchSlot","face":"front","slot":1}"#, context: context)
                == .launchSlot(face: .front, slot: 1, itemName: "GitHub")
        )
        #expect(
            try VoiceCommandPromptBuilder.parseRouteResponse(#"{"kind":"builtInAction","action":"clipboardHistory"}"#, context: context)
                == .builtInAction(.clipboardHistory)
        )
        #expect(
            try VoiceCommandPromptBuilder.parseRouteResponse(#"{"kind":"aiAction","aiKind":"builtIn","id":"translate"}"#, context: context)
                == .aiAction(.builtIn(.translate), title: "中英互译")
        )
        #expect(
            try VoiceCommandPromptBuilder.parseRouteResponse(#"{"kind":"aiAction","aiKind":"custom","id":"\#(customID.uuidString)"}"#, context: context)
                == .aiAction(.custom(customID), title: "翻译日语")
        )
        #expect(
            try VoiceCommandPromptBuilder.parseRouteResponse(#"{"kind":"adHocClipboardAI","title":"改写英文邮件","instruction":"将输入文本改写为正式商务英文邮件"}"#, context: context)
                == .adHocClipboardAI(instruction: "将输入文本改写为正式商务英文邮件", title: "改写英文邮件")
        )
        #expect(
            try VoiceCommandPromptBuilder.parseRouteResponse(#"{"kind":"unsupported","reason":"无法调整系统音量"}"#, context: context)
                == .unsupported(reason: "无法调整系统音量")
        )

        // Reject invalid slots and unknown custom IDs
        #expect(throws: AIError.self) {
            _ = try VoiceCommandPromptBuilder.parseRouteResponse(#"{"kind":"launchSlot","face":"front","slot":3}"#, context: context)
        }
        #expect(throws: AIError.self) {
            _ = try VoiceCommandPromptBuilder.parseRouteResponse(#"{"kind":"aiAction","aiKind":"custom","id":"\#(UUID().uuidString)"}"#, context: context)
        }
    }

    @Test func speechEndDetectorCommitsAfterQuietPauseAndHandlesNoiseOrSilence() {
        var detector = VoiceSpeechEndDetector(
            quietCommitDelay: 1.1,
            stagnantCommitDelay: 1.8,
            speechLevelThreshold: 0.08,
            initialSilenceTimeout: 10.0
        )
        detector.reset(at: 0)

        // Never commits before any transcript arrives; times out after initialSilenceTimeout
        #expect(detector.evaluate(at: 3.0) == .waiting)
        #expect(detector.evaluate(at: 10.0) == .idleTimeout)

        // Transcript arrives and speaker pauses quietly -> countdown -> commit
        detector.reset(at: 10.0)
        detector.recordTranscript("打开运维面", at: 10.4)
        detector.recordAudioLevel(0.25, at: 10.4)
        #expect(detector.evaluate(at: 10.6) == .waiting)
        if case .countdown(let progress) = detector.evaluate(at: 11.0) {
            #expect(progress > 0.4 && progress < 0.7)
        } else {
            Issue.record("Expected countdown while speaker pauses")
        }

        // Speaker continues speaking -> resets pause timer
        detector.recordAudioLevel(0.20, at: 11.2)
        #expect(detector.evaluate(at: 11.4) == .waiting)

        // Quiet again for 1.1s -> commits automatically
        #expect(detector.evaluate(at: 12.35) == .commit)

        // Continuous ambient background noise (high level) still commits once transcript stagnates for 1.8s
        detector.reset(at: 20.0)
        detector.recordTranscript("打开剪切板", at: 20.2)
        detector.recordAudioLevel(0.15, at: 21.0)
        detector.recordAudioLevel(0.15, at: 21.6)
        #expect(detector.evaluate(at: 22.05) == .commit)
    }

    @Test func clipboardPredictorInfersLogEnglishTasksTemplatesAndMasksSecrets() throws {
        #expect(VoiceClipboardPredictor.predict(clipboardText: "   \n ") == nil)

        let logPrediction = try #require(VoiceClipboardPredictor.predict(clipboardText: """
        2026-12-23 18:10:01 ERROR [gateway] HTTP 502 Bad Gateway upstream timeout
        Traceback: connection reset by peer
        """))
        #expect(logPrediction.categoryBadge == "日志 / 报错")
        #expect(logPrediction.isSensitive == false)
        #expect(logPrediction.suggestions.first?.action == .aiAction(.builtIn(.analyzeLog), title: "分析日志"))

        let englishPrediction = try #require(VoiceClipboardPredictor.predict(
            clipboardText: "Please review the attached architecture document before Friday afternoon."
        ))
        #expect(englishPrediction.categoryBadge == "英文文本")
        #expect(englishPrediction.suggestions.first?.action == .aiAction(.builtIn(.translate), title: "中英互译"))

        let taskPrediction = try #require(VoiceClipboardPredictor.predict(
            clipboardText: "会议纪要：本周五前完成发布验收，负责人张三，下一步跟进监控告警。"
        ))
        #expect(taskPrediction.categoryBadge == "沟通 / 纪要")
        #expect(taskPrediction.suggestions.first?.action == .aiAction(.builtIn(.extractActions), title: "提取待办"))

        let templatePrediction = try #require(VoiceClipboardPredictor.predict(clipboardText: """
        公司抬头：星穹科技有限公司
        税号：91110108MA000000XX
        地址：北京市海淀区中关村大街 1 号
        """))
        #expect(templatePrediction.categoryBadge == "结构化 / 模板")
        #expect(templatePrediction.suggestions.first?.action == .aiAction(.captureTemplate, title: "整理成模板"))

        let secretPrediction = try #require(VoiceClipboardPredictor.predict(
            clipboardText: "OPENAI_API_KEY=sk-1234567890abcdef1234567890abcdef"
        ))
        #expect(secretPrediction.isSensitive == true)
        #expect(secretPrediction.previewText == nil)
    }
}
