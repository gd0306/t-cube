import AppKit
import ApplicationServices
import CubeCore
import SwiftUI

@MainActor
final class ClipboardPanelNavigation: ObservableObject {
    enum Mode: String, CaseIterable, Identifiable {
        case library = "常用内容"
        case history = "剪贴板历史"
        case weeklyDigest = "每周汇总"
        var id: String { rawValue }
    }
    @Published var mode: Mode = .library
}

struct ClipboardPanelView: View {
    @ObservedObject var navigation: ClipboardPanelNavigation
    @ObservedObject var library: SnippetLibraryModel
    @ObservedObject var history: ClipboardHistoryModel
    var aiAssistant: AIAssistantModel? = nil
    var clipboardSync: ClipboardSyncModel? = nil
    let useText: (String, Bool) -> Void
    let useImage: (ClipboardHistoryImage, Bool) -> Void
    var requestPasteAccess: (() -> Void)? = nil
    @State private var pasteTrusted = AXIsProcessTrusted()

    private var availableModes: [ClipboardPanelNavigation.Mode] {
        aiAssistant != nil ? ClipboardPanelNavigation.Mode.allCases : [.library, .history]
    }

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                Picker("内容类型", selection: $navigation.mode) {
                    ForEach(availableModes) { mode in
                        if mode == .weeklyDigest, aiAssistant?.pendingReminderWeek != nil {
                            Text("\(mode.rawValue) •").tag(mode)
                        } else {
                            Text(mode.rawValue).tag(mode)
                        }
                    }
                }
                .pickerStyle(.segmented)
                .frame(width: aiAssistant != nil ? 360 : 260)

                HStack {
                    Spacer()
                    if let requestPasteAccess, !pasteTrusted {
                        Button("允许直接粘贴…") {
                            requestPasteAccess()
                            pasteTrusted = AXIsProcessTrusted()
                        }
                        .font(.caption)
                        .controlSize(.small)
                        .help("授权辅助功能后，可将内容一键粘贴到原输入框")
                    }
                }
                .padding(.horizontal, 16)
            }
            .padding(.vertical, 10)
            Divider()
            ZStack {
                SnippetLibraryView(model: library, aiAssistant: aiAssistant, isActive: navigation.mode == .library, useText: useText)
                    .opacity(navigation.mode == .library ? 1 : 0)
                    .allowsHitTesting(navigation.mode == .library)
                    .disabled(navigation.mode != .library)
                    .accessibilityHidden(navigation.mode != .library)
                ClipboardHistoryView(
                    model: history,
                    aiAssistant: aiAssistant,
                    clipboardSync: clipboardSync,
                    isActive: navigation.mode == .history,
                    libraryStatus: library.status,
                    canSave: library.mutationsEnabled,
                    useText: useText,
                    useImage: useImage,
                    saveText: { text in
                        navigation.mode = .library
                        library.pendingCapture = text
                    },
                    saveTextWithAI: { text in
                        navigation.mode = .library
                        library.pendingAICapture = text
                    }
                )
                .opacity(navigation.mode == .history ? 1 : 0)
                .allowsHitTesting(navigation.mode == .history)
                .disabled(navigation.mode != .history)
                .accessibilityHidden(navigation.mode != .history)
                if let aiAssistant {
                    WeeklyDigestView(
                        aiAssistant: aiAssistant,
                        useText: useText,
                        saveAsSnippet: { text in
                            navigation.mode = .library
                            library.pendingCapture = text
                        }
                    )
                    .opacity(navigation.mode == .weeklyDigest ? 1 : 0)
                    .allowsHitTesting(navigation.mode == .weeklyDigest)
                    .disabled(navigation.mode != .weeklyDigest)
                    .accessibilityHidden(navigation.mode != .weeklyDigest)
                }
            }
        }
        .onAppear { pasteTrusted = AXIsProcessTrusted() }
        .onChange(of: navigation.mode) { _, _ in pasteTrusted = AXIsProcessTrusted() }
    }
}

@MainActor
final class ClipboardHistoryManualSyncCoordinator: ObservableObject {
    @Published private(set) var isSending = false
    @Published var feedback: (ok: Bool, message: String)?

    private weak var history: ClipboardHistoryModel?
    private var generation = 0
    private var taskGeneration = 0
    private var task: Task<Void, Never>?

    init(history: ClipboardHistoryModel? = nil) {
        self.history = history
    }

    func cancel() {
        generation &+= 1
        taskGeneration &+= 1
        task?.cancel()
        task = nil
        isSending = false
    }

    /// Returns `true` when explicit sensitive-content confirmation is required before sending.
    func send(
        text: String,
        using sync: ClipboardSyncModel,
        confirmedSensitive: Bool
    ) async -> Bool {
        if !confirmedSensitive,
           sync.isConfiguredAndEnabled,
           ClipboardHistory.accepts(text),
           SensitiveTextFilter.isSensitive(text) {
            return true
        }

        generation &+= 1
        let currentGeneration = generation
        isSending = true
        feedback = nil

        do {
            try await sync.pushManual(text: text, confirmedSensitive: confirmedSensitive)
            guard !Task.isCancelled, generation == currentGeneration else { return false }
            isSending = false
            let message = "已通过端到端加密发送到同步设备。"
            feedback = (true, message)
            history?.status = message
            return false
        } catch ClipboardSyncError.sensitiveConfirmRequired {
            guard !Task.isCancelled, generation == currentGeneration else { return false }
            isSending = false
            return true
        } catch ClipboardSyncError.cancelled {
            guard generation == currentGeneration else { return false }
            isSending = false
            return false
        } catch {
            guard !Task.isCancelled, generation == currentGeneration else { return false }
            isSending = false
            let message = "发送失败：\(error.localizedDescription)"
            feedback = (false, message)
            history?.status = message
            return false
        }
    }

