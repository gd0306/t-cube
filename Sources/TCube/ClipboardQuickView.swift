import AppKit
import CubeCore
import SwiftUI

struct ClipboardQuickView: View {
    @ObservedObject var controller: ClipboardQuickController
    @ObservedObject var history: ClipboardHistoryModel
    @FocusState private var searchFocused: Bool
    private var ink: Color { Color(white: controller.isDark ? 0.96 : 0.10) }
    private var muted: Color { Color(white: controller.isDark ? 0.75 : 0.37) }

    private enum Row: Identifiable {
        case text(ClipboardHistoryEntry), image(ClipboardHistoryImage)
        var id: UUID { switch self { case .text(let entry): entry.id; case .image(let image): image.id } }
        var date: Date { switch self { case .text(let entry): entry.capturedAt; case .image(let image): image.capturedAt } }
        var isPinned: Bool { switch self { case .text(let entry): entry.isPinned; case .image(let image): image.isPinned } }
    }

    private var rows: [Row] {
        let query = controller.query.trimmingCharacters(in: .whitespacesAndNewlines)
        let texts = history.entries.filter { entry in
            if let selectedCategory = controller.selectedCategory {
                if selectedCategory.isEmpty {
                    guard entry.category == nil else { return false }
                } else {
                    guard entry.category == selectedCategory else { return false }
                }
            }
            return query.isEmpty || entry.text.range(of: query, options: [.caseInsensitive, .diacriticInsensitive]) != nil
        }.map(Row.text)
        let images = controller.selectedCategory == nil ? history.images.filter { query.isEmpty || "图片 \($0.width) × \($0.height)".contains(query) }.map(Row.image) : []
        return (texts + images).sorted { lhs, rhs in
            if lhs.isPinned != rhs.isPinned { return lhs.isPinned }
            return lhs.date > rhs.date
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            header.overlay {
                ClipboardQuickDragRegion().padding(.trailing, 40)
            }.padding(18)
            Divider().padding(.horizontal, 18)
            if controller.processingID != nil { processingPreview }
            else if controller.editingID != nil { editor }
            else { list }
            Divider().padding(.horizontal, 18)
            footer.padding(.horizontal, 18).padding(.vertical, 12)
        }
        .background(Color(nsColor: .windowBackgroundColor).opacity(0.14))
        .foregroundStyle(ink)
        .environment(\.colorScheme, controller.isDark ? .dark : .light)
        .onExitCommand { controller.handleEscape() }
        .onChange(of: controller.showCount) { _, _ in
            searchFocused = true
        }
        .onChange(of: controller.query) { _, _ in
            controller.selectedID = rows.first?.id
        }
        .onChange(of: controller.selectedCategory) { _, _ in
            controller.selectedID = rows.first?.id
        }
        .confirmationDialog("检测到疑似敏感内容", isPresented: Binding(
            get: { controller.pendingSensitiveConfirmation != nil },
            set: { if !$0 { controller.cancelPendingSensitiveAction() } }
        ), titleVisibility: .visible) {
            Button("仍然发送给模型", role: .destructive) {
                controller.confirmPendingSensitiveAction()
            }
            Button("取消", role: .cancel) {
                controller.cancelPendingSensitiveAction()
            }
        } message: {
            Text("该条文本疑似包含 API Key、私钥或令牌。确认要将其发送到当前配置的大模型吗？")
        }
    }

    private var header: some View {
        HStack(spacing: 12) {
            Image(systemName: "clipboard").font(.system(size: 20)).foregroundStyle(muted)
            VStack(alignment: .leading, spacing: 4) {
                Text("剪贴板历史").font(.system(size: 17, weight: .semibold))
                Text(controller.processingID != nil ? "快捷处理 · 原记录保持不变" : controller.editingID == nil ? "单击/回车复制 · ⌘↩ 直接粘贴 · 拖动标题移动" : "编辑文字 · 保存后点选复制")
                    .font(.system(size: 12)).foregroundStyle(muted)
            }
            Spacer(minLength: 0)
            Button { controller.dismiss() } label: { Image(systemName: "xmark").frame(width: 24, height: 24) }
                .buttonStyle(.plain).accessibilityLabel("关闭剪贴板历史").help("关闭（Esc）")
        }
    }

