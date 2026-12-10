import AppKit
import CubeCore
import SwiftUI

@MainActor
final class ClipboardSyncSettingsDraftController: ObservableObject {
    let sync: ClipboardSyncModel
    private weak var history: ClipboardHistoryModel?
    private let pasteboard: NSPasteboard

    @Published var enabled: Bool
    @Published var deviceName: String
    @Published var autoApplyToClipboard: Bool
    @Published var skipSensitiveText: Bool
    @Published var customServerURL: String
    @Published var draftSyncKey = ""
    @Published var revealDraftKey = false
    @Published var testFeedback: (ok: Bool, message: String)?
    @Published var localFeedback: String?

    private var testGeneration = 0
    private var testTask: Task<Void, Never>?

    init(
        sync: ClipboardSyncModel,
        history: ClipboardHistoryModel? = nil,
        pasteboard: NSPasteboard = .general
    ) {
        self.sync = sync
        self.history = history
        self.pasteboard = pasteboard
        let current = sync.settings
        self.enabled = current.enabled
        self.deviceName = current.deviceName
        self.autoApplyToClipboard = current.autoApplyToClipboard
        self.skipSensitiveText = current.skipSensitiveText
        self.customServerURL = current.customServerURL
    }

    var trimmedDraftKey: String {
        draftSyncKey.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var trimmedDeviceName: String {
        deviceName.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var effectiveDraftRelayURLString: String {
        let trimmed = customServerURL.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? ClipboardSyncCrypto.defaultRelayURLString : trimmed
    }

    var hasUnsavedChanges: Bool {
        let current = sync.settings
        return enabled != current.enabled
            || deviceName != current.deviceName
            || autoApplyToClipboard != current.autoApplyToClipboard
            || skipSensitiveText != current.skipSensitiveText
            || customServerURL != current.customServerURL
            || !trimmedDraftKey.isEmpty
    }

    func syncFromModelIfClean() {
        guard !hasUnsavedChanges else { return }
        applyFromModelSettings()
    }

    func applyFromModelSettings() {
        let current = sync.settings
        enabled = current.enabled
        deviceName = current.deviceName
        autoApplyToClipboard = current.autoApplyToClipboard
        skipSensitiveText = current.skipSensitiveText
        customServerURL = current.customServerURL
    }

    func generateKey() {
        draftSyncKey = sync.generateDraftKey()
        revealDraftKey = true
        localFeedback = "已生成新同步密钥；请复制并在另一台设备输入，然后点击「保存配置」。"
    }

    @discardableResult
    func copyDraftKey() -> Bool {
        let key = trimmedDraftKey
        guard !key.isEmpty else { return false }
        let ok: Bool
        if let history {
            ok = history.copyTextWithoutRecording(key)
        } else {
            pasteboard.clearContents()
            ok = pasteboard.setString(key, forType: .string)
        }
        localFeedback = ok
            ? "已复制同步密钥（已跳过剪贴板历史，不会同步到其他设备）。"
            : "复制同步密钥失败，请手动选中复制。"
        return ok
    }

    func restoreDefaultServerURL() {
        cancelConnectionTest()
        customServerURL = ""
        testFeedback = nil
        localFeedback = nil
    }

    @discardableResult
    func save() -> Bool {
        var next = sync.settings
        next.enabled = enabled
        next.deviceName = deviceName
        next.autoApplyToClipboard = autoApplyToClipboard
        next.skipSensitiveText = skipSensitiveText
        next.customServerURL = customServerURL

        let candidateKey = trimmedDraftKey.isEmpty ? nil : trimmedDraftKey
        guard sync.saveSettings(next, newSyncKey: candidateKey, clearSyncKey: false) else {
            localFeedback = nil
            return false
        }

        cancelConnectionTest()
        draftSyncKey = ""
        revealDraftKey = false
        applyFromModelSettings()
        testFeedback = nil
        if sync.settings.enabled && !sync.hasSyncKey {
            localFeedback = "配置已保存；请先生成或粘贴同步密钥后再启用同步。"
        } else if sync.settings.enabled {
            localFeedback = "跨设备同步配置已保存。"
        } else {
            localFeedback = "跨设备同步配置已保存（当前未启用）。"
        }
        return true
    }

    @discardableResult
    func clearSavedSecret() -> Bool {
        guard sync.clearSecret() else {
            localFeedback = nil
            return false
        }
        localFeedback = nil
        return true
    }

    func runConnectionTest() {
        cancelConnectionTest()
        let targetGeneration = testGeneration
        testTask = Task { [weak self] in
            await self?.performConnectionTest(expectedGeneration: targetGeneration)
        }
    }

    func performConnectionTest(expectedGeneration: Int? = nil) async {
        let targetGeneration: Int
        if let expectedGeneration {
            targetGeneration = expectedGeneration
        } else {
            testGeneration &+= 1
            targetGeneration = testGeneration
        }
        testFeedback = nil
        let result = await sync.testConnection(serverURL: customServerURL)
        guard !Task.isCancelled, testGeneration == targetGeneration else { return }
        testTask = nil
        switch result {
        case .success(let latencyMs):
            testFeedback = (true, "中继连接正常 · 响应耗时 \(latencyMs) ms")
        case .failure(let error):
            if error != .cancelled {
                testFeedback = (false, error.localizedDescription)
            }
        }
    }

    func cancelConnectionTest() {
        testGeneration &+= 1
        testTask?.cancel()
        testTask = nil
    }

    func distinctErrors() -> [String] {
        var seen = Set<String>()
        var result: [String] = []
        for candidate in [sync.settingsLoadError, sync.secretLoadError, sync.lastError] {
            guard let text = candidate?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !text.isEmpty,
                  seen.insert(text).inserted else {
                continue
            }
            result.append(text)
        }
        return result
    }
}

struct ClipboardSyncSettingsView: View {
    @ObservedObject var model: ClipboardSyncModel
    var history: ClipboardHistoryModel? = nil
    @StateObject private var draft: ClipboardSyncSettingsDraftController
    @State private var showsAdvancedSettings = false
    @State private var confirmingClearKey = false

    init(model: ClipboardSyncModel, history: ClipboardHistoryModel? = nil) {
        self.model = model
        self.history = history
        _draft = StateObject(wrappedValue: ClipboardSyncSettingsDraftController(sync: model, history: history))
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                noticeBanners
                statusCard
                configurationCard
                privacyNoticeCard
            }
            .padding(.horizontal, 28)
            .padding(.top, 8)
            .padding(.bottom, 28)
        }
        .onAppear {
            draft.syncFromModelIfClean()
            if !model.settings.customServerURL.isEmpty {
                showsAdvancedSettings = true
            }
        }
        .onDisappear {
            draft.cancelConnectionTest()
        }
        .onChange(of: model.settings) { _, _ in
            draft.syncFromModelIfClean()
        }
        .confirmationDialog("清除本地同步密钥？", isPresented: $confirmingClearKey, titleVisibility: .visible) {
            Button("清除密钥", role: .destructive) {
                _ = draft.clearSavedSecret()
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text("清除后本机将立即停止跨设备同步；如需重新加入，请再次生成或粘贴同步密钥。")
        }
    }

    @ViewBuilder
    private var noticeBanners: some View {
        let errors = draft.distinctErrors()
        if !errors.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(errors, id: \.self) { message in
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .foregroundStyle(.red)
                        Text(message)
                            .font(.callout)
                            .foregroundStyle(.red)
                            .textSelection(.enabled)
                        Spacer(minLength: 0)
                    }
                }
                if model.settingsLoadError != nil || model.secretLoadError != nil {
                    Text("原始损坏文件已保留在磁盘，未自动覆盖。")
                        .font(InterfaceTypography.detail)
                        .foregroundStyle(.secondary)
                        .padding(.leading, 24)
                }
            }
            .padding(12)
            .background(Color.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
        }

