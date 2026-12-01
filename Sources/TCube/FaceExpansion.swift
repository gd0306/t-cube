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
        if #available(macOS 26.0, *) {
            let glass = NSGlassEffectView(frame: hosting.frame)
            glass.style = .clear
            glass.tintColor = nil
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
        group.slots.compactMap { $0 }.filter { item in
            !(item.kind == .action && BuiltInActionTarget.match(item.url) == .hideCube)
        }.count
    }

    var body: some View {
        VStack(spacing: 10) {
            HStack(spacing: 6) {
                Text(group.name)
                    .font(.system(size: 13, weight: .semibold))
                    .lineLimit(1)
                Text(face.displayName)
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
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
                    .buttonStyle(ExpandedIconButtonStyle())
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
                    .buttonStyle(ExpandedIconButtonStyle())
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
                                        .background(.black.opacity(0.6), in: RoundedRectangle(cornerRadius: 4))
                                    } else {
                                        Text(item.name)
                                            .font(.system(size: 11, weight: .medium))
                                            .lineLimit(1).truncationMode(.tail)
                                            .foregroundStyle(.primary)
                                            .padding(.horizontal, 4)
                                    }
                                }
                                .frame(maxWidth: .infinity).frame(height: 96)
                                .contentShape(RoundedRectangle(cornerRadius: 12))
                            }
                            .buttonStyle(ExpandedSlotButtonStyle())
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
                        .foregroundStyle(.secondary)
                    Text("此面暂无入口")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(.secondary)
                    if let editFace {
                        Button("添加入口…") { editFace(face) }
                            .buttonStyle(.borderedProminent)
                            .controlSize(.small)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .padding(14).frame(width: 248, height: 272)
        .onExitCommand(perform: close)
    }
}

private struct ExpandedSlotButtonStyle: ButtonStyle {
    @State private var hovering = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(
                RoundedRectangle(cornerRadius: 12)
                    .fill(.primary.opacity(configuration.isPressed ? 0.16 : (hovering ? 0.09 : 0.001)))
            )
            .scaleEffect(configuration.isPressed ? 0.96 : 1)
            .onHover { hovering = $0 }
    }
}

private struct ExpandedIconButtonStyle: ButtonStyle {
    @State private var hovering = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(hovering ? .primary : .secondary)
            .background(
                RoundedRectangle(cornerRadius: 6)
                    .fill(.primary.opacity(configuration.isPressed ? 0.16 : (hovering ? 0.08 : 0.001)))
            )
            .onHover { hovering = $0 }
    }
}
