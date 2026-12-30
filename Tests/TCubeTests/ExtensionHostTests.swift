import AppKit
import Foundation
import ServiceManagement
import SwiftUI
import Testing
import CubeCore
@testable import TCubeHost

@MainActor
private final class SampleMacOSExtension: TCubeHostExtension {
    let id: String
    let feature: ExtensionFeature
    let apiVersion: Int
    let settingsSectionTitle: String?
    var hasActiveRenderLayer = true
    var events: [TCubeHostEvent] = []
    var pauseCount = 0
    var disposeCount = 0

    init(
        id: String = "sample-macos-collectibles",
        feature: ExtensionFeature = .collectibles,
        settingsSectionTitle: String? = "Sample Collectibles",
        apiVersion: Int = ExtensionCapabilities.extensionAPIVersion
    ) {
        self.id = id
        self.feature = feature
        self.settingsSectionTitle = settingsSectionTitle
        self.apiVersion = apiVersion
    }

    func makeSettingsView() -> AnyView? {
        AnyView(Text("Sample Extension Settings"))
    }

    func handleHostEvent(_ event: TCubeHostEvent) {
        events.append(event)
    }

    func pause() {
        pauseCount += 1
    }

    func dispose() {
        disposeCount += 1
    }
}

private final class StubLoginService: LoginItemServicing, @unchecked Sendable {
    var status: SMAppService.Status = .notRegistered
    func register() throws {}
    func unregister() throws {}
}

private final class AtomicCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var storage = 0
    var value: Int {
        lock.lock(); defer { lock.unlock() }
        return storage
    }
    func increment() {
        lock.lock(); defer { lock.unlock() }
        storage += 1
    }
}

