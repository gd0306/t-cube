import Combine
import CubeCore
import Foundation

struct ClipboardCategorizeSummary: Equatable, Sendable {
    let categorizedCount: Int
    let skippedSensitiveCount: Int
}

struct DigestPreview: Equatable {
    let source: WeeklyDigestSourceBundle
    let profile: AIProviderProfile
}

struct SnippetGroupPreview: Equatable, Sendable {
    let suggestions: [SnippetGroupSuggestion]
    let skippedSensitiveCount: Int
}

@MainActor
final class AIAssistantModel: ObservableObject {
    @Published private(set) var settings = AISettings() {
        didSet {
            if oldValue.activeProfile != settings.activeProfile || !settings.autoCategorizeEnabled {
                resetAutoQueue()
            }
        }
    }
    @Published private(set) var digests: [WeeklyDigestRecord] = []
    @Published private(set) var pendingReminderWeek: CalendarWeekRange?
    @Published private(set) var isWorking = false
    @Published private(set) var activeTaskLabel = ""
    @Published var status = ""
    @Published var digestStatus = ""
    @Published private(set) var digestError: String?
    @Published var lastError: String?
    @Published private(set) var settingsLoadError: String?
    @Published private(set) var credentialsLoadError: String?

    var openSettingsRequested: (() -> Void)?

    private let settingsStore: AISettingsStore
    private let credentialsStore: AICredentialsStore
    private let archiveStore: ClipboardArchiveStore
    private let digestStore: WeeklyDigestStore
    private let transport: any AIChatTransport
    private weak var history: ClipboardHistoryModel?
    private weak var library: SnippetLibraryModel?

    private var autoBatchTask: Task<Void, Never>?
    private var activeRequestCount = 0
    private var autoCategorizeTimer: Task<Void, Never>?
    private var weeklyCheckTimer: Task<Void, Never>?
    private var pendingEntryIDs: [UUID] = []
    @Published private var batchDue = false
    var isWaitingToCategorize: Bool { batchDue && !pendingEntryIDs.isEmpty }
    private var autoDigestWeekKey: String?
    private let schedulesTimers: Bool

    init(
        settingsStore: AISettingsStore = AISettingsStore(),
        credentialsStore: AICredentialsStore = AICredentialsStore(),
        archiveStore: ClipboardArchiveStore = ClipboardArchiveStore(),
        digestStore: WeeklyDigestStore = WeeklyDigestStore(),
        transport: any AIChatTransport = AIHTTPClient(),
        history: ClipboardHistoryModel? = nil,
        library: SnippetLibraryModel? = nil,
        schedulesTimers: Bool = true
    ) {
        self.settingsStore = settingsStore
        self.credentialsStore = credentialsStore
        self.archiveStore = archiveStore
        self.digestStore = digestStore
        self.transport = transport
        self.history = history
        self.library = library
        self.schedulesTimers = schedulesTimers

        do {
            settings = try settingsStore.load()
        } catch {
            settingsLoadError = "无法读取 AI 设置：\(error.localizedDescription)"
            lastError = settingsLoadError
        }

        do {
            try credentialsStore.validateReadable()
        } catch {
            credentialsLoadError = "无法读取本机 API 密钥文件：\(error.localizedDescription)"
            lastError = lastError ?? credentialsLoadError
        }

        do {
            digests = try digestStore.load()
        } catch {
            digestError = "无法读取周报存档：\(error.localizedDescription)"
        }

        if let history {
            attach(history: history, library: library)
        }
        if schedulesTimers {
            startSchedulers()
        }
    }

    deinit {
        autoBatchTask?.cancel()
        autoCategorizeTimer?.cancel()
        weeklyCheckTimer?.cancel()
    }

    func attach(history: ClipboardHistoryModel, library: SnippetLibraryModel?) {
        self.history = history
        self.library = library
        history.attachArchive(store: archiveStore, enabled: settings.clipboardArchiveEnabled)
        history.onArchiveCleared = { [weak self] in self?.resetAutoQueue() }
        history.onArchiveEntryRecorded = { [weak self] id in
            self?.handleNewArchivedEntry(id)
        }
    }

