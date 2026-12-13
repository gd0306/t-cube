import AppKit
import Combine
import SwiftUI
import CubeCore
import ApplicationServices
import Carbon

struct PasteEligibility {
    static func allows(target: pid_t?, frontmost: pid_t?, own: pid_t, trusted: Bool, sameField: Bool) -> Bool {
        trusted && sameField && target != nil && target != own && target == frontmost
    }

    static func focusedTextField(pid: pid_t) -> AXUIElement? {
        guard AXIsProcessTrusted() else { return nil }
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(AXUIElementCreateApplication(pid), kAXFocusedUIElementAttribute as CFString, &value) == .success,
              let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        let element = value as! AXUIElement
        var role: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXRoleAttribute as CFString, &role) == .success,
              let role = role as? String, ["AXTextField", "AXTextArea", "AXComboBox"].contains(role) else { return nil }
        return element
    }
}

struct ExternalPasteSnapshot {
    let app: NSRunningApplication?
    let field: AXUIElement?
}

final class SnippetPanel: NSPanel {
    var dismissed: (() -> Void)?
    override func cancelOperation(_ sender: Any?) { dismissed?() }
}

@MainActor
final class SnippetLibraryController {
    let model: SnippetLibraryModel
    let history: ClipboardHistoryModel
    let aiAssistant: AIAssistantModel?
    let clipboardSync: ClipboardSyncModel?
    private let pasteboard: NSPasteboard
    private let navigation = ClipboardPanelNavigation()
    var currentNavigationMode: ClipboardPanelNavigation.Mode { navigation.mode }
    private var panel: SnippetPanel?
    private var target: NSRunningApplication?
    private var targetField: AXUIElement?
    private var lastExternal: NSRunningApplication?
    private var activationObserver: NSObjectProtocol?
    private var restoreObserver: NSObjectProtocol?
    private var hotKey: EventHotKeyRef?
    private var handler: EventHandlerRef?
    private var pasteTask: Task<Void, Never>?
    private var controlHold: ControlHoldMonitor?
    private var modeSubscription: AnyCancellable?
    let controlHoldSettings: ControlHoldSettings?
    var controlHoldReserved: (Bool) -> Bool = { _ in false }
    private(set) lazy var quickHistory = ClipboardQuickController(history: history,
        copyText: { [weak self] text in self?.use(text, paste: false) ?? false },
        copyImage: { [weak self] image in self?.useImage(image, paste: false) ?? false },
        openManager: { [weak self] in self?.showHistory() },
        pasteText: { [weak self] text in self?.use(text, paste: true) ?? false },
        pasteImage: { [weak self] image in self?.useImage(image, paste: true) ?? false },
        saveSnippet: { [weak self] text in self?.capture(text) },
        saveSnippetWithAI: { [weak self] text in self?.captureWithAI(text) },
        aiAssistant: aiAssistant)

