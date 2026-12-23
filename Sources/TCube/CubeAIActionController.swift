import AppKit
import ApplicationServices
import CubeCore
import SwiftUI

enum CubeAIActionLayout {
    static let defaultSize = NSSize(width: 420, height: 440)
    static let gap: CGFloat = 12
    static let margin: CGFloat = 12

    static func panelFrame(
        cubeFrame: NSRect,
        visibleFrame: NSRect,
        panelSize: NSSize = defaultSize
    ) -> NSRect {
        let maxWidth = max(1, visibleFrame.width - margin * 2)
        let maxHeight = max(1, visibleFrame.height - margin * 2)
        let width = min(panelSize.width, maxWidth)
        let height = min(panelSize.height, maxHeight)

        let rightX = cubeFrame.maxX + gap
        let leftX = cubeFrame.minX - width - gap
        let minX = visibleFrame.minX + margin
        let maxX = visibleFrame.maxX - width - margin

        let minY = visibleFrame.minY + margin
        let maxY = visibleFrame.maxY - height - margin
        var idealY = cubeFrame.midY - height / 2
        let x: CGFloat
        if rightX <= maxX {
            x = max(minX, rightX)
        } else if leftX >= minX {
            x = min(maxX, leftX)
        } else {
            x = max(minX, min(cubeFrame.midX - width / 2, maxX))
            // On portrait displays neither side may fit. Prefer below, then above.
            let below = cubeFrame.minY - gap - height
            let above = cubeFrame.maxY + gap
            if below >= minY { idealY = below }
            else if above <= maxY { idealY = above }
        }

        let y = max(minY, min(idealY, maxY))
        return NSRect(x: round(x), y: round(y), width: round(width), height: round(height))
    }
}

final class CubeAIActionPanel: NSPanel {
    var escape: (() -> Void)?
    var primaryConfirm: (() -> Bool)?

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    override func cancelOperation(_ sender: Any?) {
        escape?()
    }

    override func sendEvent(_ event: NSEvent) {
        if event.type == .keyDown,
           (firstResponder as? NSTextInputClient)?.hasMarkedText() != true {
            if event.keyCode == 53 {
                escape?()
                return
            }
            let modifiers = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            if (event.keyCode == 36 || event.keyCode == 76),
               modifiers == .command,
               primaryConfirm?() == true {
                return
            }
        }
        super.sendEvent(event)
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        guard event.type == .keyDown else { return super.performKeyEquivalent(with: event) }
        let modifiers = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        guard let key = event.charactersIgnoringModifiers?.lowercased() else {
            return super.performKeyEquivalent(with: event)
        }
        if modifiers == .command {
            let selector: Selector? = switch key {
            case "c": #selector(NSText.copy(_:))
            case "v": #selector(NSText.paste(_:))
            case "x": #selector(NSText.cut(_:))
            case "a": #selector(NSText.selectAll(_:))
            case "z": Selector(("undo:"))
            default: nil
            }
            if let selector, NSApp.sendAction(selector, to: nil, from: self) {
                return true
            }
        } else if modifiers == [.command, .shift], key == "z" {
            if NSApp.sendAction(Selector(("redo:")), to: nil, from: self) {
                return true
            }
        }
        return super.performKeyEquivalent(with: event)
    }
}

private final class CubeAIActionHostingView: NSHostingView<CubeAIActionView> {
    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        rootView.controller.isDark = effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
    }
}

@MainActor
final class CubeAIActionController: ObservableObject {
    static let maxSourceCharacters = 12_000

    enum Phase: Equatable {
        case idle
        case notConfigured
        case missingCustomAction
        case awaitingInput
        case confirmingSensitive
        case loading
        case readyText
        case readyTemplate
        case failed(String)
    }

    let aiAssistant: AIAssistantModel
    let library: SnippetLibraryModel

    @Published private(set) var target: AIActionTarget?
    @Published private(set) var adHocInstruction: String?
    @Published private(set) var actionTitle: String = ""
    @Published private(set) var phase: Phase = .idle
    @Published var sourceText: String = "" {
        didSet {
            if sourceText != oldValue { sourceWasTruncated = false }
        }
    }
    @Published private(set) var sourceWasTruncated = false
    @Published var isSourceExpanded = false
    @Published var resultText: String = ""