    func startSend(
        text: String,
        using sync: ClipboardSyncModel,
        confirmedSensitive: Bool,
        onSensitiveConfirmRequired: @escaping @MainActor (String) -> Void
    ) {
        if !confirmedSensitive,
           sync.isConfiguredAndEnabled,
           ClipboardHistory.accepts(text),
           SensitiveTextFilter.isSensitive(text) {
            onSensitiveConfirmRequired(text)
            return
        }
        task?.cancel()
        generation &+= 1
        taskGeneration &+= 1
        let expectedTaskGeneration = taskGeneration
        isSending = true
        feedback = nil
        history?.status = "正在加密发送到同步设备…"
        task = Task { [weak self] in
            guard let self else { return }
            guard !Task.isCancelled, self.taskGeneration == expectedTaskGeneration else { return }
            let needsConfirm = await self.send(
                text: text,
                using: sync,
                confirmedSensitive: confirmedSensitive
            )
            guard self.taskGeneration == expectedTaskGeneration else { return }
            self.task = nil
            if needsConfirm && !Task.isCancelled {
                onSensitiveConfirmRequired(text)
            }
        }
    }
}

struct ClipboardSourceDeviceBadge: View {
    let deviceName: String
    var foreground: Color = .secondary
    var backgroundOpacity: Double = 0.08

    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: "laptopcomputer")
                .font(.system(size: 9, weight: .medium))
            Text(deviceName)
                .lineLimit(1)
                .truncationMode(.tail)
        }
        .font(.system(size: 10, weight: .medium))
        .padding(.horizontal, 6)
        .padding(.vertical, 1.5)
        .background(.primary.opacity(backgroundOpacity), in: Capsule())
        .overlay(
            Capsule()
                .strokeBorder(.primary.opacity(0.14), lineWidth: 0.5)
        )
        .foregroundStyle(foreground)
        .accessibilityLabel("来自设备 \(deviceName)")
    }
}

struct ClipboardHistoryView: View {
    enum Category: String, CaseIterable, Identifiable {
        case text = "文字"
        case images = "图片"
        var id: String { rawValue }
    }
    private enum ClearScope { case text, images, all }

    @ObservedObject var model: ClipboardHistoryModel
    var aiAssistant: AIAssistantModel? = nil
    var clipboardSync: ClipboardSyncModel? = nil
    let isActive: Bool
    let libraryStatus: String
    let canSave: Bool
    let useText: (String, Bool) -> Void
    let useImage: (ClipboardHistoryImage, Bool) -> Void
    let saveText: (String) -> Void
    var saveTextWithAI: ((String) -> Void)? = nil
    @State var category: Category = .text
    @State var selectedIDs: Set<UUID> = []
    @State var selectedImageID: UUID?
    @StateObject private var manualSync: ClipboardHistoryManualSyncCoordinator
    @State private var textAction: ClipboardTextAction = .original
    @State private var processingEntryID: UUID?
    @State private var processingDraft = ""
    @State private var processingSource = ""
    @State private var isEditingProcessing = false
    @State private var isAIProcessing = false
    @State private var aiProcessingTitle: String?
    @State private var aiProcessingError: String?
    @State private var aiProcessingGeneration = 0
    @State private var aiProcessingTask: Task<Void, Never>?
    @State private var isCategorizing = false
    @State private var categorizeTask: Task<Void, Never>?
    @State private var pendingSensitiveAction: PendingSensitiveHistoryAction?
    @State private var editingEntryID: UUID?
    @State private var editingDraft = ""
    @State var trimLines = false
    @State var collapseBlankLines = false
    @State private var showsRecordingDetails = false
    @State private var showsTextCleanup = false
    @State private var clearScope: ClearScope = .text
    @State private var confirmingClear = false
    @FocusState private var searchFocused: Bool

    init(
        model: ClipboardHistoryModel,
        aiAssistant: AIAssistantModel? = nil,
        clipboardSync: ClipboardSyncModel? = nil,
        isActive: Bool,
        libraryStatus: String,
        canSave: Bool,
        useText: @escaping (String, Bool) -> Void,
        useImage: @escaping (ClipboardHistoryImage, Bool) -> Void,
        saveText: @escaping (String) -> Void,
        saveTextWithAI: ((String) -> Void)? = nil,
        category: Category = .text,
        selectedIDs: Set<UUID> = [],
        selectedImageID: UUID? = nil,
        trimLines: Bool = false,
        collapseBlankLines: Bool = false
    ) {
        self.model = model
        self.aiAssistant = aiAssistant
        self.clipboardSync = clipboardSync
        self.isActive = isActive
        self.libraryStatus = libraryStatus
        self.canSave = canSave
        self.useText = useText
        self.useImage = useImage
        self.saveText = saveText
        self.saveTextWithAI = saveTextWithAI
        _category = State(initialValue: category)
        _selectedIDs = State(initialValue: selectedIDs)
        _selectedImageID = State(initialValue: selectedImageID)
        _trimLines = State(initialValue: trimLines)
        _collapseBlankLines = State(initialValue: collapseBlankLines)
        _manualSync = StateObject(wrappedValue: ClipboardHistoryManualSyncCoordinator(history: model))
    }

