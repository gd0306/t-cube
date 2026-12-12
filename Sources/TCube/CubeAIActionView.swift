import AppKit
import CubeCore
import SwiftUI

struct CubeAIActionView: View {
    @ObservedObject var controller: CubeAIActionController

    private var accentColor: Color {
        switch controller.target {
        case .builtIn(.translate): .blue
        case .builtIn(.polish): .purple
        case .builtIn(.summarize): .teal
        case .builtIn(.analyzeLog): .teal
        case .builtIn(.incidentBrief): .orange
        case .builtIn(.outline): .indigo
        case .builtIn(.extractActions): .orange
        case .captureTemplate: .green
        case .custom: .pink
        case nil: .indigo
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            headerBar
            Divider().opacity(0.45)
            contentArea
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            if let status = controller.statusMessage, !status.isEmpty {
                statusBanner(status)
            }
            if showsFooter {
                Divider().opacity(0.45)
                footerBar
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var showsFooter: Bool {
        switch controller.phase {
        case .readyText, .readyTemplate, .awaitingInput:
            true
        default:
            false
        }
    }

    private var headerBar: some View {
        ZStack {
            ClipboardQuickDragRegion()
            HStack(spacing: 8) {
                Image(systemName: controller.actionSymbol)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 24, height: 24)
                    .background(accentColor.gradient, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .allowsHitTesting(false)

                Text(controller.actionTitle)
                    .font(.system(size: 13, weight: .semibold))
                    .lineLimit(1)
                    .allowsHitTesting(false)

                if !controller.activeProfileBadge.isEmpty {
                    Text(controller.activeProfileBadge)
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .frame(maxWidth: 116)
                        .layoutPriority(1)
                        .background(.primary.opacity(0.08), in: Capsule())
                        .lineLimit(1)
                        .allowsHitTesting(false)
                }

                Spacer(minLength: 4)

                Button {
                    controller.regenerate()
                } label: {
                    Image(systemName: "arrow.clockwise")
                        .font(.system(size: 12, weight: .medium))
                        .frame(width: 24, height: 24)
                }
                .buttonStyle(.borderless)
                .disabled(!controller.canRegenerate)
                .help("基于当前原文重新生成")
                .accessibilityLabel("重新生成")

                Button {
                    controller.dismiss()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 24, height: 24)
                }
                .buttonStyle(.borderless)
                .help("关闭（Esc）")
                .accessibilityLabel("关闭")
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
        }
        .frame(height: 44)
    }

    @ViewBuilder
    private var contentArea: some View {
        switch controller.phase {
        case .idle:
            Color.clear

        case .notConfigured:
            centeredPrompt(
                symbol: "sparkles",
                tint: .indigo,
                title: "尚未配置 AI 助手",
                message: "请先在「设置 → AI 助手」配置模型接口与 API Key（或本地 Ollama），配置后即可一键使用立方体 AI 动作。",
                buttonTitle: "打开 AI 助手设置"
            ) {
                controller.openAISettings()
            }

        case .missingCustomAction:
            centeredPrompt(
                symbol: "exclamationmark.triangle.fill",
                tint: .orange,
                title: "未找到对应的自定义指令",
                message: "该槽位绑定的自定义 AI 指令可能已被删除，或尚未在本机配置。",
                buttonTitle: "前往 AI 助手配置"
            ) {
                controller.openAISettings()
            }

        case .awaitingInput:
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 6) {
                    Text(controller.requiresSourceReview ? "发送前请移除密钥等敏感信息" : "输入或粘贴需要处理的原文")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button("重读剪贴板") {
                        controller.rereadClipboardAndRun()
                    }
                    .buttonStyle(.borderless)
                    .font(.system(size: 11, weight: .medium))
                }
                if controller.sourceWasTruncated {
                    Text("原文过长，已截取前 \(CubeAIActionController.maxSourceCharacters) 个字符。")
                        .font(.caption).foregroundStyle(.secondary)
                }
                editorBox(text: $controller.sourceText, placeholder: "当前剪贴板无纯文本，可在此粘贴（⌘V）或输入内容后点击运行…")
            }
            .padding(14)

        case .confirmingSensitive:
            VStack(alignment: .leading, spacing: 12) {
                sourceSection
                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 8) {
                        Image(systemName: "exclamationmark.shield.fill")
                            .font(.system(size: 16))
                            .foregroundStyle(.orange)
                        Text("检测到疑似密钥、私钥或敏感凭证")
                            .font(.system(size: 13, weight: .semibold))
                    }
                    Text("为避免意外上传敏感信息，已暂停自动发送给大模型。确认无敏感内容后可点击「仍然运行」。")
                        .font(.system(size: 12))
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 8) {
                        Button("仍然运行") {
                            controller.confirmSensitiveAndRun()
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(.orange)
                        .controlSize(.small)

                        Button("取消") {
                            controller.cancelSensitiveConfirmation()
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                    }
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(Color.orange.opacity(0.35), lineWidth: 1)
                )
                Spacer(minLength: 0)
            }
            .padding(14)

        case .loading:
            VStack(spacing: 0) {
                sourceSection
                    .padding(.horizontal, 14)
                    .padding(.top, 12)
                Spacer()
                VStack(spacing: 12) {
                    ProgressView()
                        .controlSize(.regular)
                    Text("正在执行「\(controller.actionTitle)」…")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(.secondary)
                    Button("取消") {
                        controller.cancelGeneration()
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
                Spacer()
            }

        case .failed(let errorMessage):
            VStack(alignment: .leading, spacing: 12) {
                sourceSection
                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 8) {
                        Image(systemName: "xmark.octagon.fill")
                            .foregroundStyle(.red)
                        Text("执行失败")
                            .font(.system(size: 13, weight: .semibold))
                    }
                    Text(errorMessage)
                        .font(.system(size: 12))
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                    HStack(spacing: 8) {
                        Button("重试") {
                            controller.regenerate()
                        }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)

                        Button("AI 助手设置") {
                            controller.openAISettings()
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                    }
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.red.opacity(0.09), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                Spacer(minLength: 0)
            }
            .padding(14)

        case .readyText:
            VStack(alignment: .leading, spacing: 10) {
                sourceSection
                editorBox(text: $controller.resultText, placeholder: "")
            }
            .padding(14)

        case .readyTemplate:
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    sourceSection
                    templateEditorForm
                }
                .padding(14)
            }
        }
    }

    @ViewBuilder
    private var sourceSection: some View {
        if !controller.sourceText.isEmpty || controller.isSourceExpanded {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Button {
                        withAnimation(.easeInOut(duration: 0.16)) {
                            controller.isSourceExpanded.toggle()
                        }
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: controller.isSourceExpanded ? "chevron.down" : "chevron.right")
                                .font(.system(size: 10, weight: .semibold))
                                .foregroundStyle(.secondary)
                            Text(controller.isSourceExpanded ? "原文" : "原文：\(controller.sourceSingleLinePreview)")
                                .font(.system(size: 11))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.tail)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)

                    Text("\(controller.sourceText.count) 字")
                        .font(.system(size: 10).monospacedDigit())
                        .foregroundStyle(.tertiary)

                    if controller.sourceWasTruncated {
                        Text("仅前 12,000 字")
                            .font(.system(size: 10, weight: .medium))
                            .foregroundStyle(.orange)
                    }
                }

                if controller.isSourceExpanded {
                    editorBox(text: $controller.sourceText, placeholder: "输入或粘贴原文…")
                        .frame(height: 86)
                    HStack(spacing: 8) {
                        Button("重读剪贴板") {
                            controller.rereadClipboardAndRun()
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)

                        Spacer()

                        Button("用此原文重新生成") {
                            controller.runFromEditedSource()
                        }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)
                        .disabled(controller.phase == .loading)
                    }
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(.primary.opacity(0.045), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        }
    }

    private var templateEditorForm: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("标题").font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
                    TextField("模板名称", text: $controller.draftTitle)
                        .textFieldStyle(.roundedBorder)
                        .font(.system(size: 12))
                }
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 4) {
                        Text("分组").font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
                        if !controller.library.groups.isEmpty {
                            Menu {
                                ForEach(controller.library.groups, id: \.self) { existing in
                                    Button(existing) { controller.draftGroup = existing }
                                }
                            } label: {
                                Image(systemName: "chevron.down.circle")
                                    .font(.system(size: 10))
                                    .foregroundStyle(.secondary)
                            }
                            .menuStyle(.borderlessButton)
                            .fixedSize()
                        }
                    }
                    TextField("可选分组", text: $controller.draftGroup)
                        .textFieldStyle(.roundedBorder)
                        .font(.system(size: 12))
                }
                .frame(width: 136)
            }

            HStack(spacing: 8) {
                Toggle("作为 {{变量}} 模板", isOn: $controller.draftIsTemplate)
                    .toggleStyle(.checkbox)
                    .font(.system(size: 12))
                Spacer()
                if !controller.detectedTemplateVariables.isEmpty {
                    Text("变量：\(controller.detectedTemplateVariables.joined(separator: " · "))")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                } else if controller.hasBuiltInTemplateVariables {
                    Text("含内置日期/剪贴板变量")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(.secondary)
                }
            }

            VStack(alignment: .leading, spacing: 4) {
                Text("正文").font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
                editorBox(text: $controller.draftBody, placeholder: "输入模板正文，支持 {{变量名}} 占位符…")
                    .frame(minHeight: 132)
            }

            if !controller.draftFields.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("结构化字段").font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
                        Spacer()
                        Button {
                            controller.addDraftField()
                        } label: {
                            Label("添加字段", systemImage: "plus")
                                .font(.system(size: 11))
                        }
                        .buttonStyle(.borderless)
                    }
                    ForEach($controller.draftFields) { $field in
                        HStack(spacing: 6) {
                            TextField("字段名", text: $field.label)
                                .textFieldStyle(.roundedBorder)
                                .font(.system(size: 11))
                                .frame(width: 96)
                            TextField("内容", text: $field.value)
                                .textFieldStyle(.roundedBorder)
                                .font(.system(size: 11))
                            Button {
                                controller.removeDraftField(id: field.id)
                            } label: {
                                Image(systemName: "minus.circle")
                                    .foregroundStyle(.secondary)
                            }
                            .buttonStyle(.borderless)
                        }
                    }
                }
            }
        }
    }

    private func editorBox(text: Binding<String>, placeholder: String) -> some View {
        ZStack(alignment: .topLeading) {
            TextEditor(text: text)
                .font(.system(size: 13))
                .scrollContentBackground(.hidden)
                .padding(.horizontal, 6)
                .padding(.vertical, 6)
            if text.wrappedValue.isEmpty && !placeholder.isEmpty {
                Text(placeholder)
                    .font(.system(size: 12))
                    .foregroundStyle(.tertiary)
                    .padding(.horizontal, 11)
                    .padding(.vertical, 9)
                    .allowsHitTesting(false)
            }
        }
        .background(.primary.opacity(controller.isDark ? 0.08 : 0.045), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(.primary.opacity(0.12), lineWidth: 1)
        )
    }

    private func statusBanner(_ message: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "info.circle.fill")
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
            Text(message)
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 6)
        .background(.primary.opacity(0.05))
    }

    @ViewBuilder
    private var footerBar: some View {
        HStack(spacing: 8) {
            switch controller.phase {
            case .awaitingInput:
                Text("支持 ⌘V 粘贴 · ⌘↩ 运行")
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                Spacer()
                Button("执行 \(controller.actionTitle)") {
                    controller.runFromEditedSource()
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
                .disabled(controller.sourceText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

            case .readyText:
                Button("存为常用内容") {
                    controller.saveResultAsSnippet()
                }
                .buttonStyle(.bordered)
                .controlSize(.small)

                Spacer()

                Button("复制") {
                    controller.copyResult()
                }
                .buttonStyle(.bordered)
                .controlSize(.small)

                Button("粘贴 ⌘↩") {
                    controller.pasteResult()
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)

            case .readyTemplate:
                Button("在完整库中编辑") {
                    controller.openDraftInFullEditor()
                }
                .buttonStyle(.bordered)
                .controlSize(.small)

                Spacer()

                Button("保存入库 ⌘↩") {
                    controller.saveTemplateToLibrary()
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)

            default:
                EmptyView()
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }

    private func centeredPrompt(
        symbol: String,
        tint: Color,
        title: String,
        message: String,
        buttonTitle: String,
        action: @escaping () -> Void
    ) -> some View {
        VStack(spacing: 12) {
            Spacer()
            Image(systemName: symbol)
                .font(.system(size: 26))
                .foregroundStyle(tint)
            Text(title)
                .font(.system(size: 14, weight: .semibold))
            Text(message)
                .font(.system(size: 12))
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 24)
            Button(buttonTitle, action: action)
                .buttonStyle(.borderedProminent)
                .controlSize(.regular)
            Spacer()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
