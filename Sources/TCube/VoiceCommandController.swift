import AppKit
import Carbon
import CubeCore
import SwiftUI

/// Temporarily captures bare Return / Keypad Enter / Escape at the system level while
/// voice input is active, so the user never has to click the HUD panel before pressing Return.
/// Releases every hotkey immediately when invalidated or deallocated.
private final class VoiceHotKeySession: @unchecked Sendable {
    private static let signature: OSType = 0x54435643 // "TCVC"
    private var handler: EventHandlerRef?
    private var hotKeys: [EventHotKeyRef] = []
    private let onConfirm: @MainActor () -> Void
    private let onCancel: @MainActor () -> Void

    init(onConfirm: @escaping @MainActor () -> Void, onCancel: @escaping @MainActor () -> Void) {
        self.onConfirm = onConfirm
        self.onCancel = onCancel
        install()
    }

    deinit {
        invalidate()
    }

    private func install() {
        var event = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let context = Unmanaged.passUnretained(self).toOpaque()
        let status = InstallEventHandler(GetApplicationEventTarget(), { _, event, context in
            var received = EventHotKeyID()
            guard let event,
                  GetEventParameter(
                    event,
                    EventParamName(kEventParamDirectObject),
                    EventParamType(typeEventHotKeyID),
                    nil,
                    MemoryLayout<EventHotKeyID>.size,
                    nil,
                    &received
                  ) == noErr,
                  received.signature == VoiceHotKeySession.signature,
                  let context else {
                return OSStatus(eventNotHandledErr)
            }
            let session = Unmanaged<VoiceHotKeySession>.fromOpaque(context).takeUnretainedValue()
            switch received.id {
            case 1, 2:
                MainActor.assumeIsolated { session.onConfirm() }
                return noErr
            case 3:
                MainActor.assumeIsolated { session.onCancel() }
                return noErr
            default:
                return OSStatus(eventNotHandledErr)
            }
        }, 1, &event, context, &handler)
        guard status == noErr else { return }

        let bindings: [(UInt32, Int)] = [
            (1, kVK_Return),
            (2, kVK_ANSI_KeypadEnter),
            (3, kVK_Escape)
        ]
        for (id, keyCode) in bindings {
            var ref: EventHotKeyRef?
            let hotKeyID = EventHotKeyID(signature: Self.signature, id: id)
            if RegisterEventHotKey(UInt32(keyCode), 0, hotKeyID, GetApplicationEventTarget(), 0, &ref) == noErr,
               let ref {
                hotKeys.append(ref)
            }
        }
    }

    func invalidate() {
        for ref in hotKeys {
            UnregisterEventHotKey(ref)
        }
        hotKeys.removeAll()
        if let handler {
            RemoveEventHandler(handler)
            self.handler = nil
        }
    }
}

enum VoiceCommandHUDLayout {
    static let defaultSize = NSSize(width: 328, height: 128)
    static let expandedSize = NSSize(width: 356, height: 186)
    static let gap: CGFloat = 12
    static let margin: CGFloat = 12

    static func panelFrame(
        cubeFrame: NSRect,
        visibleFrame: NSRect,
        panelSize: NSSize = defaultSize
    ) -> NSRect {
        let width = min(panelSize.width, max(1, visibleFrame.width - margin * 2))
        let height = min(panelSize.height, max(1, visibleFrame.height - margin * 2))
        let minX = visibleFrame.minX + margin
        let maxX = visibleFrame.maxX - width - margin
        let minY = visibleFrame.minY + margin
        let maxY = visibleFrame.maxY - height - margin

        // Prefer directly above the cube so the cube stays centered and unobstructed under the cursor.
        let idealX = max(minX, min(cubeFrame.midX - width / 2, maxX))
        let aboveY = cubeFrame.maxY + gap
        let belowY = cubeFrame.minY - gap - height
        let y: CGFloat
        if aboveY <= maxY {
            y = aboveY
        } else if belowY >= minY {
            y = belowY
        } else {
            y = max(minY, min(cubeFrame.midY - height / 2, maxY))
        }
        return NSRect(x: round(idealX), y: round(y), width: round(width), height: round(height))
    }
}