    @Published var draftTitle: String = ""
    @Published var draftGroup: String = ""
    @Published var draftBody: String = ""
    @Published var draftIsTemplate: Bool = false
    @Published var draftFields: [SnippetField] = []

    @Published var statusMessage: String?
    @Published var isDark = false

    private(set) var panel: CubeAIActionPanel?
    private var glassView: NSVisualEffectView?
    private var hostingView: NSView?
    private var requestGeneration = 0
    private var activeTask: Task<Void, Never>?
    private var pasteTask: Task<Void, Never>?
    private var pasteSnapshot = ExternalPasteSnapshot(app: nil, field: nil)
    private var reduceTransparencyObserver: NSObjectProtocol?

    private let pasteboard: NSPasteboard
    private let markSelfWrite: () -> Void
    private let markSelfWriteText: ((String) -> Void)?
    private let capturePasteSnapshot: () -> ExternalPasteSnapshot
    private let openSettingsAction: () -> Void
    private let openLibraryCapture: (String) -> Void
    private let openLibraryDraft: (TextSnippet) -> Void
    private let isAccessibilityTrusted: () -> Bool
    private let requestAccessibilityPrompt: () -> Void
    private let postPasteCommand: @MainActor (pid_t) -> Bool

    var isVisible: Bool { panel?.isVisible == true }

    var activeProfileBadge: String {
        guard let profile = aiAssistant.settings.activeProfile else { return "" }
        let name = profile.preset == .ollama && profile.name == AIProviderPreset.ollama.displayName
            ? "Ollama" : profile.name
        return (profile.isLoopbackEndpoint ? "本机 · " : "远端 · ") + name
    }

    var actionSymbol: String {
        if adHocInstruction != nil { return "mic.fill" }
        return target?.symbol ?? "sparkles"
    }

    var isTemplateMode: Bool {
        target == .captureTemplate
    }

