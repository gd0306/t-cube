import AppKit
import CubeCore
import SwiftUI

final class ReleaseGuidePanel: NSPanel {
    var onPrevious: (() -> Void)?
    var onNextOrFinish: (() -> Void)?
    var onDismiss: (() -> Void)?

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    override func cancelOperation(_ sender: Any?) {
        onDismiss?()
    }

    override func sendEvent(_ event: NSEvent) {
        if event.type == .keyDown {
            let modifiers = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            if event.keyCode == 53 {
                onDismiss?()
                return
            }
            if modifiers.isEmpty {
                switch event.keyCode {
                case 36, 76, 124: // Return, Keypad Enter, Right Arrow
                    onNextOrFinish?()
                    return
                case 123: // Left Arrow
                    onPrevious?()
                    return
                default:
                    break
                }
            }
        }
        super.sendEvent(event)
    }
}

@MainActor
final class ReleaseGuideController: ObservableObject {
    @Published private(set) var entry: ReleaseGuideEntry?
    @Published var pageIndex: Int = 0

    var onAction: ((ReleaseGuideAction) -> Void)?
    var isVisible: Bool { panel?.isVisible == true }
    var panelContentBoundsForTesting: NSRect? { panel?.contentView?.bounds }
    var hostingFrameForTesting: NSRect? { hostingView?.frame }

    private let store: ReleaseGuideStateStore
    private let catalog: [ReleaseGuideEntry]
    private var panel: ReleaseGuidePanel?
    private var hostingView: NSView?
    private var completionHandler: (() -> Void)?

    init(
        store: ReleaseGuideStateStore = ReleaseGuideStateStore(),
        catalog: [ReleaseGuideEntry] = ReleaseGuideCatalog.entries
    ) {
        self.store = store
        self.catalog = catalog
    }

    var currentPage: ReleaseGuidePage? {
        guard let entry, entry.pages.indices.contains(pageIndex) else { return nil }
        return entry.pages[pageIndex]
    }

    var isFirstPage: Bool { pageIndex <= 0 }
    var isLastPage: Bool {
        guard let entry else { return true }
        return pageIndex >= max(0, entry.pages.count - 1)
    }

    func hasGuide(for currentVersion: ReleaseVersion) -> Bool {
        ReleaseGuidePlanner.latestGuide(for: currentVersion, in: catalog) != nil
    }

    @discardableResult
    func presentIfNeeded(
        currentVersion: ReleaseVersion,
        presentWindow: Bool = true,
        onFinished: (() -> Void)? = nil
    ) -> Bool {
        let lastSeen = store.loadLastSeenVersion()
        guard let pending = ReleaseGuidePlanner.pendingGuide(
            currentVersion: currentVersion,
            lastSeenVersion: lastSeen,
            in: catalog
        ) else {
            return false
        }
        present(entry: pending, presentWindow: presentWindow, onFinished: onFinished)
        return true
    }

    @discardableResult
    func presentLatest(
        currentVersion: ReleaseVersion,
        presentWindow: Bool = true,
        onFinished: (() -> Void)? = nil
    ) -> Bool {
        guard let latest = ReleaseGuidePlanner.latestGuide(for: currentVersion, in: catalog) else {
            return false
        }
        present(entry: latest, presentWindow: presentWindow, onFinished: onFinished)
        return true
    }

    func goPrevious() {
        guard pageIndex > 0 else { return }
        pageIndex -= 1
    }

    func goNextOrFinish() {
        if isLastPage {
            dismiss()
        } else {
            pageIndex += 1
        }
    }

    func triggerPageAction(_ action: ReleaseGuideAction) {
        dismiss(runCompletion: false)
        onAction?(action)
    }

    func dismiss(runCompletion: Bool = true) {
        if let version = entry?.version {
            try? store.saveLastSeenVersion(version)
        }
        panel?.orderOut(nil)
        let completion = completionHandler
        completionHandler = nil
        if runCompletion {
            completion?()
        }
    }

    func stop() {
        completionHandler = nil
        panel?.close()
        panel = nil
        hostingView = nil
    }

    private func present(
        entry: ReleaseGuideEntry,
        presentWindow: Bool,
        onFinished: (() -> Void)?
    ) {
        self.entry = entry
        self.pageIndex = 0
        self.completionHandler = onFinished
        guard presentWindow else { return }
        let window = ensurePanel()
        let size = NSSize(width: 520, height: 448)
        window.setContentSize(size)
        window.contentView?.layoutSubtreeIfNeeded()
        window.center()
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
    }

    private func ensurePanel() -> ReleaseGuidePanel {
        if let panel { return panel }
        let size = NSSize(width: 520, height: 448)
        let window = ReleaseGuidePanel(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.title = "T-Cube · 新功能向导"
        window.isReleasedWhenClosed = false
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = true
        window.level = .floating
        window.isMovableByWindowBackground = true
        window.hidesOnDeactivate = false
        window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
        window.onPrevious = { [weak self] in self?.goPrevious() }
        window.onNextOrFinish = { [weak self] in self?.goNextOrFinish() }
        window.onDismiss = { [weak self] in self?.dismiss() }

        let glass = NSVisualEffectView(frame: NSRect(origin: .zero, size: size))
        glass.material = .hudWindow
        glass.blendingMode = .behindWindow
        glass.state = .active
        glass.wantsLayer = true
        glass.layer?.cornerRadius = 22
        glass.layer?.masksToBounds = true
        glass.layer?.borderWidth = 1
        glass.layer?.borderColor = NSColor.separatorColor.withAlphaComponent(0.35).cgColor

        let hosting = NSHostingView(rootView: ReleaseGuideView(controller: self))
        hosting.sizingOptions = []
        hosting.translatesAutoresizingMaskIntoConstraints = false
        glass.addSubview(hosting)
        NSLayoutConstraint.activate([
            hosting.leadingAnchor.constraint(equalTo: glass.leadingAnchor),
            hosting.trailingAnchor.constraint(equalTo: glass.trailingAnchor),
            hosting.topAnchor.constraint(equalTo: glass.topAnchor),
            hosting.bottomAnchor.constraint(equalTo: glass.bottomAnchor)
        ])

        window.contentView = glass
        glass.layoutSubtreeIfNeeded()

        self.panel = window
        self.hostingView = hosting
        return window
    }
}