final class VoiceCommandPanel: NSPanel {
    var confirm: (() -> Void)?
    var escape: (() -> Void)?

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    override func cancelOperation(_ sender: Any?) {
        escape?()
    }

    override func sendEvent(_ event: NSEvent) {
        if event.type == .keyDown {
            let modifiers = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            if event.keyCode == 53 {
                escape?()
                return
            }
            if (event.keyCode == 36 || event.keyCode == 76), modifiers.isEmpty {
                confirm?()
                return
            }
        }
        super.sendEvent(event)
    }
}

@MainActor
final class VoiceCommandController: ObservableObject {
    enum Phase: Equatable {
        case idle
        case requestingPermission
        case listening(transcript: String, audioLevel: Float, autoCommitProgress: Double = 0)
        case routing(transcript: String)
        case executed(summary: String, transcript: String)
        case needsAIConfig(transcript: String)
        case permissionDenied(message: String, settingsURL: URL?)
        case error(message: String)
    }

    @Published private(set) var phase: Phase = .idle
    @Published private(set) var clipboardPrediction: VoiceClipboardPrediction?
    @Published var isDark = false

    var onExecuteAction: ((VoiceCommandAction) -> Void)?
    var onOpenAISettings: (() -> Void)?

    var isVisible: Bool { panel?.isVisible == true }
    var autoSubmitEnabled: Bool { aiAssistant.settings.voiceAutoSubmitEnabled }
    var isActive: Bool {
        switch phase {
        case .requestingPermission, .listening, .routing:
            true
        default:
            false
        }
    }

    private let appModel: AppModel
    private let aiAssistant: AIAssistantModel
    private let speechEngine: any VoiceSpeechCapturing
    private let pasteboard: NSPasteboard
    private let autoDismissDelay: Duration
    private let endDetectorConfig: VoiceSpeechEndDetector
    private let nowProvider: () -> TimeInterval
    private let registersSystemHotKeys: Bool

    private var panel: VoiceCommandPanel?
    private var glassView: NSVisualEffectView?
    private var hostingView: NSView?
    private var keyMonitor: Any?
    private var hotKeySession: VoiceHotKeySession?
    private var activeTask: Task<Void, Never>?
    private var pauseMonitorTask: Task<Void, Never>?
    private var dismissTask: Task<Void, Never>?
    private var endDetector: VoiceSpeechEndDetector
    private var sessionGeneration: UInt64 = 0
    private var currentTranscript = ""

    init(
        appModel: AppModel,
        aiAssistant: AIAssistantModel,
        speechEngine: any VoiceSpeechCapturing = AppleSpeechCaptureEngine(),
        pasteboard: NSPasteboard = .general,
        autoDismissDelay: Duration = .milliseconds(1450),
        endDetector: VoiceSpeechEndDetector = VoiceSpeechEndDetector(),
        nowProvider: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
        registersSystemHotKeys: Bool = true
    ) {
        self.appModel = appModel
        self.aiAssistant = aiAssistant
        self.speechEngine = speechEngine
        self.pasteboard = pasteboard
        self.autoDismissDelay = autoDismissDelay
        self.endDetectorConfig = endDetector
        self.endDetector = endDetector
        self.nowProvider = nowProvider
        self.registersSystemHotKeys = registersSystemHotKeys
    }

