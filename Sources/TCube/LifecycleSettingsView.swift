import AppKit
import SwiftUI

struct LifecycleSettingsView: View {
    @ObservedObject var controller: LifecycleController
    var collectibles: CollectibleModel? = nil
    var openReleaseGuide: (() -> Void)? = nil

    var body: some View {
        Form {
            Section("启动") {
                Toggle("登录时启动 T-Cube", isOn: Binding(
                    get: { controller.loginEnabled },
                    set: { controller.setLoginEnabled($0) }
                ))
                Text(controller.loginStatusDescription)
                    .font(.callout).foregroundStyle(.secondary)
                if let error = controller.loginError {
                    Text(error).foregroundStyle(.red).textSelection(.enabled)
                }
                Button("打开系统登录项设置…") { controller.openLoginSettings() }
            }
            if !controller.updatesAvailable {
                if let updater = controller.effectiveInAppUpdater {
                    InAppUpdateSettingsView(updater: updater)
                } else {
                    ReleaseReminderSettingsView(model: controller.reminder, check: controller.checkForUpdates, openReleases: controller.openReleases)
                }
            } else {
                Section("软件更新") {
                    Toggle("自动检查新版本", isOn: Binding(
                        get: { controller.automaticallyChecksForUpdates },
                        set: { controller.setAutomaticallyChecksForUpdates($0) }
                    ))
                    .disabled(!controller.updatesAvailable)
                    Text("新版本安装前会显示提示，并验证更新包签名。")
                        .font(.callout).foregroundStyle(.secondary)
                    if let issue = controller.updateIssue {
                        Text(issue).font(.callout).foregroundStyle(.secondary).textSelection(.enabled)
                    }
                    HStack {
                        Button("检查更新…") { controller.checkForUpdates() }
                            .disabled(!controller.canCheckForUpdates)
                        Button("查看发布页面…") { controller.openReleases() }
                    }
                }
            }
            if let openReleaseGuide {
                Section("版本新功能") {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("新功能向导").font(.callout.weight(.medium))
                            Text("随时重新查看当前版本的主要更新与使用提示。")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button("查看本版新功能") { openReleaseGuide() }
                    }
                }
            }
            if let collectibles {
                DeviceIdentitySettingsSection(collectibles: collectibles)
            }
        }
        .formStyle(.grouped)
            .scrollContentBackground(.hidden)
        .onAppear { controller.start() }
    }
}

private struct InAppUpdateSettingsView: View {
    @ObservedObject var updater: InAppUpdater

    var body: some View {
        Section("应用内更新") {
            Toggle("自动检查新版本", isOn: Binding(
                get: { updater.automaticChecksEnabled },
                set: { updater.setAutomaticChecksEnabled($0) }
            ))
            Text("从官方高速镜像检查经 Ed25519 签名的更新清单，下载并校验 SHA-256 后一键重启完成升级。")
                .font(.callout).foregroundStyle(.secondary)

            HStack {
                Text("当前版本 v\(updater.currentVersion.description)")
                    .font(.callout)
                if let manifest = updater.phase.manifest {
                    Text("→ 最新版本 v\(manifest.version.description)")
                        .font(.callout.weight(.semibold))
                        .foregroundStyle(.blue)
                }
            }

            if case .downloading(_, let received, let total) = updater.phase, total > 0 {
                VStack(alignment: .leading, spacing: 4) {
                    ProgressView(value: Double(received), total: Double(total))
                    let pct = Int((Double(received) / Double(total) * 100.0).rounded())
                    let recMB = String(format: "%.1f", Double(received) / 1_048_576.0)
                    let totMB = String(format: "%.1f", Double(total) / 1_048_576.0)
                    Text("已下载 \(recMB) MB / \(totMB) MB（\(pct)%）")
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
            } else if case .verifying = updater.phase {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("正在校验安装包 SHA-256…").font(.caption).foregroundStyle(.secondary)
                }
            }

            Text(updater.statusText)
                .font(.callout).foregroundStyle(.secondary).textSelection(.enabled)

            if let date = updater.lastCheckedAt {
                Text("上次检查：\(date.formatted(date: .abbreviated, time: .shortened))")
                    .font(.caption).foregroundStyle(.secondary)
            }

            HStack(spacing: 10) {
                switch updater.phase {
                case .available(let manifest):
                    Button("下载更新 v\(manifest.version.description)") {
                        updater.startDownload()
                    }
                    .buttonStyle(.borderedProminent)
                case .downloading:
                    Button("取消下载") {
                        updater.cancelDownload()
                    }
                case .readyToInstall(let manifest, _):
                    Button("重启并安装 v\(manifest.version.description)") {
                        updater.installReadyUpdate()
                    }
                    .buttonStyle(.borderedProminent)
                case .installing:
                    Button("正在安装…") {}
                        .disabled(true)
                default:
                    Button(updater.phase == .checking ? "正在检查…" : "检查更新") {
                        Task { await updater.checkForUpdates(userInitiated: true) }
                    }
                    .disabled(updater.isBusy)
                }

                if case .available = updater.phase {
                    Button("重新检查") {
                        Task { await updater.checkForUpdates(userInitiated: true) }
                    }
                }
                Button("官网下载页…") {
                    updater.openDownloadPage()
                }
            }
        }
    }
}

