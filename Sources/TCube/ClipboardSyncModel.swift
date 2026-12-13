import CubeCore
import Foundation

enum ClipboardSyncConnectionState: Equatable, Sendable {
    case disabled
    case needsKey
    case connecting
    case connected
    case sleeping
    case error(String)

    var displayLabel: String {
        switch self {
        case .disabled:
            return "未启用"
        case .needsKey:
            return "未配置同步密钥"
        case .connecting:
            return "连接中…"
        case .connected:
            return "已连接"
        case .sleeping:
            return "系统休眠已暂停"
        case .error:
            return "连接异常"
        }
    }

    var errorMessage: String? {
        if case .error(let message) = self {
            return message
        }
        return nil
    }
}

@MainActor
final class ClipboardSyncModel: ObservableObject {
    static let defaultBackoffSchedule: [TimeInterval] = [2, 4, 8, 16, 30]
    static let defaultPushRetryDelay: TimeInterval = 0.5
    static let echoSuppressionWindowSeconds: TimeInterval = 3.0
    static let maxSeenMessageIDs = 200
    static let historyPausedNotice = "剪贴板记录已暂停，自动外发同步已随同暂停。"
    static let sensitiveSkippedNotice = "已跳过 1 条疑似敏感文本"
    static let decryptionFailedNotice = "存在无法解密的消息，请确认两端同步密钥一致。"

    @Published private(set) var settings = ClipboardSyncSettings()
    @Published private(set) var keyMask: String?
    @Published private(set) var connectionState: ClipboardSyncConnectionState = .disabled
    @Published private(set) var lastSyncedAt: Date?
    @Published private(set) var lastError: String?
    @Published private(set) var statusHint: String?
    @Published private(set) var settingsLoadError: String?
    @Published private(set) var secretLoadError: String?
    @Published private(set) var isHistoryPaused = false
    @Published private(set) var isTestingConnection = false

    var hasSyncKey: Bool { keyMask != nil }
    var isConfiguredAndEnabled: Bool {
        settings.enabled && hasSyncKey && settingsLoadError == nil && secretLoadError == nil
    }

    private let settingsStore: ClipboardSyncSettingsStore
    private let secretStore: ClipboardSyncSecretStore
    private let transport: any ClipboardSyncTransport
    private let backoffSchedule: [TimeInterval]
    private let pushRetryDelay: TimeInterval
    private let nowProvider: @Sendable () -> Date
    private let sleepHandler: @Sendable (TimeInterval) async throws -> Void

    private weak var history: ClipboardHistoryModel?
    private var cachedSyncKey: String?

    private var generation: UInt64 = 0
    private var pollTask: Task<Void, Never>?
    private var pollEpoch: String?
    private var pollSince: Int?
    private var isSleeping = false

    private var outboundTailTask: Task<Void, Never>?
    private var outboundSequence: UInt64 = 0

    private var seenMessageOrder: [String] = []
    private var seenMessageSet: Set<String> = []
    private var lastReceivedText: (text: String, receivedAt: Date)?

    init(
        settingsStore: ClipboardSyncSettingsStore = ClipboardSyncSettingsStore(),
        secretStore: ClipboardSyncSecretStore = ClipboardSyncSecretStore(),
        transport: any ClipboardSyncTransport = URLSessionClipboardSyncTransport(),
        history: ClipboardHistoryModel? = nil,
        backoffSchedule: [TimeInterval] = ClipboardSyncModel.defaultBackoffSchedule,
        pushRetryDelay: TimeInterval = ClipboardSyncModel.defaultPushRetryDelay,
        nowProvider: @escaping @Sendable () -> Date = Date.init,
        sleepHandler: @escaping @Sendable (TimeInterval) async throws -> Void = { delay in
            try await Task.sleep(for: .seconds(delay))
        }
    ) {
        self.settingsStore = settingsStore
        self.secretStore = secretStore
        self.transport = transport
        self.backoffSchedule = backoffSchedule.isEmpty ? Self.defaultBackoffSchedule : backoffSchedule
        self.pushRetryDelay = max(0, pushRetryDelay)
        self.nowProvider = nowProvider
        self.sleepHandler = sleepHandler

        loadInitialState()
        if let history {
            attach(history: history)
        }
    }

    deinit {
        pollTask?.cancel()
        outboundTailTask?.cancel()
    }