    func beginListening(anchorFrame: NSRect, presentPanel: Bool = true) {
        guard aiAssistant.settings.voiceControlEnabled else { return }
        dismissTask?.cancel()
        dismissTask = nil
        pauseMonitorTask?.cancel()
        pauseMonitorTask = nil
        activeTask?.cancel()
        activeTask = nil
        sessionGeneration &+= 1
        let generation = sessionGeneration
        currentTranscript = ""
        clipboardPrediction = predictFromClipboard()
        endDetector = endDetectorConfig
        endDetector.reset(at: nowProvider())

        phase = .requestingPermission
        if presentPanel {
            showPanel(anchorFrame: anchorFrame)
        }
        installKeyMonitor()

        activeTask = Task { [weak self] in
            guard let self else { return }
            do {
                try await self.speechEngine.startCapture(
                    onPartialTranscript: { [weak self] text in
                        guard let self, self.sessionGeneration == generation else { return }
                        self.currentTranscript = text
                        self.endDetector.recordTranscript(text, at: self.nowProvider())
                        if case .listening(_, let level, _) = self.phase {
                            self.phase = .listening(transcript: text, audioLevel: level, autoCommitProgress: 0)
                        } else if self.phase == .requestingPermission {
                            self.phase = .listening(transcript: text, audioLevel: 0.12, autoCommitProgress: 0)
                        }
                    },
                    onAudioLevel: { [weak self] level in
                        guard let self, self.sessionGeneration == generation else { return }
                        self.endDetector.recordAudioLevel(level, at: self.nowProvider())
                        if case .listening(let text, _, let progress) = self.phase {
                            let nextProgress = level >= self.endDetector.speechLevelThreshold ? 0 : progress
                            self.phase = .listening(transcript: text, audioLevel: level, autoCommitProgress: nextProgress)
                        }
                    }
                )
                guard !Task.isCancelled, self.sessionGeneration == generation else {
                    self.speechEngine.cancelCapture()
                    return
                }
                self.endDetector.reset(at: self.nowProvider())
                if !self.currentTranscript.isEmpty {
                    self.endDetector.recordTranscript(self.currentTranscript, at: self.nowProvider())
                }
                self.phase = .listening(transcript: self.currentTranscript, audioLevel: 0.08, autoCommitProgress: 0)
                if self.autoSubmitEnabled {
                    self.startPauseMonitor(generation: generation)
                }
            } catch let error as VoiceCaptureError {
                guard self.sessionGeneration == generation else { return }
                self.removeKeyMonitor()
                if let url = error.privacySettingsURL {
                    self.phase = .permissionDenied(message: error.localizedDescription, settingsURL: url)
                } else {
                    self.phase = .error(message: error.localizedDescription)
                    self.scheduleAutoDismiss(after: .seconds(3))
                }
            } catch {
                guard self.sessionGeneration == generation else { return }
                self.removeKeyMonitor()
                self.phase = .error(message: "语音启动失败：\(error.localizedDescription)")
                self.scheduleAutoDismiss(after: .seconds(3))
            }
        }
    }

    /// Called when the user releases the primary mouse button after long-press activation.
    /// Keeps listening active hands-free and activates the voice panel so Return/Esc work immediately
    /// without needing to click the panel first.
    func focusForKeyboard() {
        guard isActive, let panel, panel.isVisible else { return }
        NSApp.activate(ignoringOtherApps: true)
        panel.orderFrontRegardless()
        panel.makeKeyAndOrderFront(nil)
        let generation = sessionGeneration
        DispatchQueue.main.async { [weak self, weak panel] in
            guard let self, let panel, self.sessionGeneration == generation, self.isActive, panel.isVisible else { return }
            NSApp.activate(ignoringOtherApps: true)
            panel.makeKeyAndOrderFront(nil)
        }
    }

    func finishListening() {
        guard phase == .requestingPermission || isListeningPhase else { return }
        pauseMonitorTask?.cancel()
        pauseMonitorTask = nil
        removeSystemHotKeys()
        let generation = sessionGeneration
        activeTask?.cancel()
        activeTask = Task { [weak self] in
            guard let self else { return }
            let finalized = await self.speechEngine.finishCapture()
            guard !Task.isCancelled, self.sessionGeneration == generation else { return }
            let transcript = finalized.isEmpty
                ? self.currentTranscript.trimmingCharacters(in: .whitespacesAndNewlines)
                : finalized
            await self.routeAndExecute(transcript: transcript, generation: generation)
        }
    }

