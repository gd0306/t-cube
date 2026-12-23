import CubeCore
import SwiftUI

struct VoiceCommandHUDView: View {
    @ObservedObject var controller: VoiceCommandController

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            switch controller.phase {
            case .idle:
                EmptyView()

            case .requestingPermission:
                headerRow(icon: "mic.fill", tint: .accentColor, title: "正在启动语音输入…", showClose: true)
                Text("首次使用请在系统弹窗中允许麦克风与语音识别权限。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)

            case .listening(let transcript, let level, let autoCommitProgress):
                HStack(spacing: 8) {
                    Image(systemName: "mic.fill")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(.red)
                    Text(autoCommitProgress > 0 ? "即将自动执行…" : "正在聆听…")
                        .font(.system(size: 13, weight: .semibold))
                    Spacer()
                    AudioLevelBars(level: level)
                }
                Text(transcript.isEmpty ? "请说出指令，如“打开运维面”“中英互译”“打开剪贴板”" : transcript)
                    .font(.system(size: 13))
                    .foregroundStyle(transcript.isEmpty ? .secondary : .primary)
                    .lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let prediction = controller.clipboardPrediction {
                    clipboardPredictionBar(prediction)
                }
                if autoCommitProgress > 0 {
                    ProgressView(value: autoCommitProgress)
                        .progressViewStyle(.linear)
                        .tint(.accentColor)
                }
                HStack {
                    Text(controller.autoSubmitEnabled
                        ? "停顿约 2 秒自动执行 · 回车立即执行 · Esc 取消"
                        : "说完直接按回车执行 · Esc 取消")
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button("执行 ↩") { controller.finishListening() }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.mini)
                }

            case .routing(let transcript):
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("AI 正在理解指令…")
                        .font(.system(size: 13, weight: .semibold))
                    Spacer()
                    closeButton
                }
                Text("“\(transcript)”")
                    .font(.system(size: 12.5))
                    .foregroundStyle(.secondary)
                    .lineLimit(2)

            case .executed(let summary, let transcript):
                headerRow(icon: "checkmark.circle.fill", tint: .green, title: summary, showClose: false)
                Text("“\(transcript)”")
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                    .lineLimit(2)

            case .needsAIConfig(let transcript):
                headerRow(icon: "sparkles", tint: .orange, title: "需要配置 AI 模型", showClose: true)
                Text("未本地匹配“\(transcript)”。配置 AI 模型后可理解自然语言并口述处理剪贴板。")
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                HStack {
                    Spacer()
                    Button("打开 AI 设置") { controller.openAISettings() }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)
                }

            case .permissionDenied(let message, let url):
                headerRow(icon: "mic.slash.fill", tint: .orange, title: "需要语音权限", showClose: true)
                Text(message)
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                HStack {
                    Spacer()
                    if let url {
                        Button("打开系统设置") { controller.openPrivacySettings(url) }
                            .buttonStyle(.borderedProminent)
                            .controlSize(.small)
                    }
                }

            case .error(let message):
                headerRow(icon: "exclamationmark.triangle.fill", tint: .orange, title: "未能执行指令", showClose: true)
                Text(message)
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func clipboardPredictionBar(_ prediction: VoiceClipboardPrediction) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 5) {
                Image(systemName: prediction.isSensitive ? "lock.shield" : "doc.on.clipboard")
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(prediction.isSensitive ? .orange : .secondary)
                Text("剪贴板 · \(prediction.categoryBadge)")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(prediction.isSensitive ? .orange : .secondary)
                if let preview = prediction.previewText {
                    Text(preview)
                        .font(.system(size: 10.5))
                        .foregroundStyle(.tertiary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                } else if prediction.isSensitive {
                    Text("已隐藏原文，执行前会确认")
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }

            HStack(spacing: 6) {
                ForEach(prediction.suggestions) { suggestion in
                    Button {
                        controller.executeSuggestion(suggestion)
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: suggestion.symbol)
                                .font(.system(size: 10.5, weight: .medium))
                            Text(suggestion.title)
                                .font(.system(size: 11, weight: .medium))
                                .lineLimit(1)
                        }
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(.primary.opacity(0.08), in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .help("可直接说出“\(suggestion.title)”或点击立即执行")
                }
            }
        }
        .padding(.top, 2)
    }

    private func headerRow(icon: String, tint: Color, title: String, showClose: Bool) -> some View {
        HStack(spacing: 7) {
            Image(systemName: icon)
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(tint)
            Text(title)
                .font(.system(size: 13, weight: .semibold))
                .lineLimit(1)
            Spacer(minLength: 4)
            if showClose {
                closeButton
            }
        }
    }

    private var closeButton: some View {
        Button {
            controller.cancelListening()
        } label: {
            Image(systemName: "xmark")
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(.secondary)
                .frame(width: 20, height: 20)
                .background(.primary.opacity(0.08), in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("关闭语音面板")
    }
}

private struct AudioLevelBars: View {
    let level: Float
    private let multipliers: [CGFloat] = [0.45, 0.8, 1.0, 0.72, 0.5]

    var body: some View {
        HStack(spacing: 3) {
            ForEach(0..<multipliers.count, id: \.self) { index in
                let clamped = CGFloat(min(1, max(0.08, level)))
                let height = 5 + clamped * 15 * multipliers[index]
                Capsule()
                    .fill(Color.red.opacity(0.85))
                    .frame(width: 3, height: height)
                    .animation(.easeOut(duration: 0.08), value: level)
            }
        }
        .frame(height: 20)
    }
}
