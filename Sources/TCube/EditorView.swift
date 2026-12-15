import AppKit
import SwiftUI
import CubeCore

@MainActor
final class SettingsNavigation: ObservableObject {
    @Published var selection: SettingsPage = .launchers

    func select(_ page: SettingsPage) {
        selection = page
    }
}

struct EditorView: View {
    @ObservedObject var model: AppModel
    var lifecycle: LifecycleController? = nil
    var performance: PerformanceSettings? = nil
    var desktop: DesktopAutoHideSettings? = nil
    var controlHold: ControlHoldSettings? = nil
    var aiAssistant: AIAssistantModel? = nil
    var clipboardSync: ClipboardSyncModel? = nil
    var clipboardHistory: ClipboardHistoryModel? = nil
    @ObservedObject var navigation: SettingsNavigation = SettingsNavigation()

    private var selection: SettingsPage {
        isAvailable(navigation.selection) ? navigation.selection : .launchers
    }

    var body: some View {
        HStack(spacing: 0) {
            sidebar
            Divider()
            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(selection.title).font(.system(size: 28, weight: .semibold))
                    Text(selection.subtitle).font(.callout).foregroundStyle(.secondary)
                }
                .padding(.horizontal, 28).padding(.top, 28).padding(.bottom, 16)

                // Keep page navigation from resetting disclosures and local editing state.
                ZStack {
                    page(.launchers) {
                        FaceSettingsView(
                            model: model,
                            aiAssistant: aiAssistant,
                            openAISettings: { navigation.select(.aiAssistant) }
                        )
                    }
                    page(.appearance) { AppearanceSettingsView(model: model) }
                    if desktop != nil || performance != nil || controlHold != nil {
                        page(.desktop) { DesktopSettingsView(model: model, desktop: desktop, performance: performance, controlHold: controlHold) }
                    }
                    if let aiAssistant {
                        page(.aiAssistant) { AISettingsView(model: aiAssistant, appModel: model, openLaunchers: { navigation.select(.launchers) }) }
                    }
                    if let clipboardSync {
                        page(.clipboardSync) { ClipboardSyncSettingsView(model: clipboardSync, history: clipboardHistory) }
                    }
                    page(.maintenance) { MaintenanceSettingsView(model: model, isActive: selection == .maintenance) }
                    if let lifecycle {
                        page(.lifecycle) { LifecycleSettingsView(controller: lifecycle, collectibles: model.collectibles) }
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .background(SettingsGlass(material: .underWindowBackground))
        }
        .background(SettingsGlass(material: .sidebar).ignoresSafeArea())
        .frame(minWidth: 960, idealWidth: 1020, minHeight: 600, idealHeight: 700)
        .onChange(of: navigation.selection) { _, next in
            if next == .appearance {
                Task { @MainActor in
                    _ = await model.collectibles.syncRemoteGrants(silent: true)
                }
            }
        }
    }

    private var sidebar: some View {
        VStack(alignment: .leading, spacing: 24) {
            HStack(spacing: 12) {
                Image(nsImage: NSApplication.shared.applicationIconImage)
                    .resizable().frame(width: 42, height: 42)
                VStack(alignment: .leading, spacing: 3) {
                    Text("T-Cube").font(.system(size: 19, weight: .semibold))
                    Text("让常用，触手可及").font(.caption).foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 10).padding(.top, 26)
            VStack(spacing: 5) {
                ForEach(SettingsPage.allCases) { item in
                    if isAvailable(item) {
                        Button { navigation.select(item) } label: {
                            HStack(spacing: 12) {
                                Image(systemName: item.symbol)
                                    .font(.system(size: 17, weight: .medium)).frame(width: 24)
                                    .foregroundStyle(selection == item ? Color.accentColor : Color.secondary)
                                Text(item.title).font(.system(size: 13, weight: selection == item ? .semibold : .medium))
                                Spacer(minLength: 0)
                                if item == .appearance && model.collectibles.drawTickets > 0 {
                                    Text("\(model.collectibles.drawTickets)")
                                        .font(.system(size: 11, weight: .bold).monospacedDigit())
                                        .foregroundStyle(.white)
                                        .padding(.horizontal, 6)
                                        .padding(.vertical, 2)
                                        .background(
                                            Capsule().fill(
                                                LinearGradient(
                                                    colors: [
                                                        Color(red: 0.35, green: 0.65, blue: 1.0),
                                                        Color(red: 0.68, green: 0.42, blue: 1.0)
                                                    ],
                                                    startPoint: .topLeading,
                                                    endPoint: .bottomTrailing
                                                )
                                            )
                                        )
                                        .shadow(color: Color(red: 0.45, green: 0.58, blue: 1.0).opacity(0.65), radius: 5, y: 0)
                                        .accessibilityLabel("免费星穹祈愿 \(model.collectibles.drawTickets) 次")
                                }
                            }
                            .padding(.horizontal, 12).padding(.vertical, 13)
                            .background(selection == item ? Color.accentColor.opacity(0.14) : .clear,
                                        in: RoundedRectangle(cornerRadius: 10))
                            .contentShape(RoundedRectangle(cornerRadius: 10))
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(selection == item ? .isSelected : [])
                    }
                }
            }
            Spacer()
            VStack(alignment: .leading, spacing: 14) {
                Text("左键拖动位置 · 右键拖动旋转")
                    .font(.caption).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Button("退出 T-Cube", systemImage: "power") { NSApp.terminate(nil) }
                    .buttonStyle(.plain).foregroundStyle(.secondary)
                    .help("退出应用并移除悬浮立方体")
            }.padding(10)
        }
        .padding(14).frame(width: 210)
    }

    private func isAvailable(_ page: SettingsPage) -> Bool {
        switch page {
        case .desktop: desktop != nil || performance != nil || controlHold != nil
        case .aiAssistant: aiAssistant != nil
        case .clipboardSync: clipboardSync != nil
        case .maintenance: true
        case .lifecycle: lifecycle != nil
        default: true
        }
    }

    private func page<Content: View>(_ page: SettingsPage, @ViewBuilder content: () -> Content) -> some View {
        content()
            .scrollContentBackground(.hidden)
            .opacity(selection == page ? 1 : 0)
            .allowsHitTesting(selection == page)
            .disabled(selection != page)
            .accessibilityHidden(selection != page)
    }
}

enum SettingsPage: String, CaseIterable, Identifiable {
    case launchers, appearance, desktop, aiAssistant, clipboardSync, maintenance, lifecycle
    var id: Self { self }
    var title: String {
        switch self {
        case .launchers: "立方体入口"
        case .appearance: "外观"
        case .desktop: "桌面与性能"
        case .aiAssistant: "AI 助手"
        case .clipboardSync: "跨设备同步"
        case .maintenance: "配置与备份"
        case .lifecycle: "启动与更新"
        }
    }
    var subtitle: String {
        switch self {
        case .launchers: "把常用的应用、文件与网页，放到顺手的一面。"
        case .appearance: "选择材质、颜色与动效，打造你的桌面立方体。"
        case .desktop: "让立方体融入桌面，兼顾流畅与节能。"
        case .aiAssistant: "选择本机或远端模型，管理快捷指令、剪贴板分类与每周汇总。"
        case .clipboardSync: "通过端到端加密中继，在多台电脑间实时同步纯文本剪贴板。"
        case .maintenance: "备份你的设置，管理与修复本地入口。"
        case .lifecycle: "管理登录启动，获取 T-Cube 的新版本。"
        }
    }
    var symbol: String {
        switch self {
        case .launchers: "cube"
        case .appearance: "paintpalette"
        case .desktop: "desktopcomputer"
        case .aiAssistant: "sparkles"
        case .clipboardSync: "laptopcomputer.and.iphone"
        case .maintenance: "externaldrive"
        case .lifecycle: "arrow.triangle.2.circlepath"
        }
    }
}

/// Native desktop blur follows system appearance and accessibility preferences.
struct SettingsGlass: NSViewRepresentable {
    var material: NSVisualEffectView.Material
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    func makeNSView(context: Context) -> NSVisualEffectView {
        let view = NSVisualEffectView()
        view.blendingMode = .behindWindow
        view.state = .followsWindowActiveState
        configure(view)
        return view
    }

    func updateNSView(_ view: NSVisualEffectView, context: Context) {
        configure(view)
    }

    private func configure(_ view: NSVisualEffectView) {
        view.material = material
        view.wantsLayer = true
        view.layer?.backgroundColor = reduceTransparency ? NSColor.windowBackgroundColor.cgColor : nil
    }
}

private struct FaceSettingsView: View {
    @ObservedObject var model: AppModel
    var aiAssistant: AIAssistantModel? = nil
    var openAISettings: (() -> Void)? = nil
    @State private var title = ""
    @State private var dropTargetSlot: Int?
    @State private var pendingWorkFace: AIWorkFace?
    private var face: CubeFace { model.selectedFace }
    private var group: FaceGroup { model.configuration.group(for: face) }
    private var customAIActions: [AICustomTextAction] {
        aiAssistant?.settings.customTextActions ?? []
    }

    var body: some View {
        HStack(spacing: 0) {
            faceList
            Divider()
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 7) {
                    HStack(spacing: 10) {
                        TextField("分组名称", text: $title)
                            .font(InterfaceTypography.title)
                            .textFieldStyle(.roundedBorder)
                            .onSubmit { saveTitle() }
                            .accessibilityLabel("分组名称")
                        Button("保存名称") { saveTitle() }
                            .disabled(!canSaveTitle)
                        Menu("AI 工作面", systemImage: "sparkles") {
                            ForEach(AIWorkFace.allCases, id: \.self) { preset in
                                Button(preset.title) { pendingWorkFace = preset }
                            }
                        }
                        .fixedSize()
                        .help("选择预设，预览四个入口后再套用")
                    }
                    Text("为\(face.displayName)设置四个常用入口。支持应用、文件夹、文件、网页、系统设置、内置功能与 AI 快捷指令。")
                        .font(.callout).foregroundStyle(.secondary)
                }
                VStack(spacing: 0) {
                    ForEach(0..<4) { slot in
                        slotRow(slot)
                        if slot < 3 { Divider().padding(.leading, 50) }
                    }
                }
                Spacer(minLength: 0)
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "info.circle")
                    Text("可将 Finder 中的应用、文件夹或文件直接拖到上方槽位或 3D 立方体添加。移除入口不会删除原始文件。")
                        .fixedSize(horizontal: false, vertical: true)
                }
                .font(InterfaceTypography.detail).foregroundStyle(.secondary)
            }
            .padding(24)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
        .onAppear { title = group.name }
        .onChange(of: model.selectedFace) { oldFace, _ in
            let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty, trimmed != model.configuration.group(for: oldFace).name {
                model.change { try $0.rename(oldFace, to: trimmed) }
            }
            title = group.name
        }
        .onChange(of: group.name) { _, value in title = value }
        .onChange(of: model.selectedFace) { _, _ in pendingWorkFace = nil }
        .confirmationDialog(
            "将「\(pendingWorkFace?.title ?? "")」套用到\(face.displayName)？",
            isPresented: Binding(get: { pendingWorkFace != nil }, set: { if !$0 { pendingWorkFace = nil } }),
            titleVisibility: .visible, presenting: pendingWorkFace
        ) { preset in
            let occupied = group.slots.contains { $0 != nil }
            Button(occupied ? "替换当前面" : "套用工作面", role: occupied ? .destructive : nil) {
                model.applyWorkFace(preset, to: face)
            }
            Button("取消", role: .cancel) {}
        } message: { preset in
            let names = preset.actions.map(\.defaultTitle).joined(separator: "、")
            Text("将更新「\(group.name)」的名称和四个入口。\n\(names)\n不会删除本地文件，也不会调用模型。")
        }
    }

