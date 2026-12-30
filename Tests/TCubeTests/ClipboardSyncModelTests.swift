import AppKit
import CubeCore
import Foundation
import Testing
@testable import TCubeHost

private final class MockClipboardSyncTransport: ClipboardSyncTransport, @unchecked Sendable {
    struct PushCall: Equatable, Sendable {
        let baseURL: URL
        let roomId: String
        let authToken: String
        let messageId: String
        let ciphertext: String
    }

    struct PollCall: Equatable, Sendable {
        let baseURL: URL
        let roomId: String
        let authToken: String
        let since: Int?
        let epoch: String?
        let waitSeconds: Int
    }

    private let lock = NSLock()
    private var _healthCalls: [URL] = []
    private var _pushCalls: [PushCall] = []
    private var _pollCalls: [PollCall] = []

    var healthHandler: @Sendable (URL) async throws -> ClipboardSyncHealthResponse
    var pushHandler: @Sendable (PushCall) async throws -> ClipboardSyncPushResponse
    var pollHandler: @Sendable (PollCall) async throws -> ClipboardSyncPollResponse

    var healthCalls: [URL] { lock.withLock { _healthCalls } }
    var pushCalls: [PushCall] { lock.withLock { _pushCalls } }
    var pollCalls: [PollCall] { lock.withLock { _pollCalls } }

    init(
        healthHandler: @escaping @Sendable (URL) async throws -> ClipboardSyncHealthResponse = { _ in
            ClipboardSyncHealthResponse(ok: true, version: 1)
        },
        pushHandler: @escaping @Sendable (PushCall) async throws -> ClipboardSyncPushResponse = { _ in
            ClipboardSyncPushResponse(ok: true, seq: 1, epoch: "epoch-1", serverTime: 1_765_296_000_000)
        },
        pollHandler: @escaping @Sendable (PollCall) async throws -> ClipboardSyncPollResponse = { call in
            ClipboardSyncPollResponse(
                ok: true,
                epoch: call.epoch ?? "epoch-1",
                reset: false,
                latestSeq: call.since ?? 0,
                items: []
            )
        }
    ) {
        self.healthHandler = healthHandler
        self.pushHandler = pushHandler
        self.pollHandler = pollHandler
    }

    func health(baseURL: URL) async throws -> ClipboardSyncHealthResponse {
        lock.withLock { _healthCalls.append(baseURL) }
        return try await healthHandler(baseURL)
    }

    func push(
        baseURL: URL,
        roomId: String,
        authToken: String,
        messageId: String,
        ciphertext: String
    ) async throws -> ClipboardSyncPushResponse {
        let call = PushCall(
            baseURL: baseURL,
            roomId: roomId,
            authToken: authToken,
            messageId: messageId,
            ciphertext: ciphertext
        )
        lock.withLock { _pushCalls.append(call) }
        return try await pushHandler(call)
    }

    func poll(
        baseURL: URL,
        roomId: String,
        authToken: String,
        since: Int?,
        epoch: String?,
        waitSeconds: Int
    ) async throws -> ClipboardSyncPollResponse {
        let call = PollCall(
            baseURL: baseURL,
            roomId: roomId,
            authToken: authToken,
            since: since,
            epoch: epoch,
            waitSeconds: waitSeconds
        )
        lock.withLock { _pollCalls.append(call) }
        return try await pollHandler(call)
    }
}

private final class LockedBox<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Value

    init(_ initial: Value) {
        self.value = initial
    }

    func get() -> Value {
        lock.withLock { value }
    }

    func set(_ newValue: Value) {
        lock.withLock { value = newValue }
    }

    @discardableResult
    func increment() -> Int where Value == Int {
        lock.withLock {
            value += 1
            return value
        }
    }
}

