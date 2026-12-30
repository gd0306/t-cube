import CubeCore
import SwiftUI

struct SnippetAICategorizeSheet: View {
    @ObservedObject var library: SnippetLibraryModel
    @ObservedObject var aiAssistant: AIAssistantModel
    @Environment(\.dismiss) private var dismiss

    @State private var onlyUngrouped = true
    @State private var isLoading = false
    @State private var errorMessage: String?
    @State private var skippedSensitiveCount = 0
    @State private var rows: [EditableSuggestion] = []
    @State private var fetchTask: Task<Void, Never>?

    private struct EditableSuggestion: Identifiable {
        let id: UUID
        let title: String
        let currentGroup: String
        var suggestedGroup: String
        var isSelected: Bool
    }

    private var selectedCount: Int {
        rows.filter { $0.isSelected && !$0.suggestedGroup.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }.count
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text("AI 整理常用内容分组").font(InterfaceTypography.title)
                    Text("AI 仅给出分组建议，勾选确认后才会修改本地内容库。")
                        .font(.callout).foregroundStyle(.secondary)
                }
                Spacer()
                if !aiAssistant.isConfigured {
                    Button("前往 AI 设置") {
                        dismiss()
                        aiAssistant.openAISettings()
                    }
                    .buttonStyle(.borderedProminent)
                }
            }

            HStack(spacing: 12) {
                Picker("整理范围", selection: $onlyUngrouped) {
                    Text("仅未分组内容").tag(true)
                    Text("重新评估全部内容").tag(false)
                }
                .pickerStyle(.segmented)
                .frame(width: 280)
                .disabled(isLoading)

                Button(isLoading ? "正在分析…" : "生成分组建议", systemImage: "sparkles") {
                    fetchSuggestions()
                }
                .buttonStyle(.borderedProminent)
                .disabled(isLoading || library.items.isEmpty)

                if isLoading {
                    Button("取消") {
                        fetchTask?.cancel()
                        fetchTask = nil
                        isLoading = false
                    }
                }
                Spacer()
            }

            if skippedSensitiveCount > 0 {
                Label("已自动跳过 \(skippedSensitiveCount) 条疑似含密钥/令牌的敏感内容。", systemImage: "lock.shield")
                    .font(InterfaceTypography.detail).foregroundStyle(.secondary)
            }

            if let errorMessage {
                Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
                    .font(.callout).foregroundStyle(.red)
            }

            Divider()

            Group {
                if isLoading {
                    VStack(spacing: 10) {
                        ProgressView()
                        Text("正在通过 \(aiAssistant.activeProfileDisplayName) 分析分组…")
                            .font(.callout).foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if rows.isEmpty {
                    VStack(spacing: 8) {
                        Image(systemName: "folder.badge.questionmark").font(.system(size: 32)).foregroundStyle(.secondary)
                        Text(errorMessage == nil ? "点击上方「生成分组建议」预览整理方案" : "暂无可应用的分组建议")
                            .font(.callout).foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    List {
                        ForEach($rows) { $row in
                            HStack(spacing: 12) {
                                Toggle("", isOn: $row.isSelected)
                                    .labelsHidden()
                                    .toggleStyle(.checkbox)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(row.title).font(.callout.weight(.medium)).lineLimit(1)
                                    Text("原分组：\(row.currentGroup.isEmpty ? "未分组" : row.currentGroup)")
                                        .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                                }
                                .frame(minWidth: 180, maxWidth: .infinity, alignment: .leading)
                                Image(systemName: "arrow.right").foregroundStyle(.secondary)
                                TextField("建议分组", text: $row.suggestedGroup)
                                    .textFieldStyle(.roundedBorder)
                                    .frame(width: 170)
                            }
                            .padding(.vertical, 4)
                        }
                    }
                    .listStyle(.inset)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            HStack {
                if !rows.isEmpty {
                    Button("全选") { for i in rows.indices { rows[i].isSelected = true } }
                    Button("全不选") { for i in rows.indices { rows[i].isSelected = false } }
                }
                Spacer()
                Button("关闭") {
                    fetchTask?.cancel()
                    dismiss()
                }.keyboardShortcut(.cancelAction)
                Button("应用所选分组（\(selectedCount)）") {
                    var updates: [UUID: String] = [:]
                    for row in rows where row.isSelected {
                        let trimmed = row.suggestedGroup.trimmingCharacters(in: .whitespacesAndNewlines)
                        if !trimmed.isEmpty {
                            updates[row.id] = trimmed
                        }
                    }
                    _ = aiAssistant.applySnippetGroupSuggestions(updates)
                    dismiss()
                }
                .buttonStyle(.borderedProminent)
                .disabled(selectedCount == 0 || isLoading)
            }
        }
        .padding(24)
        .frame(width: 660, height: 520)
        .onDisappear { fetchTask?.cancel() }
    }

    private func fetchSuggestions() {
        guard aiAssistant.isConfigured else {
            errorMessage = AIError.notConfigured.localizedDescription
            return
        }
        fetchTask?.cancel()
        isLoading = true
        errorMessage = nil
        rows = []
        skippedSensitiveCount = 0
        let scope = onlyUngrouped
        fetchTask = Task {
            let result = await aiAssistant.suggestSnippetGroups(onlyUngrouped: scope)
            guard !Task.isCancelled else { return }
            isLoading = false
            fetchTask = nil
            switch result {
            case .success(let preview):
                skippedSensitiveCount = preview.skippedSensitiveCount
                rows = preview.suggestions.map { suggestion in
                    let isUnchanged = suggestion.currentGroup == suggestion.suggestedGroup
                    return EditableSuggestion(
                        id: suggestion.id,
                        title: suggestion.title,
                        currentGroup: suggestion.currentGroup,
                        suggestedGroup: suggestion.suggestedGroup,
                        isSelected: !isUnchanged
                    )
                }
                if rows.isEmpty {
                    errorMessage = scope ? "当前没有未分组的普通内容需要整理。" : "未收到有效的分组建议。"
                }
            case .failure(let error):
                if error != .cancelled {
                    errorMessage = error.localizedDescription
                }
            }
        }
    }
}
