import AppKit
import Carbon
import SwiftUI
import CubeCore

final class CubePanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private let extensionRegistry: ExtensionHostRegistry
    private let model = AppModel()

    override init() {
        self.extensionRegistry = ExtensionHostRegistry(distribution: .current)
        super.init()
    }

    init(extensionRegistry: ExtensionHostRegistry) {
        self.extensionRegistry = extensionRegistry
        super.init()
        extensionRegistry.connect(model)
    }
    private var panel: CubePanel!
    private var cubeView: CubeView!
    private var surface: CubeSurfaceView!
    private var faceExpansion: FaceExpansionController!
    private var hoverController: CubeHoverController?
    private var statusItem: NSStatusItem!
    private var brightnessMenu: DisplayBrightnessMenu?
    private var inputMenu: DisplayInputMenu?
    private var editor: NSWindow?
    private let settingsNavigation = SettingsNavigation()
    private var screenObserver: NSObjectProtocol?
    private let controlHoldSettings = ControlHoldSettings()
    private let aiAssistant = AIAssistantModel()
    private let clipboardSync = ClipboardSyncModel()
    private lazy var snippetLibrary = SnippetLibraryController(
        controlHoldSettings: controlHoldSettings,
        aiAssistant: aiAssistant,
        clipboardSync: clipboardSync
    )
    private lazy var cubeAIAction = CubeAIActionController(
        aiAssistant: aiAssistant,
        library: snippetLibrary.model,
        markSelfWrite: { [weak self] in self?.snippetLibrary.history.markSelfWrite() },
        markSelfWriteText: { [weak self] text in self?.snippetLibrary.history.markSelfWrite(text: text) },
        capturePasteSnapshot: { [weak self] in
            self?.snippetLibrary.snapshotExternalPasteTarget() ?? ExternalPasteSnapshot(app: nil, field: nil)
        },
        openSettings: { [weak self] in
            self?.showEditor(selectingPage: .aiAssistant)
        },
        openLibraryCapture: { [weak self] text in
            self?.snippetLibrary.capture(text)
        },
        openLibraryDraft: { [weak self] draft in
            self?.snippetLibrary.openEditor(with: draft)
        }
    )
    private lazy var voiceController = VoiceCommandController(
        appModel: model,
        aiAssistant: aiAssistant
    )
    private lazy var releaseGuide = ReleaseGuideController()
    private let lifecycle = LifecycleController()
    private let performanceSettings = PerformanceSettings()
    private let desktopSettings = DesktopAutoHideSettings()
    private var autoHide: DesktopAutoHideCoordinator?
    private var desktopPlacement: DesktopPlacementCoordinator?
    private var accessibilityObserver: NSObjectProtocol?
    private var sleepObserver: NSObjectProtocol?
    private var wakeObserver: NSObjectProtocol?
    private var summonHotKey: EventHotKeyRef?
    private var summonHotKeyHandler: EventHandlerRef?

    func applicationDidFinishLaunching(_ notification: Notification) {
        model.recoverIfNeeded()
        cubeView = CubeView(model: model)
        surface = CubeSurfaceView(cubeView: cubeView)
        surface.contentCaptureRequested = { [weak self] text in self?.snippetLibrary.capture(text) }
        panel = CubePanel(contentRect: NSRect(origin: .zero, size: CubeTheme.windowSize), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.title = "T-Cube"
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.level = .floating
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.isMovable = true
        panel.isMovableByWindowBackground = false
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .canJoinAllApplications, .fullScreenAuxiliary, .ignoresCycle]
        panel.acceptsMouseMovedEvents = true
        panel.contentView = surface
        surface.autoresizingMask = [.width, .height]
        cubeView.editRequested = { [weak self] in self?.showEditor() }
        faceExpansion = FaceExpansionController(model: model)
        faceExpansion.editRequested = { [weak self] face in
            self?.model.selectedFace = face
            self?.showEditor()
        }
        cubeView.faceRequested = { [weak self] face, rect in
            guard let self else { return }
            self.faceExpansion.show(face: face, from: self.cubeView, rect: rect)
        }
        cubeView.launchRequested = { [weak self] slot, face in self?.model.launch(slot: slot, face: face) }
        cubeView.voiceHoldEnabledProvider = { [weak self] in
            self?.aiAssistant.settings.voiceControlEnabled ?? false
        }
        cubeView.voiceHoldStarted = { [weak self] in
            guard let self else { return }
            self.faceExpansion?.close()
            let anchor = self.hoverController?.restingFrame ?? self.panel.frame
            self.voiceController.beginListening(anchorFrame: anchor)
            self.extensionRegistry.notifyVoiceStateChanged(listening: true, completed: false)
        }
        cubeView.voiceHoldEnded = { [weak self] in
            self?.voiceController.focusForKeyboard()
            self?.extensionRegistry.notifyVoiceStateChanged(listening: false, completed: true)
        }
        cubeView.voiceHoldCancelled = { [weak self] in
            self?.voiceController.cancelListening()
            self?.extensionRegistry.notifyVoiceStateChanged(listening: false, completed: false)
        }
        voiceController.onOpenAISettings = { [weak self] in
            self?.showEditor(selectingPage: .aiAssistant)
        }
        voiceController.onExecuteAction = { [weak self] action in
            self?.executeVoiceAction(action)
        }
        model.customAIActionsProvider = { [weak self] in
            self?.aiAssistant.settings.customTextActions ?? []
        }
        model.onBuiltInAction = { [weak self] action in
            guard let self else { return }
            switch action {
            case .contentLibrary: self.snippetLibrary.show()
            case .clipboardHistory: self.snippetLibrary.showHistory()
            case .weeklyDigest: self.snippetLibrary.showWeeklyDigest()
            case .settings: self.showEditor()
            case .hideCube: self.toggleCube()
            }
        }
        model.onAIAction = { [weak self] target, title in
            guard let self else { return }
            self.faceExpansion?.close()
            let anchor = self.hoverController?.restingFrame ?? self.panel.frame
            self.cubeAIAction.trigger(target: target, slotTitle: title, anchorFrame: anchor)
        }
        aiAssistant.openSettingsRequested = { [weak self] in
            self?.cubeAIAction.dismiss()
            self?.snippetLibrary.dismiss()
            self?.showEditor(selectingPage: .aiAssistant)
        }
        model.onChange = { [weak self, weak surface] in
            self?.cubeView.refreshTextures()
            self?.applySize()
            self?.extensionRegistry.notifyDesktopGeometryChanged()
            if let self { surface?.input.updateInteractionHelp(expandsFaces: self.model.configuration.expandsFacesOnClick) }
        }
        model.onAppearanceChange = { [weak self] in self?.cubeView.refreshAppearance() }
        model.onIconsChange = { [weak self] in self?.cubeView.refreshTextures() }
        model.startWebsiteIcons()
        applySize(restoring: true)
        let hover = CubeHoverController(window: panel, settings: model.configuration.hover)
        hoverController = hover
        model.onPlacementRequested = { [weak self] in self?.placeCube(at: $0) }
        model.onConfigurationRestored = { [weak self] in
            guard let self, let hover = self.hoverController else { return }
            if let position = self.model.configuration.windowPosition {
                hover.restoreRestingFrame(at: NSPoint(x: position.x, y: position.y))
                do { try self.desktopPlacement?.recordRestingPosition() }
                catch { self.model.report(error) }
            }
            self.surface.synchronizeRenderingVisibility()
        }
        hover.onHoverChange = { [weak self] hovered in
            self?.cubeView.setHovered(hovered)
            self?.extensionRegistry.notifyCubeHoverChanged(hovered)
        }
        hover.onRestingPositionChange = { [weak self] in self?.model.savePosition($0) }
        hover.onRestingFrameCommitted = { [weak self] in
            do { try self?.desktopPlacement?.recordRestingPosition() }
            catch { self?.model.report(error) }
            self?.autoHide?.refreshFullscreen()
            self?.extensionRegistry.notifyDesktopGeometryChanged()
        }
        hover.onDisplayFrameChange = { [weak self] _ in
            self?.extensionRegistry.notifyDesktopGeometryChanged()
        }
        do { desktopPlacement = try DesktopPlacementCoordinator(hoverController: hover, panel: panel) }
        catch { model.report(error) }
        surface.input.hoverChanged = { [weak hover] _ in hover?.checkPointer() }
        surface.input.hoverPointChanged = { [weak hover] in hover?.pointerChanged(to: $0) }
        surface.input.modifierFlagsChanged = { [weak hover] in hover?.modifierFlagsChanged($0, at: $1) }
        cubeView.interactionChanged = { [weak self, weak hover] active in
            if !active { hover?.checkPointer() }
            hover?.setInteractionActive(active)
            self?.extensionRegistry.notifyCubeInteractionChanged(active)
        }
        cubeView.onPrimaryDragMoved = { [weak self] frame in
            self?.extensionRegistry.notifyCubeDragMoved(to: frame)
        }
        cubeView.positionCommitted = { [weak self, weak hover] frame in
            hover?.commitMovedFrame(frame)
            if let resting = hover?.restingFrame {
                self?.extensionRegistry.notifyCubeDragCommitted(to: resting)
            }
        }
        cubeView.onSpinDelta = { [weak self] delta in
            self?.extensionRegistry.notifyCubeSpin(delta: delta)
        }
        cubeView.idlePowerSavingEnabled = performanceSettings.idlePowerSavingEnabled
        performanceSettings.onChange = { [weak self] enabled in
            self?.cubeView.idlePowerSavingEnabled = enabled
            self?.extensionRegistry.broadcast(.powerSavingChanged(enabled))
            if enabled { self?.extensionRegistry.pauseAll() }
        }
        surface.enableRenderingManagement()
        panel.orderFrontRegardless()
        surface.synchronizeRenderingVisibility()
        hover.startTrackingPointer()
        let autoHide = DesktopAutoHideCoordinator(panel: panel, hover: hover, settings: desktopSettings,
            physicalScreens: { NSScreen.screens.map(\.frame) },
            busy: { [weak self, weak hover] in
                hover?.isInteracting == true
                    || self?.faceExpansion.isVisible == true
                    || self?.cubeAIAction.isVisible == true
                    || self?.voiceController.isVisible == true
                    || self?.voiceController.isActive == true
                    || self?.releaseGuide.isVisible == true
                    || self?.editor?.isVisible == true
                    || self?.extensionRegistry.isBusyForAutoHide == true
            })
        autoHide.willHide = { [weak self] in
            self?.voiceController.cancelListening()
            self?.faceExpansion.close()
            self?.cubeView.setHovered(false)
            self?.extensionRegistry.broadcast(.visibilityChanged(false))
            self?.extensionRegistry.pauseAll()
        }
        autoHide.didChangePresentation = { [weak self] in
            guard let self else { return }
            self.surface.synchronizeRenderingVisibility()
            let presentation = self.autoHide?.presentation ?? .cube
            let visible = presentation == .cube
            self.extensionRegistry.notifyPresentationChanged(presentation, edgeHandle: self.autoHide?.currentEdge)
            self.extensionRegistry.broadcast(.visibilityChanged(visible))
            if !visible { self.extensionRegistry.pauseAll() }
        }
        self.autoHide = autoHide
        autoHide.start()
        extensionRegistry.attachHost(DesktopHostBridge(
            restingFrame: { [weak self] in self?.hoverController?.restingFrame ?? self?.panel.frame ?? .zero },
            displayFrame: { [weak self] in self?.panel.frame ?? .zero },
            cubeScale: { [weak self] in self?.model.configuration.scale ?? 1.0 },
            isHovered: { [weak self] in self?.hoverController?.isHovered == true },
            isInteracting: { [weak self] in self?.hoverController?.isInteracting == true },
            isIdlePowerSaving: { [weak self] in self?.performanceSettings.idlePowerSavingEnabled == true },
            isReducedMotion: { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion },
            presentation: { [weak self] in self?.autoHide?.presentation ?? .cube },
            edgeHandle: { [weak self] in self?.autoHide?.currentEdge },
            setCubeVisualOffset: { [weak self] offset in
                self?.hoverController?.setVisualOffset(offset)
            },
            moveCubeRestingOrigin: { [weak self] origin, commit in
                self?.hoverController?.moveRestingOrigin(to: origin, commit: commit)
            },
            revealFromEdge: { [weak self] in
                guard let self else { return }
                self.autoHide?.reveal()
                self.surface.synchronizeRenderingVisibility()
            },
            openAppearanceSettings: { [weak self] in
                self?.showEditor(selectingPage: .appearance)
            },
            triggerCubeHoverCheck: { [weak self] in
                self?.hoverController?.checkPointer()
            }
        ))
        createMenu()
        snippetLibrary.controlHoldReserved = { [weak hover] held in
            hover?.reservesControlHold(held: held, at: NSEvent.mouseLocation) ?? false
        }
        clipboardSync.attach(history: snippetLibrary.history)
        snippetLibrary.start()
        clipboardSync.start()
        controlHoldSettings.onSummonShortcutChange = { [weak self] in self?.configureSummonHotKey() }
        configureSummonHotKey()
        lifecycle.onRequestOpenSettings = { [weak self] in self?.showEditor(selectingPage: .lifecycle) }
        lifecycle.start()
        accessibilityObserver = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                _ = self?.surface.resumeRendering()
                self?.extensionRegistry.notifyReducedMotionChanged(NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
            }
        }
        sleepObserver = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.clipboardSync.handleSleep()
                self?.extensionRegistry.pauseAll()
            }
        }
        wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.clipboardSync.handleWake()
                self?.extensionRegistry.notifyWakeFromSleep()
            }
        }
        screenObserver = NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.applySize()
                self?.desktopPlacement?.screenTopologyChanged()
                self?.autoHide?.refreshFullscreen()
                self?.surface.synchronizeRenderingVisibility()
                self?.extensionRegistry.notifyDesktopGeometryChanged()
            }
        }
        releaseGuide.onAction = { [weak self] action in
            switch action {
            case .openAISettings:
                self?.showEditor(selectingPage: .aiAssistant)
            }
        }
        let appVersion = ReleaseVersion(
            Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0"
        ) ?? ReleaseVersion("0.0.0")!
        if !ProcessInfo.processInfo.arguments.contains("--content-library") {
            let shouldOpenEditorAfterGuide = model.isFirstLaunch
            Task { @MainActor [weak self] in
                do { try await Task.sleep(for: .milliseconds(550)) } catch { return }
                guard let self else { return }
                let shown = self.releaseGuide.presentIfNeeded(currentVersion: appVersion) { [weak self] in
                    if shouldOpenEditorAfterGuide { self?.showEditor() }
                }
                if !shown && shouldOpenEditorAfterGuide {
                    self.showEditor()
                }
            }
        } else if model.isFirstLaunch {
            showEditor()
        }
        if ProcessInfo.processInfo.arguments.contains("--content-library") { snippetLibrary.show() }
        extensionRegistry.broadcast(.launched)
    }

    private func applySize(restoring: Bool = false) {
        let size = NSSize(width: CubeTheme.windowSize.width * model.configuration.scale, height: CubeTheme.windowSize.height * model.configuration.scale)
        if let hoverController {
            hoverController.configure(baseSize: size, settings: model.configuration.hover)
            return
        }
        var origin = panel.frame.origin
        if restoring {
            if let stored = model.configuration.windowPosition { origin = NSPoint(x: stored.x, y: stored.y) }
            else if let visible = NSScreen.main?.visibleFrame { origin = NSPoint(x: visible.maxX - size.width - 24, y: visible.maxY - size.height - 35) }
        } else {
            origin.x += (panel.frame.width - size.width) / 2
            origin.y += (panel.frame.height - size.height) / 2
        }
        origin = WindowPlacement.clamp(origin, size: size, screens: NSScreen.screens.map(\.visibleFrame))
        let frame = NSRect(origin: origin, size: size)
        if panel.frame != frame {
            panel.setFrame(frame, display: true)
            if !restoring { model.savePosition(origin) }
        }
    }

    private func createMenu() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem.autosaveName = "T-Cube.StatusItem"
        statusItem.button?.image = StatusItemIcon.make()
        statusItem.button?.setAccessibilityLabel("T-Cube 菜单")
        statusItem.button?.toolTip = "T-Cube · 桌面立方体启动器"
        let menu = StatusMenuLayout.make(target: self, actions: .init(
            toggleCube: #selector(toggleCube), contentLibrary: #selector(openContentLibrary),
            clipboardHistory: #selector(openClipboardHistory), weeklyDigest: #selector(openWeeklyDigest),
            pauseClipboard: #selector(pauseClipboardHistory),
            settings: #selector(openEditor),
            checkUpdates: #selector(checkUpdates),
            changeSize: #selector(changeSize(_:)), quit: #selector(quit)),
            placementMenu: CubePlacementMenu { [weak self] in self?.placeCube(at: $0) }, extraItems: extensionRegistry.menuItems())
        menu.delegate = self
        statusItem.menu = menu
        brightnessMenu = DisplayBrightnessMenu(menu: menu)
        inputMenu = DisplayInputMenu(menu: menu)
        let mainMenu = NSMenu()
        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu(title: "T-Cube")
        appMenu.delegate = self
        let contentItem = NSMenuItem(title: "常用内容…", action: #selector(openContentLibrary), keyEquivalent: " ")
        contentItem.keyEquivalentModifierMask = [.command, .shift]
        contentItem.target = self
        appMenu.addItem(contentItem)
        let historyItem = NSMenuItem(title: "剪贴板历史…", action: #selector(openClipboardHistory), keyEquivalent: "")
        historyItem.target = self
        appMenu.addItem(historyItem)
        let pauseHistoryItem = NSMenuItem(title: "暂停剪贴板记录", action: #selector(pauseClipboardHistory), keyEquivalent: "")
        pauseHistoryItem.target = self
        appMenu.addItem(pauseHistoryItem)
        let settings = NSMenuItem(title: "设置…", action: #selector(openEditor), keyEquivalent: ",")
        settings.target = self
        appMenu.addItem(settings)
        appMenu.addItem(.separator())
        let quitItem = NSMenuItem(title: "退出 T-Cube", action: #selector(quit), keyEquivalent: "q")
        quitItem.target = self
        appMenu.addItem(quitItem)
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)
        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)
        NSApp.mainMenu = mainMenu
    }

    func menuWillOpen(_ menu: NSMenu) {
        if menu === statusItem?.menu { brightnessMenu?.beginTracking(); inputMenu?.beginTracking() }
    }

    func menuDidClose(_ menu: NSMenu) {
        if menu === statusItem?.menu { brightnessMenu?.endTracking(); inputMenu?.endTracking() }
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.items.first(where: { $0.action == #selector(toggleCube) })?.title = autoHide?.presentation == .cube ? "隐藏立方体" : "显示立方体"
        menu.items.first(where: { $0.action == #selector(openClipboardHistory) })?.title =
            snippetLibrary.history.isEnabled ? "剪贴板历史…（记录中）" : "剪贴板历史…（已暂停）"
        if let toggleRecord = menu.items.first(where: { $0.action == #selector(pauseClipboardHistory) }) {
            toggleRecord.title = snippetLibrary.history.isEnabled ? "暂停剪贴板记录" : "恢复剪贴板记录"
            toggleRecord.isHidden = false
        }
        StatusMenuLayout.updateSizeSelection(in: menu, scale: model.configuration.scale)
    }
    @objc private func toggleCube() {
        faceExpansion.close()
        if let autoHide {
            if autoHide.presentation == .cube { autoHide.setUserVisible(false) }
            else { autoHide.reveal() }
        }
        surface.synchronizeRenderingVisibility()
    }
    @objc private func changeSize(_ sender: NSMenuItem) {
        guard let scale = sender.representedObject as? Double else { return }
        model.change { $0.scale = scale }
    }
    @objc private func openContentLibrary() { snippetLibrary.show() }
    @objc private func openClipboardHistory() { snippetLibrary.showHistory() }
    @objc private func openWeeklyDigest() { snippetLibrary.showWeeklyDigest() }
    @objc private func pauseClipboardHistory() {
        if snippetLibrary.history.isEnabled { snippetLibrary.history.pause() }
        else { snippetLibrary.history.enable() }
    }
    @objc private func checkUpdates() { lifecycle.checkForUpdates() }
    @objc private func openEditor() { showEditor() }
    @objc private func openAppearanceSettings() { showEditor(selectingPage: .appearance) }

    private func placeCube(at placement: CubePlacement) {
        faceExpansion.close()
        autoHide?.reveal()
        panel.ignoresMouseEvents = false
        panel.orderFrontRegardless()
        hoverController?.place(at: placement)
        hoverController?.checkPointer()
        autoHide?.refreshFullscreen()
    }

    private func configureSummonHotKey() {
        unregisterSummonHotKey()
        guard controlHoldSettings.summonShortcutEnabled else { return }
        var event = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let context = Unmanaged.passUnretained(self).toOpaque()
        let installed = InstallEventHandler(GetApplicationEventTarget(), { _, event, context in
            var received = EventHotKeyID()
            guard let event,
                  GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &received) == noErr,
                  received.signature == 0x54435542, received.id == 2, let context else {
                return OSStatus(eventNotHandledErr)
            }
            MainActor.assumeIsolated {
                Unmanaged<AppDelegate>.fromOpaque(context).takeUnretainedValue().summonOrToggleCube()
            }
            return noErr
        }, 1, &event, context, &summonHotKeyHandler)
        guard installed == noErr else { return }
        let id = EventHotKeyID(signature: 0x54435542, id: 2)
        if RegisterEventHotKey(UInt32(kVK_Space), UInt32(cmdKey | optionKey), id, GetApplicationEventTarget(), 0, &summonHotKey) == noErr {
            controlHoldSettings.summonShortcutLabel = "⌥⌘Space"
        } else if RegisterEventHotKey(UInt32(kVK_Space), UInt32(controlKey | optionKey), id, GetApplicationEventTarget(), 0, &summonHotKey) == noErr {
            controlHoldSettings.summonShortcutLabel = "⌃⌥Space"
        } else {
            unregisterSummonHotKey()
            controlHoldSettings.summonShortcutLabel = "已被占用"
        }
    }

    private func unregisterSummonHotKey() {
        if let summonHotKey { UnregisterEventHotKey(summonHotKey) }
        if let summonHotKeyHandler { RemoveEventHandler(summonHotKeyHandler) }
        summonHotKey = nil
        summonHotKeyHandler = nil
    }

    private func summonOrToggleCube() {
        faceExpansion.close()
        let pointer = NSEvent.mouseLocation
        let currentlyVisible = autoHide?.presentation == .cube && panel.isVisible
        if currentlyVisible {
            if controlHoldSettings.summonNearPointer, let hoverController {
                let dx = pointer.x - hoverController.restingFrame.midX
                let dy = pointer.y - hoverController.restingFrame.midY
                if hypot(dx, dy) > 120 {
                    hoverController.summonNear(point: pointer)
                    panel.orderFrontRegardless()
                    surface.synchronizeRenderingVisibility()
                    return
                }
            }
            autoHide?.setUserVisible(false)
            surface.synchronizeRenderingVisibility()
            return
        }
        autoHide?.reveal()
        panel.ignoresMouseEvents = false
        if controlHoldSettings.summonNearPointer {
            hoverController?.summonNear(point: pointer)
        }
        panel.orderFrontRegardless()
        hoverController?.checkPointer()
        autoHide?.refreshFullscreen()
        surface.synchronizeRenderingVisibility()
    }

    private func executeVoiceAction(_ action: VoiceCommandAction) {
        switch action {
        case .expandFace(let face):
            cubeAIAction.dismiss()
            cubeView.presentFace(face)
            let centerRect = NSRect(x: cubeView.bounds.midX - 1, y: cubeView.bounds.midY - 1, width: 2, height: 2)
            faceExpansion.show(face: face, from: cubeView, rect: centerRect)
        case .launchSlot(let face, let slot, _):
            faceExpansion.close()
            model.selectedFace = face
            model.launch(slot: slot, face: face)
        case .builtInAction(let target):
            faceExpansion.close()
            model.onBuiltInAction?(target)
        case .aiAction(let target, let title):
            model.onAIAction?(target, title)
        case .adHocClipboardAI(let instruction, let title):
            faceExpansion.close()
            let anchor = hoverController?.restingFrame ?? panel.frame
            cubeAIAction.triggerAdHoc(instruction: instruction, title: title, anchorFrame: anchor)
        case .unsupported:
            break
        }
    }

    @objc private func quit() { NSApp.terminate(nil) }

    func applicationWillTerminate(_ notification: Notification) {
        extensionRegistry.broadcast(.terminating)
        extensionRegistry.disposeAll()
        controlHoldSettings.onSummonShortcutChange = nil
        unregisterSummonHotKey()
        brightnessMenu?.stop()
        inputMenu?.stop()
        lifecycle.stop()
        autoHide?.stop()
        aiAssistant.stopSchedulers()
        voiceController.stop()
        releaseGuide.stop()
        cubeAIAction.stop()
        clipboardSync.stop()
        snippetLibrary.stop()
        model.stopThemeCycle()
        cubeView.suspendAnimationUpdates()
        hoverController?.stopTrackingPointer()
        faceExpansion?.close()
        if let screenObserver { NotificationCenter.default.removeObserver(screenObserver) }
        if let accessibilityObserver { NSWorkspace.shared.notificationCenter.removeObserver(accessibilityObserver) }
        if let sleepObserver { NSWorkspace.shared.notificationCenter.removeObserver(sleepObserver) }
        if let wakeObserver { NSWorkspace.shared.notificationCenter.removeObserver(wakeObserver) }
    }

    private func showEditor(selectingPage page: SettingsPage? = nil) {
        faceExpansion?.close()
        cubeAIAction.dismiss()
        if let page {
            settingsNavigation.select(page)
        }
        if editor == nil {
            let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1020, height: 700), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
            window.title = "T-Cube · 设置"
            window.minSize = NSSize(width: 960, height: 600)
            window.titlebarAppearsTransparent = true
            window.isOpaque = false
            window.backgroundColor = .clear
            window.contentView = NSHostingView(rootView: EditorView(
                model: model,
                lifecycle: lifecycle,
                performance: performanceSettings,
                desktop: desktopSettings,
                controlHold: controlHoldSettings,
                aiAssistant: aiAssistant,
                clipboardSync: clipboardSync,
                clipboardHistory: snippetLibrary.history,
                extensionRegistry: extensionRegistry,
                navigation: settingsNavigation,
                openReleaseGuide: { [weak self] in
                    guard let self else { return }
                    let version = ReleaseVersion(
                        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0"
                    ) ?? ReleaseVersion("0.0.0")!
                    self.releaseGuide.presentLatest(currentVersion: version)
                }
            ))
            window.isReleasedWhenClosed = false
            window.center()
            editor = window
        }
        NSApp.activate(ignoringOtherApps: true)
        editor?.makeKeyAndOrderFront(nil)
    }
}