    func startSchedulers() {
        guard schedulesTimers else { return }
        weeklyCheckTimer?.cancel()
        weeklyCheckTimer = Task { [weak self] in
            self?.checkWeeklySchedule()
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(1800)) }
                catch { return }
                guard !Task.isCancelled else { return }
                self?.checkWeeklySchedule()
            }
        }
    }

    func stopSchedulers() {
        resetAutoQueue()
        weeklyCheckTimer?.cancel()
        weeklyCheckTimer = nil
    }

    var isConfigured: Bool {
        guard let active = settings.activeProfile else { return false }
        if !active.requiresAPIKey { return true }
        return (try? credentialsStore.hasKey(for: active.id)) == true
    }

    var activeProfileDisplayName: String {
        settings.activeProfile?.name ?? "未配置模型"
    }

    func maskedKey(for profileID: UUID) -> String? {
        try? credentialsStore.maskedKey(for: profileID)
    }

    func hasKey(for profileID: UUID) -> Bool {
        (try? credentialsStore.hasKey(for: profileID)) == true
    }

    func openAISettings() {
        openSettingsRequested?()
    }

    @discardableResult
    func saveProfile(_ profile: AIProviderProfile, newAPIKey: String, clearAPIKey: Bool, activate: Bool = false) -> Bool {
        var cleaned = profile
        cleaned.name = cleaned.name.trimmingCharacters(in: .whitespacesAndNewlines)
        cleaned.baseURL = cleaned.normalizedBaseURL
        cleaned.model = cleaned.model.trimmingCharacters(in: .whitespacesAndNewlines)

        do {
            try cleaned.validate()
        } catch {
            lastError = error.localizedDescription
            return false
        }

        var candidate = settings
        if let index = candidate.profiles.firstIndex(where: { $0.id == cleaned.id }) {
            candidate.profiles[index] = cleaned
        } else {
            candidate.profiles.append(cleaned)
        }
        if activate || candidate.activeProfileID == nil {
            candidate.activeProfileID = cleaned.id
        }

        let previousSettings = settings
        do {
            let trimmedKey = cleaned.requiresAPIKey ? newAPIKey.trimmingCharacters(in: .whitespacesAndNewlines) : ""
            let previous = settings.profiles.first { $0.id == cleaned.id }
            let changed = previous?.sharesCredentialScope(with: cleaned) != true
            if changed && previous != nil && cleaned.requiresAPIKey && trimmedKey.isEmpty && !clearAPIKey {
                lastError = "模型服务已更改，请重新输入该服务的 API Key。"
                return false
            }
            // Never leave an old key paired with a new destination, even between file writes.
            let oldKey = try credentialsStore.apiKey(for: cleaned.id)
            if changed && oldKey != nil { try credentialsStore.removeAPIKey(for: cleaned.id) }
            do {
                try settingsStore.save(candidate)
            } catch {
                if changed, let oldKey { try? credentialsStore.setAPIKey(oldKey, for: cleaned.id) }
                throw error
            }
            do {
                if clearAPIKey {
                    try credentialsStore.removeAPIKey(for: cleaned.id)
                } else if !trimmedKey.isEmpty {
                    try credentialsStore.setAPIKey(trimmedKey, for: cleaned.id)
                }
            } catch {
                if changed { try credentialsStore.removeAPIKey(for: cleaned.id) }
                try settingsStore.save(previousSettings)
                if changed, let oldKey { try credentialsStore.setAPIKey(oldKey, for: cleaned.id) }
                throw error
            }
            if previousSettings.activeProfile?.id == cleaned.id && (clearAPIKey || !trimmedKey.isEmpty) {
                resetAutoQueue()
            }
            settings = candidate
            settingsLoadError = nil
            credentialsLoadError = nil
            lastError = nil
            status = "已保存「\(cleaned.name)」。当前使用「\(activeProfileDisplayName)」。"
            objectWillChange.send()
            return true
        } catch {
            lastError = "保存配置失败：\(error.localizedDescription)"
            return false
        }
    }

    @discardableResult
    func deleteProfile(_ id: UUID) -> Bool {
        var candidate = settings
        candidate.profiles.removeAll { $0.id == id }
        if candidate.activeProfileID == id {
            candidate.activeProfileID = candidate.profiles.first?.id
        }
        do {
            try settingsStore.save(candidate)
            try? credentialsStore.removeAPIKey(for: id)
            settings = candidate
            lastError = nil
            status = "已删除模型配置。"
            return true
        } catch {
            lastError = "删除配置失败：\(error.localizedDescription)"
            return false
        }
    }

    @discardableResult
    func setActiveProfile(_ id: UUID) -> Bool {
        guard settings.profiles.contains(where: { $0.id == id }) else { return false }
        var candidate = settings
        candidate.activeProfileID = id
        return persistSettings(candidate, status: "已切换当前生效模型。")
    }

    func testConnection(profile: AIProviderProfile, draftAPIKey: String, clearAPIKey: Bool) async -> Result<Int, AIError> {
        var cleaned = profile
        cleaned.name = cleaned.name.trimmingCharacters(in: .whitespacesAndNewlines)
        cleaned.baseURL = cleaned.normalizedBaseURL
        cleaned.model = cleaned.model.trimmingCharacters(in: .whitespacesAndNewlines)

        let resolvedKey: String?
        let trimmedDraft = draftAPIKey.trimmingCharacters(in: .whitespacesAndNewlines)
        if !cleaned.requiresAPIKey || clearAPIKey {
            resolvedKey = nil
        } else if !trimmedDraft.isEmpty {
            resolvedKey = trimmedDraft
        } else if settings.profiles.contains(where: { $0.sharesCredentialScope(with: cleaned) }) {
            resolvedKey = try? credentialsStore.apiKey(for: cleaned.id)
        } else {
            resolvedKey = nil
        }

        if cleaned.requiresAPIKey, (resolvedKey == nil || resolvedKey!.isEmpty) {
            return .failure(.missingAPIKey)
        }

        let start = Date()
        do {
            _ = try await transport.send(profile: cleaned, apiKey: resolvedKey, request: AIPromptBuilder.connectionTestRequest())
            let elapsed = max(0, Int(Date().timeIntervalSince(start) * 1000))
            return .success(elapsed)
        } catch let error as AIError {
            return .failure(error)
        } catch {
            return .failure(.networkUnavailable)
        }
    }

    func setClipboardArchiveEnabled(_ enabled: Bool, clearExistingArchive: Bool) {
        var candidate = settings
        candidate.clipboardArchiveEnabled = enabled
        if !enabled {
            candidate.autoCategorizeEnabled = false
        }
        guard persistSettings(candidate, status: enabled ? "已开启剪贴板本地 7 天归档。" : "已关闭剪贴板本地 7 天归档。") else { return }
        history?.setArchiveEnabled(enabled, clearExisting: clearExistingArchive)
    }

    func clearClipboardArchive() {
        history?.clearArchiveOnly()
        status = "已清空剪贴板本地 7 天归档。"
    }

    func setAutoCategorizeEnabled(_ enabled: Bool) {
        var candidate = settings
        candidate.autoCategorizeEnabled = enabled && candidate.clipboardArchiveEnabled
        _ = persistSettings(candidate, status: candidate.autoCategorizeEnabled ? "已开启低频批量自动分类。" : "已关闭自动分类。")
    }

    func setVoiceControlEnabled(_ enabled: Bool) {
        var candidate = settings
        candidate.voiceControlEnabled = enabled
        _ = persistSettings(candidate, status: enabled ? "已开启长按立方体语音控制。" : "已关闭长按立方体语音控制。")
    }

    func setVoiceAutoSubmitEnabled(_ enabled: Bool) {
        var candidate = settings
        candidate.voiceAutoSubmitEnabled = enabled
        _ = persistSettings(candidate, status: enabled ? "已开启语音停顿自动执行。" : "已关闭语音停顿自动执行（说完按回车执行）。")
    }

    func updateWeeklySchedule(_ schedule: WeeklyDigestSchedule) {
        var candidate = settings
        candidate.weeklyDigestSchedule = schedule
        if persistSettings(candidate, status: "已更新每周汇总设置。") {
            if schedule.mode == .manual {
                pendingReminderWeek = nil
            } else {
                checkWeeklySchedule()
            }
        }
    }

    @discardableResult
    func saveCustomAction(_ action: AICustomTextAction) -> Bool {
        var cleaned = action
        cleaned.title = cleaned.title.trimmingCharacters(in: .whitespacesAndNewlines)
        cleaned.instruction = cleaned.instruction.trimmingCharacters(in: .whitespacesAndNewlines)
        var candidate = settings
        if let idx = candidate.customTextActions.firstIndex(where: { $0.id == cleaned.id }) {
            candidate.customTextActions[idx] = cleaned
        } else {
            candidate.customTextActions.append(cleaned)
        }
        return persistSettings(candidate, status: "已保存快捷指令「\(cleaned.title)」。")
    }

    @discardableResult
    func deleteCustomAction(_ id: UUID) -> Bool {
        var candidate = settings
        candidate.customTextActions.removeAll { $0.id == id }
        return persistSettings(candidate, status: "已删除自定义快捷指令。")
    }

    func categorizeUncategorizedClipboardEntries(limit: Int = AIPromptBuilder.maxClipboardCategorizeBatchSize, targetIDs: Set<UUID>? = nil) async -> Result<ClipboardCategorizeSummary, AIError> {
        guard let history else { return .success(ClipboardCategorizeSummary(categorizedCount: 0, skippedSensitiveCount: 0)) }
        let uncategorized = history.entries.filter {
            $0.category == nil && $0.sourceDeviceName == nil && (targetIDs?.contains($0.id) ?? true)
        }
        var candidates: [(id: UUID, text: String)] = []
        var skippedSensitive = 0
        for entry in uncategorized {
            if SensitiveTextFilter.isSensitive(entry.text) {
                skippedSensitive += 1
                continue
            }
            candidates.append((id: entry.id, text: entry.text))
            if candidates.count >= limit { break }
        }
        guard !candidates.isEmpty else {
            let summary = ClipboardCategorizeSummary(categorizedCount: 0, skippedSensitiveCount: skippedSensitive)
            return .success(summary)
        }

        guard !Task.isCancelled else { return .failure(.cancelled) }
        let request = AIPromptBuilder.clipboardCategorizeRequest(items: candidates)
        let responseResult = await sendWithActiveProfile(request: request, taskLabel: "正在 AI 分类剪贴板…")
        guard !Task.isCancelled else { return .failure(.cancelled) }
        switch responseResult {
        case .failure(let error):
            return .failure(error)
        case .success(let response):
            do {
                let validIDs = Set(candidates.map(\.id))
                let assignments = try AIPromptBuilder.parseCategoryAssignments(response.text, validIDs: validIDs)
                let originals = Dictionary(uniqueKeysWithValues: candidates.map { ($0.id, $0.text) })
                let applied = history.applyAICategories(assignments, originalTexts: originals)
                let summary = ClipboardCategorizeSummary(categorizedCount: applied, skippedSensitiveCount: skippedSensitive)
                return .success(summary)
            } catch let error as AIError {
                return .failure(error)
            } catch {
                let mapped = AIError.invalidResponse(error.localizedDescription)
                return .failure(mapped)
            }
        }
    }

    func suggestSnippetGroups(onlyUngrouped: Bool) async -> Result<SnippetGroupPreview, AIError> {
        guard let library else { return .success(SnippetGroupPreview(suggestions: [], skippedSensitiveCount: 0)) }
        let targetPool = onlyUngrouped
            ? library.items.filter { $0.group.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            : library.items
        var candidates: [TextSnippet] = []
        var skippedSensitive = 0
        for snippet in targetPool {
            if SensitiveTextFilter.isSensitive(snippet) {
                skippedSensitive += 1
            } else {
                candidates.append(snippet)
            }
        }
        guard !candidates.isEmpty else {
            return .success(SnippetGroupPreview(suggestions: [], skippedSensitiveCount: skippedSensitive))
        }

        let request = AIPromptBuilder.snippetGroupRequest(snippets: candidates, existingGroups: library.groups)
        let responseResult = await sendWithActiveProfile(request: request, taskLabel: "正在生成分组建议…")
        guard !Task.isCancelled else { return .failure(.cancelled) }
        switch responseResult {
        case .failure(let error):
            return .failure(error)
        case .success(let response):
            do {
                let suggestions = try AIPromptBuilder.parseSnippetGroupSuggestions(response.text, snippets: candidates)
                return .success(SnippetGroupPreview(suggestions: suggestions, skippedSensitiveCount: skippedSensitive))
            } catch let error as AIError {
                return .failure(error)
            } catch {
                let mapped = AIError.invalidResponse(error.localizedDescription)
                return .failure(mapped)
            }
        }
    }

    @discardableResult
    func applySnippetGroupSuggestions(_ updates: [UUID: String]) -> Int {
        guard let library else { return 0 }
        return library.applyGroupUpdates(updates)
    }

    func generateStructuredSnippet(from text: String) async -> Result<AISnippetDraft, AIError> {
        let existingGroups = library?.groups ?? []
        let request = AIPromptBuilder.structuredSnippetRequest(text: text, existingGroups: existingGroups)
        let responseResult = await sendWithActiveProfile(request: request, taskLabel: "正在 AI 整理常用内容…")
        guard !Task.isCancelled else { return .failure(.cancelled) }
        switch responseResult {
        case .failure(let error):
            return .failure(error)
        case .success(let response):
            do {
                let draft = try AIPromptBuilder.parseStructuredSnippet(response.text, fallbackText: text)
                return .success(draft)
            } catch let error as AIError {
                return .failure(error)
            } catch {
                let mapped = AIError.invalidResponse(error.localizedDescription)
                return .failure(mapped)
            }
        }
    }

    func runTextAction(_ action: BuiltInAITextAction, on text: String) async -> Result<String, AIError> {
        let request = AIPromptBuilder.textActionRequest(text: text, builtIn: action)
        return await sendTextTransform(request: request, label: "正在执行「\(action.title)」…")
    }

    func runCustomTextAction(_ action: AICustomTextAction, on text: String) async -> Result<String, AIError> {
        let request = AIPromptBuilder.customTextActionRequest(text: text, action: action)
        return await sendTextTransform(request: request, label: "正在执行「\(action.title)」…")
    }

    func runAdHocTextAction(instruction: String, on text: String) async -> Result<String, AIError> {
        let request = AIPromptBuilder.adHocTextActionRequest(text: text, instruction: instruction)
        return await sendTextTransform(request: request, label: "正在执行语音指令…")
    }

    func routeVoiceCommand(transcript: String, context: VoiceCommandContext) async -> Result<VoiceCommandAction, AIError> {
        let request = VoiceCommandPromptBuilder.routeRequest(transcript: transcript, context: context)
        let responseResult = await sendWithActiveProfile(request: request, taskLabel: "正在理解语音指令…")
        guard !Task.isCancelled else { return .failure(.cancelled) }
        switch responseResult {
        case .failure(let error):
            return .failure(error)
        case .success(let response):
            do {
                let action = try VoiceCommandPromptBuilder.parseRouteResponse(response.text, context: context)
                return .success(action)
            } catch let error as AIError {
                return .failure(error)
            } catch {
                return .failure(.invalidResponse(error.localizedDescription))
            }
        }
    }

    func sourceBundle(for week: CalendarWeekRange, includeSnippetOverview: Bool = false) -> WeeklyDigestSourceBundle {
        let sessionEntries = history?.entries ?? []
        let archivedEntries = settings.clipboardArchiveEnabled
            ? ((try? archiveStore.load(pruningAt: Date()).entries) ?? [])
            : []
        let snippets = library?.items ?? []
        return WeeklyDigestPlanner.buildSourceBundle(
            week: week,
            sessionEntries: sessionEntries.filter { $0.sourceDeviceName == nil },
            archivedEntries: archivedEntries.filter { $0.sourceDeviceName == nil },
            snippets: snippets,
            includeSnippetOverviewIfEmpty: includeSnippetOverview
        )
    }

    func digestPreview(for week: CalendarWeekRange, includeSnippetOverview: Bool = false) -> DigestPreview? {
        guard let profile = settings.activeProfile else { return nil }
        return DigestPreview(source: sourceBundle(for: week, includeSnippetOverview: includeSnippetOverview), profile: profile)
    }

    func generateWeeklyDigest(for week: CalendarWeekRange, includeSnippetOverview: Bool = false, preview: DigestPreview? = nil) async -> Result<WeeklyDigestRecord, AIError> {
        guard let active = settings.activeProfile else {
            return .failure(.notConfigured)
        }
        let bundle = sourceBundle(for: week, includeSnippetOverview: includeSnippetOverview)
        if let preview, preview.profile != active || preview.source != bundle {
            return .failure(.previewChanged)
        }
        guard !Task.isCancelled else { return .failure(.cancelled) }
        guard !bundle.isEmpty else {
            return .failure(.invalidResponse("该周暂无可汇总的剪贴板或常用内容。"))
        }

        let request = AIPromptBuilder.weeklyDigestRequest(
            weekLabel: week.displayLabel,
            clipboardContext: bundle.clipboardContext,
            snippetContext: bundle.snippetContext
        )
        let responseResult = await sendWithActiveProfile(request: request, taskLabel: "正在生成 \(week.shortLabel) 每周汇总…")
        guard !Task.isCancelled else { return .failure(.cancelled) }
        switch responseResult {
        case .failure(let error):
            return .failure(error)
        case .success(let response):
            let record = WeeklyDigestRecord(
                weekKey: week.weekKey,
                weekStart: week.start,
                weekEnd: week.end,
                generatedAt: Date(),
                profileName: active.name,
                model: response.model,
                clipboardItemCount: bundle.clipboardItemCount,
                snippetItemCount: bundle.snippetItemCount,
                skippedSensitiveCount: bundle.skippedSensitiveCount,
                summaryMarkdown: response.text
            )
            do {
                try digestStore.upsert(record)
                digests = try digestStore.load()
                if pendingReminderWeek?.weekKey == week.weekKey {
                    pendingReminderWeek = nil
                }
                markWeekTriggered(week.weekKey)
                digestError = nil
                digestStatus = "已生成 \(week.shortLabel) 每周汇总。"
                return .success(record)
            } catch {
                let err = AIError.invalidResponse("保存周报失败：\(error.localizedDescription)")
                digestError = err.localizedDescription
                return .failure(err)
            }
        }
    }

    func deleteDigest(_ id: UUID) {
        do {
            try digestStore.delete(id: id)
            digests = try digestStore.load()
            digestError = nil
            digestStatus = "已删除该份周报。"
        } catch {
            digestError = "删除周报失败：\(error.localizedDescription)"
        }
    }

    func dismissReminder() {
        if let week = pendingReminderWeek {
            markWeekTriggered(week.weekKey)
        }
        pendingReminderWeek = nil
    }

    func checkWeeklySchedule(now: Date = Date(), calendar: Calendar = .current) {
        let existingKeys = Set(digests.map(\.weekKey))
        guard let targetWeek = WeeklyDigestPlanner.scheduledTargetWeek(
            schedule: settings.weeklyDigestSchedule,
            existingWeekKeys: existingKeys,
            hasContentForWeek: { [weak self] week in
                guard let self else { return false }
                let bundle = self.sourceBundle(for: week, includeSnippetOverview: false)
                return bundle.clipboardItemCount + bundle.snippetItemCount >= 3
            },
            now: now,
            calendar: calendar
        ) else {
            pendingReminderWeek = nil
            return
        }

        switch settings.weeklyDigestSchedule.mode {
        case .manual:
            return
        case .reminder:
            pendingReminderWeek = targetWeek
        case .autoGenerate:
            guard isConfigured else {
                pendingReminderWeek = targetWeek
                return
            }
            guard autoDigestWeekKey == nil else { return }
            autoDigestWeekKey = targetWeek.weekKey
            Task { [weak self] in
                guard let self else { return }
                defer { self.autoDigestWeekKey = nil }
                guard self.settings.weeklyDigestSchedule.mode == .autoGenerate else { return }
                let result = await self.generateWeeklyDigest(for: targetWeek)
                if case .failure(let error) = result, self.settings.weeklyDigestSchedule.mode == .autoGenerate,
                   self.settings.weeklyDigestSchedule.lastTriggeredWeekKey != targetWeek.weekKey {
                    self.digestError = "自动汇总失败，稍后会重试。\(error.localizedDescription)"
                    self.pendingReminderWeek = targetWeek
                }
            }
        }
    }

    private func resetAutoQueue() {
        pendingEntryIDs.removeAll()
        batchDue = false
        autoCategorizeTimer?.cancel()
        autoCategorizeTimer = nil
        autoBatchTask?.cancel()
    }

    private func handleNewArchivedEntry(_ id: UUID) {
        guard settings.clipboardArchiveEnabled, settings.autoCategorizeEnabled, isConfigured,
              !pendingEntryIDs.contains(id) else { return }
        // Only queue identifiers captured during this opt-in period. Never scan older text.
        if pendingEntryIDs.count >= ClipboardHistory.maximumEntryCount {
            let current = Set(history?.entries.map(\.id) ?? [])
            pendingEntryIDs.removeAll { !current.contains($0) }
        }
        pendingEntryIDs.append(id)
        if pendingEntryIDs.count >= 5 {
            batchDue = true
            drainAutoQueue()
        } else if autoCategorizeTimer == nil {
            autoCategorizeTimer = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(600)) }
                catch { return }
                guard !Task.isCancelled, let self else { return }
                self.autoCategorizeTimer = nil
                self.batchDue = true
                self.drainAutoQueue()
            }
        }
    }

    private func drainAutoQueue() {
        guard isWaitingToCategorize, activeRequestCount == 0, autoBatchTask == nil else { return }
        autoBatchTask = Task { [weak self] in
            guard let self else { return }
            defer {
                self.autoBatchTask = nil
                self.drainAutoQueue()
            }
            guard !Task.isCancelled, self.activeRequestCount == 0, self.isWaitingToCategorize,
                  self.settings.autoCategorizeEnabled, self.settings.clipboardArchiveEnabled else { return }
            self.autoCategorizeTimer?.cancel()
            self.autoCategorizeTimer = nil
            let count = min(self.pendingEntryIDs.count, AIPromptBuilder.maxClipboardCategorizeBatchSize)
            let ids = Set(self.pendingEntryIDs.prefix(count))
            self.pendingEntryIDs.removeFirst(count)
            self.batchDue = !self.pendingEntryIDs.isEmpty
            _ = await self.categorizeUncategorizedClipboardEntries(targetIDs: ids)
        }
    }

    private func markWeekTriggered(_ weekKey: String) {
        guard settings.weeklyDigestSchedule.lastTriggeredWeekKey != weekKey else { return }
        var candidate = settings
        candidate.weeklyDigestSchedule.lastTriggeredWeekKey = weekKey
        _ = persistSettings(candidate, status: "")
    }

    private func sendTextTransform(request: AIChatRequest, label: String) async -> Result<String, AIError> {
        let responseResult = await sendWithActiveProfile(request: request, taskLabel: label)
        switch responseResult {
        case .success(let response):
            return .success(response.text)
        case .failure(let error):
            return .failure(error)
        }
    }

    private func sendWithActiveProfile(request: AIChatRequest, taskLabel: String) async -> Result<AIChatResponse, AIError> {
        guard let profile = settings.activeProfile else {
            return .failure(.notConfigured)
        }
        let apiKey: String?
        do {
            apiKey = profile.requiresAPIKey ? try credentialsStore.apiKey(for: profile.id) : nil
        } catch {
            credentialsLoadError = error.localizedDescription
            lastError = "无法读取本机 API 密钥：\(error.localizedDescription)"
            return .failure(.invalidResponse(error.localizedDescription))
        }
        if profile.requiresAPIKey, (apiKey == nil || apiKey!.isEmpty) {
            return .failure(.missingAPIKey)
        }

        activeRequestCount += 1
        isWorking = activeRequestCount > 0
        activeTaskLabel = taskLabel
        defer {
            activeRequestCount = max(0, activeRequestCount - 1)
            isWorking = activeRequestCount > 0
            if !isWorking {
                activeTaskLabel = ""
                drainAutoQueue()
            }
        }

        do {
            let response = try await transport.send(profile: profile, apiKey: apiKey, request: request)
            return .success(response)
        } catch let error as AIError {
            return .failure(error)
        } catch is CancellationError {
            return .failure(.cancelled)
        } catch {
            return .failure(.networkUnavailable)
        }
    }

    @discardableResult
    private func persistSettings(_ candidate: AISettings, status newStatus: String) -> Bool {
        do {
            try settingsStore.save(candidate)
            settings = candidate
            settingsLoadError = nil
            lastError = nil
            if !newStatus.isEmpty { status = newStatus }
            return true
        } catch {
            lastError = "保存 AI 设置失败：\(error.localizedDescription)"
            return false
        }
    }
}
