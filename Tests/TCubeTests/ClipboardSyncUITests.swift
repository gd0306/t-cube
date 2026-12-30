import AppKit
import CubeCore
import Foundation
import SwiftUI
import Testing
@testable import TCubeHost

private final class MockSyncUITransport: ClipboardSyncTransport, @unchecked Sendable {
    struct PushRecord: Equatable, Sendable {
        let baseURL: URL
        let roomId: String
        let authToken: String
        let messageId: String
        let ciphertext: String
    }

    private let lock = NSLock()
    private var _healthCalls: [URL] = []
    private var _pushCalls: [PushRecord] = []

    var healthResult: Result<ClipboardSyncHealthResponse, Error> = .success(
        ClipboardSyncHealthResponse(ok: true, version: 1)
    )
    var healthHandler: (@Sendable (URL) async throws -> ClipboardSyncHealthResponse)?
    var pushError: Error?
    var pushHandler: (@Sendable (PushRecord) async throws -> ClipboardSyncPushResponse)?

    var healthCalls: [URL] { lock.withLock { _healthCalls } }
    var pushCalls: [PushRecord] { lock.withLock { _pushCalls } }

    func health(baseURL: URL) async throws -> ClipboardSyncHealthResponse {
        lock.withLock { _healthCalls.append(baseURL) }
        if let healthHandler {
            return try await healthHandler(baseURL)
        }
        return try healthResult.get()
    }

    func push(
        baseURL: URL,
        roomId: String,
        authToken: String,
        messageId: String,
        ciphertext: String
    ) async throws -> ClipboardSyncPushResponse {
        let record = PushRecord(
            baseURL: baseURL,
            roomId: roomId,
            authToken: authToken,
            messageId: messageId,
            ciphertext: ciphertext
        )
        lock.withLock {
            _pushCalls.append(record)
        }
        if let pushHandler {
            return try await pushHandler(record)
        }
        if let pushError {
            throw pushError
        }
        return ClipboardSyncPushResponse(ok: true, seq: 1, epoch: "epoch-ui-1", serverTime: 1_765_296_000_000)
    }

    func poll(
        baseURL: URL,
        roomId: String,
        authToken: String,
        since: Int?,
        epoch: String?,
        waitSeconds: Int
    ) async throws -> ClipboardSyncPollResponse {
        ClipboardSyncPollResponse(ok: true, epoch: epoch ?? "epoch-ui-1", reset: false, latestSeq: since ?? 0, items: [])
    }
}

@MainActor
struct ClipboardSyncUITests {
    private let sampleKey = "tcube-7k9m2x-p4q8n3-v6w2r9-b5c8t4"

    private func makeTempDir() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("TCubeSyncUITests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func makeModels(
        dir: URL,
        transport: MockSyncUITransport = MockSyncUITransport()
    ) -> (
        board: NSPasteboard,
        history: ClipboardHistoryModel,
        sync: ClipboardSyncModel,
        settingsStore: ClipboardSyncSettingsStore,
        secretStore: ClipboardSyncSecretStore
    ) {
        let board = NSPasteboard(name: .init("TCubeSyncUITests-\(UUID().uuidString)"))
        let history = ClipboardHistoryModel(pasteboard: board, schedulesPolling: false)
        let settingsStore = ClipboardSyncSettingsStore(url: dir.appendingPathComponent("clipboard-sync-settings.json"))
        let secretStore = ClipboardSyncSecretStore(url: dir.appendingPathComponent("clipboard-sync-secret.json"))
        let sync = ClipboardSyncModel(
            settingsStore: settingsStore,
            secretStore: secretStore,
            transport: transport,
            history: history,
            backoffSchedule: [0.05],
            pushRetryDelay: 0
        )
        return (board, history, sync, settingsStore, secretStore)
    }