    func attach(history: ClipboardHistoryModel) {
        self.history = history
        history.onLocalTextCaptured = { [weak self] text in
            self?.pushLocalTextIfNeeded(text)
        }
        history.onRecordingStateChanged = { [weak self] isRecording in
            self?.handleHistoryRecordingChanged(isRecording)
        }
        handleHistoryRecordingChanged(history.isEnabled)
    }

    func start() {
        isSleeping = false
        guard settingsLoadError == nil, secretLoadError == nil else {
            connectionState = .error(settingsLoadError ?? secretLoadError ?? "配置读取失败")
            return
        }
        guard settings.enabled else {
            connectionState = .disabled
            return
        }
        guard cachedSyncKey != nil else {
            connectionState = .needsKey
            return
        }
        refreshHistoryPauseHint()
        startPollingIfReady()
    }

    func stop() {
        isSleeping = false
        invalidateSyncSession(resetCursor: true)
        if let loadErr = settingsLoadError ?? secretLoadError {
            connectionState = .error(loadErr)
        } else if !settings.enabled {
            connectionState = .disabled
        } else if cachedSyncKey == nil {
            connectionState = .needsKey
        } else {
            connectionState = .disabled
        }
    }

    func handleSleep() {
        guard !isSleeping else { return }
        isSleeping = true
        invalidateSyncSession(resetCursor: false)
        if settings.enabled, cachedSyncKey != nil, settingsLoadError == nil, secretLoadError == nil {
            connectionState = .sleeping
        }
    }

    func handleWake() {
        guard isSleeping else { return }
        isSleeping = false
        guard settings.enabled, cachedSyncKey != nil, settingsLoadError == nil, secretLoadError == nil else {
            return
        }
        startPollingIfReady()
    }

    func generateDraftKey() -> String {
        ClipboardSyncCrypto.generateSyncKey()
    }

    @discardableResult
    func saveSettings(
        _ draft: ClipboardSyncSettings,
        newSyncKey: String? = nil,
        clearSyncKey: Bool = false
    ) -> Bool {
        var cleaned = draft
        cleaned.deviceName = cleaned.deviceName.trimmingCharacters(in: .whitespacesAndNewlines)

        let rawURL = cleaned.customServerURL.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            if rawURL.isEmpty {
                cleaned.customServerURL = ""
            } else {
                let validatedURL = try ClipboardSyncCrypto.validateRelayURL(rawURL)
                cleaned.customServerURL = validatedURL.absoluteString
            }
            try cleaned.validate()
        } catch {
            lastError = error.localizedDescription
            return false
        }

        let trimmedNewKey = newSyncKey?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let willSetNewKey = !clearSyncKey && !trimmedNewKey.isEmpty

        do {
            if clearSyncKey || willSetNewKey {
                try secretStore.validateReadable()
            }
            if willSetNewKey {
                _ = try ClipboardSyncCrypto.validateSyncKey(trimmedNewKey)
            }
        } catch {
            lastError = error.localizedDescription
            return false
        }

        let previousSettings = settings
        let previousKey = cachedSyncKey

        do {
            try settingsStore.save(cleaned)
            do {
                if clearSyncKey {
                    try secretStore.clearSyncKey()
                } else if willSetNewKey {
                    try secretStore.setSyncKey(trimmedNewKey)
                }
            } catch {
                try? settingsStore.save(previousSettings)
                throw error
            }
        } catch {
            lastError = "保存跨设备同步配置失败：\(error.localizedDescription)"
            return false
        }

        let updatedKey: String?
        if clearSyncKey {
            updatedKey = nil
        } else if willSetNewKey {
            updatedKey = trimmedNewKey
        } else {
            updatedKey = previousKey
        }

        let keyChanged = updatedKey != previousKey
        let urlChanged = cleaned.effectiveRelayURLString != previousSettings.effectiveRelayURLString
        let deviceIDChanged = cleaned.deviceId != previousSettings.deviceId
        let enabledChanged = cleaned.enabled != previousSettings.enabled

        settings = cleaned
        cachedSyncKey = updatedKey
        keyMask = updatedKey.map(ClipboardSyncSecretStore.mask)
        settingsLoadError = nil
        if clearSyncKey || willSetNewKey {
            secretLoadError = nil
        }
        lastError = nil
        if (keyChanged || urlChanged || deviceIDChanged), statusHint == Self.decryptionFailedNotice {
            statusHint = nil
        }