private final class SyncURLProtocolStub: URLProtocol, @unchecked Sendable {
    static let handlerBox = LockedBox<(@Sendable (URLRequest) throws -> (HTTPURLResponse, Data))?>(nil)

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let handler = Self.handlerBox.get() else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        do {
            let (response, data) = try handler(request)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

private func readBodyData(from request: URLRequest) -> Data {
    if let body = request.httpBody {
        return body
    }
    guard let stream = request.httpBodyStream else { return Data() }
    stream.open()
    defer { stream.close() }
    var data = Data()
    var buffer = [UInt8](repeating: 0, count: 4096)
    while stream.hasBytesAvailable {
        let count = stream.read(&buffer, maxLength: buffer.count)
        if count <= 0 { break }
        data.append(buffer, count: count)
    }
    return data
}

private actor AsyncFlag {
    private var flag = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func signal() {
        flag = true
        let pending = waiters
        waiters.removeAll()
        for waiter in pending {
            waiter.resume()
        }
    }

    func wait() async {
        if flag { return }
        await withCheckedContinuation { continuation in
            waiters.append(continuation)
        }
    }
}

private actor PollGate {
    private var enteredWaiter: CheckedContinuation<Void, Never>?
    private var entered = false
    private var releaseWaiter: CheckedContinuation<ClipboardSyncPollResponse, Error>?

    func suspendAndWait() async throws -> ClipboardSyncPollResponse {
        entered = true
        enteredWaiter?.resume()
        enteredWaiter = nil
        return try await withCheckedThrowingContinuation { continuation in
            releaseWaiter = continuation
        }
    }

    func waitUntilEntered() async {
        if entered { return }
        await withCheckedContinuation { continuation in
            enteredWaiter = continuation
        }
    }

    func resume(with result: Result<ClipboardSyncPollResponse, Error>) {
        guard let releaseWaiter else { return }
        self.releaseWaiter = nil
        releaseWaiter.resume(with: result)
    }
}

@MainActor
private func waitUntil(
    timeoutSeconds: TimeInterval = 2.0,
    condition: @MainActor () -> Bool
) async -> Bool {
    let deadline = Date().addingTimeInterval(timeoutSeconds)
    while !condition() {
        if Date() >= deadline {
            return false
        }
        await Task.yield()
        try? await Task.sleep(for: .milliseconds(10))
    }
    return true
}

@MainActor
struct ClipboardSyncModelTests {
    private let sampleKey1 = "tcube-7k9m2x-p4q8n3-v6w2r9-b5c8t4"
    private let sampleKey2 = "tcube-9x2m7k-n3q8p4-r9w2v6-t4c8b5"

    private func makeTempDir() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("TCubeSyncModelTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func makeFixture(
        dir: URL,
        transport: MockClipboardSyncTransport = MockClipboardSyncTransport(),
        backoffSchedule: [TimeInterval] = [0.01, 0.02, 0.04, 0.08, 0.16],
        pushRetryDelay: TimeInterval = 0.01
    ) -> (
        sync: ClipboardSyncModel,
        history: ClipboardHistoryModel,
        pasteboard: NSPasteboard,
        settingsStore: ClipboardSyncSettingsStore,
        secretStore: ClipboardSyncSecretStore,
        transport: MockClipboardSyncTransport
    ) {
        let settingsStore = ClipboardSyncSettingsStore(url: dir.appendingPathComponent("clipboard-sync-settings.json"))
        let secretStore = ClipboardSyncSecretStore(url: dir.appendingPathComponent("clipboard-sync-secret.json"))
        let pasteboard = NSPasteboard(name: NSPasteboard.Name("tcube-sync-test-\(UUID().uuidString)"))
        let history = ClipboardHistoryModel(pasteboard: pasteboard, schedulesPolling: false)
        let sync = ClipboardSyncModel(
            settingsStore: settingsStore,
            secretStore: secretStore,
            transport: transport,
            history: history,
            backoffSchedule: backoffSchedule,
            pushRetryDelay: pushRetryDelay
        )
        return (sync, history, pasteboard, settingsStore, secretStore, transport)
    }

    private func makeEncryptedPollItem(
        syncKey: String,
        seq: Int,
        messageId: String = UUID().uuidString.lowercased(),
        deviceId: String,
        deviceName: String,
        text: String,
        sentAt: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
    ) throws -> ClipboardSyncPollItem {
        let payload = ClipboardSyncWirePayload(
            messageId: messageId,
            deviceId: deviceId,
            deviceName: deviceName,
            text: text,
            sentAt: sentAt
        )
        let sealed = try ClipboardSyncCrypto.seal(payload, syncKey: syncKey)
        return ClipboardSyncPollItem(
            seq: seq,
            messageId: messageId,
            ciphertext: sealed,
            createdAt: sentAt
        )
    }

    @Test func localTextPushesEncryptedPayloadSkipsSensitiveAndManualConfirmedPushes() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let (sync, history, board, _, _, transport) = makeFixture(dir: dir)
        defer { sync.stop(); board.releaseGlobally() }

        history.enable()

        var draft = sync.settings
        draft.enabled = true
        draft.deviceName = "MacBook"
        draft.skipSensitiveText = true
        #expect(sync.saveSettings(draft, newSyncKey: sampleKey1))
        #expect(sync.keyMask == "••••c8t4")

        board.clearContents()
        #expect(board.setString("hello from local mac", forType: .string))
        history.poll()
        await sync.waitForIdleOutboundForTesting()

        #expect(transport.pushCalls.count == 1)
        let call = transport.pushCalls[0]
        let expectedKeys = try ClipboardSyncCrypto.deriveKeys(syncKey: sampleKey1)
        #expect(call.roomId == expectedKeys.roomId)
        #expect(call.authToken == expectedKeys.authToken)
        let opened = try ClipboardSyncCrypto.open(ciphertextBase64: call.ciphertext, syncKey: sampleKey1)
        #expect(opened.text == "hello from local mac")
        #expect(opened.deviceId == sync.settings.deviceId)
        #expect(opened.deviceName == "MacBook")

        // Blank & oversized (> 64 KiB) skipped silently
        sync.pushLocalTextIfNeeded("   \n\t ")
        sync.pushLocalTextIfNeeded(String(repeating: "a", count: ClipboardHistory.maximumEntryUTF8Bytes + 1))
        await sync.waitForIdleOutboundForTesting()
        #expect(transport.pushCalls.count == 1)

        // Sensitive text (sk-... and PEM private key) skipped automatically with clear statusHint
        let apiSecret = "sk-proj-1234567890abcdef1234567890"
        board.clearContents()
        #expect(board.setString(apiSecret, forType: .string))
        history.poll()
        await sync.waitForIdleOutboundForTesting()
        #expect(transport.pushCalls.count == 1)
        #expect(sync.statusHint?.contains("敏感") == true)

        let pemKey = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----"
        board.clearContents()
        #expect(board.setString(pemKey, forType: .string))
        history.poll()
        await sync.waitForIdleOutboundForTesting()
        #expect(transport.pushCalls.count == 1)

        // Manual push without confirmation throws sensitiveConfirmRequired
        await #expect(throws: ClipboardSyncError.sensitiveConfirmRequired) {
            try await sync.pushManual(text: apiSecret, confirmedSensitive: false)
        }
        #expect(transport.pushCalls.count == 1)

        // Manual push with confirmation succeeds
        try await sync.pushManual(text: apiSecret, confirmedSensitive: true)
        #expect(transport.pushCalls.count == 2)
        let manualOpened = try ClipboardSyncCrypto.open(ciphertextBase64: transport.pushCalls[1].ciphertext, syncKey: sampleKey1)
        #expect(manualOpened.text == apiSecret)
    }

    @Test func inboundPollAppliesHistoryAndPasteboardWithoutEchoLoop() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let step = LockedBox(0)
        let deliveredGate = AsyncFlag()

        let remoteItem1 = try makeEncryptedPollItem(
            syncKey: sampleKey1,
            seq: 11,
            deviceId: "win-device-1111",
            deviceName: "Office-PC",
            text: "first remote snippet"
        )
        let remoteItem2 = try makeEncryptedPollItem(
            syncKey: sampleKey1,
            seq: 12,
            deviceId: "win-device-1111",
            deviceName: "Office-PC",
            text: "latest remote text"
        )

