import CubeCore
import SwiftUI

struct AISettingsView: View {
    @ObservedObject var model: AIAssistantModel
    var appModel: AppModel? = nil
    var openLaunchers: (() -> Void)?
    private enum Section: String, CaseIterable {
        case profiles = "模型配置"
        case policies = "隐私与自动化"
        case shortcuts = "快捷指令"
    }
    @State private var section = Section.profiles
    @State private var showSetupShortcut = false

    @State private var selectedProfileID: UUID?
    @State private var draftProfile: AIProviderProfile?
    @State private var draftAPIKey = ""
    @State private var revealDraftKey = false
    @State private var pendingClearAPIKey = false
    @State private var isTesting = false
    @State private var testTask: Task<Void, Never>?
    @State private var testGeneration = 0
    @State private var testFeedback: (ok: Bool, message: String)?
    @State private var confirmingDisableArchive = false
    @State private var confirmingClearArchive = false
    @State private var confirmingDeleteProfile = false
    @State private var editingCustomAction: AICustomTextAction?
    @State private var isAddingCustomAction = false

    private static let weekdayOptions: [(Int, String)] = [
        (1, "每周日"),
        (2, "每周一"),
        (3, "每周二"),
        (4, "每周三"),
        (5, "每周四"),
        (6, "每周五"),
        (7, "每周六")
    ]