        if let secretLoadError, cleaned.enabled {
            invalidateSyncSession(resetCursor: true)
            connectionState = .error(secretLoadError)
            return true
        }

        if !cleaned.enabled || updatedKey == nil {
            invalidateSyncSession(resetCursor: true)
            isSleeping = false
            connectionState = cleaned.enabled ? .needsKey : .disabled
            if clearSyncKey {
                statusHint = isHistoryPaused && cleaned.enabled ? Self.historyPausedNotice : "已清除本地同步密钥。"
            } else {
                refreshHistoryPauseHint()
            }
            return true
        }

        if keyChanged || urlChanged || deviceIDChanged || enabledChanged {
            invalidateSyncSession(resetCursor: true)
            isSleeping = false
            refreshHistoryPauseHint()
            startPollingIfReady()
        } else if pollTask == nil && !isSleeping {
            refreshHistoryPauseHint()
            startPollingIfReady()
        }
        return true
    }

    @discardableResult
    func clearSecret() -> Bool {
        do {
            try secretStore.clearSyncKey()
        } catch {
            lastError = "清除同步密钥失败：\(error.localizedDescription)"
            return false
        }

        cachedSyncKey = nil
        keyMask = nil
        secretLoadError = nil
        invalidateSyncSession(resetCursor: true)
        isSleeping = false
        if let settingsLoadError {
            lastError = settingsLoadError
            connectionState = .error(settingsLoadError)
        } else {
            lastError = nil
            connectionState = settings.enabled ? .needsKey : .disabled
        }
        statusHint = isHistoryPaused && settings.enabled ? Self.historyPausedNotice : "已清除本地同步密钥。"
        return true
    }

    func testConnection(serverURL: String? = nil) async -> Result<Int, ClipboardSyncError> {
        let targetURL: URL
        do {
            if let serverURL {
                let trimmed = serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
                targetURL = trimmed.isEmpty
                    ? ClipboardSyncCrypto.defaultRelayURL
                    : try ClipboardSyncCrypto.validateRelayURL(trimmed)
            } else {
                targetURL = try settings.resolvedRelayURL()
            }
        } catch {
            return .failure(.invalidServerURL(error.localizedDescription))
        }

        isTestingConnection = true
        defer { isTestingConnection = false }

        let start = nowProvider()
        do {
            let response = try await transport.health(baseURL: targetURL)
            guard response.ok, response.version == 1 else {
                return .failure(.invalidResponse("同步中继健康检查返回异常。"))
            }
            let elapsedMs = max(0, Int(nowProvider().timeIntervalSince(start) * 1000))
            return .success(elapsedMs)
        } catch let error as ClipboardSyncError {
            return .failure(error)
        } catch is CancellationError {
            return .failure(.cancelled)
        } catch {
            return .failure(.networkUnavailable)
        }
    }

    func pushLocalTextIfNeeded(_ text: String) {
        guard settings.enabled, !isSleeping, settingsLoadError == nil, secretLoadError == nil else { return }
        if let history, !history.isEnabled {
            handleHistoryRecordingChanged(false)
            return
        }
        guard let syncKey = cachedSyncKey else { return }
        guard ClipboardHistory.accepts(text) else { return }
        if isRecentRemoteEcho(text) { return }
        if settings.skipSensitiveText, SensitiveTextFilter.isSensitive(text) {
            statusHint = Self.sensitiveSkippedNotice
            return
        }

        guard let prepared = preparePushEnvelope(text: text, syncKey: syncKey) else { return }
        enqueueOutboundPush(prepared)
    }

    func pushManual(text: String, confirmedSensitive: Bool) async throws {
        guard settings.enabled else {
            throw ClipboardSyncError.notEnabled
        }
        if let loadErr = settingsLoadError ?? secretLoadError {
            throw ClipboardSyncError.invalidResponse(loadErr)
        }
        guard let syncKey = cachedSyncKey else {
            throw ClipboardSyncError.missingSyncKey
        }
        guard ClipboardHistory.accepts(text) else {
            throw ClipboardSyncError.invalidText
        }
        if SensitiveTextFilter.isSensitive(text), !confirmedSensitive {
            throw ClipboardSyncError.sensitiveConfirmRequired
        }

        let prepared = try preparePushEnvelopeOrThrow(text: text, syncKey: syncKey)
        let expectedGeneration = generation

        do {
            _ = try await transport.push(
                baseURL: prepared.baseURL,
                roomId: prepared.roomId,
                authToken: prepared.authToken,
                messageId: prepared.messageId,
                ciphertext: prepared.ciphertext
            )
            guard !Task.isCancelled, generation == expectedGeneration else {
                throw ClipboardSyncError.cancelled
            }
            lastSyncedAt = nowProvider()
            lastError = nil
            statusHint = isHistoryPaused ? Self.historyPausedNotice : "已手动发送到同步设备。"
        } catch let error as ClipboardSyncError {
            if error != .cancelled, !Task.isCancelled, generation == expectedGeneration {
                lastError = error.localizedDescription
            }
            throw error
        } catch is CancellationError {
            throw ClipboardSyncError.cancelled
        } catch {
            if Task.isCancelled {
                throw ClipboardSyncError.cancelled
            }
            let mapped = ClipboardSyncError.networkUnavailable
            if generation == expectedGeneration {
                lastError = mapped.localizedDescription
            }
            throw mapped
        }
    }

    func waitForIdleOutboundForTesting() async {
        while let tail = outboundTailTask {
            await tail.value
            if outboundTailTask == nil {
                break
            }
            await Task.yield()
        }
    }

    // MARK: - Private State & Engine

    private struct PreparedPush: Sendable {
        let baseURL: URL
        let roomId: String
        let authToken: String
        let messageId: String
        let ciphertext: String
    }

    private func loadInitialState() {
        do {
            settings = try settingsStore.load()
        } catch {
            settingsLoadError = "无法读取跨设备同步配置：\(error.localizedDescription)"
            lastError = settingsLoadError
        }

        do {
            let loadedKey = try secretStore.syncKey()
            cachedSyncKey = loadedKey
            keyMask = loadedKey.map(ClipboardSyncSecretStore.mask)
        } catch {
            secretLoadError = "无法读取本地同步密钥文件：\(error.localizedDescription)"
            lastError = lastError ?? secretLoadError
        }

        if let loadErr = settingsLoadError ?? secretLoadError {
            connectionState = .error(loadErr)
        } else if !settings.enabled {
            connectionState = .disabled
        } else if cachedSyncKey == nil {
            connectionState = .needsKey
        } else {
            connectionState = .disabled
        }
    }

    private func handleHistoryRecordingChanged(_ isRecording: Bool) {
        isHistoryPaused = !isRecording
        refreshHistoryPauseHint()
    }

    private func refreshHistoryPauseHint() {
        if isHistoryPaused, settings.enabled {
            statusHint = Self.historyPausedNotice
        } else if statusHint == Self.historyPausedNotice {
            statusHint = nil
        }
    }

    private func invalidateSyncSession(resetCursor: Bool) {
        generation &+= 1
        pollTask?.cancel()
        pollTask = nil
        outboundTailTask?.cancel()
        outboundTailTask = nil
        if resetCursor {
            pollEpoch = nil
            pollSince = nil
            seenMessageOrder.removeAll()
            seenMessageSet.removeAll()
            lastReceivedText = nil
        }
    }

    private func startPollingIfReady() {
        guard pollTask == nil else { return }
        guard settings.enabled, !isSleeping, settingsLoadError == nil, secretLoadError == nil else { return }
        guard let syncKey = cachedSyncKey else {
            connectionState = .needsKey
            return
        }

        let baseURL: URL
        let derived: ClipboardSyncDerivedKeys
        do {
            baseURL = try settings.resolvedRelayURL()
            derived = try ClipboardSyncCrypto.deriveKeys(syncKey: syncKey)
        } catch {
            let message = error.localizedDescription
            lastError = message
            connectionState = .error(message)
            return
        }

        let loopGeneration = generation
        connectionState = .connecting
        pollTask = Task { [weak self] in
            await self?.runPollLoop(
                loopGeneration: loopGeneration,
                baseURL: baseURL,
                derived: derived,
                syncKey: syncKey
            )
        }
    }

    private func runPollLoop(
        loopGeneration: UInt64,
        baseURL: URL,
        derived: ClipboardSyncDerivedKeys,
        syncKey: String
    ) async {
        var failureCount = 0

        while !Task.isCancelled,
              generation == loopGeneration,
              settings.enabled,
              !isSleeping {
            let currentSince = pollSince
            let currentEpoch = pollEpoch
            let waitSeconds = currentSince == nil ? 0 : 25

            if connectionState != .connected {
                connectionState = .connecting
            }

            do {
                let response = try await transport.poll(
                    baseURL: baseURL,
                    roomId: derived.roomId,
                    authToken: derived.authToken,
                    since: currentSince,
                    epoch: currentEpoch,
                    waitSeconds: waitSeconds
                )
                guard !Task.isCancelled, generation == loopGeneration, settings.enabled, !isSleeping else {
                    return
                }
                failureCount = 0
                connectionState = .connected
                lastError = nil
                applyPollResponse(response, syncKey: syncKey)
            } catch {
                guard !Task.isCancelled, generation == loopGeneration, settings.enabled, !isSleeping else {
                    return
                }
                let syncError = mapToSyncError(error)
                if syncError == .cancelled {
                    return
                }
                let message = syncError.errorDescription ?? error.localizedDescription
                lastError = message
                connectionState = .error(message)

                let delayIndex = min(failureCount, backoffSchedule.count - 1)
                var delay = backoffSchedule[delayIndex]
                if case .rateLimited(retryAfterSeconds: let retryAfter?) = syncError, retryAfter > 0 {
                    delay = max(delay, min(TimeInterval(retryAfter), 60))
                }
                failureCount += 1

                do {
                    try await sleepHandler(delay)
                } catch {
                    return
                }
            }
        }
    }

    private func applyPollResponse(_ response: ClipboardSyncPollResponse, syncKey: String) {
        pollEpoch = response.epoch
        pollSince = response.latestSeq

        let orderedItems = response.items.sorted { $0.seq < $1.seq }
        guard !orderedItems.isEmpty else { return }

        struct AcceptedRemoteItem {
            let text: String
            let sourceDeviceName: String
            let date: Date
        }

        var accepted: [AcceptedRemoteItem] = []
        var sawDecryptionFailure = false
        let now = nowProvider()

        for item in orderedItems {
            let payload: ClipboardSyncWirePayload
            do {
                payload = try ClipboardSyncCrypto.open(ciphertextBase64: item.ciphertext, syncKey: syncKey)
            } catch {
                sawDecryptionFailure = true
                continue
            }

            if payload.deviceId == settings.deviceId {
                continue
            }
            guard markSeenIfNew(payload.messageId) else {
                continue
            }

            let sourceName = ClipboardSyncSettings.normalizeDeviceName(payload.deviceName, fallback: "其他设备")
            let resolvedDate = resolvedItemDate(sentAtMs: payload.sentAt, now: now)
            accepted.append(AcceptedRemoteItem(text: payload.text, sourceDeviceName: sourceName, date: resolvedDate))
        }

        if sawDecryptionFailure, !isHistoryPaused {
            statusHint = Self.decryptionFailedNotice
        } else if !sawDecryptionFailure, !accepted.isEmpty, statusHint == Self.decryptionFailedNotice {
            statusHint = isHistoryPaused ? Self.historyPausedNotice : nil
        }

        guard !accepted.isEmpty else { return }
        lastSyncedAt = now

        for (index, item) in accepted.enumerated() {
            let isLatest = (index == accepted.count - 1)
            let writeToPasteboard = isLatest && settings.autoApplyToClipboard
            if writeToPasteboard {
                lastReceivedText = (item.text, nowProvider())
            }
            _ = history?.receiveRemoteText(
                item.text,
                sourceDeviceName: item.sourceDeviceName,
                at: item.date,
                writeToPasteboard: writeToPasteboard
            )
        }
    }

    private func resolvedItemDate(sentAtMs: Int64, now: Date) -> Date {
        guard sentAtMs > 0 else { return now }
        let candidate = Date(timeIntervalSince1970: TimeInterval(sentAtMs) / 1000.0)
        // Guard against wildly skewed peer clocks so 7-day archive doesn't prune immediately or pin at top.
        if now.timeIntervalSince(candidate) > 86_400 || candidate.timeIntervalSince(now) > 300 {
            return now
        }
        return candidate
    }

    private func markSeenIfNew(_ messageId: String) -> Bool {
        if seenMessageSet.contains(messageId) {
            if let existingIndex = seenMessageOrder.firstIndex(of: messageId) {
                seenMessageOrder.remove(at: existingIndex)
                seenMessageOrder.append(messageId)
            }
            return false
        }
        seenMessageSet.insert(messageId)
        seenMessageOrder.append(messageId)
        while seenMessageOrder.count > Self.maxSeenMessageIDs {
            let evicted = seenMessageOrder.removeFirst()
            seenMessageSet.remove(evicted)
        }
        return true
    }

    private func isRecentRemoteEcho(_ text: String) -> Bool {
        guard let lastReceivedText else { return false }
        let elapsed = nowProvider().timeIntervalSince(lastReceivedText.receivedAt)
        guard elapsed >= 0, elapsed <= Self.echoSuppressionWindowSeconds else {
            return false
        }
        return ClipboardHistoryRecorder.normalizeLineEndings(lastReceivedText.text).utf8
            .elementsEqual(ClipboardHistoryRecorder.normalizeLineEndings(text).utf8)
    }

    private func preparePushEnvelope(text: String, syncKey: String) -> PreparedPush? {
        do {
            return try preparePushEnvelopeOrThrow(text: text, syncKey: syncKey)
        } catch {
            lastError = error.localizedDescription
            return nil
        }
    }

    private func preparePushEnvelopeOrThrow(text: String, syncKey: String) throws -> PreparedPush {
        let baseURL = try settings.resolvedRelayURL()
        let derived = try ClipboardSyncCrypto.deriveKeys(syncKey: syncKey)
        let messageId = UUID().uuidString.lowercased()
        let sentAt = Int64(nowProvider().timeIntervalSince1970 * 1000)
        let payload = ClipboardSyncWirePayload(
            messageId: messageId,
            deviceId: settings.deviceId,
            deviceName: settings.deviceName,
            text: text,
            sentAt: sentAt
        )
        let ciphertext = try ClipboardSyncCrypto.seal(payload, syncKey: syncKey)
        return PreparedPush(
            baseURL: baseURL,
            roomId: derived.roomId,
            authToken: derived.authToken,
            messageId: messageId,
            ciphertext: ciphertext
        )
    }

    private func enqueueOutboundPush(_ prepared: PreparedPush) {
        let expectedGeneration = generation
        let previous = outboundTailTask
        outboundSequence &+= 1
        let sequence = outboundSequence

        let task = Task { [weak self] in
            if let previous {
                _ = await previous.value
            }
            guard let self else { return }
            defer {
                if self.outboundSequence == sequence {
                    self.outboundTailTask = nil
                }
            }
            await self.performOutboundPush(prepared, expectedGeneration: expectedGeneration)
        }
        outboundTailTask = task
    }

    private func performOutboundPush(_ prepared: PreparedPush, expectedGeneration: UInt64) async {
        guard !Task.isCancelled, generation == expectedGeneration, settings.enabled else { return }

        var lastCaughtError: ClipboardSyncError?
        for attempt in 0..<2 {
            guard !Task.isCancelled, generation == expectedGeneration, settings.enabled else { return }
            do {
                _ = try await transport.push(
                    baseURL: prepared.baseURL,
                    roomId: prepared.roomId,
                    authToken: prepared.authToken,
                    messageId: prepared.messageId,
                    ciphertext: prepared.ciphertext
                )
                guard !Task.isCancelled, generation == expectedGeneration else { return }
                lastSyncedAt = nowProvider()
                lastError = nil
                if statusHint == Self.sensitiveSkippedNotice {
                    statusHint = nil
                }
                return
            } catch {
                guard !Task.isCancelled, generation == expectedGeneration, settings.enabled else { return }
                let syncError = mapToSyncError(error)
                if syncError == .cancelled { return }
                lastCaughtError = syncError
                if attempt == 0, syncError.isTransientRetryable, pushRetryDelay > 0 {
                    do {
                        try await sleepHandler(pushRetryDelay)
                    } catch {
                        return
                    }
                } else if attempt == 0, syncError.isTransientRetryable {
                    continue
                } else {
                    break
                }
            }
        }

        if let lastCaughtError {
            lastError = lastCaughtError.errorDescription ?? lastCaughtError.localizedDescription
        }
    }

    private func mapToSyncError(_ error: Error) -> ClipboardSyncError {
        if let syncError = error as? ClipboardSyncError {
            return syncError
        }
        if error is CancellationError {
            return .cancelled
        }
        return .networkUnavailable
    }
}
