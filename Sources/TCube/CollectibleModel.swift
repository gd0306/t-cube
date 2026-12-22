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
    @Published private var maskedGalleryState: CollectibleState?
    @Published private(set) var loadErrorMessage: String?
    @Published private(set) var preview: ActiveCollectiblePresentation?
    @Published private(set) var awakeningEpoch: TimeInterval
    @Published private(set) var isDrawing: Bool = false
    @Published private(set) var isSyncingGrants: Bool = false
    @Published private(set) var grantSyncStatus: String?
    @Published private(set) var grantSyncIsError: Bool = false

    let deviceID: String
    var onPresentationChange: (() -> Void)?

    private let store: CollectibleStore
    private let previewDuration: Duration
    private let now: @MainActor () -> TimeInterval
    private let revealInFinder: @MainActor (URL) -> Void
    private let grantClient: any DeviceGrantClientProtocol
    private let appVersionProvider: @Sendable () -> String?
    private var previewTimerTask: Task<Void, Never>?
    private var previewGeneration: UInt64 = 0
    private var activeSyncTask: Task<Int, Never>?

    init(
        store: CollectibleStore = CollectibleStore(),
        previewDuration: Duration = .seconds(10),
        now: @escaping @MainActor () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
        revealInFinder: (@MainActor (URL) -> Void)? = nil,
        deviceID: String = DeviceIdentity.resolveCurrentMacOS(),
        grantClient: any DeviceGrantClientProtocol = HTTPDeviceGrantClient(),
        appVersionProvider: @escaping @Sendable () -> String? = {
            Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        }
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
        self.deviceID = deviceID
        self.grantClient = grantClient
        self.appVersionProvider = appVersionProvider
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

    /// Snapshot shown in the background gallery & codex; stays frozen during gacha opening animation to avoid spoiling results.
    var galleryState: CollectibleState {
        maskedGalleryState ?? state
    }

    func beginCeremonyGalleryMask() {
        maskedGalleryState = state
    }

    func commitCeremonyGalleryReveal() {
        guard maskedGalleryState != nil else { return }
        maskedGalleryState = nil
    }

    var isStarterFreeDrawAvailable: Bool {
        !isReadOnlyProtected && (drawTickets > 0 || state.hasResetFreeDraw) && state.stats.totalDraws == 0
    }

    var hasUnseenGrantBadge: Bool {
        !isReadOnlyProtected && state.hasUnseenGrantBadge
    }

    func markGrantBadgeSeen() {
        guard !isReadOnlyProtected, state.hasUnseenGrantBadge else { return }
        if let updated = try? store.clearUnseenGrantBadge() {
            state = updated
        }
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
        let records = try performDraws(count: 1, previewImmediately: previewImmediately)
        return records[0]
    }

    @discardableResult
    func performDraws(count: Int, previewImmediately: Bool = false) throws -> [CollectibleDrawRecord] {
        guard !isDrawing else {
            throw CollectibleStoreError.noTicketsAvailable
        }
        guard !isReadOnlyProtected else {
            throw CollectibleStoreError.readOnlyProtected
        }
        guard count >= 1, drawTickets >= state.ticketCost(for: count) else {
            throw CollectibleStoreError.noTicketsAvailable
        }

        isDrawing = true
        defer { isDrawing = false }

        let (updatedState, records) = try store.draw(count: count)
        state = updatedState
        loadErrorMessage = nil
        if previewImmediately, let spotlight = records.max(by: { $0.rarity < $1.rarity }) ?? records.first {
            startPreviewPresentation(for: spotlight.themeId, updateAwakeningEpoch: true)
        }
        return records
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
            maskedGalleryState = nil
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
        maskedGalleryState = nil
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

    @discardableResult
    func syncRemoteGrants(silent: Bool = false, markSeenImmediately: Bool = false) async -> Int {
        guard !isReadOnlyProtected else {
            if !silent {
                grantSyncIsError = true
                grantSyncStatus = CollectibleStoreError.readOnlyProtected.localizedDescription
            }
            return 0
        }

        if let existingTask = activeSyncTask {
            let added = await existingTask.value
            if markSeenImmediately {
                markGrantBadgeSeen()
            }
            return added
        }

        isSyncingGrants = true
        if !silent {
            grantSyncIsError = false
            grantSyncStatus = "正在检查下发权益…"
        }

        let currentDeviceID = deviceID
        let currentAppVersion = appVersionProvider()
        let rawAppliedIDs = state.appliedGrantIds
        let currentAppliedIDs = rawAppliedIDs.count > HTTPDeviceGrantClient.maxAppliedGrantIDsPerClaim
            ? Array(rawAppliedIDs.suffix(HTTPDeviceGrantClient.maxAppliedGrantIDsPerClaim))
            : rawAppliedIDs
        let client = grantClient
        let targetStore = store

        let task = Task<Int, Never> { @MainActor [weak self] in
            defer {
                if let self {
                    self.isSyncingGrants = false
                    self.activeSyncTask = nil
                }
            }

            do {
                let grants = try await client.claim(
                    deviceID: currentDeviceID,
                    appVersion: currentAppVersion,
                    appliedGrantIDs: currentAppliedIDs
                )
                guard let self else { return 0 }

                let previousEquipped = self.state.effectiveEquippedThemeID
                let applyResult = try targetStore.applyRemoteGrants(grants)
                var latestState = applyResult.state
                if markSeenImmediately && latestState.hasUnseenGrantBadge {
                    latestState = (try? targetStore.clearUnseenGrantBadge()) ?? latestState
                }
                if applyResult.didResetCollection {
                    self.cancelPreviewTimer()
                    self.preview = nil
                    self.maskedGalleryState = nil
                }
                self.state = latestState
                self.loadErrorMessage = nil
                if applyResult.didResetCollection || previousEquipped != latestState.effectiveEquippedThemeID {
                    self.notifyPresentationChange()
                }

                // Only acknowledge after durable local write succeeded.
                // Also acknowledge grants returned by server that were already applied locally.
                let ackIDs = Array(Set(
                    applyResult.newlyAppliedGrantIds +
                    grants.map(\.grantId).filter { applyResult.state.appliedGrantIds.contains($0) }
                )).sorted()
                var ackIndex = 0
                while ackIndex < ackIDs.count {
                    let ackEnd = min(ackIndex + HTTPDeviceGrantClient.maxAckGrantIDsPerRequest, ackIDs.count)
                    let batch = Array(ackIDs[ackIndex..<ackEnd])
                    try? await client.ack(deviceID: currentDeviceID, grantIDs: batch)
                    ackIndex = ackEnd
                }

                if applyResult.didResetCollection && applyResult.addedTickets > 0 {
                    self.grantSyncIsError = false
                    self.grantSyncStatus = "已重置图鉴并到账 +\(applyResult.addedTickets) 次星穹祈愿机会"
                } else if applyResult.didResetCollection {
                    self.grantSyncIsError = false
                    self.grantSyncStatus = "已按管理指令重置星穹收藏图鉴"
                } else if applyResult.addedTickets > 0 {
                    self.grantSyncIsError = false
                    self.grantSyncStatus = "已到账 +\(applyResult.addedTickets) 次星穹祈愿机会"
                } else if !silent {
                    self.grantSyncIsError = false
                    self.grantSyncStatus = "当前暂无新的下发权益"
                }
                return applyResult.addedTickets
            } catch {
                if let self, !silent {
                    self.grantSyncIsError = true
                    self.grantSyncStatus = error.localizedDescription
                }
                return 0
            }
        }

        activeSyncTask = task
        return await task.value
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