    @Test func settingsPageOrderPlacesClipboardSyncBetweenAIAndMaintenanceWithValidSymbol() {
        let pages = SettingsPage.allCases
        guard let aiIndex = pages.firstIndex(of: .aiAssistant),
              let syncIndex = pages.firstIndex(of: .clipboardSync),
              let maintenanceIndex = pages.firstIndex(of: .maintenance) else {
            Issue.record("Missing expected SettingsPage cases")
            return
        }

        #expect(syncIndex == aiIndex + 1)
        #expect(maintenanceIndex == syncIndex + 1)
        #expect(SettingsPage.clipboardSync.title == "跨设备同步")
        #expect(!SettingsPage.clipboardSync.subtitle.isEmpty)
        #expect(NSImage(systemSymbolName: SettingsPage.clipboardSync.symbol, accessibilityDescription: nil) != nil)
    }

    @Test func draftControllerGeneratesAndCopiesKeyWithSelfWriteSuppression() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let transport = MockSyncUITransport()
        let (board, history, sync, _, _) = makeModels(dir: dir, transport: transport)
        defer {
            sync.stop()
            history.shutdown()
            board.releaseGlobally()
        }

        // Configure an active sync session first so any unguarded pasteboard write would record & push.
        var initial = ClipboardSyncSettings()
        initial.enabled = true
        initial.deviceName = "MacBook Pro"
        #expect(sync.saveSettings(initial, newSyncKey: sampleKey))
        history.enable()

        let draft = ClipboardSyncSettingsDraftController(sync: sync, history: history, pasteboard: board)
        draft.generateKey()

        #expect(draft.revealDraftKey)
        #expect(draft.draftSyncKey.hasPrefix("tcube-"))
        #expect(draft.hasUnsavedChanges)

        let copied = draft.copyDraftKey()
        #expect(copied)
        #expect(board.string(forType: .string) == draft.draftSyncKey)
        #expect(draft.localFeedback?.contains("已跳过剪贴板历史") == true)

