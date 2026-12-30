import AppKit
import Combine
import CubeCore
import SwiftUI

final class ClipboardQuickPanel: NSPanel {
    var escape: (() -> Void)?
    var handleKeyDown: ((NSEvent) -> Bool)?
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
    override func cancelOperation(_ sender: Any?) { escape?() }
    override func sendEvent(_ event: NSEvent) {
        if event.type == .keyDown,
           (firstResponder as? NSTextInputClient)?.hasMarkedText() != true,
           handleKeyDown?(event) == true { return }
        super.sendEvent(event)
    }
}

private final class ClipboardQuickHostingView: NSHostingView<ClipboardQuickView> {
    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        rootView.controller.isDark = effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
    }
}

@MainActor
final class ClipboardQuickController: ObservableObject {
    enum QuickAIAction: Equatable {
        case builtIn(BuiltInAITextAction)
        case custom(AICustomTextAction)

        var title: String {
            switch self {
            case .builtIn(let action): action.title
            case .custom(let action): action.title
            }
        }
    }

    struct SensitiveActionConfirmation: Identifiable, Equatable {
        enum Kind: Equatable {
            case textAction(UUID, QuickAIAction)
            case saveSnippetWithAI(UUID)
        }
        let id = UUID()
        let kind: Kind
    }

    let history: ClipboardHistoryModel
    let aiAssistant: AIAssistantModel?
    @Published var query = ""
    @Published var selectedCategory: String? = nil
    @Published var selectedID: UUID?
    @Published private(set) var showCount = 0
    @Published var draft = ""
    @Published private(set) var textAction: ClipboardTextAction = .original
    @Published var processingDraft = ""
    @Published var isEditingProcessing = false
    @Published private(set) var isAIProcessing = false
    @Published private(set) var aiProcessingTitle: String?
    @Published private(set) var aiProcessingError: String?
    @Published var pendingSensitiveConfirmation: SensitiveActionConfirmation?
    private var processingSource = ""
    private var lastAIAction: QuickAIAction?
    private var aiProcessingGeneration = 0
    private var aiProcessingTask: Task<Void, Never>?
    @Published private(set) var processingID: UUID?
    @Published var isDark = false
    @Published private(set) var editingID: UUID?
    @Published private(set) var status = ""
    private(set) var panel: ClipboardQuickPanel?
    private var hostingView: NSView?
    private let writeText: (String) -> Bool
    private let writeImage: (ClipboardHistoryImage) -> Bool
    private let pasteTextAction: ((String) -> Bool)?
    private let pasteImageAction: ((ClipboardHistoryImage) -> Bool)?
    private let saveSnippetAction: ((String) -> Void)?
    private let saveSnippetWithAIAction: ((String) -> Void)?
    private let openManager: () -> Void
    private var localClicks: Any?
    private var globalClicks: Any?
    private var activationObserver: NSObjectProtocol?
    private var entriesSubscription: AnyCancellable?
    var isVisible: Bool { panel?.isVisible == true }
    var canDirectPaste: Bool { pasteTextAction != nil }
    var canSaveSnippet: Bool { saveSnippetAction != nil }
    var canSaveSnippetWithAI: Bool { saveSnippetWithAIAction != nil && aiAssistant != nil }
    var isAIActionMode: Bool { aiProcessingTitle != nil }
    var processingHeaderTitle: String { (aiProcessingTitle ?? textAction.title) + " · 预览" }