@Suite("TCubeHost Extension Registry")
struct ExtensionHostTests {
    @Test @MainActor func communityBootstrapRunsEmptyAndRejectsPrivateExtensions() throws {
        defer { AppDistribution.configure(.community) }
        let registry = try TCubeHostBootstrap.prepareRegistry(distribution: .community, extensions: [])
        #expect(registry.loadedFeatures.isEmpty)
        #expect(registry.settingsSectionTitles.isEmpty)
        #expect(!registry.hasActiveRenderLayer)

        #expect(throws: ExtensionContractError.self) {
            _ = try TCubeHostBootstrap.prepareRegistry(
                distribution: .community,
                extensions: [SampleMacOSExtension()]
            )
        }
    }

    @Test @MainActor func officialRegistryRejectsCommunityManifestAndWrongPlatformManifest() throws {
        defer { AppDistribution.configure(.community) }
        let officialRegistry = ExtensionHostRegistry(distribution: .official)
        let communityManifest = ExtensionManifest(
            hostApiVersion: ExtensionCapabilities.hostAPIVersion,
            extensionApiVersion: ExtensionCapabilities.extensionAPIVersion,
            distribution: .community,
            platform: .macos,
            features: []
        )
        #expect(throws: ExtensionContractError.distributionMismatch(expected: .official, actual: .community)) {
            try officialRegistry.validate(manifest: communityManifest)
        }

        try officialRegistry.register(SampleMacOSExtension())
        let wrongPlatformManifest = ExtensionManifest(
            hostApiVersion: ExtensionCapabilities.hostAPIVersion,
            extensionApiVersion: ExtensionCapabilities.extensionAPIVersion,
            distribution: .official,
            platform: .windows,
            features: [.collectibles]
        )
        #expect(throws: ExtensionContractError.platformMismatch(expected: .macos, actual: .windows)) {
            try officialRegistry.validate(manifest: wrongPlatformManifest)
        }
    }

    @Test @MainActor func officialBootstrapValidatesMountedExtensionsAndFailsWhenMissingOrIncompatible() throws {
        defer { AppDistribution.configure(.community) }
        let ext = SampleMacOSExtension()
        let companion = SampleMacOSExtension(id: "sample-macos-mascots", feature: .mascots, settingsSectionTitle: "Sample Companion")
        let registry = try TCubeHostBootstrap.prepareRegistry(distribution: .official, extensions: [ext, companion])
        #expect(registry.loadedFeatures == [.collectibles, .mascots])
        #expect(registry.settingsSectionTitles == ["Sample Collectibles", "Sample Companion"])
        #expect(registry.makeSettingsViews().count == 2)
        #expect(registry.hasActiveRenderLayer)

        registry.broadcast(.launched)
        registry.broadcast(.visibilityChanged(false))
        registry.broadcast(.powerSavingChanged(true))
        registry.pauseAll()
        registry.broadcast(.terminating)
        registry.disposeAll()
        #expect(ext.events == [.launched, .visibilityChanged(false), .powerSavingChanged(true), .terminating])
        #expect(companion.events == [.launched, .visibilityChanged(false), .powerSavingChanged(true), .terminating])
        #expect(ext.pauseCount == 1)
        #expect(ext.disposeCount == 1)
        #expect(registry.loadedFeatures.isEmpty)

        // Missing required module in official build MUST throw
        #expect(throws: ExtensionContractError.self) {
            _ = try TCubeHostBootstrap.prepareRegistry(distribution: .official, extensions: [SampleMacOSExtension()])
        }

        // Incompatible extension API version MUST throw
        #expect(throws: ExtensionContractError.self) {
            _ = try TCubeHostBootstrap.prepareRegistry(
                distribution: .official,
                extensions: [SampleMacOSExtension(apiVersion: ExtensionCapabilities.extensionAPIVersion + 1)]
            )
        }
    }

    @Test @MainActor func communityLifecycleControllerDisablesOfficialUpdatesWithZeroNetworkRequests() async throws {
        defer { AppDistribution.configure(.community) }
        AppDistribution.configure(.community)

        let fetchCounter = AtomicCounter()
        let reminder = ReleaseReminderModel(
            currentVersion: "0.21.0",
            store: ReminderMemoryStore(),
            fetch: {
                fetchCounter.increment()
                throw ReleaseNoticeError.unavailable
            }
        )
        let defaultsSuite = "tcube.lifecycle.community.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: defaultsSuite) ?? .standard
        defer { defaults.removePersistentDomain(forName: defaultsSuite) }

        let controller = LifecycleController(
            reminder: reminder,
            loginService: StubLoginService(),
            loginDefaults: defaults,
            isInstalledApplication: false
        )
        defer { controller.stop() }

        #expect(!controller.officialUpdatesEnabled)
        #expect(controller.effectiveInAppUpdater == nil)
        #expect(!controller.canCheckForUpdates)
        #expect(!controller.automaticallyChecksForUpdates)
        #expect(!controller.updatesAvailable)

        controller.start()
        controller.setAutomaticallyChecksForUpdates(true)
        controller.checkForUpdates()
        try await Task.sleep(for: .milliseconds(50))

        #expect(fetchCounter.value == 0)
        #expect(!controller.automaticallyChecksForUpdates)
        #expect(!controller.canCheckForUpdates)
    }

    @Test @MainActor func editorViewMountsExtensionViewsInOfficialAndHidesThemInCommunity() throws {
        _ = NSApplication.shared
        defer { AppDistribution.configure(.community) }

        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("tcube-editor-ext-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        // Community layout with empty registry
        AppDistribution.configure(.community)
        let communityModel = AppModel(store: ConfigurationStore(url: dir.appendingPathComponent("community.json")))
        defer { communityModel.stopThemeCycle() }
        let communityRegistry = try TCubeHostBootstrap.prepareRegistry(distribution: .community, extensions: [])
        let communityNav = SettingsNavigation()
        communityNav.select(.appearance)
        let communityHosting = NSHostingView(rootView: EditorView(
            model: communityModel,
            extensionRegistry: communityRegistry,
            navigation: communityNav
        ))
        communityHosting.frame = NSRect(x: 0, y: 0, width: 980, height: 640)
        communityHosting.layoutSubtreeIfNeeded()
        #expect(communityHosting.fittingSize.width > 0 && communityHosting.fittingSize.height > 0)
        #expect(communityRegistry.makeSettingsViews().isEmpty)

        // Official layout with mounted sample extensions
        let ext = SampleMacOSExtension()
        let companion = SampleMacOSExtension(id: "sample-macos-mascots", feature: .mascots, settingsSectionTitle: "Sample Companion")
        let officialRegistry = try TCubeHostBootstrap.prepareRegistry(distribution: .official, extensions: [ext, companion])
        let officialModel = AppModel(
            store: ConfigurationStore(url: dir.appendingPathComponent("official.json"))
        )
        defer { officialModel.stopThemeCycle() }
        let officialNav = SettingsNavigation()
        officialNav.select(.appearance)
        let officialHosting = NSHostingView(rootView: EditorView(
            model: officialModel,
            extensionRegistry: officialRegistry,
            navigation: officialNav
        ))
        officialHosting.frame = NSRect(x: 0, y: 0, width: 980, height: 640)
        officialHosting.layoutSubtreeIfNeeded()
        #expect(officialHosting.fittingSize.width > 0 && officialHosting.fittingSize.height > 0)
        #expect(officialRegistry.makeSettingsViews().count == 2)
    }
}