    var canRegenerate: Bool {
        guard phase != .awaitingInput, phase != .loading, phase != .notConfigured, phase != .missingCustomAction else { return false }
        return !sourceText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var sourceSingleLinePreview: String {
        let collapsed = sourceText
            .replacingOccurrences(of: "\r\n", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return String(collapsed.prefix(120))
    }

    var detectedTemplateVariables: [String] {
        SnippetTemplate(draftBody).variables
    }

    var hasBuiltInTemplateVariables: Bool {
        SnippetTemplate(draftBody).hasBuiltInVariables
    }

    init(
        aiAssistant: AIAssistantModel,
        library: SnippetLibraryModel,
        pasteboard: NSPasteboard = .general,
        markSelfWrite: @escaping () -> Void = {},
        markSelfWriteText: ((String) -> Void)? = nil,
        capturePasteSnapshot: @escaping () -> ExternalPasteSnapshot = { ExternalPasteSnapshot(app: nil, field: nil) },
        openSettings: @escaping () -> Void = {},
        openLibraryCapture: @escaping (String) -> Void = { _ in },
        openLibraryDraft: @escaping (TextSnippet) -> Void = { _ in },
        isAccessibilityTrusted: @escaping () -> Bool = { AXIsProcessTrusted() },
        requestAccessibilityPrompt: @escaping () -> Void = {
            let key = "AXTrustedCheckOptionPrompt"
            _ = AXIsProcessTrustedWithOptions([key: true] as CFDictionary)
        },
        postPasteCommand: @escaping @MainActor (pid_t) -> Bool = { CubeAIActionController.defaultPostPasteCommand(pid: $0) }
    ) {
        self.aiAssistant = aiAssistant
        self.library = library
        self.pasteboard = pasteboard
        self.markSelfWrite = markSelfWrite
        self.markSelfWriteText = markSelfWriteText
        self.capturePasteSnapshot = capturePasteSnapshot
        self.openSettingsAction = openSettings
        self.openLibraryCapture = openLibraryCapture
        self.openLibraryDraft = openLibraryDraft
        self.isAccessibilityTrusted = isAccessibilityTrusted
        self.requestAccessibilityPrompt = requestAccessibilityPrompt
        self.postPasteCommand = postPasteCommand
    }

    private static func defaultPostPasteCommand(pid: pid_t) -> Bool {
        guard let down = CGEvent(keyboardEventSource: nil, virtualKey: 9, keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: 9, keyDown: false) else {
            return false
        }
        down.flags = .maskCommand
        up.flags = .maskCommand
        down.postToPid(pid)
        up.postToPid(pid)
        return true
    }

    private func ensurePanel() -> CubeAIActionPanel {
        if let panel { return panel }
        let window = CubeAIActionPanel(
            contentRect: NSRect(origin: .zero, size: CubeAIActionLayout.defaultSize),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        window.title = "T-Cube · AI 快捷结果"
        window.isReleasedWhenClosed = false
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = true
        window.level = .floating
        window.isMovable = true
        window.hidesOnDeactivate = false
        window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
        window.escape = { [weak self] in self?.dismiss() }
        window.primaryConfirm = { [weak self] in self?.handlePrimaryConfirm() ?? false }

        let hosting = CubeAIActionHostingView(rootView: CubeAIActionView(controller: self))
        hosting.sizingOptions = []
        hosting.autoresizingMask = [.width, .height]
        hosting.frame = NSRect(origin: .zero, size: CubeAIActionLayout.defaultSize)

        let glass = NSVisualEffectView()
        glass.material = .popover
        glass.blendingMode = .behindWindow
        glass.state = .active
        glass.wantsLayer = true
        glass.layer?.cornerRadius = 20
        glass.layer?.masksToBounds = true
        glass.addSubview(hosting)
        window.contentView = glass

        self.glassView = glass
        self.hostingView = hosting
        self.panel = window
        self.isDark = window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        updateGlassTransparency()

        reduceTransparencyObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.updateGlassTransparency() }
        }
        return window
    }

    private func updateGlassTransparency() {
        guard let glassView else { return }
        glassView.layer?.backgroundColor = NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency
            ? NSColor.windowBackgroundColor.cgColor
            : nil
    }

    func trigger(
        target: AIActionTarget,
        slotTitle: String,
        anchorFrame: NSRect,
        presentPanel: Bool = true
    ) {
        activeTask?.cancel()
        activeTask = nil
        pasteTask?.cancel()
        pasteTask = nil
        requestGeneration += 1

        self.pasteSnapshot = capturePasteSnapshot()
        self.target = target
        self.adHocInstruction = nil
        let trimmedTitle = slotTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        self.actionTitle = trimmedTitle.isEmpty ? target.defaultTitle : trimmedTitle
        self.statusMessage = nil
        self.resultText = ""
        self.draftTitle = ""
        self.draftGroup = ""
        self.draftBody = ""
        self.draftIsTemplate = false
        self.draftFields = []

        if presentPanel {
            let window = ensurePanel()
            let visible = WindowPlacement.visibleScreen(
                for: anchorFrame,
                screens: NSScreen.screens.map(\.visibleFrame)
            ) ?? NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
            let frame = CubeAIActionLayout.panelFrame(cubeFrame: anchorFrame, visibleFrame: visible)
            window.setFrame(frame, display: true)
            hostingView?.frame = NSRect(origin: .zero, size: frame.size)
            window.makeKeyAndOrderFront(nil)
        }

        guard aiAssistant.isConfigured else {
            sourceText = ""
            sourceWasTruncated = false
            isSourceExpanded = false
            phase = .notConfigured
            return
        }

        if case .custom(let id) = target,
           !aiAssistant.settings.customTextActions.contains(where: { $0.id == id }) {
            sourceText = ""
            sourceWasTruncated = false
            isSourceExpanded = false
            phase = .missingCustomAction
            return
        }

        readClipboardAndStart()
    }

    func triggerAdHoc(
        instruction: String,
        title: String,
        anchorFrame: NSRect,
        presentPanel: Bool = true
    ) {
        activeTask?.cancel()
        activeTask = nil
        pasteTask?.cancel()
        pasteTask = nil
        requestGeneration += 1

        self.pasteSnapshot = capturePasteSnapshot()
        self.target = nil
        self.adHocInstruction = instruction.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        self.actionTitle = trimmedTitle.isEmpty ? "语音指令" : trimmedTitle
        self.statusMessage = nil
        self.resultText = ""
        self.draftTitle = ""
        self.draftGroup = ""
        self.draftBody = ""
        self.draftIsTemplate = false
        self.draftFields = []

        if presentPanel {
            let window = ensurePanel()
            let visible = WindowPlacement.visibleScreen(
                for: anchorFrame,
                screens: NSScreen.screens.map(\.visibleFrame)
            ) ?? NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
            let frame = CubeAIActionLayout.panelFrame(cubeFrame: anchorFrame, visibleFrame: visible)
            window.setFrame(frame, display: true)
            hostingView?.frame = NSRect(origin: .zero, size: frame.size)
            window.makeKeyAndOrderFront(nil)
        }

        guard aiAssistant.isConfigured else {
            sourceText = ""
            sourceWasTruncated = false
            isSourceExpanded = false
            phase = .notConfigured
            return
        }

        readClipboardAndStart()
    }

    func rereadClipboardAndRun() {
        statusMessage = nil
        guard aiAssistant.isConfigured else {
            phase = .notConfigured
            return
        }
        if case .custom(let id) = target,
           !aiAssistant.settings.customTextActions.contains(where: { $0.id == id }) {
            phase = .missingCustomAction
            return
        }
        readClipboardAndStart()
    }

    var requiresSourceReview: Bool {
        target == .builtIn(.analyzeLog) || target == .builtIn(.incidentBrief)
    }

    private func readClipboardAndStart() {
        let sequence = pasteboard.changeCount
        let excluded = !ClipboardHistoryRecorder.excludedTypes.isDisjoint(with: pasteboard.types ?? [])
        guard !excluded, let raw = pasteboard.string(forType: .string),
              pasteboard.changeCount == sequence,
              !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            activeTask?.cancel()
            requestGeneration += 1
            if excluded { statusMessage = "已跳过受保护或非文本剪贴板内容。" }
            sourceText = ""
            sourceWasTruncated = false
            isSourceExpanded = true
            phase = .awaitingInput
            return
        }
        sourceWasTruncated = false
        applySourceText(raw)
        if requiresSourceReview {
            activeTask?.cancel()
            requestGeneration += 1
            isSourceExpanded = true
            phase = .awaitingInput
            return
        }
        isSourceExpanded = false
        runCurrentAction(bypassSensitive: false)
    }