        // Polling history must NOT record the copied sync key or send it over sync.
        history.poll()
        await sync.waitForIdleOutboundForTesting()
        #expect(history.entries.isEmpty)
        #expect(transport.pushCalls.isEmpty)
    }

    @Test func draftControllerClearsWriteOnlyKeyOnSaveAndPreservesEditsOnError() throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let (board, history, sync, _, _) = makeModels(dir: dir)
        defer {
            sync.stop()
            history.shutdown()
            board.releaseGlobally()
        }

        let draft = ClipboardSyncSettingsDraftController(sync: sync, history: history, pasteboard: board)
        draft.enabled = true
        draft.deviceName = "My Mac"
        draft.customServerURL = "http://insecure.example.com"
        draft.draftSyncKey = sampleKey

        // Invalid custom URL should fail save WITHOUT losing user's draft edits or draft key.
        #expect(!draft.save())
        #expect(sync.lastError != nil)
        #expect(draft.enabled)
        #expect(draft.deviceName == "My Mac")
        #expect(draft.customServerURL == "http://insecure.example.com")
        #expect(draft.draftSyncKey == sampleKey)

        // Fixing URL succeeds and clears draftSyncKey so saved key remains write-only.
        draft.restoreDefaultServerURL()
        #expect(draft.customServerURL.isEmpty)
        #expect(draft.save())
        #expect(sync.lastError == nil)
        #expect(sync.hasSyncKey)
        #expect(sync.keyMask == ClipboardSyncSecretStore.mask(sampleKey))
        #expect(draft.draftSyncKey.isEmpty)
        #expect(!draft.revealDraftKey)
        #expect(!draft.hasUnsavedChanges)
    }

    @Test func draftControllerSurfacesDistinctErrorsAndPreservesEditsAcrossModelUpdates() throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let settingsURL = dir.appendingPathComponent("clipboard-sync-settings.json")
        let secretURL = dir.appendingPathComponent("clipboard-sync-secret.json")
        try Data("{corrupt".utf8).write(to: settingsURL)
        try Data("{corrupt".utf8).write(to: secretURL)

        let board = NSPasteboard(name: .init("TCubeCorruptUI-\(UUID().uuidString)"))
        defer { board.releaseGlobally() }
        let history = ClipboardHistoryModel(pasteboard: board, schedulesPolling: false)
        defer { history.shutdown() }
        let sync = ClipboardSyncModel(
            settingsStore: ClipboardSyncSettingsStore(url: settingsURL),
            secretStore: ClipboardSyncSecretStore(url: secretURL),
            transport: MockSyncUITransport(),
            history: history
        )
        defer { sync.stop() }

        let draft = ClipboardSyncSettingsDraftController(sync: sync, history: history, pasteboard: board)
        draft.deviceName = "Edited Name"
        draft.draftSyncKey = "draft-key-should-stay"

        // Pausing history updates sync.statusHint / sync.isHistoryPaused; unsaved draft edits must remain intact.
        history.enable()
        history.pause()
        draft.syncFromModelIfClean()

        #expect(draft.deviceName == "Edited Name")
        #expect(draft.draftSyncKey == "draft-key-should-stay")
        #expect(sync.isHistoryPaused)
        #expect(draft.distinctErrors().count == 2)
    }

    @Test func draftControllerTestsDraftRelayURLAndClearsSecret() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let transport = MockSyncUITransport()
        let (board, history, sync, _, _) = makeModels(dir: dir, transport: transport)
        defer {
            sync.stop()
            history.shutdown()
            board.releaseGlobally()
        }

        let draft = ClipboardSyncSettingsDraftController(sync: sync, history: history, pasteboard: board)
        draft.enabled = true
        draft.deviceName = "Studio"
        draft.draftSyncKey = sampleKey
        #expect(draft.save())
        #expect(sync.hasSyncKey)

        draft.customServerURL = "http://127.0.0.1:8789"
        await draft.performConnectionTest()
        #expect(transport.healthCalls == [URL(string: "http://127.0.0.1:8789")!])
        #expect(draft.testFeedback?.ok == true)
        #expect(draft.testFeedback?.message.contains("ms") == true)

        #expect(draft.clearSavedSecret())
        #expect(!sync.hasSyncKey)
        #expect(sync.connectionState == .needsKey)
        #expect(draft.customServerURL == "http://127.0.0.1:8789")
    }

    @Test func manualSyncCoordinatorHandlesNormalSensitiveConfirmationAndFailure() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let transport = MockSyncUITransport()
        let (board, history, sync, _, _) = makeModels(dir: dir, transport: transport)
        defer {
            sync.stop()
            history.shutdown()
            board.releaseGlobally()
        }

        var settings = ClipboardSyncSettings()
        settings.enabled = true
        settings.deviceName = "MacBook"
        #expect(sync.saveSettings(settings, newSyncKey: sampleKey))

        let coordinator = ClipboardHistoryManualSyncCoordinator(history: history)
        // Normal text pushes directly.
        let promptNormal = await coordinator.send(text: "hello sync ui", using: sync, confirmedSensitive: false)
        #expect(!promptNormal)
        #expect(transport.pushCalls.count == 1)
        #expect(coordinator.feedback?.ok == true)
        #expect(history.status.contains("同步设备"))

        // Sensitive text requests confirmation instead of pushing.
        let secret = "sk-proj-1234567890abcdef1234567890"
        let promptSensitive = await coordinator.send(text: secret, using: sync, confirmedSensitive: false)
        #expect(promptSensitive)
        #expect(transport.pushCalls.count == 1)

        // Confirming pushes with confirmedSensitive: true.
        let promptConfirmed = await coordinator.send(text: secret, using: sync, confirmedSensitive: true)
        #expect(!promptConfirmed)
        #expect(transport.pushCalls.count == 2)
        #expect(coordinator.feedback?.ok == true)

        // Transport error surfaces inline failure message.
        transport.pushError = ClipboardSyncError.networkUnavailable
        _ = await coordinator.send(text: "fail case", using: sync, confirmedSensitive: false)
        #expect(coordinator.feedback?.ok == false)
        #expect(history.status.contains("发送失败"))
    }

    @Test func quickControllerMatchesSourceDeviceNameInSearch() throws {
        let board = NSPasteboard(name: .init("TCubeQuickDeviceSearch-\(UUID().uuidString)"))
        defer { board.releaseGlobally() }
        let history = ClipboardHistoryModel(pasteboard: board, schedulesPolling: false)
        defer { history.shutdown() }
        history.enable()

        #expect(history.receiveRemoteText("SELECT 1;", sourceDeviceName: "Office-PC", writeToPasteboard: false))
        history.recordTextForTesting("local snippet")

        let quick = ClipboardQuickController(
            history: history,
            copyText: { _ in true },
            copyImage: { _ in true },
            openManager: {}
        )
        #expect(quick.orderedRowIDs().count == 2)

        quick.query = "Office-PC"
        let matched = quick.orderedRowIDs()
        #expect(matched.count == 1)
        #expect(history.entries.first(where: { $0.id == matched[0] })?.sourceDeviceName == "Office-PC")
    }

    @Test func settingsAndClipboardViewsRenderInLightAndDarkWithoutCrashing() async throws {
        _ = NSApplication.shared
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        let (board, history, sync, _, _) = makeModels(dir: dir)
        defer {
            sync.stop()
            history.shutdown()
            board.releaseGlobally()
        }

        var settings = ClipboardSyncSettings()
        settings.enabled = true
        settings.deviceName = "MacBook Pro"
        #expect(sync.saveSettings(settings, newSyncKey: sampleKey))
        history.enable()
        #expect(history.receiveRemoteText("From Windows", sourceDeviceName: "Windows-Desktop", writeToPasteboard: false))
        history.recordTextForTesting("Local text")

        let configStore = ConfigurationStore(url: dir.appendingPathComponent("configuration.json"))
        let appModel = AppModel(store: configStore)
        defer { appModel.stopThemeCycle() }
        let nav = SettingsNavigation()
        nav.select(.clipboardSync)

        let snippetController = SnippetLibraryController(
            pasteboard: board,
            history: history,
            model: SnippetLibraryModel(store: SnippetStore(url: dir.appendingPathComponent("content.json"))),
            clipboardSync: sync
        )
        defer { snippetController.stop() }
        let quick = snippetController.quickHistory

        for (scheme, appearance) in [(ColorScheme.light, NSAppearance.Name.aqua), (.dark, .darkAqua)] {
            let editorRoot = EditorView(
                model: appModel,
                clipboardSync: sync,
                clipboardHistory: history,
                navigation: nav
            ).environment(\.colorScheme, scheme)

            let historyRoot = ClipboardHistoryView(
                model: history,
                clipboardSync: sync,
                isActive: true,
                libraryStatus: "",
                canSave: true,
                useText: { _, _ in },
                useImage: { _, _ in },
                saveText: { _ in }
            ).environment(\.colorScheme, scheme)

            let quickRoot = ClipboardQuickView(
                controller: quick,
                history: history
            ).environment(\.colorScheme, scheme)

            for (size, view) in [
                (NSSize(width: 1020, height: 700), AnyView(editorRoot)),
                (NSSize(width: 900, height: 620), AnyView(historyRoot)),
                (NSSize(width: 420, height: 540), AnyView(quickRoot))
            ] {
                let hosting = NSHostingView(rootView: view)
                hosting.appearance = NSAppearance(named: appearance)
                hosting.frame = NSRect(origin: .zero, size: size)
                hosting.layoutSubtreeIfNeeded()
                #expect(hosting.fittingSize.width >= 0)
            }
        }
    }

    @Test func manualSyncStartSendGenerationPreventsCancelledTaskClearingNewerTask() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        actor UIPushGate {
            private var entered = false
            private var enteredWaiter: CheckedContinuation<Void, Never>?
            private var releaseWaiter: CheckedContinuation<ClipboardSyncPushResponse, Error>?

            func waitUntilEntered() async {
                if entered { return }
                await withCheckedContinuation { enteredWaiter = $0 }
            }

            func suspend() async throws -> ClipboardSyncPushResponse {
                entered = true
                enteredWaiter?.resume()
                enteredWaiter = nil
                return try await withCheckedThrowingContinuation { releaseWaiter = $0 }
            }

            func resume(with result: Result<ClipboardSyncPushResponse, Error>) {
                guard let releaseWaiter else { return }
                self.releaseWaiter = nil
                releaseWaiter.resume(with: result)
            }
        }

        actor UIFlag {
            private var value = false
            func set() { value = true }
            func get() -> Bool { value }
        }

        actor UICounter {
            private var value = 0
            func next() -> Int {
                value += 1
                return value
            }
        }

        let gate1 = UIPushGate()
        let gate2Entered = UIFlag()
        let task2Cancelled = UIFlag()
        let callCounter = UICounter()

        let transport = MockSyncUITransport()
        transport.pushHandler = { _ in
            let idx = await callCounter.next()
            if idx == 1 {
                return try await gate1.suspend()
            }
            await gate2Entered.set()
            return try await withTaskCancellationHandler {
                try await Task.sleep(for: .seconds(5))
                return ClipboardSyncPushResponse(ok: true, seq: 2, epoch: "e1", serverTime: 2000)
            } onCancel: {
                Task { await task2Cancelled.set() }
            }
        }

        let (board, history, sync, _, _) = makeModels(dir: dir, transport: transport)
        defer {
            sync.stop()
            history.shutdown()
            board.releaseGlobally()
        }

        var settings = ClipboardSyncSettings()
        settings.enabled = true
        settings.deviceName = "MacBook"
        #expect(sync.saveSettings(settings, newSyncKey: sampleKey))

        let coordinator = ClipboardHistoryManualSyncCoordinator(history: history)
        coordinator.startSend(text: "first", using: sync, confirmedSensitive: false) { _ in }
        await gate1.waitUntilEntered()

        coordinator.startSend(text: "second", using: sync, confirmedSensitive: false) { _ in }
        for _ in 0..<100 {
            if await gate2Entered.get() { break }
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(await gate2Entered.get())

        // Finish task 1; it must NOT clear task 2's reference or isSending flag
        await gate1.resume(with: .failure(ClipboardSyncError.networkUnavailable))
        try await Task.sleep(for: .milliseconds(30))
        #expect(coordinator.isSending)

        // Cancelling coordinator must still reach and cancel task 2
        coordinator.cancel()
        for _ in 0..<100 {
            if await task2Cancelled.get() { break }
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(await task2Cancelled.get())
    }

    @Test func draftControllerSaveAndRestoreDefaultURLCancelInFlightConnectionTest() async throws {
        let dir = try makeTempDir()
        defer { try? FileManager.default.removeItem(at: dir) }

        actor HealthGate {
            private var waiters: [CheckedContinuation<ClipboardSyncHealthResponse, Error>] = []
            private var enteredWaiters: [CheckedContinuation<Void, Never>] = []
            private var count = 0

            func waitForCalls(_ target: Int) async {
                while count < target {
                    await withCheckedContinuation { enteredWaiters.append($0) }
                }
            }

            func suspend() async throws -> ClipboardSyncHealthResponse {
                count += 1
                let ready = enteredWaiters
                enteredWaiters.removeAll()
                ready.forEach { $0.resume() }
                return try await withCheckedThrowingContinuation { waiters.append($0) }
            }

            func resumeNext(with result: Result<ClipboardSyncHealthResponse, Error>) {
                guard !waiters.isEmpty else { return }
                let waiter = waiters.removeFirst()
                waiter.resume(with: result)
            }
        }

        let healthGate = HealthGate()
        let transport = MockSyncUITransport()
        transport.healthHandler = { _ in
            try await healthGate.suspend()
        }

        let (board, history, sync, _, _) = makeModels(dir: dir, transport: transport)
        defer {
            sync.stop()
            history.shutdown()
            board.releaseGlobally()
        }

        let draft = ClipboardSyncSettingsDraftController(sync: sync, history: history, pasteboard: board)
        draft.customServerURL = "https://relay.example.com"
        draft.runConnectionTest()
        await healthGate.waitForCalls(1)

        draft.restoreDefaultServerURL()
        await healthGate.resumeNext(with: .success(ClipboardSyncHealthResponse(ok: true, version: 1)))
        try await Task.sleep(for: .milliseconds(30))
        #expect(draft.testFeedback == nil)

        draft.enabled = true
        draft.deviceName = "Studio"
        draft.draftSyncKey = sampleKey
        draft.runConnectionTest()
        await healthGate.waitForCalls(2)

        #expect(draft.save())
        await healthGate.resumeNext(with: .success(ClipboardSyncHealthResponse(ok: true, version: 1)))
        try await Task.sleep(for: .milliseconds(30))
        #expect(draft.testFeedback == nil)
    }
}