    private enum PendingSensitiveHistoryAction {
        case builtInAI(UUID, BuiltInAITextAction)
        case customAI(UUID, AICustomTextAction)
        case saveWithAI(String)
        case syncText(String)

        var isSync: Bool {
            if case .syncText = self { return true }
            return false
        }
    }

    private var mergedText: String? {
        model.mergedText(selectedIDs: selectedIDs, trimLines: trimLines, collapseBlankLines: collapseBlankLines)
    }
    private var processedText: Result<String, Error>? {
        if let processingEntryID {
            guard model.entries.contains(where: { $0.id == processingEntryID }) else { return nil }
            return Result { try ClipboardTextAction.original.apply(to: processingDraft) }
        }
        return mergedText.map { .success($0) }
    }
    private var selectedSingleEntry: ClipboardHistoryEntry? {
        guard selectedIDs.count == 1, let id = selectedIDs.first else { return nil }
        return model.entries.first { $0.id == id }
    }
    private var selectedImage: ClipboardHistoryImage? {
        model.images.first { $0.id == selectedImageID }
    }
    private var clearTitle: String {
        switch clearScope {
        case .text: "清空文字历史？"
        case .images: "清空图片历史？"
        case .all: "清空全部剪贴板历史？"
        }
    }

    private var recordingStatusLabel: String {
        if model.isEnabled {
            return model.archiveEnabled ? "正在记录 · 非敏感文字本地保留 7 天" : "正在记录 · 仅本次运行，退出清除"
        }
        return model.archiveEnabled ? "记录已暂停 · 已有 7 天本地归档保留" : "记录已暂停 · 本次内容退出清除"
    }

    private var recordingDetailsText: String {
        if model.archiveEnabled {
            return "已开启本地 7 天归档：非敏感文本保存在本机（最多 500 条 / 4 MiB，不随配置备份导出）；图片仍仅内存保留。"
        }
        return "仅在内存中保留新复制内容，退出即清除，不包含在备份中。可在「设置 → AI 助手」开启 7 天归档。"
    }