    init(history: ClipboardHistoryModel, copyText: @escaping (String) -> Bool,
         copyImage: @escaping (ClipboardHistoryImage) -> Bool, openManager: @escaping () -> Void,
         pasteText: ((String) -> Bool)? = nil,
         pasteImage: ((ClipboardHistoryImage) -> Bool)? = nil,
         saveSnippet: ((String) -> Void)? = nil,
         saveSnippetWithAI: ((String) -> Void)? = nil,
         aiAssistant: AIAssistantModel? = nil) {
        self.history = history
        self.aiAssistant = aiAssistant
        writeText = copyText; writeImage = copyImage; self.openManager = openManager
        pasteTextAction = pasteText; pasteImageAction = pasteImage
        saveSnippetAction = saveSnippet; saveSnippetWithAIAction = saveSnippetWithAI
        entriesSubscription = history.$entries.sink { [weak self] entries in
            guard let self else { return }
            if let selected = self.selectedCategory {
                let present = Set(entries.compactMap(\.category))
                if present.isEmpty {
                    self.selectedCategory = nil
                } else if selected.isEmpty {
                    if !entries.contains(where: { $0.category == nil }) {
                        self.selectedCategory = nil
                    }
                } else if !present.contains(selected) {
                    self.selectedCategory = nil
                }
            }
            if let editingID = self.editingID, !entries.contains(where: { $0.id == editingID }) {
                self.cancelEditing(); self.status = "正在编辑的记录已删除。"
            }
            if let processingID = self.processingID {
                if !entries.contains(where: { $0.id == processingID }) {
                    self.cancelProcessing(); self.status = "正在处理的记录已删除。"
                } else if entries.first(where: { $0.id == processingID })?.text != self.processingSource {
                    self.cancelProcessing(); self.status = "原记录已修改，请重新选择处理。"
                }
            }
        }
    }

