import AppKit
import CubeCore
import SwiftUI
import UniformTypeIdentifiers

struct WeeklyDigestView: View {
    @ObservedObject var aiAssistant: AIAssistantModel
    let useText: (String, Bool) -> Void
    let saveAsSnippet: (String) -> Void

    @State private var selectedDigestID: UUID?
    @State private var preview: DigestPreview?
    @State private var retryWeek: CalendarWeekRange?
    @State private var isGenerating = false
    @State private var generatingLabel = ""
    @State private var errorMessage: String?
    @State private var includeSnippetOverview = false
    @State private var generateTask: Task<Void, Never>?
    @State private var confirmingDelete: WeeklyDigestRecord?

    private var selectedDigest: WeeklyDigestRecord? {
        aiAssistant.digests.first(where: { $0.id == selectedDigestID }) ?? aiAssistant.digests.first
    }

    var body: some View {
        VStack(spacing: 0) {
            topBar
            Divider()
            HStack(spacing: 0) {
                digestSidebar
                Divider()
                digestDetail
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            Divider()
            HStack {
                Text(errorMessage ?? aiAssistant.digestError ?? (aiAssistant.digestStatus.isEmpty ? "每周汇总仅保存在本机，随时可复制或导出 Markdown。" : aiAssistant.digestStatus))
                    .font(InterfaceTypography.detail)
                    .foregroundStyle(errorMessage != nil || aiAssistant.digestError != nil ? Color.red : Color.secondary)
                Spacer()
                if let retryWeek, !isGenerating {
                    Button("重新预览") { triggerGeneration(for: retryWeek) }.buttonStyle(.link)
                }
            }
            .padding(.horizontal, 22).padding(.vertical, 10)
        }
        .background(Color(nsColor: .windowBackgroundColor))
        .frame(minWidth: 800, idealWidth: 900, minHeight: 520, idealHeight: 620)
        .onAppear {
            selectedDigestID = selectedDigest?.id
        }
        .onChange(of: aiAssistant.digests.map(\.id)) { _, ids in
            if let selectedDigestID, !ids.contains(selectedDigestID) {
                self.selectedDigestID = ids.first
            } else if selectedDigestID == nil {
                selectedDigestID = ids.first
            }
        }
        .confirmationDialog("删除「\(confirmingDelete?.weekRange.displayLabel ?? "")」周报？", isPresented: Binding(
            get: { confirmingDelete != nil },
            set: { if !$0 { confirmingDelete = nil } }
        ), titleVisibility: .visible) {
            Button("删除周报", role: .destructive) {
                if let target = confirmingDelete {
                    aiAssistant.deleteDigest(target.id)
                }
                confirmingDelete = nil
            }
            Button("取消", role: .cancel) { confirmingDelete = nil }
        } message: {
            Text("删除后无法撤销。")
        }
        .alert("确认生成每周汇总", isPresented: Binding(
            get: { preview != nil }, set: { if !$0 { preview = nil } }
        ), presenting: preview) { item in
            Button("取消", role: .cancel) {}
            Button("发送并生成") { generate(item) }
        } message: { item in
            Text(previewText(item))
        }
        .onDisappear {
            generateTask?.cancel()
            isGenerating = false
            preview = nil
        }
    }

    private var topBar: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("每周汇总").font(.headline)
                    Text("按自然周汇总本机剪贴板记录与常用内容变更。")
                        .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                }
                Spacer()
                if isGenerating {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(generatingLabel).font(InterfaceTypography.detail).foregroundStyle(.secondary)
                        Button("取消") {
                            generateTask?.cancel()
                            generateTask = nil
                            isGenerating = false
                            aiAssistant.digestStatus = "已取消生成。"
                        }.buttonStyle(.bordered)
                    }
                } else {
                    Toggle("附带常用内容总览", isOn: $includeSnippetOverview)
                        .toggleStyle(.checkbox)
                        .font(InterfaceTypography.detail)
                        .help("当本周没有常用内容新增/更新时，附带常用内容标题总览给模型参考")

                    Menu {
                        Button("生成本周汇总（\(CalendarWeekRange.current().shortLabel)）") {
                            triggerGeneration(for: CalendarWeekRange.current())
                        }
                        Button("生成上周汇总（\(CalendarWeekRange.previous().shortLabel)）") {
                            triggerGeneration(for: CalendarWeekRange.previous())
                        }
                    } label: {
                        Label("预览汇总", systemImage: "sparkles")
                    } primaryAction: {
                        triggerGeneration(for: CalendarWeekRange.current())
                    }
                    .fixedSize()
                }
            }

            if !aiAssistant.settings.clipboardArchiveEnabled {
                HStack(spacing: 8) {
                    Image(systemName: "info.circle").foregroundStyle(.secondary)
                    Text("当前未开启「剪贴板本地 7 天归档」，汇总仅覆盖本次运行中的剪贴板与常用内容。")
                        .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                    Spacer()
                    Button("前往开启") { aiAssistant.openAISettings() }
                        .buttonStyle(.link)
                        .font(InterfaceTypography.detail)
                }
                .padding(.horizontal, 10).padding(.vertical, 6)
                .background(.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 8))
            }

            if let reminderWeek = aiAssistant.pendingReminderWeek, !isGenerating {
                HStack(spacing: 10) {
                    Image(systemName: "bell.badge.fill").foregroundStyle(Color.accentColor)
                    Text("\(reminderWeek.displayLabel) 周报已到汇总时间，点击即可生成。")
                        .font(.callout)
                    Spacer()
                    Button("本周不再提醒") { aiAssistant.dismissReminder() }
                        .buttonStyle(.bordered).controlSize(.small)
                    Button("预览汇总") { triggerGeneration(for: reminderWeek) }
                        .buttonStyle(.borderedProminent).controlSize(.small)
                }
                .padding(.horizontal, 12).padding(.vertical, 8)
                .background(Color.accentColor.opacity(0.10), in: RoundedRectangle(cornerRadius: 8))
            }
        }
        .padding(.horizontal, 22).padding(.vertical, 12)
    }

    private var digestSidebar: some View {
        VStack(spacing: 0) {
            if aiAssistant.digests.isEmpty {
                VStack(spacing: 10) {
                    Image(systemName: "doc.text.magnifyingglass")
                        .font(.system(size: 32)).foregroundStyle(.tertiary)
                    Text("还没有周报记录").font(.callout).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                List(selection: $selectedDigestID) {
                    ForEach(aiAssistant.digests) { record in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(record.weekRange.shortLabel)
                                .font(.callout.weight(.medium))
                            Text("\(record.clipboardItemCount) 条剪贴板 · \(record.snippetItemCount) 条常用")
                                .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                            Text(record.generatedAt, style: .date)
                                .font(.caption2).foregroundStyle(.tertiary)
                        }
                        .padding(.vertical, 4)
                        .tag(record.id)
                    }
                }
                .listStyle(.sidebar)
            }
            Divider()
            HStack {
                Text("共 \(aiAssistant.digests.count) / \(WeeklyDigestStore.maximumRecordCount) 期")
                    .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                Spacer()
            }
            .padding(.horizontal, 14).padding(.vertical, 10)
        }
        .frame(width: 240)
    }

    @ViewBuilder
    private var digestDetail: some View {
        if let digest = selectedDigest {
            let isExpired = digest.weekRange.isArchiveExpired()
            VStack(alignment: .leading, spacing: 14) {
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("\(digest.weekRange.displayLabel) 每周汇总")
                            .font(InterfaceTypography.title)
                        HStack(spacing: 10) {
                            Text("剪贴板 \(digest.clipboardItemCount) 条")
                            Text("·")
                            Text("常用内容 \(digest.snippetItemCount) 条")
                            if digest.skippedSensitiveCount > 0 {
                                Text("·")
                                Text("已跳过敏感 \(digest.skippedSensitiveCount) 条")
                            }
                            Text("·")
                            Text("\(digest.profileName) (\(digest.model))")
                        }
                        .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                    }
                    Spacer()
                }

                HStack(spacing: 8) {
                    Button("复制全文", systemImage: "doc.on.doc") {
                        useText(digest.summaryMarkdown, false)
                    }
                    .buttonStyle(.borderedProminent)

                    Button("存为常用内容", systemImage: "plus") {
                        saveAsSnippet(digest.summaryMarkdown)
                    }

                    Button("导出 Markdown…", systemImage: "square.and.arrow.up") {
                        exportMarkdown(digest)
                    }

                    Button("重新生成", systemImage: "arrow.clockwise") {
                        triggerGeneration(for: digest.weekRange)
                    }
                    .disabled(isGenerating || isExpired)
                    .help(isExpired ? "该周剪贴板归档已超过 7 天过期，无法重新生成" : "用当前模型重新汇总该周内容")

                    Spacer()

                    Button("删除", systemImage: "trash", role: .destructive) {
                        confirmingDelete = digest
                    }
                }

                Divider()

                ScrollView {
                    MarkdownDigestRenderer(markdown: digest.summaryMarkdown)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.bottom, 16)
                }
            }
            .padding(24)
        } else {
            VStack(spacing: 14) {
                Image(systemName: "sparkles.rectangle.stack")
                    .font(.system(size: 42, weight: .light)).foregroundStyle(.secondary)
                Text("生成你的第一份每周汇总").font(.title3.weight(.medium))
                Text("整理本周剪贴板与常用内容中的关键资料、主题与待办事项。\n结果保存在本机，可随时回顾或导出。")
                    .font(.callout).foregroundStyle(.secondary).multilineTextAlignment(.center)
                if !aiAssistant.isConfigured {
                    Button("先前往设置配置大模型") { aiAssistant.openAISettings() }
                        .buttonStyle(.borderedProminent)
                } else {
                    Button("预览本周汇总", systemImage: "sparkles") {
                        triggerGeneration(for: CalendarWeekRange.current())
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(isGenerating)
                }
            }
            .padding(32)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func triggerGeneration(for week: CalendarWeekRange) {
        guard aiAssistant.isConfigured else {
            errorMessage = AIError.notConfigured.localizedDescription
            aiAssistant.openAISettings()
            return
        }
        guard let item = aiAssistant.digestPreview(for: week, includeSnippetOverview: includeSnippetOverview) else { return }
        guard !item.source.isEmpty else {
            errorMessage = "该周暂无可汇总的记录。"
            retryWeek = week
            return
        }
        preview = item
    }

    private func previewText(_ item: DigestPreview) -> String {
        let source = item.source
        let host = URLComponents(string: item.profile.baseURL)?.host ?? ""
        let location = item.profile.isLoopbackEndpoint ? "本机" : "远端"
        return """
        \(source.week.displayLabel)
        剪贴板 \(source.clipboardItemCount) 条 · 常用内容 \(source.snippetItemCount) 条
        将发给\(location)模型 \(item.profile.model)（\(host)）。
        """
    }

    private func generate(_ item: DigestPreview) {
        let week = item.source.week
        generateTask?.cancel()
        errorMessage = nil
        retryWeek = nil
        isGenerating = true
        generatingLabel = "正在汇总 \(week.shortLabel)…"
        let includeOverview = includeSnippetOverview
        generateTask = Task {
            let result = await aiAssistant.generateWeeklyDigest(for: week, includeSnippetOverview: includeOverview, preview: item)
            guard !Task.isCancelled else { return }
            isGenerating = false
            generateTask = nil
            switch result {
            case .success(let record):
                selectedDigestID = record.id
                errorMessage = nil
            case .failure(let error):
                if error != .cancelled {
                    retryWeek = week
                    errorMessage = error.localizedDescription
                }
            }
        }
    }

    private func exportMarkdown(_ digest: WeeklyDigestRecord) {
        let panel = NSSavePanel()
        panel.title = "导出每周汇总 Markdown"
        panel.allowedContentTypes = [UTType(filenameExtension: "md") ?? .plainText]
        panel.nameFieldStringValue = "T-Cube-Weekly-\(digest.weekKey).md"
        NSApp.activate(ignoringOtherApps: true)
        guard panel.runModal() == .OK, let url = panel.url else { return }
        let header = "# T-Cube 每周汇总（\(digest.weekRange.displayLabel)）\n\n"
        do {
            try Data((header + digest.summaryMarkdown).utf8).write(to: url, options: .atomic)
            aiAssistant.digestStatus = "已导出周报到 \(url.lastPathComponent)。"
        } catch {
            errorMessage = "导出失败：\(error.localizedDescription)"
        }
    }
}

private struct MarkdownDigestRenderer: View {
    let markdown: String

    var body: some View {
        let lines = markdown.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                let trimmed = line.trimmingCharacters(in: .whitespaces)
                if trimmed.isEmpty {
                    Spacer().frame(height: 2)
                } else if trimmed.hasPrefix("### ") {
                    Text(String(trimmed.dropFirst(4)))
                        .font(.system(size: 14, weight: .semibold))
                        .padding(.top, 6)
                } else if trimmed.hasPrefix("## ") {
                    Text(String(trimmed.dropFirst(3)))
                        .font(.system(size: 16, weight: .semibold))
                        .padding(.top, 10)
                } else if trimmed.hasPrefix("# ") {
                    Text(String(trimmed.dropFirst(2)))
                        .font(.system(size: 18, weight: .bold))
                        .padding(.top, 10)
                } else if trimmed.hasPrefix("- ") || trimmed.hasPrefix("* ") {
                    HStack(alignment: .top, spacing: 8) {
                        Text("•").foregroundStyle(.secondary)
                        inlineMarkdownText(String(trimmed.dropFirst(2)))
                    }
                    .padding(.leading, 6)
                } else {
                    inlineMarkdownText(trimmed)
                }
            }
        }
        .textSelection(.enabled)
    }

    private func inlineMarkdownText(_ raw: String) -> Text {
        if let attributed = try? AttributedString(markdown: raw, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) {
            return Text(attributed).font(.system(size: 13.5))
        }
        return Text(raw).font(.system(size: 13.5))
    }
}
