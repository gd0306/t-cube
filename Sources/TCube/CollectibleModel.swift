import AppKit
import CubeCore
import Foundation

/// In-memory entitlement ledger used for isolated tests and non-default store locations.
final class InMemoryCollectibleLedger: CollectibleEntitlementLedger, @unchecked Sendable {
    private let lock = NSLock()
    private var anchor: StarterGrantAnchor?

    init(anchor: StarterGrantAnchor? = nil) {
        self.anchor = anchor
    }

    func readStarterGrant() throws -> StarterGrantAnchor? {
        lock.lock()
        defer { lock.unlock() }
        return anchor
    }

    func recordStarterGrant(_ anchor: StarterGrantAnchor) throws {
        lock.lock()
        defer { lock.unlock() }
        self.anchor = anchor
    }
}

/// Main-actor coordinator for collectible gacha draws, persistent equipping, and 10-second previews.
@MainActor
final class CollectibleModel: ObservableObject {
    @Published private(set) var state: CollectibleState
    @Published private(set) var loadErrorMessage: String?
    @Published private(set) var preview: ActiveCollectiblePresentation?
    @Published private(set) var awakeningEpoch: TimeInterval
    @Published private(set) var isDrawing: Bool = false

    var onPresentationChange: (() -> Void)?

    private let store: CollectibleStore
    private let previewDuration: Duration
    private let now: @MainActor () -> TimeInterval
    private let revealInFinder: @MainActor (URL) -> Void
    private var previewTimerTask: Task<Void, Never>?
    private var previewGeneration: UInt64 = 0

    init(
        store: CollectibleStore = CollectibleStore(),
        previewDuration: Duration = .seconds(10),
        now: @escaping @MainActor () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
        revealInFinder: (@MainActor (URL) -> Void)? = nil
    ) {
        self.store = store
        self.previewDuration = previewDuration
        self.now = now
        self.revealInFinder = revealInFinder ?? { url in
            if FileManager.default.fileExists(atPath: url.path) {
                NSWorkspace.shared.activateFileViewerSelecting([url])
            } else {
                NSWorkspace.shared.open(url.deletingLastPathComponent())
            }
        }
        self.awakeningEpoch = 0

        switch store.loadOrBootstrap() {
        case .success(let loaded):
            self.state = loaded
            self.loadErrorMessage = nil
        case .failure(let error):
            self.state = CollectibleState()
            self.loadErrorMessage = error.localizedDescription
        }
    }

    deinit {
        previewTimerTask?.cancel()
    }

    var storagePath: String {
        store.url.path
    }

    var isReadOnlyProtected: Bool {
        store.isReadOnly
    }

    var drawTickets: Int {
        isReadOnlyProtected ? 0 : max(0, state.drawTickets)
    }

    var isStarterFreeDrawAvailable: Bool {
        !isReadOnlyProtected && drawTickets > 0 && state.stats.totalDraws == 0
    }

    var activePresentation: ActiveCollectiblePresentation? {
        if let preview {
            return preview
        }
        guard !isReadOnlyProtected, let equipped = state.effectiveEquippedThemeID else {
            return nil
        }
        return ActiveCollectiblePresentation(
            theme: equipped,
            awakeningStart: awakeningEpoch,
            isPreview: false
        )
    }

    @discardableResult
    func performDraw(previewImmediately: Bool = true) throws -> CollectibleDrawRecord {
        guard !isDrawing else {
            throw CollectibleStoreError.noTicketsAvailable
        }
        guard !isReadOnlyProtected else {
            throw CollectibleStoreError.readOnlyProtected
        }
        guard drawTickets >= 1 else {
            throw CollectibleStoreError.noTicketsAvailable
        }

        isDrawing = true
        defer { isDrawing = false }

        let (updatedState, record) = try store.draw()
        state = updatedState
        loadErrorMessage = nil
        if previewImmediately {
            startPreviewPresentation(for: record.themeId, updateAwakeningEpoch: true)
        }
        return record
    }

    func equip(_ theme: CollectibleThemeID?) {
        guard !isReadOnlyProtected else {
            loadErrorMessage = CollectibleStoreError.readOnlyProtected.localizedDescription
            return
        }

        do {
            let updated = try store.equip(theme)
            cancelPreviewTimer()
            preview = nil
            state = updated
            loadErrorMessage = nil
            if theme != nil {
                awakeningEpoch = now()
            }
            notifyPresentationChange()
        } catch {
            loadErrorMessage = error.localizedDescription
        }
    }

    func previewTheme(_ theme: CollectibleThemeID?) {
        guard let theme else {
            cancelPreviewTimer()
            if preview != nil {
                preview = nil
                notifyPresentationChange()
            }
            return
        }
        startPreviewPresentation(for: theme, updateAwakeningEpoch: false)
    }

    func replayAwakening() {
        let epoch = now()
        if let currentPreview = preview {
            awakeningEpoch = epoch
            preview = ActiveCollectiblePresentation(
                theme: currentPreview.theme,
                awakeningStart: epoch,
                isPreview: true
            )
            notifyPresentationChange()
        } else if !isReadOnlyProtected, state.effectiveEquippedThemeID != nil {
            awakeningEpoch = epoch
            notifyPresentationChange()
        }
    }

    func clearEquippedForClassicAppearance() {
        cancelPreviewTimer()
        let hadPreview = preview != nil
        preview = nil

        guard !isReadOnlyProtected else {
            if hadPreview {
                notifyPresentationChange()
            }
            return
        }

        if state.equippedThemeId != nil {
            do {
                state = try store.equip(nil)
                loadErrorMessage = nil
                notifyPresentationChange()
                return
            } catch {
                loadErrorMessage = error.localizedDescription
            }
        }

        if hadPreview {
            notifyPresentationChange()
        }
    }

    func reload() {
        switch store.reload() {
        case .success(let loaded):
            state = loaded
            loadErrorMessage = nil
        case .failure(let error):
            state = CollectibleState()
            loadErrorMessage = error.localizedDescription
        }
        notifyPresentationChange()
    }

    func revealStorageInFinder() {
        revealInFinder(store.url)
    }

    private func startPreviewPresentation(for theme: CollectibleThemeID, updateAwakeningEpoch: Bool) {
        cancelPreviewTimer()
        previewGeneration &+= 1
        let token = previewGeneration
        let epoch = now()
        if updateAwakeningEpoch {
            awakeningEpoch = epoch
        }
        preview = ActiveCollectiblePresentation(
            theme: theme,
            awakeningStart: epoch,
            isPreview: true
        )
        notifyPresentationChange()

        let duration = previewDuration
        previewTimerTask = Task { @MainActor [weak self] in
            do {
                try await Task.sleep(for: duration)
            } catch {
                return
            }
            guard !Task.isCancelled, let self, self.previewGeneration == token else { return }
            self.preview = nil
            self.previewTimerTask = nil
            self.notifyPresentationChange()
        }
    }

    private func cancelPreviewTimer() {
        previewGeneration &+= 1
        previewTimerTask?.cancel()
        previewTimerTask = nil
    }

    private func notifyPresentationChange() {
        onPresentationChange?()
    }
}