    /// Build and lay out the hidden panel during launch, before the hold deadline.
    func prepare() {
        if panel == nil {
            let window = ClipboardQuickPanel(contentRect: NSRect(x: 0, y: 0, width: 420, height: 540),
                styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            window.title = "T-Cube · 剪贴板快捷历史"
            window.isReleasedWhenClosed = false
            window.isOpaque = false; window.backgroundColor = .clear
            window.hasShadow = true; window.level = .floating
            window.isMovable = true
            window.hidesOnDeactivate = false
            window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
            window.escape = { [weak self] in self?.handleEscape() }
            window.handleKeyDown = { [weak self] event in self?.handleKeyEvent(event) ?? false }
            let hosting = ClipboardQuickHostingView(rootView: ClipboardQuickView(controller: self, history: history))
            // The cursor panel owns its screen-clamped size; previews scroll inside it.
            hosting.sizingOptions = []
            hostingView = hosting
            hosting.autoresizingMask = [.width, .height]
            let glass = NSVisualEffectView()
            glass.material = .popover; glass.blendingMode = .behindWindow; glass.state = .active
            glass.wantsLayer = true; glass.layer?.cornerRadius = 20; glass.layer?.masksToBounds = true
            glass.addSubview(hosting)
            window.contentView = glass
            panel = window
            isDark = window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
            hosting.frame = NSRect(origin: .zero, size: NSSize(width: 420, height: 540))
            window.contentView?.layoutSubtreeIfNeeded()
            hosting.layoutSubtreeIfNeeded()
        }
    }

    func show(at point: NSPoint = NSEvent.mouseLocation, visibleScreens: [NSRect] = NSScreen.screens.map(\.visibleFrame)) {
        cancelProcessing(); cancelEditing(); pendingSensitiveConfirmation = nil; query = ""; selectedCategory = nil; status = ""
        selectedID = orderedRowIDs().first
        showCount += 1
        guard !isVisible else { return }
        prepare()
        guard let panel, let screen = visibleScreens.first(where: { $0.contains(point) }) ?? visibleScreens.first else { return }
        let size = NSSize(width: min(420, screen.width), height: min(540, screen.height))
        let origin = NSPoint(x: max(screen.minX, min(point.x - size.width / 2, screen.maxX - size.width)),
                             y: max(screen.minY, min(point.y - size.height + 24, screen.maxY - size.height)))
        panel.setFrame(NSRect(origin: origin, size: size), display: true)
        hostingView?.frame = NSRect(origin: .zero, size: size)
        panel.makeKeyAndOrderFront(nil)
        installDismissalObservers()
    }

    func dismiss() {
        aiProcessingGeneration += 1
        aiProcessingTask?.cancel()
        aiProcessingTask = nil
        isAIProcessing = false
        pendingSensitiveConfirmation = nil
        panel?.orderOut(nil)
        if let localClicks { NSEvent.removeMonitor(localClicks) }
        if let globalClicks { NSEvent.removeMonitor(globalClicks) }
        if let activationObserver { NSWorkspace.shared.notificationCenter.removeObserver(activationObserver) }
        localClicks = nil; globalClicks = nil; activationObserver = nil
    }

    @discardableResult func dismissIfOutside(_ window: NSWindow?) -> Bool {
        guard isVisible, window !== panel else { return false }
        dismiss(); return true
    }

    func stop() {
        dismiss(); cancelEditing(); cancelProcessing()
        panel?.contentView = nil; panel = nil; hostingView = nil
    }

    func manage() { dismiss(); openManager() }
    func handleEscape() { if processingID != nil { cancelProcessing() } else if editingID != nil { cancelEditing() } else { dismiss() } }

    @discardableResult func copyText(_ id: UUID) -> Bool {
        guard let entry = history.entries.first(where: { $0.id == id }) else { status = "这条记录已删除，请选择其他内容。"; return false }
        guard writeText(entry.text) else { status = "复制失败，请重试。"; return false }
        dismiss(); return true
    }

    @discardableResult func pasteText(_ id: UUID) -> Bool {
        guard let entry = history.entries.first(where: { $0.id == id }) else { status = "这条记录已删除，请选择其他内容。"; return false }
        dismiss()
        if let pasteTextAction {
            return pasteTextAction(entry.text)
        }
        return writeText(entry.text)
    }

    @discardableResult func copyImage(_ id: UUID) -> Bool {
        guard let image = history.images.first(where: { $0.id == id }) else { status = "这张图片已删除，请选择其他内容。"; return false }
        guard writeImage(image) else { status = "图片复制失败，请重试。"; return false }
        dismiss(); return true
    }

    @discardableResult func pasteImage(_ id: UUID) -> Bool {
        guard let image = history.images.first(where: { $0.id == id }) else { status = "这张图片已删除，请选择其他内容。"; return false }
        dismiss()
        if let pasteImageAction {
            return pasteImageAction(image)
        }
        return writeImage(image)
    }

    func saveToSnippets(_ id: UUID) {
        guard let entry = history.entries.first(where: { $0.id == id }), let saveSnippetAction else { return }
        dismiss()
        saveSnippetAction(entry.text)
    }

    func saveToSnippetsWithAI(_ id: UUID, confirmedSensitive: Bool = false) {
        guard let entry = history.entries.first(where: { $0.id == id }), let saveSnippetWithAIAction else { return }
        if !confirmedSensitive && SensitiveTextFilter.isSensitive(entry.text) {
            pendingSensitiveConfirmation = SensitiveActionConfirmation(kind: .saveSnippetWithAI(id))
            return
        }
        dismiss()
        saveSnippetWithAIAction(entry.text)
    }

    func saveProcessedToSnippets() {
        guard let result = processingResult, let output = try? result.get(), let saveSnippetAction else { return }
        cancelProcessing()
        dismiss()
        saveSnippetAction(output)
    }

    static func matchesEntry(_ entry: ClipboardHistoryEntry, query: String, selectedCategory: String?) -> Bool {
        if let selectedCategory {
            if selectedCategory.isEmpty {
                guard entry.category == nil else { return false }
            } else {
                guard entry.category == selectedCategory else { return false }
            }
        }
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return true }
        if entry.text.range(of: trimmed, options: [.caseInsensitive, .diacriticInsensitive]) != nil {
            return true
        }
        if let sourceDevice = ClipboardHistory.normalizedSourceDeviceName(entry.sourceDeviceName),
           sourceDevice.range(of: trimmed, options: [.caseInsensitive, .diacriticInsensitive]) != nil {
            return true
        }
        return false
    }