    func executeSuggestion(_ suggestion: VoiceClipboardSuggestion) {
        sessionGeneration &+= 1
        let generation = sessionGeneration
        pauseMonitorTask?.cancel()
        pauseMonitorTask = nil
        activeTask?.cancel()
        activeTask = nil
        dismissTask?.cancel()
        dismissTask = nil
        speechEngine.cancelCapture()
        completeWithAction(suggestion.action, transcript: suggestion.title, generation: generation)
    }

    func cancelListening() {
        sessionGeneration &+= 1
        pauseMonitorTask?.cancel()
        pauseMonitorTask = nil
        activeTask?.cancel()
        activeTask = nil
        dismissTask?.cancel()
        dismissTask = nil
        speechEngine.cancelCapture()
        removeKeyMonitor()
        clipboardPrediction = nil
        phase = .idle
        panel?.orderOut(nil)
    }

    func openPrivacySettings(_ url: URL?) {
        if let url {
            NSWorkspace.shared.open(url)
        }
        cancelListening()
    }

    func openAISettings() {
        cancelListening()
        onOpenAISettings?()
    }

    func stop() {
        cancelListening()
        panel?.close()
        panel = nil
        glassView = nil
        hostingView = nil
    }

    private var isListeningPhase: Bool {
        if case .listening = phase { return true }
        return false
    }