private struct ReleaseReminderSettingsView: View {
    @ObservedObject var model: ReleaseReminderModel
    let check: () -> Void
    let openReleases: () -> Void

    var body: some View {
        Section("版本提醒") {
            Toggle("自动检查新版本（仅提醒）", isOn: Binding(get: { model.enabled }, set: { model.setEnabled($0) }))
                .disabled(!model.preferencesHealthy)
            Text("开启后每 6 小时检查 GitHub Releases，发现新版本时显示一次提醒。请从发布页手动下载安装。")
                .font(.callout).foregroundStyle(.secondary)
            Text("当前版本 \(model.currentVersion)").font(.callout)
            if let release = model.availableRelease {
                Text("可用版本 \(release.version)").font(.headline)
            }
            Text(model.status).font(.callout).foregroundStyle(.secondary).textSelection(.enabled)
            if let date = model.lastChecked {
                Text("上次检查：\(date.formatted(date: .abbreviated, time: .shortened))")
                    .font(.caption).foregroundStyle(.secondary)
            }
            HStack {
                Button(model.isChecking ? "正在检查…" : "检查新版本…", action: check)
                    .disabled(model.isChecking || !model.preferencesHealthy)
                Button("查看发布页面…", action: openReleases)
            }
        }
    }
}

private struct DeviceIdentitySettingsSection: View {
    @ObservedObject var collectibles: CollectibleModel
    @State private var copiedRecently = false
    @State private var showsIdentityHelp = false
    @State private var copyResetTask: Task<Void, Never>?

    private static let capabilityItems: [String] = [
        "本机硬件唯一标识，重新下载或重装后保持不变",
        "定向领取星穹祈愿机会与活动权益",
        "支持后续限量主题发放、问题排查与专属功能体验",
        "仅通过单向哈希生成，不上传原始硬件信息"
    ]

    var body: some View {
        Section("设备标识") {
            HStack(spacing: 8) {
                Text(collectibles.deviceID)
                    .font(.system(size: 13, weight: .semibold, design: .monospaced))
                    .textSelection(.enabled)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(Color.secondary.opacity(0.10), in: RoundedRectangle(cornerRadius: 7))
                Spacer(minLength: 0)
                Button(copiedRecently ? "已复制" : "复制标识码") {
                    copyDeviceID()
                }
                Button {
                    showsIdentityHelp.toggle()
                } label: {
                    Image(systemName: "questionmark.circle")
                        .font(.system(size: 15))
                        .foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
                .help("查看设备标识码说明")
                .accessibilityLabel("设备标识码功能说明")
                .popover(isPresented: $showsIdentityHelp, arrowEdge: .trailing) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("设备标识码说明")
                            .font(.system(size: 13, weight: .semibold))
                        VStack(alignment: .leading, spacing: 5) {
                            ForEach(Self.capabilityItems, id: \.self) { item in
                                HStack(alignment: .top, spacing: 6) {
                                    Text("•")
                                        .foregroundStyle(.secondary)
                                    Text(item)
                                        .font(.system(size: 12))
                                        .foregroundStyle(.secondary)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                        }
                    }
                    .padding(14)
                    .frame(width: 280, alignment: .leading)
                }
            }
        }
        .onDisappear {
            copyResetTask?.cancel()
            copyResetTask = nil
        }
    }

    private func copyDeviceID() {
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.setString(collectibles.deviceID, forType: .string)
        copiedRecently = true
        copyResetTask?.cancel()
        copyResetTask = Task { @MainActor in
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled else { return }
            copiedRecently = false
            copyResetTask = nil
        }
    }
}