    func orderedRowIDs() -> [UUID] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let textRows: [(UUID, Bool, Date)] = history.entries
            .filter { Self.matchesEntry($0, query: trimmed, selectedCategory: selectedCategory) }
            .map { ($0.id, $0.isPinned, $0.capturedAt) }
        let imageRows: [(UUID, Bool, Date)] = selectedCategory == nil ? history.images
            .filter { trimmed.isEmpty || "图片 \($0.width) × \($0.height)".contains(trimmed) }
            .map { ($0.id, $0.isPinned, $0.capturedAt) } : []
        return (textRows + imageRows)
            .sorted { lhs, rhs in
                if lhs.1 != rhs.1 { return lhs.1 }
                return lhs.2 > rhs.2
            }
            .map(\.0)
    }

    func moveSelection(by delta: Int) {
        let ids = orderedRowIDs()
        guard !ids.isEmpty else { selectedID = nil; return }
        guard let current = selectedID, let index = ids.firstIndex(of: current) else {
            selectedID = delta >= 0 ? ids.first : ids.last
            return
        }
        let next = (index + delta + ids.count) % ids.count
        selectedID = ids[next]
    }

    @discardableResult
    func activateSelected(paste: Bool) -> Bool {
        let ids = orderedRowIDs()
        guard !ids.isEmpty else { return false }
        let targetID = (selectedID.flatMap { ids.contains($0) ? $0 : nil }) ?? ids[0]
        selectedID = targetID
        if history.entries.contains(where: { $0.id == targetID }) {
            return paste ? pasteText(targetID) : copyText(targetID)
        }
        if history.images.contains(where: { $0.id == targetID }) {
            return paste ? pasteImage(targetID) : copyImage(targetID)
        }
        return false
    }

    private func handleKeyEvent(_ event: NSEvent) -> Bool {
        guard editingID == nil, processingID == nil else { return false }
        switch event.keyCode {
        case 125: // Down arrow
            moveSelection(by: 1)
            return true
        case 126: // Up arrow
            moveSelection(by: -1)
            return true
        case 36, 76: // Return / Enter
            let paste = event.modifierFlags.contains(.command)
            return activateSelected(paste: paste)
        default:
            return false
        }
    }

    var processingResult: Result<String, Error>? {
        guard let processingID, history.entries.contains(where: { $0.id == processingID }) else { return nil }
        return Result { try ClipboardTextAction.original.apply(to: processingDraft) }
    }

    @discardableResult func beginProcessing(_ id: UUID, action: ClipboardTextAction = .original) -> Bool {
        guard let entry = history.entries.first(where: { $0.id == id }) else { return false }
        cancelEditing(); cancelProcessing()
        do {
            let output = try action.apply(to: entry.text)
            processingID = id; processingSource = entry.text; textAction = action
            isEditingProcessing = false; processingDraft = output
            status = action.notice(source: entry.text, result: output) ?? ""
            return true
        } catch { status = error.localizedDescription; return false }
    }

    func beginAIProcessing(_ id: UUID, action: BuiltInAITextAction, confirmedSensitive: Bool = false) {
        startAIProcessing(id, action: .builtIn(action), confirmedSensitive: confirmedSensitive)
    }

    func beginCustomAIProcessing(_ id: UUID, action: AICustomTextAction, confirmedSensitive: Bool = false) {
        startAIProcessing(id, action: .custom(action), confirmedSensitive: confirmedSensitive)
    }

    func retryAIProcessing() {
        guard let processingID, let lastAIAction else { return }
        startAIProcessing(processingID, action: lastAIAction, confirmedSensitive: true)
    }

    func confirmPendingSensitiveAction() {
        guard let pending = pendingSensitiveConfirmation else { return }
        pendingSensitiveConfirmation = nil
        switch pending.kind {
        case .textAction(let id, let action):
            startAIProcessing(id, action: action, confirmedSensitive: true)
        case .saveSnippetWithAI(let id):
            saveToSnippetsWithAI(id, confirmedSensitive: true)
        }
    }

    func cancelPendingSensitiveAction() {
        pendingSensitiveConfirmation = nil
    }

    private func startAIProcessing(_ id: UUID, action: QuickAIAction, confirmedSensitive: Bool) {
        guard let entry = history.entries.first(where: { $0.id == id }) else { return }
        if !confirmedSensitive && SensitiveTextFilter.isSensitive(entry.text) {
            pendingSensitiveConfirmation = SensitiveActionConfirmation(kind: .textAction(id, action))
            return
        }
        cancelEditing(); cancelProcessing()
        processingID = id
        processingSource = entry.text
        aiProcessingTitle = action.title
        lastAIAction = action
        isEditingProcessing = false
        processingDraft = ""
        aiProcessingError = nil

        guard let aiAssistant else {
            aiProcessingError = AIError.notConfigured.localizedDescription
            return
        }

        aiProcessingGeneration += 1
        let generation = aiProcessingGeneration
        isAIProcessing = true
        status = "正在通过 \(aiAssistant.activeProfileDisplayName) 处理…"

        aiProcessingTask = Task { [weak self] in
            let result: Result<String, AIError>
            switch action {
            case .builtIn(let builtIn):
                result = await aiAssistant.runTextAction(builtIn, on: entry.text)
            case .custom(let custom):
                result = await aiAssistant.runCustomTextAction(custom, on: entry.text)
            }
            guard let self, self.aiProcessingGeneration == generation, !Task.isCancelled else { return }
            self.isAIProcessing = false
            self.aiProcessingTask = nil
            switch result {
            case .success(let output):
                self.processingDraft = output
                self.aiProcessingError = nil
                self.status = "处理完成，原记录保持不变。"
            case .failure(let error):
                if error != .cancelled {
                    self.aiProcessingError = error.localizedDescription
                    self.status = error.localizedDescription
                }
            }
        }
    }

    @discardableResult func pasteProcessed() -> Bool {
        guard !isAIProcessing, let result = processingResult else { status = "这条记录已删除，请选择其他内容。"; return false }
        do {
            let output = try result.get()
            cancelProcessing()
            dismiss()
            if let pasteTextAction {
                return pasteTextAction(output)
            }
            return writeText(output)
        } catch { status = error.localizedDescription; return false }
    }

    @discardableResult func copyProcessed() -> Bool {
        guard !isAIProcessing, let result = processingResult else { status = "这条记录已删除，请选择其他内容。"; return false }
        do {
            let output = try result.get()
            guard writeText(output) else { status = "复制失败，请重试。"; return false }
            cancelProcessing(); dismiss(); return true
        } catch { status = error.localizedDescription; return false }
    }

    @discardableResult func saveProcessed() -> Bool {
        guard !isAIProcessing, let processingID, let result = processingResult else { status = "这条记录已删除，请选择其他内容。"; return false }
        do {
            guard history.updateText(id: processingID, text: try result.get()) else { status = history.status; return false }
            cancelProcessing(); status = "已修改本条记录；系统剪贴板保持原样。"; return true
        } catch { status = error.localizedDescription; return false }
    }

    func cancelProcessing() {
        aiProcessingGeneration += 1
        aiProcessingTask?.cancel()
        aiProcessingTask = nil
        isAIProcessing = false
        aiProcessingTitle = nil
        aiProcessingError = nil
        lastAIAction = nil
        processingID = nil; textAction = .original; processingDraft = ""; processingSource = ""
        isEditingProcessing = false; status = ""
    }

    @discardableResult func beginEditing(_ id: UUID) -> Bool {
        guard let entry = history.entries.first(where: { $0.id == id }) else { return false }
        cancelProcessing()
        editingID = id; draft = entry.text; status = ""
        return true
    }

    @discardableResult func saveEdit() -> Bool {
        guard let editingID, history.updateText(id: editingID, text: draft) else { status = history.status; return false }
        cancelEditing(); status = "已保存修改，点击记录即可复制。"
        return true
    }

    func cancelEditing() { editingID = nil; draft = ""; status = "" }

    private func installDismissalObservers() {
        let events: NSEvent.EventTypeMask = [.leftMouseDown, .rightMouseDown, .otherMouseDown]
        localClicks = NSEvent.addLocalMonitorForEvents(matching: events) { [weak self] event in
            self?.dismissIfOutside(event.window); return event
        }
        globalClicks = NSEvent.addGlobalMonitorForEvents(matching: events) { [weak self] _ in
            MainActor.assumeIsolated { _ = self?.dismissIfOutside(nil) }
        }
        activationObserver = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                if NSWorkspace.shared.frontmostApplication?.processIdentifier != ProcessInfo.processInfo.processIdentifier { self?.dismiss() }
            }
        }
    }
}
