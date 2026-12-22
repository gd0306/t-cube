import AppKit
import SwiftUI
import CubeCore

@MainActor
final class FaceExpansionController {
    private let model: AppModel
    private var panel: ExpandedFacePanel?
    private var localClicks: Any?
    private var globalClicks: Any?
    var editRequested: ((CubeFace) -> Void)?
    var isVisible: Bool { panel?.isVisible == true }

    init(model: AppModel) {
        self.model = model
    }

    static func preferredOrigin(source: NSRect, anchor: NSRect, size: NSSize, screens: [NSRect]) -> NSPoint {
        let gap: CGFloat = 12
        let screen = WindowPlacement.visibleScreen(for: source, screens: screens)
        let leftX = source.minX - size.width - gap
        let rightX = source.maxX + gap
        let preferredX: CGFloat
        if let screen, leftX < screen.minX + 4, rightX + size.width <= screen.maxX - 4 {
            preferredX = rightX
        } else {
            preferredX = leftX
        }
        return WindowPlacement.clamp(
            NSPoint(x: preferredX, y: anchor.midY - size.height / 2),
            size: size, screens: screens)
    }

    func show(face: CubeFace, from view: NSView, rect: NSRect) {
        close()
        guard let source = view.window else { return }
        let anchor = source.convertToScreen(view.convert(rect, to: nil))
        let size = NSSize(width: 248, height: 272)
        let origin = Self.preferredOrigin(source: source.frame, anchor: anchor, size: size, screens: NSScreen.screens.map(\.visibleFrame))
        let panel = self.panel ?? ExpandedFacePanel(contentRect: NSRect(origin: origin, size: size), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        self.panel = panel
        panel.title = "T-Cube · 入口"
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.level = NSWindow.Level(rawValue: NSWindow.Level.floating.rawValue + 1)
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.dismissRequested = { [weak self] in self?.close() }
        let hosting = NSHostingView(rootView: ExpandedFaceView(
            model: model, face: face,
            close: { [weak self] in self?.close() },
            editFace: { [weak self] targetFace in
                self?.close()
                self?.editRequested?(targetFace)
            }))
        hosting.frame = NSRect(origin: .zero, size: size)
        hosting.autoresizingMask = [.width, .height]
        let activeTheme = model.activeCollectiblePresentation?.theme
        let themeStyle = activeTheme.map(ExpandedFaceThemeStyle.style(for:))
        if #available(macOS 26.0, *) {
            let glass = NSGlassEffectView(frame: hosting.frame)
            glass.style = .clear
            glass.tintColor = themeStyle?.glassTintColor
            glass.cornerRadius = 24
            if #available(macOS 27.0, *) { glass.effectIsInteractive = true }
            glass.contentView = hosting
            panel.contentView = glass
        } else {
            let glass = NSVisualEffectView(frame: hosting.frame)
            glass.material = .hudWindow
            glass.blendingMode = .behindWindow
            glass.state = .active
            glass.wantsLayer = true
            glass.layer?.cornerRadius = 24
            glass.layer?.masksToBounds = true
            glass.addSubview(hosting)
            panel.contentView = glass
        }
        panel.setFrame(NSRect(origin: origin, size: size), display: true)
        panel.makeKeyAndOrderFront(nil)
        let clicks: NSEvent.EventTypeMask = [.leftMouseDown, .rightMouseDown, .otherMouseDown]
        localClicks = NSEvent.addLocalMonitorForEvents(matching: clicks) { [weak self] event in
            self?.dismissIfOutside(event.window) == true ? nil : event
        }
        globalClicks = NSEvent.addGlobalMonitorForEvents(matching: clicks) { [weak self] _ in
            // AppKit invokes mouse event monitors on the application's main thread.
            MainActor.assumeIsolated { _ = self?.dismissIfOutside(nil) }
        }
    }

    @discardableResult func dismissIfOutside(_ window: NSWindow?) -> Bool {
        guard let panel, panel.isVisible, window !== panel else { return false }
        close()
        return true
    }

    func close() {
        if let localClicks { NSEvent.removeMonitor(localClicks) }
        if let globalClicks { NSEvent.removeMonitor(globalClicks) }
        localClicks = nil
        globalClicks = nil
        panel?.orderOut(nil)
        // Reuse the window, but release the hosting view and its animated backdrop.
        panel?.contentView = nil
    }
}