        if model.isHistoryPaused {
            HStack(spacing: 10) {
                Image(systemName: "pause.circle.fill")
                    .foregroundStyle(.orange)
                VStack(alignment: .leading, spacing: 2) {
                    Text(ClipboardSyncModel.historyPausedNotice)
                        .font(.callout.weight(.medium))
                    Text("建议保持剪贴板历史开启以查看多端来源记录；入站同步与手动单条发送仍可正常使用。")
                        .font(InterfaceTypography.detail)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
                if let history, !history.isEnabled {
                    Button("恢复记录") {
                        history.enable()
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
            }
            .padding(12)
            .background(Color.orange.opacity(0.10), in: RoundedRectangle(cornerRadius: 10))
        }

        if let hint = model.statusHint,
           hint != ClipboardSyncModel.historyPausedNotice || !model.isHistoryPaused {
            bannerRow(icon: "info.circle.fill", tint: .secondary, message: hint)
        }

        if let feedback = draft.localFeedback {
            bannerRow(icon: "checkmark.circle.fill", tint: .accentColor, message: feedback)
        }
    }

    private func bannerRow(icon: String, tint: Color, message: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: icon)
                .foregroundStyle(tint)
            Text(message)
                .font(.callout)
                .foregroundStyle(.secondary)
                .textSelection(.enabled)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 4)
    }