    var body: some View {
        VStack(spacing: 8) {
            Picker("AI 设置分区", selection: $section) {
                ForEach(Section.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }
            .labelsHidden().pickerStyle(.segmented)
            .padding(.horizontal, 28)
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if let error = model.lastError ?? model.settingsLoadError ?? model.credentialsLoadError {
                        HStack(spacing: 8) {
                            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.red)
                            Text(error).font(.callout).foregroundStyle(.red).textSelection(.enabled)
                            Spacer()
                        }
                        .padding(12)
                        .background(Color.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
                    } else if !model.status.isEmpty {
                        HStack(spacing: 8) {
                            Image(systemName: "checkmark.circle.fill").foregroundStyle(.secondary)
                            Text(model.status).font(.callout).foregroundStyle(.secondary)
                            Spacer()
                        }
                        .padding(.horizontal, 4)
                    }

                    switch section {
                    case .profiles:
                        if showSetupShortcut, model.isConfigured, let openLaunchers {
                            HStack {
                                Text("下一步，在立方体入口选择一个面，再点「AI 工作面」选择预设。").font(.callout)
                                Spacer()
                                Button("前往立方体入口", action: openLaunchers)
                            }
                        }
                        modelConfigCard
                    case .policies:
                        privacyAndAutomationCard
                    case .shortcuts:
                        customActionsCard
                    }
                }
                .padding(.horizontal, 28)
                .padding(.top, 6)
                .padding(.bottom, 24)
            }
            .id(section)
        }
        .onAppear { syncSelectionFromModel() }
        .onDisappear { cancelConnectionTest() }
        .onChange(of: draftAPIKey) { _, key in
            if !key.isEmpty { pendingClearAPIKey = false }
            cancelConnectionTest()
            testFeedback = nil
        }
        .onChange(of: model.settings.profiles) { _, _ in syncSelectionFromModel() }
        .confirmationDialog("关闭本地 7 天归档？", isPresented: $confirmingDisableArchive, titleVisibility: .visible) {
            Button("关闭并清空本地归档", role: .destructive) {
                model.setClipboardArchiveEnabled(false, clearExistingArchive: true)
            }
            Button("仅关闭开关（保留现有文件）") {
                model.setClipboardArchiveEnabled(false, clearExistingArchive: false)
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text("关闭后剪贴板历史将恢复为仅本次运行内存保留，退出即清除。")
        }
        .confirmationDialog("清空本地 7 天剪贴板归档？", isPresented: $confirmingClearArchive, titleVisibility: .visible) {
            Button("清空归档", role: .destructive) {
                model.clearClipboardArchive()
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text("此操作会删除本机保存的近 7 天剪贴板归档文件，无法撤销。")
        }
        .confirmationDialog("删除模型配置「\(draftProfile?.name ?? "")」？", isPresented: $confirmingDeleteProfile, titleVisibility: .visible) {
            Button("删除配置与本地密钥", role: .destructive) {
                if let id = draftProfile?.id {
                    model.deleteProfile(id)
                    draftProfile = nil
                    selectedProfileID = nil
                    syncSelectionFromModel()
                }
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text("对应的本地 API Key 也会同步删除。")
        }
        .sheet(item: $editingCustomAction) { action in
            CustomAIActionSheet(action: action, isNew: isAddingCustomAction) { saved in
                _ = model.saveCustomAction(saved)
            }
        }
    }

    private var modelConfigCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                VStack(alignment: .leading, spacing: 3) {
                    Text("模型与 API 配置").font(.headline)
                    Text("密钥在本机受保护，不随备份导出。自动分类和自动周报也会向启用的接口发送内容。")
                        .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                }
                Spacer()
                if draftProfile != nil || !model.settings.profiles.isEmpty {
                    addProfileMenu
                }
            }

            Divider()

            if draftProfile != nil {
                HStack(alignment: .top, spacing: 16) {
                    profileList.frame(width: 194)
                    Divider()
                    profileEditor.frame(maxWidth: .infinity, alignment: .topLeading)
                }
            } else {
                emptyProfileState.frame(maxWidth: .infinity, minHeight: 164)
            }
        }
        .padding(18)
        .background(.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 12))
    }

    private var profileList: some View {
        VStack(alignment: .leading, spacing: 6) {
            if model.settings.profiles.isEmpty && draftProfile == nil {
                Text("暂无模型配置").font(.callout).foregroundStyle(.secondary).padding(8)
            } else {
                ForEach(model.settings.profiles) { profile in
                    let isSelected = selectedProfileID == profile.id
                    let isActive = model.settings.activeProfile?.id == profile.id
                    Button {
                        selectProfile(profile)
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: isActive ? "checkmark.circle.fill" : "circle")
                                .foregroundStyle(isActive ? Color.accentColor : Color.secondary)
                                .font(.system(size: 13))
                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 5) {
                                    Text(profile.name).font(.system(size: 13, weight: .medium)).lineLimit(1)
                                    if isActive {
                                        Text("当前使用").font(.caption).foregroundStyle(Color.accentColor).fixedSize()
                                    }
                                }
                                Text(profile.model).font(InterfaceTypography.detail).foregroundStyle(.secondary).lineLimit(1)
                            }
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 10).padding(.vertical, 8)
                        .background(isSelected ? Color.accentColor.opacity(0.14) : .clear, in: RoundedRectangle(cornerRadius: 8))
                        .contentShape(RoundedRectangle(cornerRadius: 8))
                    }
                    .buttonStyle(.plain)
                }
                if let draft = draftProfile, !model.settings.profiles.contains(where: { $0.id == draft.id }) {
                    HStack(spacing: 8) {
                        Image(systemName: "plus.circle.fill").foregroundStyle(Color.accentColor).font(.system(size: 13))
                        VStack(alignment: .leading, spacing: 2) {
                            Text(draft.name.isEmpty ? "新配置（未保存）" : "\(draft.name)（未保存）")
                                .font(.system(size: 13, weight: .medium)).lineLimit(1)
                            Text(draft.preset.displayName).font(InterfaceTypography.detail).foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 10).padding(.vertical, 8)
                    .background(Color.accentColor.opacity(0.14), in: RoundedRectangle(cornerRadius: 8))
                }
            }
        }
    }

    private var addProfileMenu: some View {
        Menu {
            ForEach(AIProviderPreset.allCases) { preset in
                Button(preset.displayName) { addDraft(for: preset) }
            }
        } label: {
            Label("添加模型配置", systemImage: "plus")
        }
        .fixedSize()
    }

    private var emptyProfileState: some View {
        VStack(spacing: 12) {
            Text("选择第一个模型").font(.headline)
            Text("已在本机运行 Ollama，可直接填写模型名。使用远端服务时，处理内容和鉴权信息会发给该服务。")
                .font(.callout).foregroundStyle(.secondary).multilineTextAlignment(.center)
                .frame(maxWidth: 420)
            HStack(spacing: 12) {
                Button("配置本机 Ollama") { addDraft(for: .ollama) }
                addProfileMenu
            }
        }
    }

    private func resetEndpointDraft() {
        draftAPIKey = ""
        revealDraftKey = false
        pendingClearAPIKey = false
        testFeedback = nil
        cancelConnectionTest()
    }

    @ViewBuilder
    private var profileEditor: some View {
        if let profile = draftProfile {
            let isSavedProfile = model.settings.profiles.contains(where: { $0.id == profile.id })
            let isActive = model.settings.activeProfile?.id == profile.id
            let changed = isSavedProfile && !model.settings.profiles.contains { $0.sharesCredentialScope(with: profile) }
            let savedMask = isSavedProfile && !changed && !pendingClearAPIKey ? model.maskedKey(for: profile.id) : nil

            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("供应商预设").font(InterfaceTypography.detail).foregroundStyle(.secondary)
                        Picker("供应商预设", selection: Binding(
                            get: { profile.preset },
                            set: { preset in applyPreset(preset) }
                        )) {
                            ForEach(AIProviderPreset.allCases) { preset in
                                Text(preset.displayName).tag(preset)
                            }
                        }
                        .labelsHidden()
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        Text("配置名称").font(InterfaceTypography.detail).foregroundStyle(.secondary)
                        TextField("例如：DeepSeek 主力", text: Binding(
                            get: { profile.name },
                            set: { draftProfile?.name = $0 }
                        ))
                        .textFieldStyle(.roundedBorder)
                    }
                }

                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("接口协议").font(InterfaceTypography.detail).foregroundStyle(.secondary)
                        Picker("接口协议", selection: Binding(
                            get: { profile.protocolKind },
                            set: { resetEndpointDraft(); draftProfile?.protocolKind = $0 }
                        )) {
                            ForEach(AIProtocolKind.allCases) { kind in
                                Text(kind.displayName).tag(kind)
                            }
                        }
                        .labelsHidden()
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        Text("模型名称").font(InterfaceTypography.detail).foregroundStyle(.secondary)
                        TextField("例如：deepseek-chat / gpt-4o-mini", text: Binding(
                            get: { profile.model },
                            set: { cancelConnectionTest(); testFeedback = nil; draftProfile?.model = $0 }
                        ))
                        .textFieldStyle(.roundedBorder)
                    }
                }

                VStack(alignment: .leading, spacing: 4) {
                    Text("Base URL（仅支持 HTTPS 或本机 localhost HTTP）")
                        .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                    TextField("https://api.deepseek.com/v1", text: Binding(
                        get: { profile.baseURL },
                        set: { resetEndpointDraft(); draftProfile?.baseURL = $0 }
                    ))
                    .textFieldStyle(.roundedBorder)
                }

                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("API Key（只写不回显）").font(InterfaceTypography.detail).foregroundStyle(.secondary)
                        Spacer()
                        if let savedMask {
                            Text("已保存：\(savedMask)")
                                .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                            Button("清除密钥") {
                                pendingClearAPIKey = true
                                draftAPIKey = ""
                            }
                            .buttonStyle(.link)
                            .font(InterfaceTypography.detail)
                        } else if pendingClearAPIKey {
                            Text("保存后将清除已存密钥")
                                .font(InterfaceTypography.detail).foregroundStyle(.orange)
                        } else {
                            Text(profile.requiresAPIKey ? (changed ? "服务已变更，请重新填写" : "未保存密钥") : "不发送密钥")
                                .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                        }
                    }
                    HStack(spacing: 8) {
                        if revealDraftKey {
                            TextField(savedMask != nil ? "输入新密钥以覆盖，留空保持不变" : "粘贴 API Key", text: $draftAPIKey)
                                .textFieldStyle(.roundedBorder)
                        } else {
                            SecureField(savedMask != nil ? "输入新密钥以覆盖，留空保持不变" : "粘贴 API Key", text: $draftAPIKey)
                                .textFieldStyle(.roundedBorder)
                        }
                        Button {
                            revealDraftKey.toggle()
                        } label: {
                            Image(systemName: revealDraftKey ? "eye.slash" : "eye")
                        }
                        .buttonStyle(.bordered)
                        .help("仅切换当前新输入草稿的可见性")
                    }
                    .disabled(!profile.requiresAPIKey)
                }

                HStack(spacing: 16) {
                    Toggle("需要 API Key 鉴权", isOn: Binding(
                        get: { profile.requiresAPIKey },
                        set: { resetEndpointDraft(); draftProfile?.requiresAPIKey = $0 }
                    ))
                    Spacer()
                    Stepper("超时：\(profile.timeoutSeconds) 秒", value: Binding(
                        get: { profile.timeoutSeconds },
                        set: { draftProfile?.timeoutSeconds = $0 }
                    ), in: AIProviderProfile.minimumTimeoutSeconds...AIProviderProfile.maximumTimeoutSeconds, step: 15)
                    .fixedSize()
                }
                .font(.callout)

                if let testFeedback {
                    HStack(spacing: 6) {
                        Image(systemName: testFeedback.ok ? "checkmark.circle.fill" : "xmark.circle.fill")
                            .foregroundStyle(testFeedback.ok ? .green : .red)
                        Text(testFeedback.message)
                            .font(InterfaceTypography.detail)
                            .foregroundStyle(testFeedback.ok ? Color.secondary : Color.red)
                            .textSelection(.enabled)
                    }
                }

                HStack(spacing: 10) {
                    Button {
                        runConnectionTest(profile)
                    } label: {
                        if isTesting {
                            ProgressView().controlSize(.small)
                        } else {
                            Label("测试连接", systemImage: "bolt.horizontal.circle")
                        }
                    }
                    .disabled(isTesting)

                    Spacer()
                    if isSavedProfile {
                        Button("删除", role: .destructive) { confirmingDeleteProfile = true }
                    }
                    if !isActive && !model.settings.profiles.isEmpty {
                        Button("仅保存") { save(profile, activate: false) }
                    }
                    Button(isActive ? "保存配置" : "保存并启用") { save(profile, activate: true) }
                        .buttonStyle(.borderedProminent)
                }
                .padding(.top, 4)
            }
        }
    }

    private var privacyAndAutomationCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("隐私与自动化策略").font(.headline)
            if model.isWaitingToCategorize {
                Label("自动分类排队中，当前任务结束后继续。", systemImage: "clock")
                    .font(.callout).foregroundStyle(.secondary)
            } else if model.isWorking {
                Text(model.activeTaskLabel).font(.callout).foregroundStyle(.secondary)
            }
            if let active = model.settings.activeProfile {
                let host = URLComponents(string: active.normalizedBaseURL)?.host ?? active.name
                Text("当前使用 · \(active.name) · \(active.isLoopbackEndpoint ? "本机" : "远端") \(host)")
                    .font(.callout.weight(.medium)).textSelection(.enabled)
            }
            Text("请求内容及必要的鉴权信息会发送至当前接口。开启自动分类或自动周报后，应用会在后台发送内容。批量分类和周报排除带设备来源的剪贴板记录，敏感检测仅覆盖部分格式。")
                .font(InterfaceTypography.detail).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Divider()

            Toggle(isOn: Binding(
                get: { model.settings.voiceControlEnabled },
                set: { model.setVoiceControlEnabled($0) }
            )) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("长按立方体左键语音指令（macOS）").font(.callout.weight(.medium))
                    Text("原地长按立方体左键约 0.4 秒唤起语音输入，松开左键自由说话，说完直接按回车执行（Esc 取消）。常用指令优先在本地即时匹配；自由表达或口述处理剪贴板时交由当前 AI 模型理解并沿用敏感文本确认。")
                        .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            Toggle(isOn: Binding(
                get: { model.settings.voiceAutoSubmitEnabled },
                set: { model.setVoiceAutoSubmitEnabled($0) }
            )) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("语音说完停顿自动执行").font(.callout.weight(.medium))
                    Text("默认关闭（说完按回车确认，避免思考停顿被打断）。开启后检测到说完并安静约 2 秒会自动提交执行。")
                        .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .disabled(!model.settings.voiceControlEnabled)
            .padding(.leading, 20)

            Divider()

            HStack(alignment: .top) {
                Toggle(isOn: Binding(
                    get: { model.settings.clipboardArchiveEnabled },
                    set: { enabled in
                        if enabled {
                            model.setClipboardArchiveEnabled(true, clearExistingArchive: false)
                        } else {
                            confirmingDisableArchive = true
                        }
                    }
                )) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("剪贴板本地 7 天归档").font(.callout.weight(.medium))
                        Text("默认关闭（退出即清空）。开启后仅将非敏感纯文本保存在本机最多 7 天 / 500 条，用于跨重启 AI 分类与每周汇总，绝不随配置备份导出。")
                            .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 12)
                Button("清空本地归档", role: .destructive) {
                    confirmingClearArchive = true
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .disabled(!model.settings.clipboardArchiveEnabled)
            }

            Divider()

            Toggle(isOn: Binding(
                get: { model.settings.autoCategorizeEnabled },
                set: { model.setAutoCategorizeEnabled($0) }
            )) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("新剪贴板低频自动批量分类").font(.callout.weight(.medium))
                    Text("仅处理开启后新增的本机记录。累计 5 条或等待 10 分钟后分类，模型忙时排队。关闭后清空等待队列。")
                        .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .disabled(!model.settings.clipboardArchiveEnabled || !model.isConfigured)

            Divider()

            VStack(alignment: .leading, spacing: 10) {
                Text("每周汇总").font(.callout.weight(.medium))
                HStack(spacing: 12) {
                    Picker("触发模式", selection: Binding(
                        get: { model.settings.weeklyDigestSchedule.mode },
                        set: { mode in
                            var schedule = model.settings.weeklyDigestSchedule
                            schedule.mode = mode
                            model.updateWeeklySchedule(schedule)
                        }
                    )) {
                        ForEach(WeeklyDigestMode.allCases) { mode in
                            Text(mode.displayName).tag(mode)
                        }
                    }
                    .frame(width: 220)

                    if model.settings.weeklyDigestSchedule.mode != .manual {
                        Picker("汇总日期", selection: Binding(
                            get: { model.settings.weeklyDigestSchedule.weekday },
                            set: { day in
                                var schedule = model.settings.weeklyDigestSchedule
                                schedule.weekday = day
                                model.updateWeeklySchedule(schedule)
                            }
                        )) {
                            ForEach(Self.weekdayOptions, id: \.0) { day, label in
                                Text(label).tag(day)
                            }
                        }
                        .frame(width: 140)

                        Picker("时间", selection: Binding(
                            get: { model.settings.weeklyDigestSchedule.hour },
                            set: { hour in
                                var schedule = model.settings.weeklyDigestSchedule
                                schedule.hour = hour
                                model.updateWeeklySchedule(schedule)
                            }
                        )) {
                            ForEach(0..<24, id: \.self) { hour in
                                Text(String(format: "%02d:00", hour)).tag(hour)
                            }
                        }
                        .frame(width: 120)
                    }
                    Spacer()
                }
                Text("定时提醒和自动生成至少需要 3 条有效内容，手动生成不受此限制。周五～周日触发时汇总本周内容；周一～周四触发（或周日未开机后周一补发）时自动汇总刚结束的上一自然周。")
                    .font(InterfaceTypography.detail).foregroundStyle(.secondary)
            }
        }
        .padding(18)
        .background(.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 12))
    }

    private var customActionsCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                VStack(alignment: .leading, spacing: 3) {
                    Text("自定义 AI 快捷文字指令").font(.headline)
                    Text("显示在剪贴板「快捷处理文字」菜单中，并可固定为立方体入口槽位（内置中英互译、提炼要点、润色改写、提取待办、整理成模板；最多额外自定义 \(AISettings.maxCustomActions) 条）。")
                        .font(InterfaceTypography.detail).foregroundStyle(.secondary)
                }
                Spacer()
                Button("新增指令", systemImage: "plus") {
                    isAddingCustomAction = true
                    editingCustomAction = AICustomTextAction(title: "", instruction: "")
                }
                .disabled(model.settings.customTextActions.count >= AISettings.maxCustomActions)
            }

            if model.settings.customTextActions.isEmpty {
                Text("还没有自定义指令。例如：「翻译为日语」「整理为群公告」「提取 SQL 字段」。")
                    .font(.callout).foregroundStyle(.secondary).padding(.vertical, 6)
            } else {
                Divider()
                ForEach(model.settings.customTextActions) { action in
                    HStack(alignment: .center, spacing: 10) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(action.title).font(.callout.weight(.medium))
                            Text(action.instruction).font(InterfaceTypography.detail).foregroundStyle(.secondary).lineLimit(2)
                        }
                        Spacer()
                        if let appModel {
                            Menu("固定到立方体") {
                                ForEach(CubeFace.allCases) { face in
                                    let group = appModel.configuration.group(for: face)
                                    let occupied = group.slots.compactMap { $0 }.count
                                    let targetURL = AIActionTarget.custom(action.id).url
                                    let alreadyPinned = group.slots.compactMap { $0 }.contains {
                                        AIActionTarget.match($0.url)?.url == targetURL
                                    }
                                    Button("\(group.name)（\(face.displayName) · \(occupied)/4）\(alreadyPinned ? " · 已固定" : "")") {
                                        if appModel.pinAIAction(.custom(action.id), title: action.title, to: face) {
                                            model.status = "已将「\(action.title)」固定到「\(group.name)」。"
                                        }
                                    }
                                    .disabled(occupied >= 4 || alreadyPinned)
                                }
                            }
                            .controlSize(.small)
                            .fixedSize()
                        }
                        Button("编辑") {
                            isAddingCustomAction = false
                            editingCustomAction = action
                        }
                        .buttonStyle(.bordered).controlSize(.small)
                        Button(role: .destructive) {
                            model.deleteCustomAction(action.id)
                        } label: {
                            Image(systemName: "trash")
                        }
                        .buttonStyle(.borderless)
                    }
                    .padding(.vertical, 4)
                    if action.id != model.settings.customTextActions.last?.id {
                        Divider()
                    }
                }
            }
        }
        .padding(18)
        .background(.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 12))
    }

    private func syncSelectionFromModel() {
        if let selected = selectedProfileID,
           let matched = model.settings.profiles.first(where: { $0.id == selected }) {
            if draftProfile?.id != matched.id {
                selectProfile(matched)
            }
            return
        }
        if draftProfile != nil && !model.settings.profiles.contains(where: { $0.id == draftProfile?.id }) {
            return
        }
        if let active = model.settings.activeProfile {
            selectProfile(active)
        } else {
            selectedProfileID = nil
            draftProfile = nil
        }
    }

    private func cancelConnectionTest() {
        testGeneration += 1
        testTask?.cancel()
        testTask = nil
        isTesting = false
    }

    private func save(_ profile: AIProviderProfile, activate: Bool) {
        cancelConnectionTest()
        let needsSetup = !model.isConfigured
        if model.saveProfile(profile, newAPIKey: draftAPIKey, clearAPIKey: pendingClearAPIKey, activate: activate),
           let saved = model.settings.profiles.first(where: { $0.id == profile.id }) {
            selectProfile(saved)
            showSetupShortcut = needsSetup && model.isConfigured
        }
    }

    private func selectProfile(_ profile: AIProviderProfile) {
        cancelConnectionTest()
        selectedProfileID = profile.id
        draftProfile = profile
        draftAPIKey = ""
        pendingClearAPIKey = false
        revealDraftKey = false
        testFeedback = nil
    }

    private func addDraft(for preset: AIProviderPreset) {
        cancelConnectionTest()
        let created = preset.makeDefaultProfile()
        selectedProfileID = created.id
        draftProfile = created
        draftAPIKey = ""
        pendingClearAPIKey = false
        revealDraftKey = false
        testFeedback = nil
    }

    private func applyPreset(_ preset: AIProviderPreset) {
        resetEndpointDraft()
        guard var current = draftProfile else { return }
        let previousDefaultName = current.preset.displayName
        current.preset = preset
        current.protocolKind = preset.defaultProtocolKind
        if preset != .custom {
            current.baseURL = preset.defaultBaseURL
            current.model = preset.defaultModel
            current.requiresAPIKey = preset.defaultRequiresAPIKey
            if current.name.isEmpty || current.name == previousDefaultName {
                current.name = preset.displayName
            }
        }
        draftProfile = current
        testFeedback = nil
    }

    private func runConnectionTest(_ profile: AIProviderProfile) {
        cancelConnectionTest()
        isTesting = true
        testFeedback = nil
        let generation = testGeneration
        let targetID = profile.id
        let keyDraft = draftAPIKey
        let clearFlag = pendingClearAPIKey
        testTask = Task {
            let result = await model.testConnection(profile: profile, draftAPIKey: keyDraft, clearAPIKey: clearFlag)
            guard !Task.isCancelled, testGeneration == generation, selectedProfileID == targetID else { return }
            isTesting = false
            testTask = nil
            switch result {
            case .success(let latencyMs):
                testFeedback = (true, "连接成功 · 响应耗时 \(latencyMs) ms")
            case .failure(let error):
                testFeedback = (false, error.localizedDescription)
            }
        }
    }
}