    private var list: some View {
        VStack(spacing: 12) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(muted)
                TextField("搜索历史内容", text: $controller.query)
                    .textFieldStyle(.plain)
                    .focused($searchFocused)
                    .accessibilityLabel("搜索历史内容")
                if !controller.query.isEmpty {
                    Button { controller.query = "" } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(muted)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("清除搜索")
                }
            }.padding(10).background(.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 8))
                .padding(.horizontal, 18).padding(.top, 14)
            if !history.availableCategories.isEmpty || controller.selectedCategory != nil {
                categoryFilterBar
            }
            if rows.isEmpty {
                VStack(spacing: 12) {
                    Image(systemName: "doc.on.clipboard").font(.system(size: 28)).foregroundStyle(muted)
                    Text((controller.query.isEmpty && controller.selectedCategory == nil)
                         ? (history.isEnabled ? "等待下一次复制" : "剪贴板记录已暂停")
                         : "没有匹配的历史内容").font(.headline)
                    Text(history.isEnabled ? "复制新的文字或图片后，会出现在这里。" : "启用后记录新复制的文字与图片，仅在本次运行中保留。")
                        .font(.system(size: 13)).foregroundStyle(muted).multilineTextAlignment(.center)
                    if !history.isEnabled { Button("启用记录") { history.enable() }.buttonStyle(.borderedProminent) }
                }.frame(maxWidth: .infinity, maxHeight: .infinity).padding(24)
            } else {
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(spacing: 0) {
                            ForEach(rows) { row in
                                historyRow(row)
                                    .id(row.id)
                                if row.id != rows.last?.id { Divider().padding(.leading, 16) }
                            }
                        }.padding(.horizontal, 8)
                    }
                    .onChange(of: controller.selectedID) { _, id in
                        if let id { withAnimation(.easeOut(duration: 0.12)) { proxy.scrollTo(id, anchor: .center) } }
                    }
                }
                .accessibilityLabel("剪贴板历史，单击或回车复制")
            }
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func historyRow(_ row: Row) -> some View {
        let isSelected = controller.selectedID == row.id
        return HStack(spacing: 4) {
            Button {
                switch row {
                case .text(let entry): controller.copyText(entry.id)
                case .image(let image): controller.copyImage(image.id)
                }
            } label: {
                HStack(spacing: 12) {
                    switch row {
                    case .text(let entry):
                        Image(systemName: entry.isPinned ? "pin.fill" : "text.alignleft")
                            .foregroundStyle(entry.isPinned ? Color.orange : muted)
                            .frame(width: 32)
                        VStack(alignment: .leading, spacing: 5) {
                            Text(entry.text.replacingOccurrences(of: "\n", with: " ")).font(.system(size: 13)).lineLimit(2)
                            HStack(spacing: 6) {
                                Text(entry.capturedAt, style: .time).font(.system(size: 11)).foregroundStyle(muted)
                                if let category = entry.category {
                                    Text(category)
                                        .font(.system(size: 10, weight: .medium))
                                        .padding(.horizontal, 6).padding(.vertical, 1.5)
                                        .background(.primary.opacity(0.08), in: Capsule())
                                        .foregroundStyle(muted)
                                }
                            }
                        }
                    case .image(let image):
                        if let thumbnail = NSImage(data: image.thumbnailPNG) {
                            Image(nsImage: thumbnail).resizable().scaledToFit().frame(width: 48, height: 40)
                        }
                        VStack(alignment: .leading, spacing: 5) {
                            HStack(spacing: 4) {
                                if image.isPinned {
                                    Image(systemName: "pin.fill").font(.system(size: 10)).foregroundStyle(.orange)
                                }
                                Text("图片 · \(image.width) × \(image.height)").font(.system(size: 13))
                            }
                            Text(image.capturedAt, style: .time).font(.system(size: 11)).foregroundStyle(muted)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .foregroundStyle(ink).padding(.vertical, 10).padding(.leading, 10)
                .frame(maxWidth: .infinity, minHeight: 54, alignment: .leading).contentShape(Rectangle())
            }.buttonStyle(ClipboardRowButtonStyle(selected: isSelected)).help("单击复制；⌘↩ 直接粘贴")
            Button {
                switch row {
                case .text(let entry): history.togglePin(entry.id)
                case .image(let image): history.toggleImagePin(image.id)
                }
            } label: {
                Image(systemName: row.isPinned ? "pin.fill" : "pin")
                    .foregroundStyle(row.isPinned ? Color.orange : muted)
                    .frame(width: 26, height: 32)
            }
            .buttonStyle(.plain)
            .help(row.isPinned ? "取消置顶" : "会话内置顶（防止被新记录冲掉）")
            .accessibilityLabel(row.isPinned ? "取消置顶" : "置顶这条历史")
            Menu {
                if controller.canDirectPaste {
                    Button("直接粘贴") {
                        switch row {
                        case .text(let entry): _ = controller.pasteText(entry.id)
                        case .image(let image): _ = controller.pasteImage(image.id)
                        }
                    }
                }
                if case .text(let entry) = row {
                    Menu("快捷处理文字") {
                        ForEach(ClipboardTextAction.allCases) { action in
                            Button(action.title) { controller.beginProcessing(entry.id, action: action) }
                        }
                        if let ai = controller.aiAssistant {
                            Divider()
                            ForEach(BuiltInAITextAction.allCases) { aiAction in
                                Button("AI · \(aiAction.title)") { controller.beginAIProcessing(entry.id, action: aiAction) }
                            }
                            if !ai.settings.customTextActions.isEmpty {
                                Divider()
                                ForEach(ai.settings.customTextActions) { custom in
                                    Button("AI · \(custom.title)") { controller.beginCustomAIProcessing(entry.id, action: custom) }
                                }
                            }
                        }
                    }
                    Menu("设置分类") {
                        ForEach(ClipboardCategory.defaults, id: \.self) { cat in
                            Button {
                                history.setCategory(cat, source: .manual, for: entry.id)
                            } label: {
                                if entry.category == cat {
                                    Label(cat, systemImage: "checkmark")
                                } else {
                                    Text(cat)
                                }
                            }
                        }
                        if entry.category != nil {
                            Divider()
                            Button("清除分类") { history.setCategory(nil, source: nil, for: entry.id) }
                        }
                    }
                    Button("编辑文字…") { controller.beginEditing(entry.id) }
                    if controller.canSaveSnippet {
                        Button("存为常用内容…") { controller.saveToSnippets(entry.id) }
                    }
                    if controller.canSaveSnippetWithAI {
                        Button("AI 整理并存为常用内容…") { controller.saveToSnippetsWithAI(entry.id) }
                    }
                } else if case .image(let image) = row {
                    Button("另存为 PNG…") {
                        controller.dismiss()
                        history.saveImageToDisk(image)
                    }
                }
                Divider()
                Button("删除这条历史", role: .destructive) {
                    switch row {
                    case .text(let entry): history.delete(entry.id)
                    case .image(let image): history.deleteImage(image.id)
                    }
                }
            } label: {
                Image(systemName: "ellipsis.circle")
                    .foregroundStyle(muted)
                    .frame(width: 26, height: 32)
            }
            .menuStyle(.borderlessButton).fixedSize()
            .help("更多操作")
            .accessibilityLabel("更多操作")
        }.padding(.trailing, 4)
    }

    private var categoryFilterBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                categoryChip(title: "全部", value: nil)
                if history.hasUncategorizedEntries {
                    categoryChip(title: "未分类", value: "")
                }
                ForEach(history.availableCategories, id: \.self) { cat in
                    categoryChip(title: cat, value: cat)
                }
            }
            .padding(.horizontal, 18)
        }
    }

    private func categoryChip(title: String, value: String?) -> some View {
        let selected = controller.selectedCategory == value
        return Button(title) {
            controller.selectedCategory = value
        }
        .buttonStyle(.plain)
        .font(.system(size: 11, weight: selected ? .semibold : .regular))
        .padding(.horizontal, 9).padding(.vertical, 4)
        .background(selected ? Color.accentColor.opacity(0.22) : .primary.opacity(0.06), in: Capsule())
        .foregroundStyle(selected ? Color.accentColor : muted)
    }

    private var processingPreview: some View {
        let result = controller.processingResult
        let output = controller.isAIProcessing ? nil : (try? result?.get())
        return VStack(alignment: .leading, spacing: 12) {
            Text(controller.processingHeaderTitle).font(.headline)
            Text(controller.isAIActionMode ? "原记录保持不变；可编辑、复制或 ⌘↩ 直接粘贴回原输入框。" : "复制不改动历史；修改记录不写入剪贴板。URL 编码用于单个参数值，解码保留 +。")
                .font(.system(size: 12)).foregroundStyle(muted).fixedSize(horizontal: false, vertical: true)
            if controller.isAIProcessing {
                VStack(spacing: 12) {
                    ProgressView()
                    Text("正在通过 \(controller.aiAssistant?.activeProfileDisplayName ?? "大模型") 处理…")
                        .font(.system(size: 12)).foregroundStyle(muted)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .padding(16)
                .background(.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 8))
            } else if let aiError = controller.aiProcessingError {
                VStack(alignment: .leading, spacing: 10) {
                    Label(aiError, systemImage: "exclamationmark.triangle.fill")
                        .font(.system(size: 12)).foregroundStyle(.red)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 8) {
                        Button("重试") { controller.retryAIProcessing() }
                            .buttonStyle(.bordered)
                        if controller.aiAssistant?.isConfigured != true {
                            Button("前往 AI 设置") {
                                controller.dismiss()
                                controller.aiAssistant?.openAISettings()
                            }
                            .buttonStyle(.borderedProminent)
                        }
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .padding(12)
                .background(.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 8))
            } else {
                if case .failure(let error) = result {
                    Text(error.localizedDescription).font(.system(size: 12)).foregroundStyle(muted)
                }
                Group {
                    if controller.isEditingProcessing {
                        TextEditor(text: $controller.processingDraft)
                            .font(.system(size: 13, design: .monospaced)).scrollContentBackground(.hidden)
                            .accessibilityLabel("编辑处理结果")
                    } else {
                        ScrollView {
                            Text(output ?? controller.processingDraft)
                                .font(.system(size: 13, design: .monospaced)).textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
                .padding(10).background(.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 8))
                .frame(maxHeight: .infinity)
            }
            HStack(spacing: 8) {
                Button(controller.isAIProcessing ? "取消" : "返回列表") { controller.cancelProcessing() }
                    .buttonStyle(.plain).padding(.horizontal, 10).padding(.vertical, 7)
                    .background(muted.opacity(0.12), in: RoundedRectangle(cornerRadius: 6))
                Spacer()
                if !controller.isAIProcessing && controller.aiProcessingError == nil {
                    if controller.isEditingProcessing {
                        Button("保存到记录") { controller.saveProcessed() }.disabled(output == nil)
                            .buttonStyle(.plain).padding(.horizontal, 10).padding(.vertical, 7)
                            .background(muted.opacity(0.12), in: RoundedRectangle(cornerRadius: 6))
                    } else {
                        Button("编辑") { controller.isEditingProcessing = true }
                            .buttonStyle(.plain).padding(.horizontal, 10).padding(.vertical, 7)
                            .background(muted.opacity(0.12), in: RoundedRectangle(cornerRadius: 6))
                    }
                    if controller.canDirectPaste {
                        Button("粘贴") { controller.pasteProcessed() }
                            .buttonStyle(.bordered).disabled(output == nil)
                            .keyboardShortcut(.return, modifiers: .command)
                    }
                    Button("复制") { controller.copyProcessed() }
                        .buttonStyle(.borderedProminent).disabled(output == nil)
                }
            }
        }.padding(18).frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var editor: some View {
        VStack(alignment: .leading, spacing: 12) {
            TextEditor(text: $controller.draft).font(.system(size: 13))
                .scrollContentBackground(.hidden).padding(8)
                .background(.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 8))
                .accessibilityLabel("编辑历史文字")
            HStack {
                Text("\(controller.draft.utf8.count) / 65536 字节").font(.system(size: 11)).foregroundStyle(muted)
                Spacer()
                Button("取消") { controller.cancelEditing() }.buttonStyle(.plain)
                    .padding(.horizontal, 12).padding(.vertical, 6)
                    .background(muted.opacity(0.12), in: RoundedRectangle(cornerRadius: 6))
                Button("保存修改") { controller.saveEdit() }.buttonStyle(.borderedProminent)
                    .keyboardShortcut("s", modifiers: .command)
            }
            Text("只修改会话历史，保存不会改动系统剪贴板。")
                .font(.system(size: 12)).foregroundStyle(muted)
        }.padding(18)
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 8) {
            let status = controller.status.isEmpty ? history.recordingNotice ?? "" : controller.status
            if !status.isEmpty { Text(status).font(.system(size: 12)).foregroundStyle(muted).fixedSize(horizontal: false, vertical: true) }
            HStack(spacing: 10) {
                Label(history.isEnabled ? (history.archiveEnabled ? "记录中 · 保留 7 天" : "记录中 · 退出清除")
                      : (history.archiveEnabled ? "已暂停 · 保留 7 天" : "已暂停 · 退出清除"),
                      systemImage: history.isEnabled ? "record.circle" : "pause.circle")
                    .font(.system(size: 11)).foregroundStyle(muted)
                Spacer(minLength: 0)
                Button(history.isEnabled ? "暂停" : "启用记录") { if history.isEnabled { history.pause() } else { history.enable() } }
                Button("管理…") { controller.manage() }
            }.font(.system(size: 12)).buttonStyle(.plain)
        }
    }
}

private struct ClipboardRowButtonStyle: ButtonStyle {
    var selected: Bool = false
    @State private var hovering = false
    func makeBody(configuration: Configuration) -> some View {
        let opacity: Double = configuration.isPressed ? 0.14 : (selected ? 0.10 : (hovering ? 0.07 : 0.001))
        configuration.label.background(.primary.opacity(opacity), in: RoundedRectangle(cornerRadius: 8))
            .onHover { hovering = $0 }
    }
}