    private func startPauseMonitor(generation: UInt64) {
        pauseMonitorTask?.cancel()
        pauseMonitorTask = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: .milliseconds(90)) } catch { return }
                guard let self, self.sessionGeneration == generation, self.isListeningPhase else { return }
                switch self.endDetector.evaluate(at: self.nowProvider()) {
                case .waiting:
                    if case .listening(let text, let level, let progress) = self.phase, progress > 0 {
                        self.phase = .listening(transcript: text, audioLevel: level, autoCommitProgress: 0)
                    }
                case .countdown(let progress):
                    if case .listening(let text, let level, _) = self.phase {
                        self.phase = .listening(transcript: text, audioLevel: level, autoCommitProgress: progress)
                    }
                case .commit:
                    self.finishListening()
                    return
                case .idleTimeout:
                    self.speechEngine.cancelCapture()
                    self.removeKeyMonitor()
                    self.phase = .error(message: "未检测到语音输入，已自动关闭。")
                    self.scheduleAutoDismiss(after: .milliseconds(1800))
                    return
                }
            }
        }
    }

    private func routeAndExecute(transcript: String, generation: UInt64) async {
        guard !transcript.isEmpty else {
            removeKeyMonitor()
            phase = .error(message: "未检测到语音内容，请长按左键唤起后说完按回车执行。")
            scheduleAutoDismiss(after: .milliseconds(2200))
            return
        }

        let context = VoiceCommandContext(
            configuration: appModel.configuration,
            customAIActions: aiAssistant.settings.customTextActions
        )

        if let localAction = VoiceCommandLocalMatcher.match(transcript: transcript, context: context) {
            completeWithAction(localAction, transcript: transcript, generation: generation)
            return
        }

        guard aiAssistant.isConfigured else {
            removeKeyMonitor()
            phase = .needsAIConfig(transcript: transcript)
            return
        }

        phase = .routing(transcript: transcript)
        let result = await aiAssistant.routeVoiceCommand(transcript: transcript, context: context)
        guard !Task.isCancelled, sessionGeneration == generation else { return }

        switch result {
        case .success(let action):
            completeWithAction(action, transcript: transcript, generation: generation)
        case .failure(let error):
            removeKeyMonitor()
            phase = .error(message: error.localizedDescription)
            scheduleAutoDismiss(after: .seconds(3))
        }
    }

    private func completeWithAction(_ action: VoiceCommandAction, transcript: String, generation: UInt64) {
        guard sessionGeneration == generation else { return }
        removeKeyMonitor()
        switch action {
        case .unsupported(let reason):
            phase = .error(message: reason)
            scheduleAutoDismiss(after: .milliseconds(2600))
        default:
            phase = .executed(summary: action.summaryLabel, transcript: transcript)
            onExecuteAction?(action)
            scheduleAutoDismiss(after: autoDismissDelay)
        }
    }

    private func scheduleAutoDismiss(after delay: Duration) {
        dismissTask?.cancel()
        let generation = sessionGeneration
        dismissTask = Task { [weak self] in
            do { try await Task.sleep(for: delay) } catch { return }
            guard let self, !Task.isCancelled, self.sessionGeneration == generation else { return }
            self.phase = .idle
            self.panel?.orderOut(nil)
        }
    }

    private func installKeyMonitor() {
        removeKeyMonitor()
        if registersSystemHotKeys {
            hotKeySession = VoiceHotKeySession(
                onConfirm: { [weak self] in
                    guard let self, self.isListeningPhase || self.phase == .requestingPermission else { return }
                    self.finishListening()
                },
                onCancel: { [weak self] in
                    self?.cancelListening()
                }
            )
        }
        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard let self else { return event }
            let modifiers = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            if event.keyCode == 53 {
                MainActor.assumeIsolated { self.cancelListening() }
                return nil
            }
            if (event.keyCode == 36 || event.keyCode == 76), modifiers.isEmpty {
                let handled = MainActor.assumeIsolated { () -> Bool in
                    guard self.isListeningPhase || self.phase == .requestingPermission else { return false }
                    self.finishListening()
                    return true
                }
                return handled ? nil : event
            }
            return event
        }
    }

    private func removeSystemHotKeys() {
        hotKeySession?.invalidate()
        hotKeySession = nil
    }

    private func removeKeyMonitor() {
        removeSystemHotKeys()
        if let keyMonitor {
            NSEvent.removeMonitor(keyMonitor)
            self.keyMonitor = nil
        }
    }

    private func predictFromClipboard() -> VoiceClipboardPrediction? {
        let excluded = !ClipboardHistoryRecorder.excludedTypes.isDisjoint(with: pasteboard.types ?? [])
        guard !excluded, let raw = pasteboard.string(forType: .string) else { return nil }
        return VoiceClipboardPredictor.predict(clipboardText: raw)
    }

    private func showPanel(anchorFrame: NSRect) {
        let window = ensurePanel()
        let visible = WindowPlacement.visibleScreen(
            for: anchorFrame,
            screens: NSScreen.screens.map(\.visibleFrame)
        ) ?? NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let panelSize = clipboardPrediction != nil ? VoiceCommandHUDLayout.expandedSize : VoiceCommandHUDLayout.defaultSize
        let frame = VoiceCommandHUDLayout.panelFrame(cubeFrame: anchorFrame, visibleFrame: visible, panelSize: panelSize)
        window.setFrame(frame, display: true)
        hostingView?.frame = NSRect(origin: .zero, size: frame.size)
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
    }

    private func ensurePanel() -> VoiceCommandPanel {
        if let panel { return panel }
        let window = VoiceCommandPanel(
            contentRect: NSRect(origin: .zero, size: VoiceCommandHUDLayout.defaultSize),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.title = "T-Cube · 语音指令"
        window.isReleasedWhenClosed = false
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = true
        window.level = NSWindow.Level(rawValue: NSWindow.Level.floating.rawValue + 2)
        window.hidesOnDeactivate = false
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        window.confirm = { [weak self] in self?.finishListening() }
        window.escape = { [weak self] in self?.cancelListening() }

        let hosting = NSHostingView(rootView: VoiceCommandHUDView(controller: self))
        hosting.sizingOptions = []
        hosting.autoresizingMask = [.width, .height]
        hosting.frame = NSRect(origin: .zero, size: VoiceCommandHUDLayout.defaultSize)

        let glass = NSVisualEffectView(frame: NSRect(origin: .zero, size: VoiceCommandHUDLayout.defaultSize))
        glass.material = .hudWindow
        glass.blendingMode = .behindWindow
        glass.state = .active
        glass.wantsLayer = true
        glass.layer?.cornerRadius = 18
        glass.layer?.masksToBounds = true
        glass.addSubview(hosting)
        window.contentView = glass

        self.panel = window
        self.glassView = glass
        self.hostingView = hosting
        self.isDark = window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        return window
    }
}