    init(pasteboard: NSPasteboard = .general, history: ClipboardHistoryModel? = nil, model: SnippetLibraryModel? = nil,
         controlHoldSettings: ControlHoldSettings? = nil, aiAssistant: AIAssistantModel? = nil,
         clipboardSync: ClipboardSyncModel? = nil) {
        self.pasteboard = pasteboard
        self.history = history ?? ClipboardHistoryModel(pasteboard: pasteboard)
        self.model = model ?? SnippetLibraryModel()
        self.controlHoldSettings = controlHoldSettings
        self.aiAssistant = aiAssistant
        self.clipboardSync = clipboardSync
        if let aiAssistant {
            aiAssistant.attach(history: self.history, library: self.model)
        }
        if let clipboardSync {
            clipboardSync.attach(history: self.history)
        }
        rememberExternal()
        restoreObserver = NotificationCenter.default.addObserver(forName: .tCubeLibraryDidRestore, object: nil, queue: .main) { [weak self] notification in
            guard let url = notification.object as? URL else { return }
            MainActor.assumeIsolated { self?.model.reloadIfMatchingStore(url) }
        }
        activationObserver = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.rememberExternal() }
        }
        modeSubscription = navigation.$mode.sink { [weak self] mode in
            self?.panel?.title = "T-Cube · \(mode.rawValue)"
        }
    }

    private func rememberExternal() {
        if let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier != ProcessInfo.processInfo.processIdentifier {
            lastExternal = app
        }
    }

    func snapshotExternalPasteTarget() -> ExternalPasteSnapshot {
        rememberExternal()
        let app = lastExternal
        let field = app.flatMap { PasteEligibility.focusedTextField(pid: $0.processIdentifier) }
        return ExternalPasteSnapshot(app: app, field: field)
    }

    private func capturePasteTarget() {
        let snapshot = snapshotExternalPasteTarget()
        target = snapshot.app
        targetField = snapshot.field
    }

    func applyControlHoldSettings() {
        let enabled = controlHoldSettings?.isEnabled ?? true
        let duration = controlHoldSettings?.durationSeconds ?? ControlHoldGesture.duration
        if !enabled {
            controlHold?.stop()
            controlHold = nil
            return
        }
        if let existing = controlHold {
            existing.setHoldDuration(duration)
            return
        }
        let monitor = ControlHoldMonitor(holdDuration: duration, onSuspend: { [weak self] in self?.quickHistory.dismiss() }) { [weak self] in
            guard let self, self.panel?.attachedSheet == nil, NSApp.modalWindow == nil else { return }
            self.capturePasteTarget()
            self.quickHistory.show()
        }
        controlHold = monitor
        monitor.controlReserved = { [weak self] held in self?.controlHoldReserved(held) ?? false }
        monitor.start()
    }

    func start() {
        history.enable()
        quickHistory.prepare()
        controlHoldSettings?.onChange = { [weak self] in self?.applyControlHoldSettings() }
        applyControlHoldSettings()
        var event = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let context = Unmanaged.passUnretained(self).toOpaque()
        let installed = InstallEventHandler(GetApplicationEventTarget(), { _, event, context in
            var received = EventHotKeyID()
            guard let event, GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &received) == noErr, received.signature == 0x54435542, received.id == 1 else { return OSStatus(eventNotHandledErr) }
            guard let context else { return OSStatus(eventNotHandledErr) }
            MainActor.assumeIsolated {
                Unmanaged<SnippetLibraryController>.fromOpaque(context).takeUnretainedValue().toggle()
            }
            return noErr
        }, 1, &event, context, &handler)
        guard installed == noErr else { model.status = "快捷键注册失败，请从菜单打开常用内容。"; return }
        let id = EventHotKeyID(signature: 0x54435542, id: 1)
        let result = RegisterEventHotKey(UInt32(kVK_Space), UInt32(cmdKey | shiftKey), id, GetApplicationEventTarget(), 0, &hotKey)
        if result != noErr { model.status = "⌘⇧Space 已被占用，请从菜单或立方体打开。" }
    }

    func stop() {
        controlHoldSettings?.onChange = nil
        modeSubscription?.cancel(); modeSubscription = nil
        controlHold?.stop(); controlHold = nil
        quickHistory.stop()
        history.shutdown()
        pasteTask?.cancel()
        if let hotKey { UnregisterEventHotKey(hotKey) }
        if let handler { RemoveEventHandler(handler) }
        if let activationObserver { NSWorkspace.shared.notificationCenter.removeObserver(activationObserver) }
        if let restoreObserver { NotificationCenter.default.removeObserver(restoreObserver) }
        hotKey = nil; handler = nil
    }

    func toggle() {
        if panel?.isVisible == true { dismiss() }
        else { show() }
    }

    func dismiss() {
        panel?.orderOut(nil)
        if let target, !target.isTerminated { target.activate(options: []) }
    }

    func capture(_ text: String) {
        navigation.mode = .library
        model.pendingCapture = text
        show()
    }

    func captureWithAI(_ text: String) {
        navigation.mode = .library
        model.pendingAICapture = text
        show()
    }

    func openEditor(with draft: TextSnippet) {
        if panel?.attachedSheet != nil {
            model.status = "请先完成或取消当前编辑，再导入 AI 模板草稿。"
            show(preservingSheet: true)
            return
        }
        navigation.mode = .library
        model.pendingDraft = draft
        show()
    }

    func showHistory() {
        if panel?.attachedSheet != nil {
            model.status = "请先完成或取消当前编辑，再打开剪贴板历史。"
            show(preservingSheet: true)
            return
        }
        navigation.mode = .history
        show()
    }

    func showWeeklyDigest() {
        if panel?.attachedSheet != nil {
            model.status = "请先完成或取消当前编辑，再打开每周汇总。"
            show(preservingSheet: true)
            return
        }
        navigation.mode = .weeklyDigest
        show()
    }

    func show(preservingSheet: Bool = false) {
        quickHistory.dismiss()
        pasteTask?.cancel()
        if panel?.isVisible != true {
            capturePasteTarget()
        }
        if panel == nil {
            let window = SnippetPanel(contentRect: NSRect(x: 0, y: 0, width: 900, height: 660), styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
            window.title = "T-Cube · \(navigation.mode.rawValue)"
            window.dismissed = { [weak self] in self?.dismiss() }
            window.minSize = NSSize(width: 800, height: 600)
            window.isReleasedWhenClosed = false
            window.level = .floating
            window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
            window.contentView = NSHostingView(rootView: ClipboardPanelView(
                navigation: navigation, library: model, history: history, aiAssistant: aiAssistant,
                clipboardSync: clipboardSync,
                useText: { [weak self] text, paste in self?.use(text, paste: paste) },
                useImage: { [weak self] image, paste in self?.useImage(image, paste: paste) },
                requestPasteAccess: { [weak self] in self?.requestPasteAccess() }))
            panel = window
        }
        if let panel, let screen = NSScreen.screens.first(where: { $0.frame.contains(NSEvent.mouseLocation) }) ?? NSScreen.main {
            let visible = screen.visibleFrame
            let mouse = NSEvent.mouseLocation
            let origin = NSPoint(x: max(visible.minX, min(mouse.x - panel.frame.width / 2, visible.maxX - panel.frame.width)), y: max(visible.minY, min(mouse.y - panel.frame.height / 2, visible.maxY - panel.frame.height)))
            panel.setFrameOrigin(origin)
        }
        NSApp.activate(ignoringOtherApps: true)
        panel?.makeKeyAndOrderFront(nil)
        if !preservingSheet {
            NotificationCenter.default.post(name: Notification.Name("TCubeSnippetSearchFocus"), object: nil)
        }
    }

    func requestPasteAccess() {
        let key = "AXTrustedCheckOptionPrompt"
        if AXIsProcessTrustedWithOptions([key: true] as CFDictionary) {
            model.status = "已允许直接粘贴。请回到输入框，再用 ⌘⇧Space 呼出。"
        } else {
            model.status = "请在系统设置 → 隐私与安全性 → 辅助功能中允许 T-Cube，然后重新呼出内容库。复制功能可直接使用。"
        }
    }

    private func focusedField(pid: pid_t) -> AXUIElement? {
        PasteEligibility.focusedTextField(pid: pid)
    }

    @discardableResult func use(_ text: String, paste: Bool) -> Bool {
        guard !text.isEmpty else { return false }
        return use(paste: paste, selfWriteText: text) { pasteboard.setString(text, forType: .string) }
    }

    @discardableResult func useImage(_ image: ClipboardHistoryImage, paste: Bool) -> Bool {
        use(paste: paste, selfWriteText: nil) { pasteboard.setData(image.pngData, forType: .png) }
    }

    /// Text and image writes use exactly the same focus, permission and change-count gates.
    private func use(paste: Bool, selfWriteText: String?, write: () -> Bool) -> Bool {
        pasteTask?.cancel()
        pasteboard.clearContents()
        let written = write()
        history.markSelfWrite(text: selfWriteText)
        guard written else { model.status = "无法写入剪贴板，请重试。"; return false }
        model.status = "已复制"
        guard paste else { return true }
        guard AXIsProcessTrusted() else { requestPasteAccess(); return true }
        guard let target, !target.isTerminated, let originalField = targetField else {
            model.status = "已复制。请先点中目标输入框，再按 ⌘⇧Space 呼出后粘贴。"; return true
        }
        let changeCount = pasteboard.changeCount
        panel?.orderOut(nil)
        target.activate(options: [])
        pasteTask = Task { [weak self] in
            for _ in 0..<20 {
                do { try await Task.sleep(for: .milliseconds(50)) } catch { return }
                guard let self, !Task.isCancelled else { return }
                let pid = target.processIdentifier
                let focused = self.focusedField(pid: pid)
                if PasteEligibility.allows(target: pid, frontmost: NSWorkspace.shared.frontmostApplication?.processIdentifier,
                    own: ProcessInfo.processInfo.processIdentifier, trusted: AXIsProcessTrusted(),
                    sameField: focused.map { CFEqual($0, originalField) } ?? false),
                    !target.isTerminated, self.pasteboard.changeCount == changeCount {
                    guard let down = CGEvent(keyboardEventSource: nil, virtualKey: 9, keyDown: true),
                          let up = CGEvent(keyboardEventSource: nil, virtualKey: 9, keyDown: false) else { break }
                    down.flags = .maskCommand; up.flags = .maskCommand
                    down.postToPid(pid); up.postToPid(pid)
                    self.model.status = "已向原输入位置发送粘贴"
                    return
                }
            }
            guard let self, !Task.isCancelled else { return }
            self.model.status = "原输入位置已变化，内容已复制，可手动粘贴。"
        }
        return true
    }
}