    @ViewBuilder
    private var headerBar: some View {
        HStack(alignment: .center, spacing: 14) {
            VStack(alignment: .leading, spacing: 4) {
                Label(recordingStatusLabel, systemImage: model.isEnabled ? "record.circle" : "pause.circle")
                    .font(.callout.weight(.medium))
                DisclosureGroup("隐私与容量说明", isExpanded: $showsRecordingDetails) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(recordingDetailsText)
                        Text("列表上限 100 条 / 2 MiB（单条及合并 64 KiB）；图片上限 10 张 / 32 MiB；置顶项优先保留。")
                        Text("自动跳过敏感、临时与文件拖放内容，并在归档与批量 AI 分析前过滤疑似密钥与令牌。")
                    }
                    .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                }
                .font(InterfaceTypography.detail)
            }
            Spacer()
            if let aiAssistant {
                if isCategorizing {
                    HStack(spacing: 6) {
                        ProgressView().controlSize(.small)
                        Button("取消分类") {
                            categorizeTask?.cancel()
                            categorizeTask = nil
                            isCategorizing = false
                        }.buttonStyle(.bordered)
                    }
                } else {
                    Button("AI 分类", systemImage: "sparkles") {
                        runAICategorize(using: aiAssistant)
                    }
                    .buttonStyle(.bordered)
                    .disabled(model.entries.isEmpty)
                    .help("对本机尚未分类的非敏感剪贴板记录进行批量 AI 分类（每次最多 30 条）")
                }
            }
            Button(model.isEnabled ? "暂停记录" : "启用记录") {
                if model.isEnabled { model.pause() } else { model.enable() }
            }.buttonStyle(.bordered)
        }
        .padding(.horizontal, 22)
        .padding(.vertical, 12)
    }

    @ViewBuilder
    private var mainLayout: some View {
        VStack(spacing: 0) {
            headerBar
            Divider()
            HStack(spacing: 0) {
                sidebar
                Divider()
                Group {
                    if category == .text { textDetail }
                    else { imageDetail }
                }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
            Divider()
            Text(model.status)
                .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 22).padding(.vertical, 10)
        }
        .background(Color(nsColor: .windowBackgroundColor))
        .frame(minWidth: 800, idealWidth: 900, minHeight: 520, idealHeight: 620)
    }

    @ViewBuilder
    private var observedLayout: some View {
        mainLayout
            .onChange(of: isActive) { _, active in searchFocused = active && category == .text }
            .onChange(of: category) { _, value in searchFocused = isActive && value == .text }
            .onChange(of: selectedIDs) { _, ids in
                if let processingEntryID, ids != [processingEntryID] { cancelProcessing() }
                if let editingEntryID, ids != [editingEntryID] { cancelDirectEditing() }
                manualSync.feedback = nil
            }
            .onChange(of: model.query) { _, _ in selectedIDs.removeAll() }
            .onChange(of: model.visibleEntries.map(\.id)) { _, ids in
                selectedIDs.formIntersection(ids)
            }
            .onChange(of: model.entries) { _, entries in
                if let processingEntryID, entries.first(where: { $0.id == processingEntryID })?.text != processingSource {
                    cancelProcessing(); model.status = "原记录已修改或删除，请重新选择处理。"
                }
                if let editingEntryID, !entries.contains(where: { $0.id == editingEntryID }) {
                    cancelDirectEditing()
                }
            }
            .onChange(of: model.images.map(\.id)) { _, ids in
                if !ids.contains(where: { $0 == selectedImageID }) { selectedImageID = nil }
            }
    }

    private var clearDialogMessage: String {
        if model.archiveEnabled && (clearScope == .text || clearScope == .all) {
            return "此操作会同时清空本地 7 天剪贴板文字归档，无法撤销；系统剪贴板保持原样。"
        }
        return "仅清除所选类别在本次运行中的记录，无法撤销；系统剪贴板保持原样。"
    }

    private var sensitiveDialogButtonTitle: String {
        pendingSensitiveAction?.isSync == true ? "确认加密同步" : "仍然发送给模型"
    }

    private var sensitiveDialogMessage: String {
        if pendingSensitiveAction?.isSync == true {
            return "检测到可能包含密钥、令牌或敏感凭证，确定通过端到端加密同步到其他设备吗？"
        }
        return "该条文本疑似包含 API Key、私钥或令牌。确认要将其发送到当前配置的大模型吗？"
    }

    var body: some View {
        observedLayout
            .confirmationDialog(clearTitle, isPresented: $confirmingClear, titleVisibility: .visible) {
                Button("确认清空", role: .destructive) {
                    switch clearScope {
                    case .text: model.clearText(); selectedIDs.removeAll()
                    case .images: model.clearImages(); selectedImageID = nil
                    case .all: model.clear(); selectedIDs.removeAll(); selectedImageID = nil
                    }
                }
                Button("取消", role: .cancel) {}
            } message: {
                Text(clearDialogMessage)
            }
            .confirmationDialog("检测到疑似敏感内容", isPresented: Binding(
                get: { pendingSensitiveAction != nil },
                set: { if !$0 { pendingSensitiveAction = nil } }
            ), titleVisibility: .visible) {
                Button(sensitiveDialogButtonTitle, role: .destructive) {
                    confirmPendingSensitiveAction()
                }
                Button("取消", role: .cancel) { pendingSensitiveAction = nil }
            } message: {
                Text(sensitiveDialogMessage)
            }
    }

    private var sidebar: some View {
        VStack(spacing: 12) {
            Picker("历史类别", selection: $category) {
                ForEach(Category.allCases) { Text($0.rawValue).tag($0) }
            }.pickerStyle(.segmented).padding(.horizontal, 14).padding(.top, 14)
            Text(category == .text ? "最多 100 条 · 2 MiB" : "最近 10 张 · 32 MiB")
                .font(InterfaceTypography.detail).foregroundStyle(.secondary).padding(.horizontal, 14)
            if category == .text {
                TextField("搜索文字历史", text: $model.query)
                    .textFieldStyle(.roundedBorder).focused($searchFocused).accessibilityLabel("搜索文字历史")
                    .padding(.horizontal, 14)
                if !model.availableCategories.isEmpty || model.selectedCategory != nil {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            historyCategoryChip("全部", value: nil)
                            if model.hasUncategorizedEntries {
                                historyCategoryChip("未分类", value: "")
                            }
                            ForEach(model.availableCategories, id: \.self) { cat in
                                historyCategoryChip(cat, value: cat)
                            }
                        }
                        .padding(.horizontal, 14)
                    }
                }
                Text("按住 ⌘ 或 ⇧ 多选，按列表顺序合并。")
                    .font(InterfaceTypography.detail).foregroundStyle(.secondary).padding(.horizontal, 14)
                if model.visibleEntries.isEmpty {
                    emptyState(model.entries.isEmpty ? "还没有文字记录" : "没有匹配的内容")
                } else {
                    List(selection: $selectedIDs) {
                        ForEach(model.visibleEntries) { entry in
                            HStack(spacing: 6) {
                                if entry.isPinned {
                                    Image(systemName: "pin.fill")
                                        .font(.system(size: 10))
                                        .foregroundStyle(.orange)
                                }
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(String(entry.text.prefix(160)).replacingOccurrences(of: "\n", with: " "))
                                        .lineLimit(2).foregroundStyle(.primary)
                                    let sourceDevice = ClipboardHistory.normalizedSourceDeviceName(entry.sourceDeviceName)
                                    if entry.category != nil || sourceDevice != nil {
                                        HStack(spacing: 5) {
                                            if let cat = entry.category {
                                                Text(cat)
                                                    .font(.system(size: 10, weight: .medium))
                                                    .padding(.horizontal, 6).padding(.vertical, 1)
                                                    .background(Color.accentColor.opacity(0.12), in: Capsule())
                                                    .foregroundStyle(Color.accentColor)
                                            }
                                            if let sourceDevice {
                                                ClipboardSourceDeviceBadge(deviceName: sourceDevice)
                                            }
                                        }
                                    }
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                if let clipboardSync {
                                    ObservedClipboardEntryMenu(
                                        sync: clipboardSync,
                                        isSending: manualSync.isSending,
                                        onSendToSync: { requestManualSync(entry.text) }
                                    ) {
                                        entryMenuItems(for: entry)
                                    }
                                } else {
                                    Menu {
                                        entryMenuItems(for: entry)
                                    } label: {
                                        Image(systemName: "text.badge.checkmark")
                                    }
                                    .menuStyle(.borderlessButton)
                                    .fixedSize()
                                    .help("快捷处理文字与分类")
                                    .accessibilityLabel("快捷处理文字")
                                }
                            }
                            .padding(.vertical, 5).tag(entry.id)
                        }
                    }.listStyle(.inset).accessibilityLabel("文字历史列表，可多选")
                }
            } else if model.images.isEmpty {
                emptyState("还没有图片记录")
            } else {
                List(selection: $selectedImageID) {
                    ForEach(model.images) { image in
                        HStack(spacing: 10) {
                            if let thumbnail = NSImage(data: image.thumbnailPNG) {
                                Image(nsImage: thumbnail).resizable().scaledToFit().frame(width: 64, height: 48)
                            }
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 4) {
                                    if image.isPinned {
                                        Image(systemName: "pin.fill").font(.system(size: 10)).foregroundStyle(.orange)
                                    }
                                    Text("\(image.width) × \(image.height)").font(.callout.monospacedDigit())
                                }
                                Text(image.capturedAt, style: .time).font(InterfaceTypography.detail)
                                    .foregroundStyle(.secondary)
                            }
                        }.foregroundStyle(.primary)
                            .padding(.vertical, 4)
                            .tag(image.id)
                    }
                }.listStyle(.inset).accessibilityLabel("图片历史列表")
            }
            HStack {
                Text(category == .text ? "\(model.visibleEntries.count) 条 · 已选 \(selectedIDs.count) 条" : "\(model.images.count) / 10 张")
                Spacer()
                Menu("清空…") {
                    Button("清空文字历史…", role: .destructive) { clearScope = .text; confirmingClear = true }.disabled(model.entries.isEmpty)
                    Button("清空图片历史…", role: .destructive) { clearScope = .images; confirmingClear = true }.disabled(model.images.isEmpty)
                    Divider()
                    Button("清空全部历史…", role: .destructive) { clearScope = .all; confirmingClear = true }
                        .disabled(model.entries.isEmpty && model.images.isEmpty)
                }.menuStyle(.borderlessButton).fixedSize()
            }.font(InterfaceTypography.detail).padding(.horizontal, 14).padding(.bottom, 12)
        }.frame(width: 290)
    }

    private var textDetail: some View {
        let result = processedText
        let output = try? result?.get()
        return VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text(selectedIDs.count > 1 ? "合并预览 · \(selectedIDs.count) 条" : "文字预览").font(.headline)
                if let entry = selectedSingleEntry,
                   let sourceDevice = ClipboardHistory.normalizedSourceDeviceName(entry.sourceDeviceName) {
                    ClipboardSourceDeviceBadge(deviceName: sourceDevice)
                }
                Spacer()
                if let entry = selectedSingleEntry, processingEntryID == nil, editingEntryID == nil {
                    Button(entry.isPinned ? "取消置顶" : "置顶", systemImage: entry.isPinned ? "pin.slash" : "pin") {
                        model.togglePin(entry.id)
                    }
                    Button("编辑", systemImage: "pencil") {
                        beginDirectEditing(entry)
                    }
                }
                Button("删除选中", role: .destructive) {
                    for id in selectedIDs { model.delete(id) }
                    selectedIDs.removeAll()
                }.disabled(selectedIDs.isEmpty)
            }
            if editingEntryID != nil {
                HStack {
                    Text("正在编辑本条会话记录（保存不会写入剪贴板）")
                        .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                    Spacer()
                    Text("\(editingDraft.utf8.count) / 65536 字节")
                        .font(InterfaceTypography.detail).foregroundStyle(.secondary).monospacedDigit()
                    Button("取消") { cancelDirectEditing() }
                    Button("保存修改") { saveDirectEditing() }
                        .buttonStyle(.borderedProminent)
                        .keyboardShortcut("s", modifiers: .command)
                }
                Divider()
                TextEditor(text: $editingDraft).font(InterfaceTypography.body)
                    .accessibilityLabel("编辑历史文字")
            } else {
                ClipboardActionFlowLayout(spacing: 8) {
                    Button("粘贴", systemImage: "arrow.up.doc.on.clipboard") { if let output { useText(output, true) } }
                        .buttonStyle(.borderedProminent).disabled(output == nil || isAIProcessing)
                    Button("复制", systemImage: "doc.on.doc") { if let output { useText(output, false) } }.disabled(output == nil || isAIProcessing)
                    Button("存为常用内容", systemImage: "plus") { if let output { saveText(output) } }.disabled(!canSave || output == nil || isAIProcessing)
                    if saveTextWithAI != nil, aiAssistant != nil {
                        Button("AI 存为常用", systemImage: "sparkles") {
                            if let output { requestSaveWithAI(output) }
                        }.disabled(!canSave || output == nil || isAIProcessing)
                    }
                    if let clipboardSync {
                        ClipboardSyncSendButton(
                            sync: clipboardSync,
                            isSending: manualSync.isSending,
                            isDisabled: output == nil || isAIProcessing || manualSync.isSending
                        ) {
                            if let output { requestManualSync(output) }
                        }
                    }
                }
                if let syncFeedback = manualSync.feedback {
                    HStack(spacing: 6) {
                        Image(systemName: syncFeedback.ok ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                            .foregroundStyle(syncFeedback.ok ? .green : .red)
                        Text(syncFeedback.message)
                            .font(InterfaceTypography.detail)
                            .foregroundStyle(syncFeedback.ok ? Color.secondary : Color.red)
                            .textSelection(.enabled)
                        Spacer(minLength: 0)
                    }
                }
                if let processingEntryID {
                    HStack {
                        Text((aiProcessingTitle ?? textAction.title) + " · 预览").font(.callout.weight(.medium))
                        Spacer()
                        if !isAIProcessing && aiProcessingError == nil {
                            if isEditingProcessing {
                                Button("保存到本条记录") {
                                    if let output, model.updateText(id: processingEntryID, text: output) { cancelProcessing() }
                                }.disabled(output == nil)
                            } else {
                                Button("编辑结果") { isEditingProcessing = true }
                            }
                        }
                        Button(isAIProcessing ? "取消请求" : "取消处理") { cancelProcessing() }
                    }
                    Text(aiProcessingTitle != nil
                         ? "AI 快捷处理不改动原始历史记录；可直接编辑、复制、粘贴或存为常用内容。"
                         : "复制不改动历史；修改记录不写入剪贴板。URL 编码用于单个参数值，解码保留 +。")
                        .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                }
                DisclosureGroup("整理文字", isExpanded: $showsTextCleanup) {
                    HStack(spacing: 18) {
                        Toggle("逐行去除首尾空白", isOn: $trimLines)
                        Toggle("合并连续空行", isOn: $collapseBlankLines)
                    }.toggleStyle(.checkbox).font(InterfaceTypography.detail)
                    Text("多条记录以换行连接，原记录保持不变。输出最多 64 KiB。")
                        .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                }
                .disabled(processingEntryID != nil)
                Divider()
                if isAIProcessing {
                    VStack(spacing: 10) {
                        ProgressView()
                        Text("正在通过 \(aiAssistant?.activeProfileDisplayName ?? "大模型") 处理…")
                            .font(.callout).foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if let aiProcessingError {
                    VStack(spacing: 12) {
                        Label(aiProcessingError, systemImage: "exclamationmark.triangle.fill")
                            .foregroundStyle(.red).multilineTextAlignment(.center)
                        if aiAssistant?.isConfigured != true {
                            Button("前往设置 → AI 助手") { aiAssistant?.openAISettings() }
                                .buttonStyle(.borderedProminent)
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity).padding()
                } else if processingEntryID != nil && isEditingProcessing {
                    TextEditor(text: $processingDraft).font(InterfaceTypography.body)
                        .accessibilityLabel("编辑处理结果")
                } else if let output {
                    ScrollView {
                        Text(output).font(InterfaceTypography.body).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                    }
                } else if case .failure(let error) = result {
                    emptyState(error.localizedDescription)
                } else {
                    emptyState(selectedIDs.isEmpty ? "选择一条或多条文字记录查看预览" : "合并内容为空或超过 64 KiB，请减少选择或调整清理选项。")
                }
            }
        }.padding(24)
    }

    private func beginDirectEditing(_ entry: ClipboardHistoryEntry) {
        cancelProcessing()
        editingEntryID = entry.id
        editingDraft = entry.text
    }

    private func saveDirectEditing() {
        guard let editingEntryID, model.updateText(id: editingEntryID, text: editingDraft) else { return }
        cancelDirectEditing()
    }

    private func cancelDirectEditing() {
        editingEntryID = nil
        editingDraft = ""
    }

    private func processEntry(_ id: UUID, action: ClipboardTextAction) {
        guard let entry = model.entries.first(where: { $0.id == id }) else { model.status = "这条记录已删除。"; return }
        cancelDirectEditing()
        cancelProcessing()
        do {
            let output = try action.apply(to: entry.text)
            selectedIDs = [id]; processingEntryID = id; textAction = action; processingSource = entry.text
            isEditingProcessing = false; processingDraft = output
            model.status = action.notice(source: entry.text, result: output) ?? "已生成预览，原记录保持不变。"
        } catch { model.status = error.localizedDescription }
    }

    private func historyCategoryChip(_ title: String, value: String?) -> some View {
        let selected = model.selectedCategory == value
        return Button(title) {
            model.selectedCategory = value
        }
        .buttonStyle(.plain)
        .font(.system(size: 11, weight: selected ? .semibold : .regular))
        .padding(.horizontal, 8).padding(.vertical, 3.5)
        .background(selected ? Color.accentColor.opacity(0.18) : Color.secondary.opacity(0.12), in: Capsule())
        .foregroundStyle(selected ? Color.accentColor : Color.secondary)
    }

    private func runAICategorize(using ai: AIAssistantModel) {
        if !ai.isConfigured {
            model.status = AIError.notConfigured.localizedDescription
            ai.openAISettings()
            return
        }
        categorizeTask?.cancel()
        isCategorizing = true
        model.status = "正在通过 \(ai.activeProfileDisplayName) 批量分类…"
        categorizeTask = Task {
            let result = await ai.categorizeUncategorizedClipboardEntries()
            guard !Task.isCancelled else { return }
            isCategorizing = false
            categorizeTask = nil
            switch result {
            case .success(let summary):
                model.status = "已分类 \(summary.categorizedCount) 条本机记录，跳过 \(summary.skippedSensitiveCount) 条疑似敏感内容。"
            case .failure(let error):
                model.status = error.localizedDescription
            }
        }
    }

    private func requestSaveWithAI(_ text: String) {
        if SensitiveTextFilter.isSensitive(text) {
            pendingSensitiveAction = .saveWithAI(text)
            return
        }
        saveTextWithAI?(text)
    }

    private func requestAIProcess(_ id: UUID, builtIn: BuiltInAITextAction) {
        guard let entry = model.entries.first(where: { $0.id == id }) else { return }
        if SensitiveTextFilter.isSensitive(entry.text) {
            pendingSensitiveAction = .builtInAI(id, builtIn)
            return
        }
        executeAIProcess(id: id, title: builtIn.title) { ai, text in
            await ai.runTextAction(builtIn, on: text)
        }
    }

    private func requestAIProcess(_ id: UUID, custom: AICustomTextAction) {
        guard let entry = model.entries.first(where: { $0.id == id }) else { return }
        if SensitiveTextFilter.isSensitive(entry.text) {
            pendingSensitiveAction = .customAI(id, custom)
            return
        }
        executeAIProcess(id: id, title: custom.title) { ai, text in
            await ai.runCustomTextAction(custom, on: text)
        }
    }

    private func confirmPendingSensitiveAction() {
        guard let action = pendingSensitiveAction else { return }
        pendingSensitiveAction = nil
        switch action {
        case .builtInAI(let id, let builtIn):
            executeAIProcess(id: id, title: builtIn.title) { ai, text in
                await ai.runTextAction(builtIn, on: text)
            }
        case .customAI(let id, let custom):
            executeAIProcess(id: id, title: custom.title) { ai, text in
                await ai.runCustomTextAction(custom, on: text)
            }
        case .saveWithAI(let text):
            saveTextWithAI?(text)
        case .syncText(let text):
            executeManualSync(text, confirmedSensitive: true)
        }
    }

    private func requestManualSync(_ text: String) {
        executeManualSync(text, confirmedSensitive: false)
    }

    private func executeManualSync(_ text: String, confirmedSensitive: Bool) {
        guard let clipboardSync else { return }
        manualSync.startSend(
            text: text,
            using: clipboardSync,
            confirmedSensitive: confirmedSensitive,
            onSensitiveConfirmRequired: { pendingText in
                pendingSensitiveAction = .syncText(pendingText)
            }
        )
    }

    private func executeAIProcess(
        id: UUID,
        title: String,
        work: @escaping (AIAssistantModel, String) async -> Result<String, AIError>
    ) {
        guard let entry = model.entries.first(where: { $0.id == id }) else { model.status = "这条记录已删除。"; return }
        cancelDirectEditing()
        cancelProcessing()
        selectedIDs = [id]
        processingEntryID = id
        processingSource = entry.text
        aiProcessingTitle = title
        aiProcessingError = nil
        processingDraft = ""
        isEditingProcessing = false

        guard let aiAssistant else {
            aiProcessingError = AIError.notConfigured.localizedDescription
            return
        }

        aiProcessingGeneration += 1
        let generation = aiProcessingGeneration
        isAIProcessing = true
        model.status = "正在执行「\(title)」…"

        aiProcessingTask = Task {
            let result = await work(aiAssistant, entry.text)
            guard !Task.isCancelled, aiProcessingGeneration == generation else { return }
            isAIProcessing = false
            aiProcessingTask = nil
            switch result {
            case .success(let output):
                processingDraft = output
                aiProcessingError = nil
                model.status = "已完成「\(title)」，原记录保持不变。"
            case .failure(let error):
                if error != .cancelled {
                    aiProcessingError = error.localizedDescription
                    model.status = error.localizedDescription
                }
            }
        }
    }

    private func cancelProcessing() {
        aiProcessingGeneration += 1
        aiProcessingTask?.cancel()
        aiProcessingTask = nil
        isAIProcessing = false
        aiProcessingTitle = nil
        aiProcessingError = nil
        processingEntryID = nil; textAction = .original; processingDraft = ""; processingSource = ""
        isEditingProcessing = false
    }

    @ViewBuilder private var imageDetail: some View {
        if let image = selectedImage {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    Text("图片预览").font(.headline)
                    Spacer()
                    Button(image.isPinned ? "取消置顶" : "置顶", systemImage: image.isPinned ? "pin.slash" : "pin") {
                        model.toggleImagePin(image.id)
                    }
                    Button("删除图片", role: .destructive) { model.deleteImage(image.id); selectedImageID = nil }
                }
                HStack {
                    Button("粘贴图片", systemImage: "arrow.up.doc.on.clipboard") { useImage(image, true) }.buttonStyle(.borderedProminent)
                    Button("复制图片", systemImage: "doc.on.doc") { useImage(image, false) }
                    Button("另存为 PNG…", systemImage: "square.and.arrow.down") { model.saveImageToDisk(image) }
                }
                Text("\(image.width) × \(image.height) · \(ByteCountFormatter.string(fromByteCount: Int64(image.pngData.count), countStyle: .binary)) · PNG")
                    .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                Divider()
                ClipboardHistoryImagePreview(image: image).id(image.id)
            }.padding(24)
        } else {
            emptyState("选择一张图片查看预览")
        }
    }

    @ViewBuilder
    private func entryMenuItems(for entry: ClipboardHistoryEntry) -> some View {
        ForEach(ClipboardTextAction.allCases) { action in
            Button(action.title) { processEntry(entry.id, action: action) }
        }
        if let aiAssistant {
            Divider()
            ForEach(BuiltInAITextAction.allCases) { aiAction in
                Button("AI · \(aiAction.title)") {
                    requestAIProcess(entry.id, builtIn: aiAction)
                }
            }
            if !aiAssistant.settings.customTextActions.isEmpty {
                Divider()
                ForEach(aiAssistant.settings.customTextActions) { custom in
                    Button("AI · \(custom.title)") {
                        requestAIProcess(entry.id, custom: custom)
                    }
                }
            }
        }
        Divider()
        Menu("设置分类") {
            ForEach(ClipboardCategory.defaults, id: \.self) { cat in
                Button(cat) { model.setCategory(cat, source: .manual, for: entry.id) }
            }
            if entry.category != nil {
                Divider()
                Button("清除分类") { model.setCategory(nil, source: nil, for: entry.id) }
            }
        }
    }

    private func emptyState(_ message: String) -> some View {
        Text(message).foregroundStyle(.secondary).multilineTextAlignment(.center)
            .frame(maxWidth: .infinity, maxHeight: .infinity).padding()
    }
}