    private func applySourceText(_ raw: String) {
        if raw.count > Self.maxSourceCharacters {
            sourceText = String(raw.prefix(Self.maxSourceCharacters))
            sourceWasTruncated = true
        } else {
            sourceText = raw
        }
    }

    func runFromEditedSource() {
        statusMessage = nil
        guard !sourceText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            statusMessage = "请先粘贴或输入需要处理的文本。"
            isSourceExpanded = true
            phase = .awaitingInput
            return
        }
        applySourceText(sourceText)
        isSourceExpanded = false
        runCurrentAction(bypassSensitive: false)
    }

    func regenerate() {
        statusMessage = nil
        guard !sourceText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            isSourceExpanded = true
            phase = .awaitingInput
            return
        }
        applySourceText(sourceText)
        runCurrentAction(bypassSensitive: false)
    }

    func confirmSensitiveAndRun() {
        statusMessage = nil
        runCurrentAction(bypassSensitive: true)
    }

    func cancelSensitiveConfirmation() {
        statusMessage = nil
        isSourceExpanded = true
        phase = .awaitingInput
    }

    func cancelGeneration() {
        activeTask?.cancel()
        activeTask = nil
        requestGeneration += 1
        statusMessage = "已取消生成。"
        isSourceExpanded = true
        phase = .awaitingInput
    }

    private func runCurrentAction(bypassSensitive: Bool) {
        let currentTarget = target
        let currentAdHoc = adHocInstruction?.trimmingCharacters(in: .whitespacesAndNewlines)
        guard currentTarget != nil || (currentAdHoc?.isEmpty == false) else { return }
        guard aiAssistant.isConfigured else {
            phase = .notConfigured
            return
        }

        let resolvedCustom: AICustomTextAction?
        if case .custom(let id) = currentTarget {
            guard let found = aiAssistant.settings.customTextActions.first(where: { $0.id == id }) else {
                phase = .missingCustomAction
                return
            }
            resolvedCustom = found
        } else {
            resolvedCustom = nil
        }

        let input = sourceText
        guard !input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            isSourceExpanded = true
            phase = .awaitingInput
            return
        }

        if !bypassSensitive && SensitiveTextFilter.isSensitive(input) {
            activeTask?.cancel()
            activeTask = nil
            requestGeneration += 1
            phase = .confirmingSensitive
            return
        }

        activeTask?.cancel()
        requestGeneration += 1
        let generation = requestGeneration
        phase = .loading
        statusMessage = nil

        activeTask = Task { [weak self] in
            guard let self else { return }
            if let instruction = currentAdHoc, !instruction.isEmpty, currentTarget == nil {
                let result = await self.aiAssistant.runAdHocTextAction(instruction: instruction, on: input)
                guard !Task.isCancelled, self.requestGeneration == generation else { return }
                switch result {
                case .success(let output):
                    self.resultText = output
                    self.phase = .readyText
                case .failure(let error):
                    self.phase = .failed(error.localizedDescription)
                }
                return
            }
            guard let currentTarget else { return }
            switch currentTarget {
            case .builtIn(let action):
                let result = await self.aiAssistant.runTextAction(action, on: input)
                guard !Task.isCancelled, self.requestGeneration == generation else { return }
                switch result {
                case .success(let output):
                    self.resultText = output
                    self.phase = .readyText
                case .failure(let error):
                    self.phase = .failed(error.localizedDescription)
                }

            case .custom:
                guard let customAction = resolvedCustom else {
                    self.phase = .missingCustomAction
                    return
                }
                let result = await self.aiAssistant.runCustomTextAction(customAction, on: input)
                guard !Task.isCancelled, self.requestGeneration == generation else { return }
                switch result {
                case .success(let output):
                    self.resultText = output
                    self.phase = .readyText
                case .failure(let error):
                    self.phase = .failed(error.localizedDescription)
                }

            case .captureTemplate:
                let result = await self.aiAssistant.generateStructuredSnippet(from: input)
                guard !Task.isCancelled, self.requestGeneration == generation else { return }
                switch result {
                case .success(let draft):
                    self.draftTitle = draft.title
                    self.draftGroup = draft.group
                    self.draftBody = draft.body
                    self.draftIsTemplate = draft.isTemplate || !SnippetTemplate(draft.body).variables.isEmpty
                    self.draftFields = draft.fields
                    self.phase = .readyTemplate
                case .failure(let error):
                    self.phase = .failed(error.localizedDescription)
                }
            }
        }
    }

    @discardableResult
    func copyResult() -> Bool {
        let text = resultText
        guard !text.isEmpty else {
            statusMessage = "结果内容为空，无法复制。"
            return false
        }
        pasteboard.clearContents()
        let written = pasteboard.setString(text, forType: .string)
        if let markSelfWriteText { markSelfWriteText(text) } else { markSelfWrite() }
        guard written else {
            statusMessage = "无法写入剪贴板，请重试。"
            return false
        }
        dismiss()
        return true
    }

    @discardableResult
    func pasteResult() -> Bool {
        let text = resultText
        guard !text.isEmpty else {
            statusMessage = "结果内容为空，无法粘贴。"
            return false
        }
        pasteTask?.cancel()
        pasteboard.clearContents()
        let written = pasteboard.setString(text, forType: .string)
        if let markSelfWriteText { markSelfWriteText(text) } else { markSelfWrite() }
        guard written else {
            statusMessage = "无法写入剪贴板，请重试。"
            return false
        }

        guard isAccessibilityTrusted() else {
            requestAccessibilityPrompt()
            statusMessage = "已复制到剪贴板；请在「系统设置 → 隐私与安全性 → 辅助功能」允许 T-Cube 后即可直接粘贴。"
            return true
        }
        guard let targetApp = pasteSnapshot.app, !targetApp.isTerminated, let originalField = pasteSnapshot.field else {
            statusMessage = "已复制到剪贴板；未检测到原输入框，请手动 ⌘V 粘贴。"
            return true
        }

        let changeCount = pasteboard.changeCount
        activeTask?.cancel()
        activeTask = nil
        requestGeneration += 1
        panel?.orderOut(nil)
        targetApp.activate(options: [])

        pasteTask = Task { [weak self] in
            for _ in 0..<20 {
                do { try await Task.sleep(for: .milliseconds(50)) } catch { return }
                guard let self, !Task.isCancelled else { return }
                let pid = targetApp.processIdentifier
                let focused = PasteEligibility.focusedTextField(pid: pid)
                if PasteEligibility.allows(
                    target: pid,
                    frontmost: NSWorkspace.shared.frontmostApplication?.processIdentifier,
                    own: ProcessInfo.processInfo.processIdentifier,
                    trusted: self.isAccessibilityTrusted(),
                    sameField: focused.map { CFEqual($0, originalField) } ?? false
                ), !targetApp.isTerminated, self.pasteboard.changeCount == changeCount {
                    _ = self.postPasteCommand(pid)
                    return
                }
            }
        }
        return true
    }

    func saveResultAsSnippet() {
        let text = resultText
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            statusMessage = "结果内容为空，无法保存。"
            return
        }
        dismiss()
        openLibraryCapture(text)
    }

    func addDraftField() {
        draftFields.append(SnippetField(label: "", value: ""))
    }

    func removeDraftField(id: UUID) {
        draftFields.removeAll { $0.id == id }
    }

    private enum DraftValidationResult {
        case valid(TextSnippet)
        case invalid(String)
    }

    private func buildSanitizedDraftSnippet() -> DraftValidationResult {
        let cleanedTitle = draftTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanedTitle.isEmpty else {
            return .invalid("请填写常用内容标题。")
        }
        let cleanedGroup = draftGroup.trimmingCharacters(in: .whitespacesAndNewlines)
        var cleanedFields: [SnippetField] = []
        for field in draftFields {
            let label = field.label.trimmingCharacters(in: .whitespacesAndNewlines)
            let value = field.value.trimmingCharacters(in: .whitespacesAndNewlines)
            if label.isEmpty && value.isEmpty { continue }
            if label.isEmpty && !value.isEmpty {
                return .invalid("请为已填写内容的字段补充字段名称，或删除该行。")
            }
            cleanedFields.append(SnippetField(id: field.id, label: label, value: field.value))
        }
        let snippet = TextSnippet(
            title: cleanedTitle,
            group: cleanedGroup,
            body: draftBody,
            fields: cleanedFields,
            isTemplate: draftIsTemplate
        )
        guard !snippet.fullText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return .invalid("请填写正文内容或至少一个结构化字段。")
        }
        return .valid(snippet)
    }

    @discardableResult
    func saveTemplateToLibrary() -> Bool {
        statusMessage = nil
        switch buildSanitizedDraftSnippet() {
        case .invalid(let message):
            statusMessage = message
            return false
        case .valid(let snippet):
            let saved = library.save(snippet, stampUpdatedAt: true)
            if saved {
                dismiss()
                return true
            }
            statusMessage = library.error ?? "无法保存到常用内容库。"
            return false
        }
    }

    func openDraftInFullEditor() {
        let cleanedFields = draftFields.filter {
            !$0.label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                || !$0.value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        let fallbackTitle = draftTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        let snippet = TextSnippet(
            title: fallbackTitle.isEmpty ? "新建模板" : fallbackTitle,
            group: draftGroup.trimmingCharacters(in: .whitespacesAndNewlines),
            body: draftBody,
            fields: cleanedFields,
            isTemplate: draftIsTemplate
        )
        dismiss()
        openLibraryDraft(snippet)
    }

    func openAISettings() {
        dismiss()
        openSettingsAction()
    }

    @discardableResult
    func handlePrimaryConfirm() -> Bool {
        switch phase {
        case .awaitingInput:
            runFromEditedSource()
            return true
        case .readyText:
            _ = pasteResult()
            return true
        case .readyTemplate:
            _ = saveTemplateToLibrary()
            return true
        default:
            return false
        }
    }

    func dismiss() {
        activeTask?.cancel()
        activeTask = nil
        pasteTask?.cancel()
        pasteTask = nil
        requestGeneration += 1
        panel?.orderOut(nil)
    }

    func stop() {
        dismiss()
        if let observer = reduceTransparencyObserver {
            NSWorkspace.shared.notificationCenter.removeObserver(observer)
            reduceTransparencyObserver = nil
        }
        panel?.close()
        panel = nil
        glassView = nil
        hostingView = nil
    }
}