        let transport = MockClipboardSyncTransport(
            pollHandler: { call in
                let currentStep = step.increment()
                if currentStep == 1 {
                    #expect(call.since == nil)
                    #expect(call.epoch == nil)
                    return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 10, items: [])
                }
                if currentStep == 2 {
                    #expect(call.since == 10)
                    #expect(call.epoch == "e1")
                    return ClipboardSyncPollResponse(
                        ok: true,
                        epoch: "e1",
                        reset: false,
                        latestSeq: 12,
                        items: [remoteItem1, remoteItem2]
                    )
                }
                await deliveredGate.signal()
                try await Task.sleep(for: .seconds(5))
                return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 12, items: [])
            }
        )

        let (sync, history, board, _, _, _) = makeFixture(dir: dir, transport: transport)
        defer { sync.stop(); board.releaseGlobally() }

        history.enable()

        var draft = sync.settings
        draft.enabled = true
        draft.autoApplyToClipboard = true
        #expect(sync.saveSettings(draft, newSyncKey: sampleKey1))

        await deliveredGate.wait()
        let recorded = await waitUntil {
            history.entries.count == 2 && board.string(forType: .string) == "latest remote text"
        }
        #expect(recorded)
        #expect(history.entries.map(\.text) == ["latest remote text", "first remote snippet"])
        #expect(history.entries.allSatisfy { $0.sourceDeviceName == "Office-PC" })

        // Pasteboard observer polling after markSelfWrite must NOT echo back
        history.poll()
        // Even calling pushLocalTextIfNeeded directly within 3s must be suppressed by lastReceivedText guard
        sync.pushLocalTextIfNeeded("latest remote text")
        await sync.waitForIdleOutboundForTesting()
        #expect(transport.pushCalls.isEmpty)

        // Copying a distinct new local text DOES push
        board.clearContents()
        #expect(board.setString("genuine local copy", forType: .string))
        history.poll()
        await sync.waitForIdleOutboundForTesting()
        #expect(transport.pushCalls.count == 1)
        let opened = try ClipboardSyncCrypto.open(ciphertextBase64: transport.pushCalls[0].ciphertext, syncKey: sampleKey1)
        #expect(opened.text == "genuine local copy")

        // When autoApplyToClipboard == false, pasteboard must NOT be overwritten
        sync.stop()
        board.clearContents()
        #expect(board.setString("stay on local pasteboard", forType: .string))
        history.poll()
        await sync.waitForIdleOutboundForTesting()

        step.set(0)
        let quietItem = try makeEncryptedPollItem(
            syncKey: sampleKey1,
            seq: 13,
            deviceId: "win-device-1111",
            deviceName: "Home-PC",
            text: "silent history only"
        )
        let secondGate = AsyncFlag()
        transport.pollHandler = { _ in
            let currentStep = step.increment()
            if currentStep == 1 {
                return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 12, items: [])
            }
            if currentStep == 2 {
                return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 13, items: [quietItem])
            }
            await secondGate.signal()
            try await Task.sleep(for: .seconds(5))
            return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 13, items: [])
        }
        draft.autoApplyToClipboard = false
        #expect(sync.saveSettings(draft))
        await secondGate.wait()
        let gotQuiet = await waitUntil {
            history.entries.contains(where: { $0.text == "silent history only" && $0.sourceDeviceName == "Home-PC" })
        }
        #expect(gotQuiet)
        #expect(board.string(forType: .string) == "stay on local pasteboard")
    }

    @Test func sameDeviceNameDifferentDeviceIdReceivesWhileOwnDeviceIdIgnored() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let step = LockedBox(0)
        let doneGate = AsyncFlag()

        let (sync, history, board, _, _, transport) = makeFixture(dir: dir)
        defer { sync.stop(); board.releaseGlobally() }

        let ownId = sync.settings.deviceId
        let peerSameNameItem = try makeEncryptedPollItem(
            syncKey: sampleKey1,
            seq: 2,
            deviceId: "other-peer-uuid",
            deviceName: "Work",
            text: "from peer named Work"
        )
        let ownEchoItem = try makeEncryptedPollItem(
            syncKey: sampleKey1,
            seq: 3,
            deviceId: ownId,
            deviceName: "Work",
            text: "echo from self uuid"
        )

        transport.pollHandler = { _ in
            let currentStep = step.increment()
            if currentStep == 1 {
                return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 1, items: [])
            }
            if currentStep == 2 {
                return ClipboardSyncPollResponse(
                    ok: true,
                    epoch: "e1",
                    reset: false,
                    latestSeq: 3,
                    items: [peerSameNameItem, ownEchoItem]
                )
            }
            await doneGate.signal()
            try await Task.sleep(for: .seconds(5))
            return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 3, items: [])
        }

        history.enable()
        var draft = sync.settings
        draft.enabled = true
        draft.deviceName = "Work"
        #expect(sync.saveSettings(draft, newSyncKey: sampleKey1))

        await doneGate.wait()
        let received = await waitUntil {
            history.entries.count == 1
        }
        #expect(received)
        #expect(history.entries[0].text == "from peer named Work")
        #expect(history.entries[0].sourceDeviceName == "Work")
        #expect(!history.entries.contains(where: { $0.text == "echo from self uuid" }))
    }

    @Test func epochResetUpdatesCursorAndDeduplicatesMessageIds() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let step = LockedBox(0)
        let postResetGate = AsyncFlag()

        let sharedMessageId = "550e8400-e29b-41d4-a716-446655440001"
        let itemBeforeReset = try makeEncryptedPollItem(
            syncKey: sampleKey1,
            seq: 6,
            messageId: sharedMessageId,
            deviceId: "peer-1",
            deviceName: "WinPC",
            text: "already processed text"
        )
        let duplicateAfterReset = try makeEncryptedPollItem(
            syncKey: sampleKey1,
            seq: 1,
            messageId: sharedMessageId,
            deviceId: "peer-1",
            deviceName: "WinPC",
            text: "already processed text"
        )
        let newAfterReset = try makeEncryptedPollItem(
            syncKey: sampleKey1,
            seq: 2,
            messageId: "550e8400-e29b-41d4-a716-446655440002",
            deviceId: "peer-1",
            deviceName: "WinPC",
            text: "fresh item in new epoch"
        )

        let transport = MockClipboardSyncTransport(
            pollHandler: { call in
                let currentStep = step.increment()
                switch currentStep {
                case 1:
                    return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 5, items: [])
                case 2:
                    #expect(call.since == 5)
                    #expect(call.epoch == "e1")
                    return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 6, items: [itemBeforeReset])
                case 3:
                    #expect(call.since == 6)
                    #expect(call.epoch == "e1")
                    return ClipboardSyncPollResponse(
                        ok: true,
                        epoch: "e2",
                        reset: true,
                        latestSeq: 2,
                        items: [duplicateAfterReset, newAfterReset]
                    )
                default:
                    #expect(call.since == 2)
                    #expect(call.epoch == "e2")
                    await postResetGate.signal()
                    try await Task.sleep(for: .seconds(5))
                    return ClipboardSyncPollResponse(ok: true, epoch: "e2", reset: false, latestSeq: 2, items: [])
                }
            }
        )

        let (sync, history, board, _, _, _) = makeFixture(dir: dir, transport: transport)
        defer { sync.stop(); board.releaseGlobally() }

        history.enable()
        var draft = sync.settings
        draft.enabled = true
        #expect(sync.saveSettings(draft, newSyncKey: sampleKey1))

        await postResetGate.wait()
        let settled = await waitUntil {
            history.entries.count == 2
        }
        #expect(settled)
        #expect(history.entries.map(\.text) == ["fresh item in new epoch", "already processed text"])
    }

    @Test func changingOrClearingKeyOrDisablingDiscardsInFlightPollResponses() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let gate = PollGate()
        let phase = LockedBox(0)
        let newGenFirstPoll = AsyncFlag()

        let transport = MockClipboardSyncTransport(
            pollHandler: { call in
                let currentPhase = phase.get()
                if currentPhase == 0 {
                    if call.since == nil {
                        return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 1, items: [])
                    }
                    return try await gate.suspendAndWait()
                }
                // After key change, generation 2 must start fresh with since=nil, epoch=nil
                #expect(call.since == nil)
                #expect(call.epoch == nil)
                await newGenFirstPoll.signal()
                try await Task.sleep(for: .seconds(5))
                return ClipboardSyncPollResponse(ok: true, epoch: "e2", reset: false, latestSeq: 0, items: [])
            }
        )

        let (sync, history, board, _, _, _) = makeFixture(dir: dir, transport: transport)
        defer { sync.stop(); board.releaseGlobally() }

        history.enable()
        var draft = sync.settings
        draft.enabled = true
        #expect(sync.saveSettings(draft, newSyncKey: sampleKey1))

        await gate.waitUntilEntered()

        // Rotate key while poll from generation 1 is still in flight
        phase.set(1)
        #expect(sync.saveSettings(draft, newSyncKey: sampleKey2))

        // Resolve the old in-flight poll with stale messages encrypted under both keys
        let staleItem1 = try makeEncryptedPollItem(
            syncKey: sampleKey1,
            seq: 2,
            deviceId: "peer-old",
            deviceName: "OldPC",
            text: "stale message key1"
        )
        let staleItem2 = try makeEncryptedPollItem(
            syncKey: sampleKey2,
            seq: 3,
            deviceId: "peer-old",
            deviceName: "OldPC",
            text: "stale response with key2"
        )
        await gate.resume(with: .success(ClipboardSyncPollResponse(
            ok: true,
            epoch: "stale-epoch",
            reset: false,
            latestSeq: 99,
            items: [staleItem1, staleItem2]
        )))

        await newGenFirstPoll.wait()
        try await Task.sleep(for: .milliseconds(30))
        #expect(history.entries.isEmpty)

        // Clearing secret bumps generation and stops polling
        #expect(sync.clearSecret())
        #expect(sync.keyMask == nil)
        #expect(sync.connectionState == .needsKey)

        // Disabling sync transitions to disabled
        draft.enabled = false
        #expect(sync.saveSettings(draft))
        #expect(sync.connectionState == .disabled)
    }

    @Test func pausingClipboardHistoryStopsOutboundPushAndSurfacesPauseNotice() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let step = LockedBox(0)
        let remoteApplied = AsyncFlag()

        let remoteWhilePaused = try makeEncryptedPollItem(
            syncKey: sampleKey1,
            seq: 2,
            deviceId: "peer-win",
            deviceName: "Windows-Desktop",
            text: "remote while paused"
        )

        let transport = MockClipboardSyncTransport(
            pollHandler: { _ in
                let current = step.increment()
                if current == 1 {
                    return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 1, items: [])
                }
                if current == 2 {
                    return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 2, items: [remoteWhilePaused])
                }
                await remoteApplied.signal()
                try await Task.sleep(for: .seconds(5))
                return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 2, items: [])
            }
        )

        let (sync, history, board, _, _, _) = makeFixture(dir: dir, transport: transport)
        defer { sync.stop(); board.releaseGlobally() }

        history.enable()
        var draft = sync.settings
        draft.enabled = true
        draft.autoApplyToClipboard = true
        #expect(sync.saveSettings(draft, newSyncKey: sampleKey1))
        #expect(!sync.isHistoryPaused)

        // Pause history -> pauses auto-push & surfaces pause notice
        history.pause()
        #expect(sync.isHistoryPaused)
        #expect(sync.statusHint?.contains("暂停") == true)

        board.clearContents()
        #expect(board.setString("copied while paused", forType: .string))
        history.poll()
        sync.pushLocalTextIfNeeded("copied while paused")
        await sync.waitForIdleOutboundForTesting()
        #expect(transport.pushCalls.isEmpty)

        // Inbound while history is paused writes to pasteboard (when autoApplyToClipboard == true)
        // but does NOT write into history.entries
        await remoteApplied.wait()
        let wrotePasteboard = await waitUntil {
            board.string(forType: .string) == "remote while paused"
        }
        #expect(wrotePasteboard)
        #expect(history.entries.isEmpty)

        // Manual push still works even when history is paused
        try await sync.pushManual(text: "manual send while paused", confirmedSensitive: false)
        #expect(transport.pushCalls.count == 1)

        // Resume history -> clears pause notice and auto-push works again
        history.enable()
        #expect(!sync.isHistoryPaused)
        #expect(sync.statusHint == nil)

        board.clearContents()
        #expect(board.setString("copied after resume", forType: .string))
        history.poll()
        await sync.waitForIdleOutboundForTesting()
        #expect(transport.pushCalls.count == 2)
    }

    @Test func sleepWakeBackoffCorruptFilesAndHTTPTransportContract() async throws {
        // 1. Corrupt settings/secret files preserved on disk and surfaced cleanly
        let corruptDir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: corruptDir) }
        let settingsURL = corruptDir.appendingPathComponent("clipboard-sync-settings.json")
        let secretURL = corruptDir.appendingPathComponent("clipboard-sync-secret.json")
        let rawCorruptSettings = Data("{not-json".utf8)
        let rawCorruptSecret = Data("{\"version\":999}".utf8)
        try rawCorruptSettings.write(to: settingsURL)
        try rawCorruptSecret.write(to: secretURL)

        let (corruptModel, _, corruptBoard, _, _, _) = makeFixture(dir: corruptDir)
        defer { corruptModel.stop(); corruptBoard.releaseGlobally() }
        #expect(corruptModel.settingsLoadError != nil)
        #expect(corruptModel.secretLoadError != nil)
        #expect(corruptModel.lastError != nil)
        if case .error = corruptModel.connectionState {} else {
            Issue.record("Expected error state on corrupt files, got \(corruptModel.connectionState)")
        }
        #expect(!corruptModel.saveSettings(ClipboardSyncSettings(enabled: true), newSyncKey: sampleKey1))
        #expect(try Data(contentsOf: settingsURL) == rawCorruptSettings)
        #expect(try Data(contentsOf: secretURL) == rawCorruptSecret)

        // 2. Sleep / Wake + Exponential Backoff reset on recovery
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let attempt = LockedBox(0)
        let recoveredGate = AsyncFlag()

        let transport = MockClipboardSyncTransport(
            pollHandler: { call in
                let current = attempt.increment()
                switch current {
                case 1:
                    throw ClipboardSyncError.rateLimited(retryAfterSeconds: nil)
                case 2:
                    throw ClipboardSyncError.serverError(statusCode: 503, code: "unavailable")
                case 3:
                    return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 7, items: [])
                case 4:
                    #expect(call.since == 7)
                    #expect(call.epoch == "e1")
                    await recoveredGate.signal()
                    try await Task.sleep(for: .seconds(5))
                    return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 7, items: [])
                default:
                    // After wake, preserves cursor (since=7, epoch="e1")
                    #expect(call.since == 7)
                    #expect(call.epoch == "e1")
                    await recoveredGate.signal()
                    try await Task.sleep(for: .seconds(5))
                    return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 7, items: [])
                }
            }
        )

        let (sync, _, board, _, _, _) = makeFixture(
            dir: dir,
            transport: transport,
            backoffSchedule: [0.01, 0.02, 0.04, 0.08, 0.16]
        )
        defer { sync.stop(); board.releaseGlobally() }

        var draft = sync.settings
        draft.enabled = true
        #expect(sync.saveSettings(draft, newSyncKey: sampleKey1))
        await recoveredGate.wait()
        let connected = await waitUntil { sync.connectionState == .connected }
        #expect(connected)
        #expect(sync.lastError == nil)

        sync.handleSleep()
        #expect(sync.connectionState == .sleeping)

        let wakeCallsBefore = transport.pollCalls.count
        sync.handleWake()
        let wokeUp = await waitUntil { transport.pollCalls.count > wakeCallsBefore }
        #expect(wokeUp)
        let lastPoll = try #require(transport.pollCalls.last)
        #expect(lastPoll.since == 7)
        #expect(lastPoll.epoch == "e1")

        // 3. URLSessionClipboardSyncTransport HTTP contract via URLProtocol
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [SyncURLProtocolStub.self]
        let client = URLSessionClipboardSyncTransport(configuration: config)
        let baseURL = try #require(URL(string: "http://127.0.0.1:8789"))

        SyncURLProtocolStub.handlerBox.set { request in
            let url = try #require(request.url)
            if url.path == "/v1/health" {
                let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!
                return (resp, Data("{\"ok\":true,\"version\":1}".utf8))
            }
            if url.path == "/v1/push" {
                #expect(request.httpMethod == "POST")
                #expect(request.value(forHTTPHeaderField: "X-TCube-Sync-Room") == "room-hex")
                #expect(request.value(forHTTPHeaderField: "X-TCube-Sync-Auth") == "auth-hex")
                let bodyObj = try JSONDecoder().decode(ClipboardSyncPushRequest.self, from: readBodyData(from: request))
                #expect(bodyObj.messageId == "msg-1")
                #expect(bodyObj.ciphertext == "cipher-1")
                let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!
                return (resp, Data("{\"ok\":true,\"seq\":4,\"epoch\":\"ep1\",\"serverTime\":123}".utf8))
            }
            if url.path == "/v1/poll" {
                let comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
                let since = comps?.queryItems?.first(where: { $0.name == "since" })?.value
                if since == "latest" {
                    #expect(comps?.queryItems?.contains(where: { $0.name == "epoch" }) == false)
                    let resp = HTTPURLResponse(url: url, statusCode: 403, httpVersion: "HTTP/1.1", headerFields: nil)!
                    return (resp, Data("{\"ok\":false,\"error\":\"forbidden\"}".utf8))
                }
                let resp = HTTPURLResponse(
                    url: url,
                    statusCode: 429,
                    httpVersion: "HTTP/1.1",
                    headerFields: ["Retry-After": "7"]
                )!
                return (resp, Data("{\"ok\":false,\"error\":\"rate_limited\"}".utf8))
            }
            fatalError("Unexpected URL \(url)")
        }
        defer { SyncURLProtocolStub.handlerBox.set(nil) }

        let health = try await client.health(baseURL: baseURL)
        #expect(health == ClipboardSyncHealthResponse(ok: true, version: 1))

        let pushed = try await client.push(
            baseURL: baseURL,
            roomId: "room-hex",
            authToken: "auth-hex",
            messageId: "msg-1",
            ciphertext: "cipher-1"
        )
        #expect(pushed.seq == 4)
        #expect(pushed.epoch == "ep1")

        await #expect(throws: ClipboardSyncError.unauthorized) {
            _ = try await client.poll(baseURL: baseURL, roomId: "r", authToken: "a", since: nil, epoch: nil, waitSeconds: 0)
        }
        await #expect(throws: ClipboardSyncError.rateLimited(retryAfterSeconds: 7)) {
            _ = try await client.poll(baseURL: baseURL, roomId: "r", authToken: "a", since: 4, epoch: "ep1", waitSeconds: 25)
        }

        // 4. testConnection & undecryptable message handling
        let testConnResult = await sync.testConnection()
        switch testConnResult {
        case .success(let latencyMs):
            #expect(latencyMs >= 0)
        case .failure(let err):
            Issue.record("Expected testConnection success, got \(err)")
        }
        let badURLResult = await sync.testConnection(serverURL: "http://example.com/relay")
        if case .failure(.invalidServerURL) = badURLResult {} else {
            Issue.record("Expected invalidServerURL failure, got \(badURLResult)")
        }
    }

    @Test func undecryptableItemSurfacesHintWithoutDroppingValidSiblingItems() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let step = LockedBox(0)
        let doneGate = AsyncFlag()

        let wrongKeyItem = try makeEncryptedPollItem(
            syncKey: sampleKey2,
            seq: 2,
            deviceId: "peer-wrong",
            deviceName: "OtherDevice",
            text: "encrypted with different key"
        )
        let validItem = try makeEncryptedPollItem(
            syncKey: sampleKey1,
            seq: 3,
            deviceId: "peer-right",
            deviceName: "ValidPC",
            text: "valid sibling item"
        )

        let transport = MockClipboardSyncTransport(
            pollHandler: { _ in
                let current = step.increment()
                if current == 1 {
                    return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 1, items: [])
                }
                if current == 2 {
                    return ClipboardSyncPollResponse(
                        ok: true,
                        epoch: "e1",
                        reset: false,
                        latestSeq: 3,
                        items: [wrongKeyItem, validItem]
                    )
                }
                await doneGate.signal()
                try await Task.sleep(for: .seconds(5))
                return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 3, items: [])
            }
        )

        let (sync, history, board, _, _, _) = makeFixture(dir: dir, transport: transport)
        defer { sync.stop(); board.releaseGlobally() }

        history.enable()
        var draft = sync.settings
        draft.enabled = true
        #expect(sync.saveSettings(draft, newSyncKey: sampleKey1))

        await doneGate.wait()
        let applied = await waitUntil {
            history.entries.count == 1 && sync.statusHint?.contains("解密") == true
        }
        #expect(applied)
        #expect(history.entries[0].text == "valid sibling item")
        #expect(history.entries[0].sourceDeviceName == "ValidPC")
    }

    @Test func backoffProgressionResetsOnSuccessAndOutboundRetriesTransientOnce() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let recordedDelays = LockedBox<[TimeInterval]>([])
        let pollStep = LockedBox(0)
        let pushAttempt = LockedBox(0)
        let backoffDone = AsyncFlag()

        let transport = MockClipboardSyncTransport(
            pushHandler: { _ in
                let count = pushAttempt.increment()
                if count == 1 {
                    throw ClipboardSyncError.networkUnavailable
                }
                if count == 2 {
                    return ClipboardSyncPushResponse(ok: true, seq: 1, epoch: "e1", serverTime: 1000)
                }
                throw ClipboardSyncError.unauthorized
            },
            pollHandler: { _ in
                let current = pollStep.increment()
                switch current {
                case 1...6:
                    throw ClipboardSyncError.networkUnavailable
                case 7:
                    return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 1, items: [])
                case 8, 9:
                    throw ClipboardSyncError.serverError(statusCode: 502, code: "bad_gateway")
                case 10:
                    await backoffDone.signal()
                    try await Task.sleep(for: .seconds(5))
                    return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 1, items: [])
                default:
                    try await Task.sleep(for: .seconds(5))
                    return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 1, items: [])
                }
            }
        )

        let settingsStore = ClipboardSyncSettingsStore(url: dir.appendingPathComponent("clipboard-sync-settings.json"))
        let secretStore = ClipboardSyncSecretStore(url: dir.appendingPathComponent("clipboard-sync-secret.json"))
        let board = NSPasteboard(name: NSPasteboard.Name("tcube-sync-backoff-\(UUID().uuidString)"))
        let history = ClipboardHistoryModel(pasteboard: board, schedulesPolling: false)
        let sync = ClipboardSyncModel(
            settingsStore: settingsStore,
            secretStore: secretStore,
            transport: transport,
            history: history,
            backoffSchedule: ClipboardSyncModel.defaultBackoffSchedule,
            pushRetryDelay: 0.5,
            sleepHandler: { delay in
                if delay >= 1.0 {
                    let updated = recordedDelays.get() + [delay]
                    recordedDelays.set(updated)
                }
                await Task.yield()
            }
        )
        defer { sync.stop(); board.releaseGlobally() }

        history.enable()
        var draft = sync.settings
        draft.enabled = true
        #expect(sync.saveSettings(draft, newSyncKey: sampleKey1))

        await backoffDone.wait()
        // 6 failures => 2, 4, 8, 16, 30, 30; recovery at step 7 resets backoff; steps 8..9 => 2, 4
        #expect(recordedDelays.get() == [2, 4, 8, 16, 30, 30, 2, 4])

        // Transient outbound push error retries once and succeeds
        sync.pushLocalTextIfNeeded("first transient")
        await sync.waitForIdleOutboundForTesting()
        #expect(transport.pushCalls.count == 2)
        #expect(sync.lastError == nil)

        // Non-retryable 403 unauthorized does not retry
        sync.pushLocalTextIfNeeded("forbidden fail")
        await sync.waitForIdleOutboundForTesting()
        #expect(transport.pushCalls.count == 3)
        #expect(sync.lastError?.contains("403") == true)
    }

    @Test func echoGuardExpiresAfterThreeSecondsAndClearOrDisableDropsLatePoll() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let nowBox = LockedBox(Date(timeIntervalSince1970: 1_765_300_000))
        let gate = PollGate()
        let step = LockedBox(0)

        let remoteItem = try makeEncryptedPollItem(
            syncKey: sampleKey1,
            seq: 5,
            deviceId: "peer-win",
            deviceName: "Win",
            text: "echo timed text"
        )

        let transport = MockClipboardSyncTransport(
            pollHandler: { _ in
                let current = step.increment()
                if current == 1 {
                    return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 4, items: [])
                }
                if current == 2 {
                    return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 5, items: [remoteItem])
                }
                return try await gate.suspendAndWait()
            }
        )

        let settingsStore = ClipboardSyncSettingsStore(url: dir.appendingPathComponent("clipboard-sync-settings.json"))
        let secretStore = ClipboardSyncSecretStore(url: dir.appendingPathComponent("clipboard-sync-secret.json"))
        let board = NSPasteboard(name: NSPasteboard.Name("tcube-sync-echo-\(UUID().uuidString)"))
        let history = ClipboardHistoryModel(pasteboard: board, schedulesPolling: false)
        let sync = ClipboardSyncModel(
            settingsStore: settingsStore,
            secretStore: secretStore,
            transport: transport,
            history: history,
            backoffSchedule: [0.01],
            pushRetryDelay: 0.01,
            nowProvider: { nowBox.get() }
        )
        defer { sync.stop(); board.releaseGlobally() }

        history.enable()
        var draft = sync.settings
        draft.enabled = true
        draft.autoApplyToClipboard = true
        #expect(sync.saveSettings(draft, newSyncKey: sampleKey1))

        await gate.waitUntilEntered()
        #expect(history.entries.map(\.text) == ["echo timed text"])

        // Within 3s (+2.0s): echo guard blocks push
        nowBox.set(nowBox.get().addingTimeInterval(2.0))
        sync.pushLocalTextIfNeeded("echo timed text")
        await sync.waitForIdleOutboundForTesting()
        #expect(transport.pushCalls.isEmpty)

        // Past 3s (+3.1s total): manual re-copy pushes normally
        nowBox.set(nowBox.get().addingTimeInterval(1.1))
        sync.pushLocalTextIfNeeded("echo timed text")
        await sync.waitForIdleOutboundForTesting()
        #expect(transport.pushCalls.count == 1)

        // Clear secret while poll #3 is suspended; late response must be discarded
        #expect(sync.clearSecret())
        let staleOnClear = try makeEncryptedPollItem(
            syncKey: sampleKey1,
            seq: 6,
            deviceId: "peer-win",
            deviceName: "Win",
            text: "late after clear"
        )
        await gate.resume(with: .success(ClipboardSyncPollResponse(
            ok: true,
            epoch: "e1",
            reset: false,
            latestSeq: 6,
            items: [staleOnClear]
        )))
        try await Task.sleep(for: .milliseconds(30))
        #expect(!history.entries.contains(where: { $0.text == "late after clear" }))
    }

    @Test func setArchiveEnabledPreservesRemoteSourceDeviceName() throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let archiveURL = dir.appendingPathComponent("clipboard-archive.json")
        let archiveStore = ClipboardArchiveStore(url: archiveURL)
        let board = NSPasteboard(name: NSPasteboard.Name("tcube-archive-source-\(UUID().uuidString)"))
        defer { board.releaseGlobally() }

        let history = ClipboardHistoryModel(pasteboard: board, schedulesPolling: false)
        defer { history.shutdown() }
        history.attachArchive(store: archiveStore, enabled: false)
        history.enable()

        #expect(history.receiveRemoteText("remote before archive enabled", sourceDeviceName: "Office-Win", writeToPasteboard: false))
        #expect(history.entries.first?.sourceDeviceName == "Office-Win")

        history.setArchiveEnabled(true, clearExisting: false)

        let loadedArchive = try archiveStore.load(pruningAt: Date())
        #expect(loadedArchive.entries.count == 1)
        #expect(loadedArchive.entries[0].text == "remote before archive enabled")
        #expect(loadedArchive.entries[0].sourceDeviceName == "Office-Win")
    }

    @Test func staleDecryptHintClearsOnCleanRecoveryAndConfigChanges() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let step = LockedBox(0)
        let firstFailGate = AsyncFlag()
        let proceedToGoodGate = AsyncFlag()
        let recoveredGate = AsyncFlag()
        let proceedToSecondBadGate = AsyncFlag()
        let secondFailGate = AsyncFlag()
        let phase = LockedBox(0)

        let badItem1 = try makeEncryptedPollItem(
            syncKey: sampleKey2,
            seq: 2,
            deviceId: "peer-wrong",
            deviceName: "OtherDevice",
            text: "wrong key 1"
        )
        let goodItem1 = try makeEncryptedPollItem(
            syncKey: sampleKey1,
            seq: 3,
            deviceId: "peer-right",
            deviceName: "ValidPC",
            text: "clean item 1"
        )
        let badItem2 = try makeEncryptedPollItem(
            syncKey: sampleKey2,
            seq: 4,
            deviceId: "peer-wrong",
            deviceName: "OtherDevice",
            text: "wrong key 2"
        )

        let transport = MockClipboardSyncTransport(
            pollHandler: { _ in
                let p = phase.get()
                let current = step.increment()
                if p == 0 {
                    switch current {
                    case 1:
                        return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 1, items: [])
                    case 2:
                        return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 2, items: [badItem1])
                    case 3:
                        await firstFailGate.signal()
                        await proceedToGoodGate.wait()
                        return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 3, items: [goodItem1])
                    case 4:
                        await recoveredGate.signal()
                        await proceedToSecondBadGate.wait()
                        return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 4, items: [badItem2])
                    default:
                        await secondFailGate.signal()
                        try await Task.sleep(for: .seconds(5))
                        return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 4, items: [])
                    }
                }
                try await Task.sleep(for: .seconds(5))
                return ClipboardSyncPollResponse(ok: true, epoch: "e2", reset: false, latestSeq: 0, items: [])
            }
        )

        let (sync, history, board, _, _, _) = makeFixture(dir: dir, transport: transport)
        defer { sync.stop(); board.releaseGlobally() }

        history.enable()
        var draft = sync.settings
        draft.enabled = true
        #expect(sync.saveSettings(draft, newSyncKey: sampleKey1))

        await firstFailGate.wait()
        let sawHint = await waitUntil { sync.statusHint?.contains("解密") == true }
        #expect(sawHint)
        await proceedToGoodGate.signal()

        // Clean inbound recovery (!sawDecryptionFailure && !accepted.isEmpty) clears decrypt-failure statusHint
        await recoveredGate.wait()
        let clearedOnRecovery = await waitUntil {
            history.entries.contains(where: { $0.text == "clean item 1" }) && sync.statusHint == nil
        }
        #expect(clearedOnRecovery)
        await proceedToSecondBadGate.signal()

        // Trigger decrypt failure again, then verify saveSettings changing key/URL/deviceId clears stale hint
        await secondFailGate.wait()
        let sawHintAgain = await waitUntil { sync.statusHint?.contains("解密") == true }
        #expect(sawHintAgain)

        phase.set(1)
        #expect(sync.saveSettings(draft, newSyncKey: sampleKey2))
        #expect(sync.statusHint == nil)
    }

    @Test func clearSecretPreservesSettingsLoadError() throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let settingsURL = dir.appendingPathComponent("clipboard-sync-settings.json")
        let secretURL = dir.appendingPathComponent("clipboard-sync-secret.json")
        try Data("{corrupt-settings".utf8).write(to: settingsURL)
        let secretStore = ClipboardSyncSecretStore(url: secretURL)
        try secretStore.setSyncKey(sampleKey1)

        let (sync, _, board, _, _, _) = makeFixture(dir: dir)
        defer { sync.stop(); board.releaseGlobally() }

        #expect(sync.settingsLoadError != nil)
        #expect(sync.secretLoadError == nil)
        #expect(sync.hasSyncKey)
        #expect(sync.lastError == sync.settingsLoadError)
        #expect(sync.connectionState == .error(sync.settingsLoadError!))

        #expect(sync.clearSecret())
        #expect(!sync.hasSyncKey)
        #expect(sync.settingsLoadError != nil)
        #expect(sync.lastError == sync.settingsLoadError)
        #expect(sync.connectionState == .error(sync.settingsLoadError!))
    }

    @Test func pushManualGenerationGuardPreventsStaleErrorOverwrite() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let pushGate = PollGate()
        let pushEntered = AsyncFlag()

        let transport = MockClipboardSyncTransport(
            pushHandler: { _ in
                await pushEntered.signal()
                _ = try await pushGate.suspendAndWait()
                return ClipboardSyncPushResponse(ok: true, seq: 1, epoch: "e1", serverTime: 1000)
            }
        )

        let (sync, history, board, _, _, _) = makeFixture(dir: dir, transport: transport)
        defer { sync.stop(); board.releaseGlobally() }

        history.enable()
        var draft = sync.settings
        draft.enabled = true
        #expect(sync.saveSettings(draft, newSyncKey: sampleKey1))

        let pushTask = Task { @MainActor in
            try await sync.pushManual(text: "in-flight manual push", confirmedSensitive: false)
        }
        await pushEntered.wait()

        // Rotate key while pushManual is in-flight -> bumps generation and resets lastError
        #expect(sync.saveSettings(draft, newSyncKey: sampleKey2))
        #expect(sync.lastError == nil)

        // Resolve the stale in-flight push with an error; it must NOT overwrite sync.lastError
        await pushGate.resume(with: .failure(ClipboardSyncError.unauthorized))
        await #expect(throws: ClipboardSyncError.unauthorized) {
            try await pushTask.value
        }
        #expect(sync.lastError == nil)
    }

    @Test func pollBackoffHonorsRetryAfterAndCapsAtSixtySeconds() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let recordedDelays = LockedBox<[TimeInterval]>([])
        let pollAttempt = LockedBox(0)
        let doneGate = AsyncFlag()

        let transport = MockClipboardSyncTransport(
            pollHandler: { _ in
                let attempt = pollAttempt.increment()
                switch attempt {
                case 1:
                    throw ClipboardSyncError.serverError(statusCode: 503, code: "unavailable")
                case 2:
                    throw ClipboardSyncError.rateLimited(retryAfterSeconds: 7)
                case 3:
                    throw ClipboardSyncError.rateLimited(retryAfterSeconds: 120)
                case 4:
                    throw ClipboardSyncError.rateLimited(retryAfterSeconds: 1)
                case 5:
                    await doneGate.signal()
                    return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 1, items: [])
                default:
                    try await Task.sleep(for: .seconds(5))
                    return ClipboardSyncPollResponse(ok: true, epoch: "e1", reset: false, latestSeq: 1, items: [])
                }
            }
        )

        let settingsStore = ClipboardSyncSettingsStore(url: dir.appendingPathComponent("clipboard-sync-settings.json"))
        let secretStore = ClipboardSyncSecretStore(url: dir.appendingPathComponent("clipboard-sync-secret.json"))
        let board = NSPasteboard(name: NSPasteboard.Name("tcube-sync-429-\(UUID().uuidString)"))
        let history = ClipboardHistoryModel(pasteboard: board, schedulesPolling: false)
        let sync = ClipboardSyncModel(
            settingsStore: settingsStore,
            secretStore: secretStore,
            transport: transport,
            history: history,
            backoffSchedule: [2, 4, 8, 16, 30],
            pushRetryDelay: 0.01,
            sleepHandler: { delay in
                recordedDelays.set(recordedDelays.get() + [delay])
                await Task.yield()
            }
        )
        defer { sync.stop(); board.releaseGlobally() }

        var draft = sync.settings
        draft.enabled = true
        #expect(sync.saveSettings(draft, newSyncKey: sampleKey1))

        await doneGate.wait()
        // Attempt 1 (503) -> 2s; Attempt 2 (429 Retry-After: 7) -> 7s;
        // Attempt 3 (429 Retry-After: 120) -> 60s cap; Attempt 4 (429 Retry-After: 1) -> max(16, 1) = 16s
        #expect(recordedDelays.get() == [2, 7, 60, 16])
    }
}