private final class ExpandedFacePanel: NSPanel {
    var dismissRequested: (() -> Void)?
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
    override func cancelOperation(_ sender: Any?) { dismissRequested?() }
}

struct ExpandedFaceView: View {
    @ObservedObject var model: AppModel
    let face: CubeFace
    let close: () -> Void
    var editFace: ((CubeFace) -> Void)? = nil
    private var group: FaceGroup { model.configuration.group(for: face) }
    private var hasAnyItem: Bool { group.slots.contains { $0 != nil } }
    private var batchLaunchableCount: Int {
        group.slots.compactMap { $0 }.filter(\.isBatchLaunchable).count
    }
    private var activeThemeStyle: ExpandedFaceThemeStyle? {
        model.activeCollectiblePresentation.map { ExpandedFaceThemeStyle.style(for: $0.theme) }
    }

    var body: some View {
        let style = activeThemeStyle
        ZStack {
            if let style {
                ExpandedFaceThemedBackdrop(style: style)
            }
            VStack(spacing: 10) {
                HStack(spacing: 6) {
                    Text(group.name)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(style != nil ? Color.white.opacity(0.96) : Color.primary)
                        .shadow(color: style != nil ? .black.opacity(0.45) : .clear, radius: 2, y: 1)
                        .lineLimit(1)
                    Text(face.displayName)
                        .font(.system(size: 11))
                        .foregroundStyle(style?.secondary.opacity(0.92) ?? Color.secondary)
                    Spacer(minLength: 4)
                    if batchLaunchableCount >= 2 {
                        Button {
                            close()
                            model.launchAll(in: face)
                        } label: {
                            Image(systemName: "square.stack.3d.up")
                                .font(.system(size: 12, weight: .medium))
                                .frame(width: 22, height: 22)
                        }
                        .buttonStyle(ExpandedIconButtonStyle(accent: style?.primary))
                        .help("一键打开「\(group.name)」的全部 \(batchLaunchableCount) 个入口")
                        .accessibilityLabel("全部打开\(group.name)的入口")
                    }
                    if let editFace {
                        Button {
                            editFace(face)
                        } label: {
                            Image(systemName: "slider.horizontal.3")
                                .font(.system(size: 12, weight: .medium))
                                .frame(width: 22, height: 22)
                        }
                        .buttonStyle(ExpandedIconButtonStyle(accent: style?.primary))
                        .help("编辑「\(group.name)」的入口")
                        .accessibilityLabel("编辑\(group.name)入口")
                    }
                }
                .padding(.horizontal, 4)

                if hasAnyItem {
                    LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 10) {
                        ForEach(0..<4) { slot in
                            if let item = group.slots[slot] {
                                Button {
                                    close()
                                    model.launch(slot: slot, face: face)
                                } label: {
                                    VStack(spacing: 5) {
                                        Image(nsImage: LauncherService.icon(for: item)).resizable()
                                            .scaledToFit()
                                            .frame(width: 58, height: 58)
                                        if let title = item.websiteDisplayTitle {
                                            HStack(spacing: 3) {
                                                Image(systemName: "globe").symbolRenderingMode(.monochrome)
                                                    .fixedSize().accessibilityHidden(true)
                                                Text(title).lineLimit(1).truncationMode(.tail)
                                            }
                                            .font(.system(size: 11, weight: .semibold))
                                            .foregroundStyle(.white)
                                            .padding(.horizontal, 5).padding(.vertical, 2)
                                            .background(.black.opacity(0.62), in: RoundedRectangle(cornerRadius: 4))
                                        } else {
                                            Text(item.name)
                                                .font(.system(size: 11, weight: .medium))
                                                .lineLimit(1).truncationMode(.tail)
                                                .foregroundStyle(style != nil ? Color.white.opacity(0.95) : Color.primary)
                                                .shadow(color: style != nil ? .black.opacity(0.55) : .clear, radius: 2, y: 1)
                                                .padding(.horizontal, 4)
                                        }
                                    }
                                    .frame(maxWidth: .infinity).frame(height: 96)
                                    .contentShape(RoundedRectangle(cornerRadius: 12))
                                }
                                .buttonStyle(ExpandedSlotButtonStyle(accent: style?.primary))
                                .accessibilityLabel("打开\(item.name)")
                                .help(item.name)
                            } else {
                                Color.clear.frame(height: 96).accessibilityHidden(true)
                            }
                        }
                    }
                } else {
                    VStack(spacing: 12) {
                        Image(systemName: "square.dashed")
                            .font(.system(size: 28, weight: .light))
                            .foregroundStyle(style?.secondary.opacity(0.85) ?? Color.secondary)
                        Text("此面暂无入口")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(style != nil ? Color.white.opacity(0.86) : Color.secondary)
                        if let editFace {
                            Button("添加入口…") { editFace(face) }
                                .buttonStyle(.borderedProminent)
                                .tint(style?.primary)
                                .controlSize(.small)
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .padding(14)
        }
        .frame(width: 248, height: 272)
        .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
        .onExitCommand(perform: close)
    }
}

struct ExpandedFaceThemeStyle: Sendable {
    let theme: CollectibleThemeID
    let rarity: CollectibleRarity
    let primary: Color
    let secondary: Color
    let backdropTop: Color
    let backdropBottom: Color
    let glassTintColor: NSColor
    let isAnimated: Bool
    let isRainbow: Bool

    static func style(for theme: CollectibleThemeID) -> ExpandedFaceThemeStyle {
        let rarity = CollectibleCatalog.spec(for: theme).rarity
        let animated = rarity >= .ssr
        let rainbow = rarity == .sp
        switch theme {
        case .quantumFrost:
            return .init(
                theme: theme, rarity: rarity,
                primary: Color(red: 0.24, green: 0.78, blue: 1.0),
                secondary: Color(red: 0.72, green: 0.94, blue: 1.0),
                backdropTop: Color(red: 0.05, green: 0.16, blue: 0.30),
                backdropBottom: Color(red: 0.03, green: 0.09, blue: 0.18),
                glassTintColor: NSColor(srgbRed: 0.18, green: 0.62, blue: 0.95, alpha: 0.20),
                isAnimated: animated, isRainbow: rainbow
            )
        case .emeraldVine:
            return .init(
                theme: theme, rarity: rarity,
                primary: Color(red: 0.22, green: 0.85, blue: 0.56),
                secondary: Color(red: 0.68, green: 0.98, blue: 0.80),
                backdropTop: Color(red: 0.04, green: 0.20, blue: 0.14),
                backdropBottom: Color(red: 0.03, green: 0.11, blue: 0.08),
                glassTintColor: NSColor(srgbRed: 0.16, green: 0.74, blue: 0.48, alpha: 0.20),
                isAnimated: animated, isRainbow: rainbow
            )
        case .sakuraMist:
            return .init(
                theme: theme, rarity: rarity,
                primary: Color(red: 0.96, green: 0.52, blue: 0.76),
                secondary: Color(red: 1.0, green: 0.84, blue: 0.92),
                backdropTop: Color(red: 0.26, green: 0.10, blue: 0.20),
                backdropBottom: Color(red: 0.14, green: 0.06, blue: 0.13),
                glassTintColor: NSColor(srgbRed: 0.94, green: 0.48, blue: 0.74, alpha: 0.20),
                isAnimated: animated, isRainbow: rainbow
            )
        case .abyssalTide:
            return .init(
                theme: theme, rarity: rarity,
                primary: Color(red: 0.14, green: 0.78, blue: 0.94),
                secondary: Color(red: 0.52, green: 0.84, blue: 1.0),
                backdropTop: Color(red: 0.03, green: 0.14, blue: 0.28),
                backdropBottom: Color(red: 0.02, green: 0.07, blue: 0.17),
                glassTintColor: NSColor(srgbRed: 0.10, green: 0.58, blue: 0.88, alpha: 0.22),
                isAnimated: animated, isRainbow: rainbow
            )
        case .amberHoney:
            return .init(
                theme: theme, rarity: rarity,
                primary: Color(red: 0.98, green: 0.68, blue: 0.16),
                secondary: Color(red: 1.0, green: 0.90, blue: 0.62),
                backdropTop: Color(red: 0.26, green: 0.16, blue: 0.05),
                backdropBottom: Color(red: 0.14, green: 0.09, blue: 0.03),
                glassTintColor: NSColor(srgbRed: 0.94, green: 0.62, blue: 0.14, alpha: 0.20),
                isAnimated: animated, isRainbow: rainbow
            )
        case .cloudMochi:
            return .init(
                theme: theme, rarity: rarity,
                primary: Color(red: 0.78, green: 0.60, blue: 1.0),
                secondary: Color(red: 0.96, green: 0.86, blue: 1.0),
                backdropTop: Color(red: 0.20, green: 0.14, blue: 0.28),
                backdropBottom: Color(red: 0.11, green: 0.09, blue: 0.18),
                glassTintColor: NSColor(srgbRed: 0.74, green: 0.58, blue: 0.96, alpha: 0.20),
                isAnimated: animated, isRainbow: rainbow
            )
        case .fusionCore:
            return .init(
                theme: theme, rarity: rarity,
                primary: Color(red: 1.0, green: 0.44, blue: 0.14),
                secondary: Color(red: 1.0, green: 0.82, blue: 0.36),
                backdropTop: Color(red: 0.28, green: 0.10, blue: 0.04),
                backdropBottom: Color(red: 0.14, green: 0.05, blue: 0.03),
                glassTintColor: NSColor(srgbRed: 0.98, green: 0.42, blue: 0.12, alpha: 0.22),
                isAnimated: animated, isRainbow: rainbow
            )
        case .floraHeart:
            return .init(
                theme: theme, rarity: rarity,
                primary: Color(red: 0.94, green: 0.40, blue: 0.66),
                secondary: Color(red: 0.46, green: 0.94, blue: 0.72),
                backdropTop: Color(red: 0.24, green: 0.09, blue: 0.18),
                backdropBottom: Color(red: 0.06, green: 0.16, blue: 0.12),
                glassTintColor: NSColor(srgbRed: 0.88, green: 0.38, blue: 0.64, alpha: 0.22),
                isAnimated: animated, isRainbow: rainbow
            )
        case .coralPearl:
            return .init(
                theme: theme, rarity: rarity,
                primary: Color(red: 0.99, green: 0.48, blue: 0.56),
                secondary: Color(red: 0.30, green: 0.90, blue: 0.86),
                backdropTop: Color(red: 0.24, green: 0.10, blue: 0.16),
                backdropBottom: Color(red: 0.05, green: 0.16, blue: 0.20),
                glassTintColor: NSColor(srgbRed: 0.92, green: 0.48, blue: 0.58, alpha: 0.22),
                isAnimated: animated, isRainbow: rainbow
            )
        case .starlightPlush:
            return .init(
                theme: theme, rarity: rarity,
                primary: Color(red: 0.74, green: 0.42, blue: 1.0),
                secondary: Color(red: 1.0, green: 0.72, blue: 0.88),
                backdropTop: Color(red: 0.20, green: 0.10, blue: 0.30),
                backdropBottom: Color(red: 0.12, green: 0.06, blue: 0.20),
                glassTintColor: NSColor(srgbRed: 0.70, green: 0.38, blue: 0.96, alpha: 0.22),
                isAnimated: animated, isRainbow: rainbow
            )
        case .frostmoonRelic:
            return .init(
                theme: theme, rarity: rarity,
                primary: Color(red: 0.72, green: 0.86, blue: 1.0),
                secondary: Color(red: 0.92, green: 0.97, blue: 1.0),
                backdropTop: Color(red: 0.08, green: 0.13, blue: 0.24),
                backdropBottom: Color(red: 0.04, green: 0.07, blue: 0.14),
                glassTintColor: NSColor(srgbRed: 0.66, green: 0.82, blue: 0.98, alpha: 0.22),
                isAnimated: animated, isRainbow: rainbow
            )
        case .arcOverdrive:
            return .init(
                theme: theme, rarity: rarity,
                primary: Color(red: 0.58, green: 0.34, blue: 1.0),
                secondary: Color(red: 0.34, green: 0.92, blue: 1.0),
                backdropTop: Color(red: 0.16, green: 0.08, blue: 0.34),
                backdropBottom: Color(red: 0.05, green: 0.09, blue: 0.24),
                glassTintColor: NSColor(srgbRed: 0.50, green: 0.30, blue: 0.96, alpha: 0.24),
                isAnimated: animated, isRainbow: rainbow
            )
        case .sylvanBloom:
            return .init(
                theme: theme, rarity: rarity,
                primary: Color(red: 0.20, green: 0.88, blue: 0.48),
                secondary: Color(red: 0.98, green: 0.92, blue: 0.42),
                backdropTop: Color(red: 0.06, green: 0.24, blue: 0.14),
                backdropBottom: Color(red: 0.08, green: 0.16, blue: 0.06),
                glassTintColor: NSColor(srgbRed: 0.18, green: 0.80, blue: 0.44, alpha: 0.24),
                isAnimated: animated, isRainbow: rainbow
            )
        case .leviathanSurge:
            return .init(
                theme: theme, rarity: rarity,
                primary: Color(red: 0.12, green: 0.68, blue: 1.0),
                secondary: Color(red: 0.24, green: 0.96, blue: 0.90),
                backdropTop: Color(red: 0.04, green: 0.16, blue: 0.34),
                backdropBottom: Color(red: 0.02, green: 0.12, blue: 0.22),
                glassTintColor: NSColor(srgbRed: 0.12, green: 0.62, blue: 0.96, alpha: 0.24),
                isAnimated: animated, isRainbow: rainbow
            )
        case .crimsonPhoenix:
            return .init(
                theme: theme, rarity: rarity,
                primary: Color(red: 1.0, green: 0.22, blue: 0.20),
                secondary: Color(red: 1.0, green: 0.78, blue: 0.24),
                backdropTop: Color(red: 0.30, green: 0.06, blue: 0.07),
                backdropBottom: Color(red: 0.14, green: 0.03, blue: 0.04),
                glassTintColor: NSColor(srgbRed: 0.96, green: 0.20, blue: 0.16, alpha: 0.24),
                isAnimated: animated, isRainbow: rainbow
            )
        case .astralPrism:
            return .init(
                theme: theme, rarity: rarity,
                primary: Color(red: 1.0, green: 0.80, blue: 0.24),
                secondary: Color(red: 0.68, green: 0.56, blue: 1.0),
                backdropTop: Color(red: 0.24, green: 0.16, blue: 0.08),
                backdropBottom: Color(red: 0.12, green: 0.08, blue: 0.24),
                glassTintColor: NSColor(srgbRed: 0.96, green: 0.74, blue: 0.24, alpha: 0.24),
                isAnimated: animated, isRainbow: rainbow
            )
        case .celestialSakura:
            return .init(
                theme: theme, rarity: rarity,
                primary: Color(red: 1.0, green: 0.54, blue: 0.68),
                secondary: Color(red: 1.0, green: 0.86, blue: 0.44),
                backdropTop: Color(red: 0.30, green: 0.10, blue: 0.18),
                backdropBottom: Color(red: 0.20, green: 0.11, blue: 0.07),
                glassTintColor: NSColor(srgbRed: 0.96, green: 0.50, blue: 0.64, alpha: 0.24),
                isAnimated: animated, isRainbow: rainbow
            )
        case .solarisCrown:
            return .init(
                theme: theme, rarity: rarity,
                primary: Color(red: 1.0, green: 0.82, blue: 0.28),
                secondary: Color(red: 0.94, green: 0.97, blue: 1.0),
                backdropTop: Color(red: 0.26, green: 0.18, blue: 0.06),
                backdropBottom: Color(red: 0.13, green: 0.11, blue: 0.09),
                glassTintColor: NSColor(srgbRed: 0.98, green: 0.78, blue: 0.26, alpha: 0.24),
                isAnimated: animated, isRainbow: rainbow
            )
        case .eventHorizon:
            return .init(
                theme: theme, rarity: rarity,
                primary: Color(red: 1.0, green: 0.78, blue: 0.30),
                secondary: Color(red: 0.48, green: 0.88, blue: 1.0),
                backdropTop: Color(red: 0.12, green: 0.07, blue: 0.22),
                backdropBottom: Color(red: 0.04, green: 0.04, blue: 0.10),
                glassTintColor: NSColor(srgbRed: 0.42, green: 0.24, blue: 0.78, alpha: 0.26),
                isAnimated: animated, isRainbow: rainbow
            )
        }
    }
}

private struct ExpandedFaceThemedBackdrop: View {
    let style: ExpandedFaceThemeStyle
    @Environment(\.accessibilityReduceMotion) private var reducedMotion
    @State private var phase = Date.timeIntervalSinceReferenceDate

    var body: some View {
        let animated = style.isAnimated && !reducedMotion
        backdropLayer(phase: animated ? phase : 0)
            .task(id: animated) {
                // Bound updates to 30 Hz even when the hosting window has no display link.
                guard animated else { return }
                while !Task.isCancelled {
                    phase = Date.timeIntervalSinceReferenceDate
                    try? await Task.sleep(for: .seconds(1.0 / 30.0))
                }
            }
    }

    private func backdropLayer(phase: Double) -> some View {
        let pulse = 0.5 + 0.5 * sin(phase * 1.9)
        let angle = Angle(degrees: (phase * 38).truncatingRemainder(dividingBy: 360))
        return ZStack {
            LinearGradient(
                colors: [style.backdropTop.opacity(0.84), style.backdropBottom.opacity(0.88)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            RadialGradient(
                colors: [
                    style.primary.opacity(style.isAnimated ? (0.28 + 0.14 * pulse) : 0.26),
                    style.secondary.opacity(style.isAnimated ? (0.14 + 0.08 * (1 - pulse)) : 0.10),
                    .clear
                ],
                center: style.isAnimated
                    ? UnitPoint(x: 0.5 + 0.20 * cos(phase * 0.9), y: 0.24 + 0.12 * sin(phase * 1.1))
                    : .topTrailing,
                startRadius: 8,
                endRadius: 190
            )
            if style.isRainbow {
                AngularGradient(
                    colors: [
                        Color(red: 1.0, green: 0.30, blue: 0.44).opacity(0.22),
                        Color(red: 1.0, green: 0.80, blue: 0.22).opacity(0.22),
                        Color(red: 0.24, green: 0.92, blue: 0.62).opacity(0.22),
                        Color(red: 0.26, green: 0.76, blue: 1.0).opacity(0.22),
                        Color(red: 0.72, green: 0.42, blue: 1.0).opacity(0.22),
                        Color(red: 1.0, green: 0.30, blue: 0.44).opacity(0.22)
                    ],
                    center: .center,
                    angle: angle
                )
                .blendMode(.screen)
            }
            RoundedRectangle(cornerRadius: 24, style: .continuous)
                .strokeBorder(
                    style.isRainbow
                        ? AnyShapeStyle(
                            AngularGradient(
                                colors: [
                                    Color(red: 1.0, green: 0.38, blue: 0.52),
                                    Color(red: 1.0, green: 0.84, blue: 0.26),
                                    Color(red: 0.28, green: 0.94, blue: 0.68),
                                    Color(red: 0.32, green: 0.80, blue: 1.0),
                                    Color(red: 0.76, green: 0.48, blue: 1.0),
                                    Color(red: 1.0, green: 0.38, blue: 0.52)
                                ],
                                center: .center,
                                angle: angle
                            )
                        )
                        : AnyShapeStyle(
                            LinearGradient(
                                colors: [
                                    style.primary.opacity(style.isAnimated ? (0.78 + 0.18 * pulse) : 0.72),
                                    style.secondary.opacity(0.54),
                                    style.primary.opacity(0.45)
                                ],
                                startPoint: .topLeading,
                                endPoint: .bottomTrailing
                            )
                        ),
                    lineWidth: style.isAnimated ? 1.6 : 1.2
                )
        }
        .allowsHitTesting(false)
    }
}

private struct ExpandedSlotButtonStyle: ButtonStyle {
    var accent: Color? = nil
    @State private var hovering = false
    func makeBody(configuration: Configuration) -> some View {
        let base = accent ?? Color.primary
        configuration.label
            .background(
                RoundedRectangle(cornerRadius: 12)
                    .fill(base.opacity(configuration.isPressed ? 0.26 : (hovering ? 0.16 : 0.001)))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12)
                    .strokeBorder((accent ?? Color.white).opacity(hovering ? 0.42 : 0), lineWidth: 1)
            )
            .scaleEffect(configuration.isPressed ? 0.96 : 1)
            .onHover { hovering = $0 }
    }
}

private struct ExpandedIconButtonStyle: ButtonStyle {
    var accent: Color? = nil
    @State private var hovering = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(
                accent != nil
                    ? (hovering ? Color.white : Color.white.opacity(0.78))
                    : (hovering ? Color.primary : Color.secondary)
            )
            .background(
                RoundedRectangle(cornerRadius: 6)
                    .fill((accent ?? Color.primary).opacity(configuration.isPressed ? 0.26 : (hovering ? 0.16 : 0.001)))
            )
            .onHover { hovering = $0 }
    }
}