private struct CustomAIActionSheet: View {
    @State var action: AICustomTextAction
    let isNew: Bool
    let onSave: (AICustomTextAction) -> Void
    @Environment(\.dismiss) private var dismiss

    private var canSave: Bool {
        !action.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !action.instruction.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(isNew ? "新增自定义 AI 指令" : "编辑自定义 AI 指令")
                .font(InterfaceTypography.title)
            VStack(alignment: .leading, spacing: 6) {
                Text("指令名称（显示在菜单中）").font(.callout.weight(.medium))
                TextField("例如：翻译为商务日语", text: $action.title)
                    .textFieldStyle(.roundedBorder)
            }
            VStack(alignment: .leading, spacing: 6) {
                Text("处理要求（Prompt）").font(.callout.weight(.medium))
                TextEditor(text: $action.instruction)
                    .font(.system(size: 13))
                    .frame(minHeight: 110)
                    .padding(6)
                    .background(Color(nsColor: .textBackgroundColor), in: RoundedRectangle(cornerRadius: 6))
                    .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(.separator))
            }
            HStack {
                Spacer()
                Button("取消") { dismiss() }.keyboardShortcut(.cancelAction)
                Button("保存") {
                    onSave(action)
                    dismiss()
                }
                .keyboardShortcut(.defaultAction)
                .disabled(!canSave)
            }
        }
        .padding(22)
        .frame(width: 460)
    }
}