private struct ClipboardHistoryImagePreview: View {
    let image: ClipboardHistoryImage
    @State private var preview: NSImage?

    var body: some View {
        Group {
            if let preview { Image(nsImage: preview).resizable().scaledToFit() }
            else { ProgressView().controlSize(.small) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task(id: image.id) {
            let data = image.pngData
            let pixels = await ClipboardHistoryImageProcessor.shared.preview(data)
            guard !Task.isCancelled, let pixels else { return }
            preview = NSImage(cgImage: pixels, size: NSSize(width: pixels.width, height: pixels.height))
        }
    }
}

private struct ClipboardSyncSendButton: View {
    @ObservedObject var sync: ClipboardSyncModel
    let isSending: Bool
    let isDisabled: Bool
    let action: () -> Void

    var body: some View {
        if sync.isConfiguredAndEnabled {
            Button {
                action()
            } label: {
                if isSending {
                    HStack(spacing: 5) {
                        ProgressView().controlSize(.small)
                        Text("正在发送…")
                    }
                } else {
                    Label("发送到同步设备", systemImage: "paperplane")
                }
            }
            .disabled(isDisabled)
            .help("通过端到端加密将当前文字手动发送到其他同步设备")
        }
    }
}

private struct ObservedClipboardEntryMenu<Content: View>: View {
    @ObservedObject var sync: ClipboardSyncModel
    let isSending: Bool
    let onSendToSync: () -> Void
    @ViewBuilder let otherItems: () -> Content

    var body: some View {
        Menu {
            if sync.isConfiguredAndEnabled {
                Button("发送到同步设备", systemImage: "paperplane", action: onSendToSync)
                    .disabled(isSending)
                Divider()
            }
            otherItems()
        } label: {
            Image(systemName: "text.badge.checkmark")
        }
        .menuStyle(.borderlessButton)
        .fixedSize()
        .help("快捷处理文字与分类")
        .accessibilityLabel("快捷处理文字")
    }
}

private struct ClipboardActionFlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? .greatestFiniteMagnitude
        var rows: [[CGSize]] = [[]]
        var rowWidth: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            let needed = rows[rows.count - 1].isEmpty ? size.width : rowWidth + spacing + size.width
            if needed > maxWidth && !rows[rows.count - 1].isEmpty {
                rows.append([size])
                rowWidth = size.width
            } else {
                rows[rows.count - 1].append(size)
                rowWidth = needed
            }
        }

