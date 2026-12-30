import AppKit
import SwiftUI
import CubeCore

public enum TCubeHostEvent: Sendable, Equatable {
    case launched
    case visibilityChanged(Bool)
    case powerSavingChanged(Bool)
    case terminating
}

/// Minimal public host extension protocol. Private modules conform to this protocol at build time;
/// community builds register an empty collection and run with zero private dependencies.
@MainActor
public protocol TCubeHostExtension: AnyObject {
    var id: String { get }
    var feature: ExtensionFeature { get }
    var apiVersion: Int { get }
    var settingsSectionTitle: String? { get }
    var hasActiveRenderLayer: Bool { get }

    func makeSettingsView() -> AnyView?
    func handleHostEvent(_ event: TCubeHostEvent)
    func pause()
    func dispose()
}

@MainActor
struct DesktopHostBridge {
    var restingFrame: () -> NSRect
    var displayFrame: () -> NSRect
    var cubeScale: () -> Double
    var isHovered: () -> Bool
    var isInteracting: () -> Bool
    var isIdlePowerSaving: () -> Bool
    var isReducedMotion: () -> Bool
    var presentation: () -> DesktopAutoHideState.Presentation
    var edgeHandle: () -> (frame: CGRect, edge: DesktopAutoHideGeometry.Edge)?
    var setCubeVisualOffset: (NSPoint) -> Void
    var moveCubeRestingOrigin: (NSPoint, Bool) -> Void
    var revealFromEdge: () -> Void
    var openAppearanceSettings: () -> Void
    var triggerCubeHoverCheck: () -> Void
}

@MainActor
protocol DesktopExtension: TCubeHostExtension {
    func connect(_ model: AppModel)
    func attachHost(_ host: DesktopHostBridge)
    var isBusyForAutoHide: Bool { get }
    func handleDesktopGeometryChanged()
    func handleCubeHoverChanged(_ hovered: Bool)
    func handleCubeInteractionChanged(_ active: Bool)
    func handleCubeDragMoved(to frame: NSRect)
    func handleCubeDragCommitted(to frame: NSRect)
    func handleCubeSpin(delta: SIMD2<Float>)
    func handleVoiceStateChanged(listening: Bool, completed: Bool)
    func handlePresentationChanged(
        _ presentation: DesktopAutoHideState.Presentation,
        edgeHandle: (frame: CGRect, edge: DesktopAutoHideGeometry.Edge)?
    )
    func handleWakeFromSleep()
    func handleReducedMotionChanged(_ reduced: Bool)
    func makeLifecycleView() -> AnyView?
    func makeMenuItems() -> [NSMenuItem]
}

extension DesktopExtension {
    func attachHost(_ host: DesktopHostBridge) {}
    var isBusyForAutoHide: Bool { false }
    func handleDesktopGeometryChanged() {}
    func handleCubeHoverChanged(_ hovered: Bool) {}
    func handleCubeInteractionChanged(_ active: Bool) {}
    func handleCubeDragMoved(to frame: NSRect) {}
    func handleCubeDragCommitted(to frame: NSRect) {}
    func handleCubeSpin(delta: SIMD2<Float>) {}
    func handleVoiceStateChanged(listening: Bool, completed: Bool) {}
    func handlePresentationChanged(
        _ presentation: DesktopAutoHideState.Presentation,
        edgeHandle: (frame: CGRect, edge: DesktopAutoHideGeometry.Edge)?
    ) {}
    func handleWakeFromSleep() {}
    func handleReducedMotionChanged(_ reduced: Bool) {}
}

@MainActor
public final class ExtensionHostRegistry {
    private var desktopModules: [any DesktopExtension] {
        extensions.compactMap { $0 as? any DesktopExtension }
    }

    func connect(_ model: AppModel) {
        desktopModules.forEach { $0.connect(model) }
        model.extensionActive = { [weak self] in self?.hasActiveRenderLayer == true }
    }

    func attachHost(_ host: DesktopHostBridge) {
        desktopModules.forEach { $0.attachHost(host) }
    }

    var isBusyForAutoHide: Bool {
        desktopModules.contains { $0.isBusyForAutoHide }
    }

    func notifyDesktopGeometryChanged() {
        desktopModules.forEach { $0.handleDesktopGeometryChanged() }
    }

    func notifyCubeHoverChanged(_ hovered: Bool) {
        desktopModules.forEach { $0.handleCubeHoverChanged(hovered) }
    }

    func notifyCubeInteractionChanged(_ active: Bool) {
        desktopModules.forEach { $0.handleCubeInteractionChanged(active) }
    }

    func notifyCubeDragMoved(to frame: NSRect) {
        desktopModules.forEach { $0.handleCubeDragMoved(to: frame) }
    }

    func notifyCubeDragCommitted(to frame: NSRect) {
        desktopModules.forEach { $0.handleCubeDragCommitted(to: frame) }
    }

    func notifyCubeSpin(delta: SIMD2<Float>) {
        desktopModules.forEach { $0.handleCubeSpin(delta: delta) }
    }