    private var statusCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 12) {
                HStack(spacing: 8) {
                    Circle()
                        .fill(connectionStatusColor)
                        .frame(width: 9, height: 9)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(connectionStatusText)
                            .font(.headline)
                        Text(lastSyncedText)
                            .font(InterfaceTypography.detail)
                            .foregroundStyle(.secondary)
                    }
                }
                Spacer(minLength: 12)
                Button {
                    draft.runConnectionTest()
                } label: {
                    if model.isTestingConnection {
                        HStack(spacing: 6) {
                            ProgressView().controlSize(.small)
                            Text("测试中…")
                        }
                    } else {
                        Label("测试连接", systemImage: "bolt.horizontal.circle")
                    }
                }
                .disabled(model.isTestingConnection)
            }

            if let testFeedback = draft.testFeedback {
                Divider()
                HStack(spacing: 6) {
                    Image(systemName: testFeedback.ok ? "checkmark.circle.fill" : "xmark.circle.fill")
                        .foregroundStyle(testFeedback.ok ? .green : .red)
                    Text(testFeedback.message)
                        .font(InterfaceTypography.detail)
                        .foregroundStyle(testFeedback.ok ? Color.secondary : Color.red)
                        .textSelection(.enabled)
                    Spacer(minLength: 0)
                }
            }
        }
        .padding(18)
        .background(.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 12))
    }

    private var configurationCard: some View {
        VStack(alignment: .leading, spacing: 16) {
            Toggle(isOn: $draft.enabled) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("启用跨设备剪贴板同步（纯文本 · 端到端加密）")
                        .font(.callout.weight(.medium))
                    Text("默认关闭。开启后自动同步新复制的纯文本（≤ 64 KiB），不同步图片、文件或密码管理器隐私内容。")
                        .font(InterfaceTypography.detail)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            Divider()

            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text("本机设备名称（1–\(ClipboardSyncSettings.maxDeviceNameLength) 个字符）")
                        .font(InterfaceTypography.detail)
                        .foregroundStyle(.secondary)
                    Spacer()
                    Text("\(draft.trimmedDeviceName.count) / \(ClipboardSyncSettings.maxDeviceNameLength)")
                        .font(InterfaceTypography.value)
                        .foregroundStyle(
                            (1...ClipboardSyncSettings.maxDeviceNameLength).contains(draft.trimmedDeviceName.count)
                                ? Color.secondary
                                : Color.orange
                        )
                }
                TextField("例如：MacBook Pro", text: $draft.deviceName)
                    .textFieldStyle(.roundedBorder)
                Text("用于在其他设备的剪贴板历史中标识来源设备；内部另以独立 UUID 区分本机，重名也不会回环。")
                    .font(InterfaceTypography.detail)
                    .foregroundStyle(.secondary)
            }

            Divider()

            syncKeySection

            Divider()

            VStack(alignment: .leading, spacing: 12) {
                Toggle(isOn: $draft.autoApplyToClipboard) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("收到其他设备内容时自动写入本机剪贴板（可直接粘贴）")
                            .font(.callout.weight(.medium))
                        Text("关闭后仅写入剪贴板历史列表并标记来源设备，不覆盖当前系统剪贴板。")
                            .font(InterfaceTypography.detail)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }

                Toggle(isOn: $draft.skipSensitiveText) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("自动跳过疑似密钥、Token 或私钥等敏感文本（推荐）")
                            .font(.callout.weight(.medium))
                        Text("自动同步时跳过疑似 API Key、GitHub/AWS Token、JWT 或 PEM 私钥；需要时仍可在剪贴板历史中手动单独发送。")
                            .font(InterfaceTypography.detail)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }

            Divider()

            DisclosureGroup("高级设置", isExpanded: $showsAdvancedSettings) {
                VStack(alignment: .leading, spacing: 8) {
                    Text("自定义中继服务器地址")
                        .font(InterfaceTypography.detail)
                        .foregroundStyle(.secondary)
                    TextField(
                        "\(ClipboardSyncCrypto.defaultRelayURLString)，留空使用官方默认加密中继",
                        text: $draft.customServerURL
                    )
                    .textFieldStyle(.roundedBorder)
                    HStack(spacing: 10) {
                        Text("当前地址：\(draft.effectiveDraftRelayURLString)")
                            .font(InterfaceTypography.detail)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        Spacer(minLength: 8)
                        Button("恢复默认地址") {
                            draft.restoreDefaultServerURL()
                        }
                        .controlSize(.small)
                        .disabled(draft.customServerURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                    Text("自定义自建中继须使用 HTTPS（本机调试允许 http://127.0.0.1 或 http://localhost）。")
                        .font(InterfaceTypography.detail)
                        .foregroundStyle(.secondary)
                }
                .padding(.top, 8)
            }
            .font(.callout.weight(.medium))

            Divider()

            HStack(spacing: 12) {
                if draft.hasUnsavedChanges {
                    Label("有未保存的更改", systemImage: "circle.fill")
                        .font(InterfaceTypography.detail)
                        .foregroundStyle(.orange)
                } else {
                    Text("修改同步配置或新密钥后，请点击「保存配置」应用。")
                        .font(InterfaceTypography.detail)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Button("保存配置") {
                    _ = draft.save()
                }
                .buttonStyle(.borderedProminent)
            }
        }
        .padding(18)
        .background(.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 12))
    }

    private var syncKeySection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                Text("同步密钥（\(ClipboardSyncCrypto.minimumSyncKeyLength)–\(ClipboardSyncCrypto.maximumSyncKeyLength) 位 · 只写不回显）")
                    .font(InterfaceTypography.detail)
                    .foregroundStyle(.secondary)
                Spacer()
                if let keyMask = model.keyMask {
                    Text("已配置：\(keyMask)")
                        .font(InterfaceTypography.detail)
                        .foregroundStyle(.secondary)
                    Button("清除密钥", role: .destructive) {
                        confirmingClearKey = true
                    }
                    .buttonStyle(.link)
                    .font(InterfaceTypography.detail)
                } else {
                    Text("未配置同步密钥")
                        .font(InterfaceTypography.detail)
                        .foregroundStyle(.orange)
                }
            }

            HStack(spacing: 8) {
                Group {
                    if draft.revealDraftKey {
                        TextField(
                            model.hasSyncKey ? "输入新密钥以覆盖，留空保持已存密钥" : "输入或粘贴 16～128 位同步密钥",
                            text: $draft.draftSyncKey
                        )
                    } else {
                        SecureField(
                            model.hasSyncKey ? "输入新密钥以覆盖，留空保持已存密钥" : "输入或粘贴 16～128 位同步密钥",
                            text: $draft.draftSyncKey
                        )
                    }
                }
                .textFieldStyle(.roundedBorder)

                Button {
                    draft.revealDraftKey.toggle()
                } label: {
                    Image(systemName: draft.revealDraftKey ? "eye.slash" : "eye")
                }
                .buttonStyle(.bordered)
                .help("切换当前草稿密钥的可见性")

                Button("生成新密钥") {
                    draft.generateKey()
                }
                .buttonStyle(.bordered)

                if !draft.trimmedDraftKey.isEmpty {
                    Button("复制密钥", systemImage: "doc.on.doc") {
                        _ = draft.copyDraftKey()
                    }
                    .buttonStyle(.bordered)
                    .help("复制新密钥到系统剪贴板（自动跳过剪贴板历史与跨设备同步）")
                }
            }

            Text("同一组电脑填写相同的同步密钥即可配对。保存后输入框会自动清空，本地仅显示末尾掩码。")
                .font(InterfaceTypography.detail)
                .foregroundStyle(.secondary)
        }
    }

    private var privacyNoticeCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("隐私与端到端加密说明", systemImage: "lock.shield")
                .font(.headline)
            VStack(alignment: .leading, spacing: 5) {
                Text("• 默认关闭：首次使用前不会发起任何网络连接，所有功能保持纯本地运行。")
                Text("• 端到端加密：纯文本与设备名在离开本机前由客户端采用 AES-256-GCM 加密，加密密钥由同步密钥在本地通过 HKDF-SHA256 派生，绝不上传中继。")
                Text("• 中继不落盘：盲中继仅在内存中暂存密文最多 30 分钟（每房间最多 20 条），不写入磁盘或数据库，不记录消息内容或密钥日志。")
                Text("• 备份隔离：同步配置与 0600 权限同步密钥文件均独立存储在应用支持目录，绝不随「配置与备份」导出。")
            }
            .font(InterfaceTypography.detail)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 12))
    }

    private var connectionStatusColor: Color {
        switch model.connectionState {
        case .disabled:
            return .secondary.opacity(0.6)
        case .needsKey, .sleeping:
            return .orange
        case .connecting:
            return .accentColor
        case .connected:
            return .green
        case .error:
            return .red
        }
    }

    private var connectionStatusText: String {
        switch model.connectionState {
        case .error(let reason):
            return "连接异常：\(reason)"
        default:
            return model.connectionState.displayLabel
        }
    }

    private var lastSyncedText: String {
        guard let lastSyncedAt = model.lastSyncedAt else {
            return "上次收发：暂无"
        }
        if Calendar.current.isDateInToday(lastSyncedAt) {
            return "上次收发：\(lastSyncedAt.formatted(date: .omitted, time: .standard))"
        }
        return "上次收发：\(lastSyncedAt.formatted(date: .abbreviated, time: .shortened))"
    }
}