    private var faceList: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text("六个面，六个分组")
                .font(.caption.weight(.medium)).foregroundStyle(.secondary)
                .padding(.horizontal, 10).padding(.bottom, 10)
            ForEach(CubeFace.allCases) { face in
                Button {
                    model.selectedFace = face
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: face.settingsSymbol)
                            .font(.system(size: 15)).frame(width: 20)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(model.configuration.group(for: face).name)
                                .font(.system(size: 13, weight: .medium)).lineLimit(1)
                            Text(face.displayName).font(InterfaceTypography.detail).foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 0)
                        Text("\(model.configuration.group(for: face).slots.compactMap { $0 }.count)/4")
                            .font(InterfaceTypography.value).foregroundStyle(.secondary)
                    }
                    .padding(.horizontal, 10).padding(.vertical, 9)
                    .background(model.selectedFace == face ? Color.accentColor.opacity(0.12) : .clear,
                                in: RoundedRectangle(cornerRadius: 7))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(face.displayName)，\(model.configuration.group(for: face).name)")
                .accessibilityAddTraits(model.selectedFace == face ? .isSelected : [])
            }
            Spacer(minLength: 0)
        }
        .padding(14).frame(width: 194)
    }

    private var canSaveTitle: Bool {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return !trimmed.isEmpty && trimmed != group.name
    }

    private func saveTitle() {
        guard canSaveTitle else { return }
        model.change { try $0.rename(face, to: title) }
    }

    @ViewBuilder
    private func aiActionMenu(slot: Int, replacing: Bool) -> some View {
        Menu("AI 快捷指令") {
            ForEach(AIActionTarget.builtInCases, id: \.self) { target in
                Button(target.defaultTitle, systemImage: target.symbol) {
                    model.add(target.item(), to: face, preferredSlot: slot, replacing: replacing)
                }
            }
            Divider()
            if customAIActions.isEmpty {
                Text("暂无自定义指令（可在 AI 助手中新增）")
            } else {
                ForEach(customAIActions) { action in
                    Button(action.title, systemImage: "sparkles") {
                        model.add(
                            AIActionTarget.custom(action.id).item(title: action.title),
                            to: face,
                            preferredSlot: slot,
                            replacing: replacing
                        )
                    }
                }
            }
            if let openAISettings {
                Divider()
                Button("管理自定义指令…", systemImage: "slider.horizontal.3") {
                    openAISettings()
                }
            }
        }
    }

    @ViewBuilder private func slotRow(_ slot: Int) -> some View {
        HStack(spacing: 12) {
            if let item = group.slots[slot] {
                Image(nsImage: LauncherService.icon(for: item))
                    .resizable().scaledToFit().frame(width: 36, height: 36)
                VStack(alignment: .leading, spacing: 4) {
                    Text(item.name).font(.system(size: 13, weight: .medium)).lineLimit(1)
                    Text(item.targetDescription).font(InterfaceTypography.detail).foregroundStyle(.secondary)
                        .lineLimit(1).truncationMode(.middle).help(item.targetDescription)
                }.frame(maxWidth: .infinity, alignment: .leading)
                HStack(spacing: 7) {
                    Button { model.change { try $0.move(in: face, from: slot, to: slot - 1) } } label: {
                        Image(systemName: "chevron.up")
                    }
                    .disabled(slot == 0).help("向前移动")
                    .accessibilityLabel("将\(item.name)向前移动")
                    Button { model.change { try $0.move(in: face, from: slot, to: slot + 1) } } label: {
                        Image(systemName: "chevron.down")
                    }
                    .disabled(slot == 3).help("向后移动")
                    .accessibilityLabel("将\(item.name)向后移动")
                }
                Menu {
                    Button("打开") { model.launch(slot: slot, face: face) }
                    Button("重命名…") { model.renameItem(in: face, slot: slot) }
                    Menu("移动到其他面") {
                        ForEach(CubeFace.allCases.filter { $0 != face }) { targetFace in
                            let targetGroup = model.configuration.group(for: targetFace)
                            let count = targetGroup.slots.compactMap { $0 }.count
                            Button("\(targetGroup.name)（\(targetFace.displayName) · \(count)/4）") {
                                model.change { try $0.moveItem(from: face, slot: slot, to: targetFace) }
                            }
                            .disabled(count >= 4)
                        }
                    }
                    Menu("重新选择目标") {
                        ForEach(LauncherItem.Kind.allCases, id: \.self) { kind in
                            Button(kind.title + "…") {
                                model.choose(kind: kind, for: face, slot: slot, replacing: true)
                            }
                        }
                        Divider()
                        aiActionMenu(slot: slot, replacing: true)
                    }
                    Divider()
                    Button("移除入口", role: .destructive) {
                        model.change { try $0.remove(from: face, slot: slot) }
                    }
                } label: {
                    Image(systemName: "ellipsis")
                }
                .menuStyle(.borderlessButton).frame(width: 24).help("入口选项")
                .accessibilityLabel("\(item.name)的入口选项")
            } else {
                Image(systemName: "plus.app")
                    .font(.system(size: 26, weight: .ultraLight))
                    .foregroundStyle(.tertiary).frame(width: 36, height: 36)
                Text("入口 \(slot + 1)").foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Menu("添加…") {
                    ForEach(LauncherItem.Kind.allCases, id: \.self) { kind in
                        Button(kind.title + "…") {
                            model.choose(kind: kind, for: face, slot: slot)
                        }
                    }
                    Divider()
                    aiActionMenu(slot: slot, replacing: false)
                }
                .fixedSize()
                .accessibilityLabel("在位置\(slot + 1)添加入口")
            }
        }
        .padding(.horizontal, 8)
        .buttonStyle(.borderless)
        .frame(height: 68)
        .background(
            RoundedRectangle(cornerRadius: 8)
                .fill(dropTargetSlot == slot ? Color.accentColor.opacity(0.12) : .clear)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 8)
                .strokeBorder(dropTargetSlot == slot ? Color.accentColor : .clear, style: StrokeStyle(lineWidth: 1.5, dash: [5]))
        )
        .dropDestination(for: URL.self) { urls, _ in
            let files = urls.filter(\.isFileURL)
            guard !files.isEmpty else { return false }
            let replacing = group.slots[slot] != nil
            if files.count == 1 {
                model.add(files, to: face, preferredSlot: slot, replacing: replacing)
            } else {
                model.add(files, to: face)
            }
            return true
        } isTargeted: { targeted in
            dropTargetSlot = targeted ? slot : (dropTargetSlot == slot ? nil : dropTargetSlot)
        }
    }
}


extension CubeFace {
    var displayName: String {
        switch self {
        case .front: "正面"
        case .right: "右面"
        case .back: "背面"
        case .left: "左面"
        case .top: "顶面"
        case .bottom: "底面"
        }
    }

    var settingsSymbol: String {
        switch self {
        case .front: "square"
        case .right: "rectangle.righthalf.filled"
        case .back: "square.dashed"
        case .left: "rectangle.lefthalf.filled"
        case .top: "rectangle.tophalf.filled"
        case .bottom: "rectangle.bottomhalf.filled"
        }
    }
}