    func notifyVoiceStateChanged(listening: Bool, completed: Bool) {
        desktopModules.forEach { $0.handleVoiceStateChanged(listening: listening, completed: completed) }
    }

    func notifyPresentationChanged(
        _ presentation: DesktopAutoHideState.Presentation,
        edgeHandle: (frame: CGRect, edge: DesktopAutoHideGeometry.Edge)?
    ) {
        desktopModules.forEach { $0.handlePresentationChanged(presentation, edgeHandle: edgeHandle) }
    }

    func notifyWakeFromSleep() {
        desktopModules.forEach { $0.handleWakeFromSleep() }
    }

    func notifyReducedMotionChanged(_ reduced: Bool) {
        desktopModules.forEach { $0.handleReducedMotionChanged(reduced) }
    }

    func menuItems() -> [NSMenuItem] { desktopModules.flatMap { $0.makeMenuItems() } }
    func lifecycleViews() -> [AnyView] { desktopModules.compactMap { $0.makeLifecycleView() } }

    public let distribution: AppDistribution
    public let platform: ExtensionPlatform
    private var extensions: [any TCubeHostExtension] = []

    public init(distribution: AppDistribution = .current, platform: ExtensionPlatform = .macos) {
        self.distribution = distribution
        self.platform = platform
    }

    public func register(_ ext: any TCubeHostExtension) throws {
        guard ext.apiVersion == ExtensionCapabilities.extensionAPIVersion else {
            throw ExtensionContractError.incompatibleExtensionAPIVersion(
                expected: ExtensionCapabilities.extensionAPIVersion,
                actual: ext.apiVersion
            )
        }
        if distribution.channel == .community {
            throw ExtensionContractError.unexpectedCommunityFeatures([ext.feature])
        }
        extensions.append(ext)
    }

    public var loadedFeatures: Set<ExtensionFeature> {
        Set(extensions.map(\.feature))
    }

    public var settingsSectionTitles: [String] {
        extensions.compactMap(\.settingsSectionTitle)
    }

    public var hasActiveRenderLayer: Bool {
        extensions.contains { $0.hasActiveRenderLayer }
    }

    public func makeSettingsViews() -> [(id: String, title: String, view: AnyView)] {
        extensions.compactMap { ext in
            guard let title = ext.settingsSectionTitle, let view = ext.makeSettingsView() else { return nil }
            return (ext.id, title, view)
        }
    }

    public func validate(manifest: ExtensionManifest) throws {
        guard manifest.distribution == distribution.channel else {
            throw ExtensionContractError.distributionMismatch(
                expected: distribution.channel,
                actual: manifest.distribution
            )
        }
        guard manifest.platform == platform else {
            throw ExtensionContractError.platformMismatch(
                expected: platform,
                actual: manifest.platform
            )
        }
        try ExtensionCapabilities.validate(manifest: manifest, loadedFeatures: loadedFeatures)
    }

    public func broadcast(_ event: TCubeHostEvent) {
        for ext in extensions {
            ext.handleHostEvent(event)
        }
    }

    public func pauseAll() {
        for ext in extensions {
            ext.pause()
        }
    }

    public func disposeAll() {
        for ext in extensions {
            ext.dispose()
        }
        extensions.removeAll()
    }
}

/// Entrypoint exposed by `TCubeHost` so both the thin public `TCube` executable
/// and the private official assembly package can boot the single application cleanly.
@MainActor
public enum TCubeHostBootstrap {
    public static func prepareRegistry(
        distribution: AppDistribution = .community,
        manifest: ExtensionManifest? = nil,
        extensions: [any TCubeHostExtension] = []
    ) throws -> ExtensionHostRegistry {
        AppDistribution.configure(distribution)
        let registry = ExtensionHostRegistry(distribution: distribution)
        for ext in extensions {
            try registry.register(ext)
        }
        let effectiveManifest = manifest ?? ExtensionManifest(
            hostApiVersion: ExtensionCapabilities.hostAPIVersion,
            extensionApiVersion: ExtensionCapabilities.extensionAPIVersion,
            distribution: distribution.channel,
            platform: .macos,
            features: Array(distribution.requiredFeatures).sorted { $0.rawValue < $1.rawValue }
        )
        try registry.validate(manifest: effectiveManifest)
        return registry
    }

    public static func run(
        distribution: AppDistribution = .community,
        manifest: ExtensionManifest? = nil,
        extensions: [any TCubeHostExtension] = []
    ) {
        do {
            let registry = try prepareRegistry(
                distribution: distribution,
                manifest: manifest,
                extensions: extensions
            )
            let app = NSApplication.shared
            let delegate = AppDelegate(extensionRegistry: registry)
            app.delegate = delegate
            app.setActivationPolicy(.accessory)
            app.run()
            withExtendedLifetime(delegate) {}
        } catch {
            fputs("T-Cube extension host validation failed: \(error.localizedDescription)\n", stderr)
            Foundation.exit(1)
        }
    }
}