        var totalWidth: CGFloat = 0
        var totalHeight: CGFloat = 0
        for (index, row) in rows.enumerated() where !row.isEmpty {
            let width = row.reduce(0) { $0 + $1.width } + spacing * CGFloat(max(0, row.count - 1))
            let height = row.map(\.height).max() ?? 0
            totalWidth = max(totalWidth, width)
            totalHeight += height
            if index > 0 {
                totalHeight += spacing
            }
        }
        return CGSize(width: proposal.width ?? totalWidth, height: totalHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let maxWidth = bounds.width > 0 ? bounds.width : (proposal.width ?? .greatestFiniteMagnitude)
        var currentX = bounds.minX
        var currentY = bounds.minY
        var rowHeight: CGFloat = 0
        var hasItemInRow = false

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            let nextX = hasItemInRow ? currentX + spacing : currentX
            if hasItemInRow && (nextX + size.width - bounds.minX) > maxWidth {
                currentY += rowHeight + spacing
                currentX = bounds.minX
                rowHeight = 0
                hasItemInRow = false
            }
            let x = hasItemInRow ? currentX + spacing : currentX
            subview.place(
                at: CGPoint(x: x, y: currentY),
                anchor: .topLeading,
                proposal: ProposedViewSize(size)
            )
            currentX = x + size.width
            rowHeight = max(rowHeight, size.height)
            hasItemInRow = true
        }
    }
}
