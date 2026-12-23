import Foundation
import simd

/// Tracks stationary primary-button holds so they coexist cleanly with clicks and drags.
public struct VoiceHoldGesture: Sendable {
    public enum Phase: Equatable, Sendable {
        case idle
        case armed
        case active
    }

    public let holdDuration: TimeInterval
    public let movementTolerance: Float
    public private(set) var phase: Phase = .idle
    public private(set) var origin: SIMD2<Float>?
    public private(set) var generation: UInt64 = 0

    public init(holdDuration: TimeInterval = 0.42, movementTolerance: Float = 5) {
        self.holdDuration = max(0.1, holdDuration)
        self.movementTolerance = max(0, movementTolerance)
    }

    /// Arms a new press and returns the generation token to match on timer fire.
    @discardableResult
    public mutating func beginPress(at point: SIMD2<Float>, enabled: Bool) -> UInt64? {
        generation &+= 1
        guard enabled else {
            phase = .idle
            origin = nil
            return nil
        }
        phase = .armed
        origin = point
        return generation
    }

    /// Cancels an armed hold once the pointer moves past the drag threshold.
    /// Returns true if the hold was cancelled by movement.
    @discardableResult
    public mutating func pointerMoved(to point: SIMD2<Float>) -> Bool {
        guard phase == .armed, let origin else { return false }
        if simd_length(point - origin) >= movementTolerance {
            phase = .idle
            self.origin = nil
            generation &+= 1
            return true
        }
        return false
    }

    /// Attempts to activate voice listening when the hold timer fires for `token`.
    @discardableResult
    public mutating func activateIfArmed(generation token: UInt64) -> Bool {
        guard phase == .armed, generation == token else { return false }
        phase = .active
        return true
    }

    /// Ends the press. Returns true if voice listening was active and should finish.
    @discardableResult
    public mutating func endPress() -> Bool {
        let wasActive = phase == .active
        phase = .idle
        origin = nil
        generation &+= 1
        return wasActive
    }

    /// Cancels any armed or active hold immediately.
    @discardableResult
    public mutating func cancel() -> Bool {
        let wasActive = phase == .active
        phase = .idle
        origin = nil
        generation &+= 1
        return wasActive
    }
}

/// Detects natural end-of-utterance pauses so hands-free voice commands execute automatically
/// after the speaker finishes, while remaining resilient to ambient background noise.
public struct VoiceSpeechEndDetector: Sendable {
    public enum Decision: Equatable, Sendable {
        case waiting
        case countdown(progress: Double)
        case commit
        case idleTimeout
    }

    public let quietCommitDelay: TimeInterval
    public let stagnantCommitDelay: TimeInterval
    public let speechLevelThreshold: Float
    public let initialSilenceTimeout: TimeInterval

    private var startedAt: TimeInterval = 0
    private var lastTranscript: String = ""
    private var lastTranscriptChangeAt: TimeInterval?
    private var lastSpeechAudioAt: TimeInterval?

    public init(
        quietCommitDelay: TimeInterval = 2.0,
        stagnantCommitDelay: TimeInterval = 2.8,
        speechLevelThreshold: Float = 0.08,
        initialSilenceTimeout: TimeInterval = 12.0
    ) {
        self.quietCommitDelay = max(0.1, quietCommitDelay)
        self.stagnantCommitDelay = max(self.quietCommitDelay, stagnantCommitDelay)
        self.speechLevelThreshold = max(0.01, speechLevelThreshold)
        self.initialSilenceTimeout = max(1.0, initialSilenceTimeout)
    }

    public mutating func reset(at now: TimeInterval) {
        startedAt = now
        lastTranscript = ""
        lastTranscriptChangeAt = nil
        lastSpeechAudioAt = nil
    }

    public mutating func recordTranscript(_ transcript: String, at now: TimeInterval) {
        let trimmed = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed != lastTranscript else { return }
        lastTranscript = trimmed
        lastTranscriptChangeAt = now
    }

    public mutating func recordAudioLevel(_ level: Float, at now: TimeInterval) {
        if level >= speechLevelThreshold {
            lastSpeechAudioAt = now
        }
    }

    public func evaluate(at now: TimeInterval) -> Decision {
        guard let transcriptAt = lastTranscriptChangeAt, !lastTranscript.isEmpty else {
            let lastActivity = max(startedAt, lastSpeechAudioAt ?? startedAt)
            if now - lastActivity >= initialSilenceTimeout {
                return .idleTimeout
            }
            return .waiting
        }

        let transcriptElapsed = max(0, now - transcriptAt)
        let lastVoiceAt = max(transcriptAt, lastSpeechAudioAt ?? transcriptAt)
        let quietElapsed = max(0, now - lastVoiceAt)

        if quietElapsed >= quietCommitDelay || transcriptElapsed >= stagnantCommitDelay {
            return .commit
        }

        let quietProgress = quietElapsed / quietCommitDelay
        if quietProgress >= 0.28 {
            return .countdown(progress: min(1, max(0, quietProgress)))
        }
        let stagnantProgress = transcriptElapsed / stagnantCommitDelay
        if stagnantProgress >= 0.65 {
            return .countdown(progress: min(1, max(0, stagnantProgress)))
        }
        return .waiting
    }
}

public struct VoiceClipboardSuggestion: Identifiable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let symbol: String
    public let action: VoiceCommandAction

    public init(id: String, title: String, symbol: String, action: VoiceCommandAction) {
        self.id = id
        self.title = title
        self.symbol = symbol
        self.action = action
    }
}

public struct VoiceClipboardPrediction: Equatable, Sendable {
    public let categoryBadge: String
    public let previewText: String?
    public let isSensitive: Bool
    public let suggestions: [VoiceClipboardSuggestion]

    public init(
        categoryBadge: String,
        previewText: String?,
        isSensitive: Bool,
        suggestions: [VoiceClipboardSuggestion]
    ) {
        self.categoryBadge = categoryBadge
        self.previewText = previewText
        self.isSensitive = isSensitive
        self.suggestions = suggestions
    }
}

/// Fast, purely local heuristic predictor that inspects clipboard text when voice input opens
/// and suggests the most likely T-Cube actions without sending any data over the network.
public enum VoiceClipboardPredictor {
    public static func predict(clipboardText: String) -> VoiceClipboardPrediction? {
        let trimmed = clipboardText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        let isSensitive = SensitiveTextFilter.isSensitive(trimmed)
        let preview: String? = isSensitive ? nil : singleLinePreview(trimmed)

        if looksLikeLogOrError(trimmed) {
            return VoiceClipboardPrediction(
                categoryBadge: isSensitive ? "疑似敏感日志" : "日志 / 报错",
                previewText: preview,
                isSensitive: isSensitive,
                suggestions: [
                    aiSuggestion(.builtIn(.analyzeLog)),
                    aiSuggestion(.builtIn(.incidentBrief)),
                    aiSuggestion(.builtIn(.summarize))
                ]
            )
        }

        if looksLikeURL(trimmed) {
            return VoiceClipboardPrediction(
                categoryBadge: "网页链接",
                previewText: preview,
                isSensitive: isSensitive,
                suggestions: [
                    aiSuggestion(.captureTemplate, title: "存为常用内容"),
                    builtInSuggestion(.contentLibrary, title: "常用内容库"),
                    builtInSuggestion(.clipboardHistory, title: "剪贴板历史")
                ]
            )
        }

        if looksLikeStructuredTemplate(trimmed) {
            return VoiceClipboardPrediction(
                categoryBadge: isSensitive ? "疑似敏感结构文本" : "结构化 / 模板",
                previewText: preview,
                isSensitive: isSensitive,
                suggestions: [
                    aiSuggestion(.captureTemplate),
                    aiSuggestion(.builtIn(.extractActions), title: "提取关键信息"),
                    aiSuggestion(.builtIn(.polish))
                ]
            )
        }

        if looksLikeEnglishDominant(trimmed) {
            return VoiceClipboardPrediction(
                categoryBadge: "英文文本",
                previewText: preview,
                isSensitive: isSensitive,
                suggestions: [
                    aiSuggestion(.builtIn(.translate), title: "中英互译"),
                    aiSuggestion(.builtIn(.summarize)),
                    aiSuggestion(.builtIn(.polish))
                ]
            )
        }

        if looksLikeMeetingOrTasks(trimmed) {
            return VoiceClipboardPrediction(
                categoryBadge: "沟通 / 纪要",
                previewText: preview,
                isSensitive: isSensitive,
                suggestions: [
                    aiSuggestion(.builtIn(.extractActions), title: "提取待办"),
                    aiSuggestion(.builtIn(.summarize)),
                    aiSuggestion(.builtIn(.polish))
                ]
            )
        }

        if looksLikeCodeOrCommand(trimmed) {
            return VoiceClipboardPrediction(
                categoryBadge: isSensitive ? "疑似敏感代码/配置" : "代码 / 命令",
                previewText: preview,
                isSensitive: isSensitive,
                suggestions: [
                    aiSuggestion(.captureTemplate, title: "存成模板"),
                    aiSuggestion(.builtIn(.analyzeLog), title: "排查分析"),
                    aiSuggestion(.builtIn(.summarize), title: "提炼说明")
                ]
            )
        }

        if trimmed.count >= 120 {
            return VoiceClipboardPrediction(
                categoryBadge: "长文本",
                previewText: preview,
                isSensitive: isSensitive,
                suggestions: [
                    aiSuggestion(.builtIn(.summarize)),
                    aiSuggestion(.builtIn(.outline)),
                    aiSuggestion(.builtIn(.polish))
                ]
            )
        }

        return VoiceClipboardPrediction(
            categoryBadge: isSensitive ? "疑似敏感文本" : "已复制文本",
            previewText: preview,
            isSensitive: isSensitive,
            suggestions: [
                aiSuggestion(.builtIn(.translate)),
                aiSuggestion(.builtIn(.polish)),
                aiSuggestion(.captureTemplate)
            ]
        )
    }

    private static func aiSuggestion(_ target: AIActionTarget, title: String? = nil) -> VoiceClipboardSuggestion {
        let label = title ?? target.defaultTitle
        return VoiceClipboardSuggestion(
            id: "ai-\(target.url.absoluteString)",
            title: label,
            symbol: target.symbol,
            action: .aiAction(target, title: target.defaultTitle)
        )
    }

    private static func builtInSuggestion(_ target: BuiltInActionTarget, title: String? = nil) -> VoiceClipboardSuggestion {
        let label = title ?? target.title
        return VoiceClipboardSuggestion(
            id: "builtin-\(target.rawValue)",
            title: label,
            symbol: target.symbol,
            action: .builtInAction(target)
        )
    }

    private static func singleLinePreview(_ text: String) -> String {
        let collapsed = text
            .replacingOccurrences(of: "\r\n", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .split(whereSeparator: \.isWhitespace)
            .joined(separator: " ")
        if collapsed.count <= 26 {
            return collapsed
        }
        return String(collapsed.prefix(26)) + "…"
    }

    private static func looksLikeLogOrError(_ text: String) -> Bool {
        let lower = text.lowercased()
        let strongMarkers = [
            "traceback", "exception", "stack trace", "panic:", "segfault", "sigtrap",
            "fatal", "nullpointerexception", "err_connection", "http 500", "http 502",
            "http 503", "http 504", "502 bad gateway", "504 gateway", "oomkilled",
            "crashloopbackoff", "caused by:", "error:", "[error]", "[warn]", "level=error"
        ]
        if strongMarkers.contains(where: { lower.contains($0) }) {
            return true
        }
        let lines = text.split(whereSeparator: \.isNewline)
        let logTimestampLines = lines.filter { line in
            let s = String(line)
            return (s.contains("202") && s.contains(":") && (s.contains("ERROR") || s.contains("WARN") || s.contains("INFO")))
        }
        return logTimestampLines.count >= 2
    }

    private static func looksLikeURL(_ text: String) -> Bool {
        guard !text.contains("\n"), !text.contains(" "),
              let url = URL(string: text) else { return false }
        return WebsiteTarget.isValid(url)
    }

    private static func looksLikeStructuredTemplate(_ text: String) -> Bool {
        if text.contains("{{") && text.contains("}}") {
            return true
        }
        let lines = text.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
        guard lines.count >= 2 else { return false }
        let kvLines = lines.filter { line in
            guard let colon = line.firstIndex(where: { $0 == "：" || $0 == ":" }) else { return false }
            let keyLen = line.distance(from: line.startIndex, to: colon)
            let valLen = line.distance(from: line.index(after: colon), to: line.endIndex)
            return keyLen >= 1 && keyLen <= 14 && valLen >= 1 && !line.hasPrefix("http")
        }
        return kvLines.count >= 2
    }

    private static func looksLikeEnglishDominant(_ text: String) -> Bool {
        var latinLetters = 0
        var cjkLetters = 0
        for scalar in text.unicodeScalars {
            if (0x41...0x5A).contains(scalar.value) || (0x61...0x7A).contains(scalar.value) {
                latinLetters += 1
            } else if (0x4E00...0x9FFF).contains(scalar.value) {
                cjkLetters += 1
            }
        }
        guard latinLetters >= 12 else { return false }
        // Exclude raw JSON/code-like snippets with heavy symbol density
        let words = text.split(whereSeparator: \.isWhitespace).count
        guard words >= 3 else { return false }
        return cjkLetters == 0 || Double(latinLetters) / Double(latinLetters + cjkLetters * 3) > 0.72
    }

    private static func looksLikeMeetingOrTasks(_ text: String) -> Bool {
        let markers = [
            "待办", "todo", "行动项", "跟进", "负责人", "截止", "会议纪要",
            "排期", "下一步", "action item", "里程碑", "本周完成", "下周计划"
        ]
        let lower = text.lowercased()
        let hits = markers.filter { lower.contains($0) }.count
        if hits >= 2 { return true }
        if hits == 1 && text.count >= 40 { return true }
        return false
    }

    private static func looksLikeCodeOrCommand(_ text: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if (trimmed.hasPrefix("{") && trimmed.hasSuffix("}")) || (trimmed.hasPrefix("[") && trimmed.hasSuffix("]")) {
            return true
        }
        let markers = [
            "func ", "class ", "struct ", "import ", "const ", "let ", "def ", "return ",
            "select ", "kubectl ", "docker ", "curl ", "ssh ", "git ", "npm ", "swift "
        ]
        let lower = trimmed.lowercased()
        return markers.contains(where: { lower.contains($0) })
    }
}

public enum VoiceCommandAction: Equatable, Sendable {
    case expandFace(CubeFace)
    case launchSlot(face: CubeFace, slot: Int, itemName: String)
    case builtInAction(BuiltInActionTarget)
    case aiAction(AIActionTarget, title: String)
    case adHocClipboardAI(instruction: String, title: String)
    case unsupported(reason: String)

    public var summaryLabel: String {
        switch self {
        case .expandFace(let face):
            "展开\(face.chineseDisplayName)"
        case .launchSlot(_, _, let itemName):
            "打开「\(itemName)」"
        case .builtInAction(let target):
            "执行「\(target.title)」"
        case .aiAction(_, let title):
            "执行「\(title)」"
        case .adHocClipboardAI(_, let title):
            "AI 处理剪贴板 · \(title)"
        case .unsupported(let reason):
            reason
        }
    }
}

public struct VoiceCommandSlotSummary: Equatable, Sendable {
    public let face: CubeFace
    public let slot: Int
    public let name: String
    public let kind: LauncherItem.Kind
    public let builtInAction: BuiltInActionTarget?
    public let aiAction: AIActionTarget?

    public init(
        face: CubeFace,
        slot: Int,
        name: String,
        kind: LauncherItem.Kind,
        builtInAction: BuiltInActionTarget? = nil,
        aiAction: AIActionTarget? = nil
    ) {
        self.face = face
        self.slot = slot
        self.name = name
        self.kind = kind
        self.builtInAction = builtInAction
        self.aiAction = aiAction
    }
}

public struct VoiceCommandFaceSummary: Equatable, Sendable {
    public let face: CubeFace
    public let name: String
    public let slots: [VoiceCommandSlotSummary]

    public init(face: CubeFace, name: String, slots: [VoiceCommandSlotSummary]) {
        self.face = face
        self.name = name
        self.slots = slots
    }
}

public struct VoiceCommandContext: Equatable, Sendable {
    public let faces: [VoiceCommandFaceSummary]
    public let customAIActions: [AICustomTextAction]

    public init(faces: [VoiceCommandFaceSummary], customAIActions: [AICustomTextAction] = []) {
        self.faces = faces
        self.customAIActions = customAIActions
    }

    public init(configuration: CubeConfiguration, customAIActions: [AICustomTextAction] = []) {
        self.faces = CubeFace.allCases.map { face in
            let group = configuration.group(for: face)
            let slots: [VoiceCommandSlotSummary] = group.slots.enumerated().compactMap { index, item in
                guard let item else { return nil }
                return VoiceCommandSlotSummary(
                    face: face,
                    slot: index,
                    name: item.name,
                    kind: item.kind,
                    builtInAction: item.kind == .action ? BuiltInActionTarget.match(item.url) : nil,
                    aiAction: item.kind == .action ? AIActionTarget.match(item.url) : nil
                )
            }
            return VoiceCommandFaceSummary(face: face, name: group.name, slots: slots)
        }
        self.customAIActions = customAIActions
    }

    public func faceSummary(for face: CubeFace) -> VoiceCommandFaceSummary? {
        faces.first { $0.face == face }
    }

    public func slotSummary(face: CubeFace, slot: Int) -> VoiceCommandSlotSummary? {
        faceSummary(for: face)?.slots.first { $0.slot == slot }
    }
}

extension CubeFace {
    public var chineseDisplayName: String {
        switch self {
        case .front: "正面"
        case .right: "右面"
        case .back: "背面"
        case .left: "左面"
        case .top: "顶面"
        case .bottom: "底面"
        }
    }
}

/// Fast, deterministic local matcher for unambiguous cube commands.
/// Returns `nil` when the transcript is free-form or ambiguous so the AI router can handle it.
public enum VoiceCommandLocalMatcher {
    private static let leadingFillers = [
        "请帮我", "麻烦帮我", "帮我一下", "帮我", "给我", "麻烦", "请", "我想", "我要", "能不能", "可以", "直接", "马上", "立刻"
    ]
    private static let actionVerbs = [
        "打开", "展开", "切到", "切换到", "转到", "跳到", "进入", "启动", "运行", "查看", "看看", "显示", "唤起", "呼出", "调出", "执行", "使用", "用一下", "开启"
    ]
    private static let trailingFillers = [
        "功能", "面板", "窗口", "界面", "页面", "工具", "一下", "吧", "呀", "啊", "呢", "呗", "谢谢"
    ]
    private static let clipboardProcessingMarkers = [
        "剪贴板里", "剪切板里", "粘贴板里", "刚才复制", "刚复制", "复制的", "这段", "这些", "改成", "改写成", "翻译成", "译成", "写成", "转换成", "整理成", "变成", "用英文", "用中文", "用日文", "用韩文", "语气", "口吻", "邮件", "周报", "总结一下这段"
    ]

    public static func match(transcript: String, context: VoiceCommandContext) -> VoiceCommandAction? {
        let cleaned = normalizePunctuation(transcript)
        guard !cleaned.isEmpty else { return nil }

        let stripped = stripLeadingFillers(cleaned)
        let target = stripActionAndTrailing(stripped)

        // Check hide cube explicitly before verb stripping eats "隐藏"
        if matchesAny(stripped, candidates: ["隐藏立方体", "隐藏魔方", "收起立方体", "隐藏tcube", "隐藏t-cube", "隐藏窗口", "隐藏一下"]) {
            return .builtInAction(.hideCube)
        }

        // If the user is giving a multi-clause or custom clipboard-processing instruction,
        // let the AI router classify it (or turn it into an ad-hoc clipboard AI command)
        // unless it is a direct short built-in AI trigger.
        let looksLikeAdHocInstruction = looksLikeFreeformClipboardRequest(stripped)

        // 1. Built-in T-Cube actions (clipboard, snippet library, weekly digest, settings)
        if !looksLikeAdHocInstruction {
            if let builtIn = matchBuiltInAction(raw: stripped, target: target) {
                return .builtInAction(builtIn)
            }
        }

        // 2. Face expansion (custom face names like "运维面" or canonical directions like "正面")
        if let face = matchFace(raw: stripped, target: target, context: context) {
            return .expandFace(face)
        }

        // 3. Built-in and custom AI quick actions (exact or clear short triggers)
        if !looksLikeAdHocInstruction {
            if let aiMatch = matchAIAction(raw: stripped, target: target, context: context) {
                return aiMatch
            }
        }

        // 4. Configured launcher slots by name
        if !looksLikeAdHocInstruction {
            if let slotMatch = matchSlot(raw: stripped, target: target, context: context) {
                return slotMatch
            }
        }

        return nil
    }

    private static func normalizePunctuation(_ text: String) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let punctuation = CharacterSet.punctuationCharacters.union(.symbols)
        let scalars = trimmed.unicodeScalars.filter { !punctuation.contains($0) }
        return String(String.UnicodeScalarView(scalars))
            .replacingOccurrences(of: " ", with: "")
            .lowercased()
    }

    private static func stripLeadingFillers(_ text: String) -> String {
        var result = text
        var changed = true
        while changed {
            changed = false
            for filler in leadingFillers where result.hasPrefix(filler) && result.count > filler.count {
                result.removeFirst(filler.count)
                changed = true
            }
        }
        return result
    }

    private static func stripActionAndTrailing(_ text: String) -> String {
        var result = text
        for verb in actionVerbs where result.hasPrefix(verb) && result.count > verb.count {
            result.removeFirst(verb.count)
            break
        }
        var changed = true
        while changed {
            changed = false
            for suffix in trailingFillers where result.hasSuffix(suffix) && result.count > suffix.count {
                result.removeLast(suffix.count)
                changed = true
            }
        }
        return result
    }

    private static func looksLikeFreeformClipboardRequest(_ text: String) -> Bool {
        let shortBuiltInTriggers: Set<String> = [
            "中英互译", "翻译", "翻译一下", "中英文翻译", "翻译功能", "打开翻译", "打开中英互译",
            "润色", "润色改写", "润色一下", "改写",
            "提炼要点", "总结要点", "提炼一下", "总结一下",
            "提取待办", "提取待办与关键信息", "提取待办事项",
            "分析日志", "日志分析", "故障通报", "拟写大纲", "写大纲", "整理成模板", "整理模板", "存成模板"
        ]
        if shortBuiltInTriggers.contains(text) {
            return false
        }
        if clipboardProcessingMarkers.contains(where: { text.contains($0) }) {
            return true
        }
        return text.count >= 14
    }

    private static func matchesAny(_ text: String, candidates: [String]) -> Bool {
        candidates.contains(text)
    }

    private static func matchBuiltInAction(raw: String, target: String) -> BuiltInActionTarget? {
        let checkSet = [raw, target]
        for text in checkSet {
            if ["剪贴板", "剪切板", "粘贴板", "剪贴板历史", "剪切板历史", "粘贴板历史", "历史剪贴板", "历史剪切板"].contains(text) {
                return .clipboardHistory
            }
            if ["常用内容", "常用内容库", "内容库", "常用语", "常用语库", "模板库", "常用模板", "话术库"].contains(text) {
                return .contentLibrary
            }
            if ["每周汇总", "周报", "每周周报", "本周周报", "本周汇总"].contains(text) {
                return .weeklyDigest
            }
            if ["设置", "tcube设置", "t-cube设置", "偏好设置", "打开设置", "系统偏好"].contains(text) && !raw.contains("系统设置") {
                return .settings
            }
            if ["隐藏立方体", "隐藏魔方", "收起立方体"].contains(text) {
                return .hideCube
            }
        }
        return nil
    }

    private static func matchFace(raw: String, target: String, context: VoiceCommandContext) -> CubeFace? {
        // First match user-configured face names (e.g., "运维面", "工作", "办公面")
        var matches: [CubeFace] = []
        for summary in context.faces {
            let normalizedName = normalizePunctuation(summary.name)
            guard !normalizedName.isEmpty else { continue }
            let withoutFaceSuffix = normalizedName.hasSuffix("面") && normalizedName.count > 1
                ? String(normalizedName.dropLast())
                : normalizedName
            let withFaceSuffix = normalizedName.hasSuffix("面") ? normalizedName : normalizedName + "面"
            if target == normalizedName || target == withFaceSuffix || raw == normalizedName || raw == withFaceSuffix {
                matches.append(summary.face)
            } else if target == withoutFaceSuffix && (raw.hasPrefix("打开") || raw.hasPrefix("展开") || raw.hasPrefix("切")) && raw.contains("面") {
                matches.append(summary.face)
            }
        }
        if matches.count == 1 {
            return matches[0]
        }

        // Canonical face directions
        let canonical: [(CubeFace, [String])] = [
            (.front, ["正面", "前面", "第一面"]),
            (.right, ["右面", "右侧面", "右边面"]),
            (.back, ["背面", "后面"]),
            (.left, ["左面", "左侧面", "左边面"]),
            (.top, ["顶面", "上面", "顶部面"]),
            (.bottom, ["底面", "下面", "底部面"])
        ]
        for (face, aliases) in canonical where aliases.contains(target) || aliases.contains(raw) {
            return face
        }
        return nil
    }

    private static func matchAIAction(raw: String, target: String, context: VoiceCommandContext) -> VoiceCommandAction? {
        let candidates = [target, raw]

        // User custom AI actions first (exact title match)
        for custom in context.customAIActions {
            let normalizedTitle = normalizePunctuation(custom.title)
            guard !normalizedTitle.isEmpty else { continue }
            if candidates.contains(normalizedTitle) {
                return .aiAction(.custom(custom.id), title: custom.title)
            }
        }

        let builtInAliases: [(AIActionTarget, [String])] = [
            (.builtIn(.translate), ["中英互译", "中英文互译", "中英翻译", "中英文翻译", "翻译", "互译", "翻译一下"]),
            (.builtIn(.polish), ["润色改写", "润色", "改写", "润色一下"]),
            (.builtIn(.summarize), ["提炼要点", "总结要点", "提炼", "摘要", "总结"]),
            (.builtIn(.extractActions), ["提取待办", "提取待办与关键信息", "提取待办事项", "抽取待办", "待办提取"]),
            (.builtIn(.analyzeLog), ["分析日志", "日志分析", "排查日志", "看日志"]),
            (.builtIn(.incidentBrief), ["故障通报", "写故障通报", "故障播报", "事故通报"]),
            (.builtIn(.outline), ["拟写大纲", "写大纲", "生成大纲", "大纲"]),
            (.captureTemplate, ["整理成模板", "整理模板", "存成模板", "保存为模板", "整理入库"])
        ]

        for (actionTarget, aliases) in builtInAliases {
            if candidates.contains(where: { aliases.contains($0) }) {
                return .aiAction(actionTarget, title: actionTarget.defaultTitle)
            }
        }
        return nil
    }

    private static func matchSlot(raw: String, target: String, context: VoiceCommandContext) -> VoiceCommandAction? {
        guard !target.isEmpty else { return nil }
        var exactMatches: [VoiceCommandSlotSummary] = []
        for face in context.faces {
            for slot in face.slots {
                let normalizedName = normalizePunctuation(slot.name)
                guard !normalizedName.isEmpty else { continue }
                if target == normalizedName || raw == normalizedName {
                    exactMatches.append(slot)
                }
            }
        }
        if exactMatches.count == 1, let slot = exactMatches.first {
            if let builtIn = slot.builtInAction {
                return .builtInAction(builtIn)
            }
            if let aiAction = slot.aiAction {
                return .aiAction(aiAction, title: slot.name)
            }
            return .launchSlot(face: slot.face, slot: slot.slot, itemName: slot.name)
        }
        return nil
    }
}

public enum VoiceCommandPromptBuilder {
    public static let maxTranscriptChars = 500

    public static func routeRequest(transcript: String, context: VoiceCommandContext) -> AIChatRequest {
        let facesPayload: [[String: Any]] = context.faces.map { face in
            [
                "face": face.face.rawValue,
                "displayName": face.face.chineseDisplayName,
                "name": face.name,
                "slots": face.slots.map { slot in
                    [
                        "slot": slot.slot,
                        "name": slot.name,
                        "kind": slot.kind.rawValue
                    ] as [String: Any]
                }
            ]
        }

        let builtInAIPayload: [[String: String]] = AIActionTarget.builtInCases.map { target in
            [
                "id": builtInAIIdentifier(for: target),
                "title": target.defaultTitle
            ]
        }

        let customAIPayload: [[String: String]] = context.customAIActions.map { action in
            [
                "id": action.id.uuidString,
                "title": action.title
            ]
        }

        let builtInToolsPayload: [[String: String]] = BuiltInActionTarget.allCases.map { action in
            [
                "id": action.rawValue,
                "title": action.title
            ]
        }

        let catalog: [String: Any] = [
            "faces": facesPayload,
            "builtInTools": builtInToolsPayload,
            "builtInAIActions": builtInAIPayload,
            "customAIActions": customAIPayload
        ]
        let catalogJSON = (try? JSONSerialization.data(withJSONObject: catalog, options: [.sortedKeys]))
            .flatMap { String(data: $0, encoding: .utf8) } ?? "{}"

        let system = """
        你是 T-Cube 桌面 3D 立方体启动器的语音指令路由器。请根据用户的语音转写文本和下方立方体配置目录，选择最合适的一个动作，并严格只输出单个 JSON 对象（不要输出 Markdown 代码块或任何解释）。

        可选动作 kind（6 选 1）：
        1. 展开某个面（例如「打开运维面」「看看左面」）：
           {"kind":"expandFace","face":"front|right|back|left|top|bottom"}
        2. 打开某个面上的具体快捷入口（应用/网页/文件夹/文件/系统设置）：
           {"kind":"launchSlot","face":"front|right|back|left|top|bottom","slot":0}
        3. 执行 T-Cube 内置功能（剪贴板历史、常用内容、每周汇总、设置、隐藏立方体）：
           {"kind":"builtInAction","action":"clipboardHistory|contentLibrary|weeklyDigest|settings|hideCube"}
        4. 执行内置或已保存的自定义 AI 快捷指令（会自动读取用户剪贴板文本并在卡片中处理）：
           {"kind":"aiAction","aiKind":"builtIn|captureTemplate|custom","id":"translate|summarize|polish|extractActions|analyzeLog|incidentBrief|outline|capture-template|<自定义UUID>"}
        5. 用户口述了一段自由要求，想让 AI 处理当前剪贴板内容（例如「把复制的内容改成正式英文邮件」「总结一下这段会议记录并列出风险」）：
           {"kind":"adHocClipboardAI","title":"简短标题(不超过12字)","instruction":"给文本处理模型的清晰指令"}
        6. 语音内容为空、无关闲聊、或当前立方体无法完成的操作：
           {"kind":"unsupported","reason":"简短中文原因说明"}

        路由规则：
        - 如果用户说打开某个面名称（如运维面、办公面、写作面等），优先返回 expandFace。
        - 如果用户说打开剪贴板/常用内容/周报/设置/隐藏立方体，返回 builtInAction。
        - 如果用户说打开中英互译/翻译/润色/分析日志/故障通报/提炼要点/提取待办/拟写大纲/整理成模板，或提到自定义 AI 指令名称，返回 aiAction。
        - 如果用户针对复制的内容/剪贴板提出了自定义改写、总结、翻译到指定语种或特定格式要求，返回 adHocClipboardAI。
        - 只允许引用目录中实际存在的 face、slot 和 custom UUID。

        当前立方体目录：
        \(catalogJSON)
        """

        let cleanedTranscript = String(transcript.trimmingCharacters(in: .whitespacesAndNewlines).prefix(maxTranscriptChars))
        return AIChatRequest(
            systemPrompt: system,
            userPrompt: "用户语音指令：\(cleanedTranscript)",
            temperature: 0.1,
            maxTokens: 256,
            expectJSON: true
        )
    }

    public static func parseRouteResponse(_ rawText: String, context: VoiceCommandContext) throws -> VoiceCommandAction {
        guard let jsonString = AIProtocolCodec.extractJSON(from: rawText),
              let data = jsonString.data(using: .utf8) else {
            throw AIError.invalidResponse("未在语音路由返回中找到有效 JSON。")
        }

        struct Payload: Decodable {
            let kind: String
            let face: String?
            let slot: Int?
            let action: String?
            let aiKind: String?
            let id: String?
            let title: String?
            let instruction: String?
            let reason: String?
        }

        let payload: Payload
        do {
            payload = try JSONDecoder().decode(Payload.self, from: data)
        } catch {
            throw AIError.invalidResponse("语音路由 JSON 格式无效。")
        }

        switch payload.kind {
        case "expandFace":
            guard let faceRaw = payload.face, let face = CubeFace(rawValue: faceRaw) else {
                throw AIError.invalidResponse("语音路由返回了无效的立方体面。")
            }
            return .expandFace(face)

        case "launchSlot":
            guard let faceRaw = payload.face,
                  let face = CubeFace(rawValue: faceRaw),
                  let slotIndex = payload.slot,
                  let slot = context.slotSummary(face: face, slot: slotIndex) else {
                throw AIError.invalidResponse("语音路由返回了不存在的立方体入口槽位。")
            }
            if let builtIn = slot.builtInAction {
                return .builtInAction(builtIn)
            }
            if let ai = slot.aiAction {
                return .aiAction(ai, title: slot.name)
            }
            return .launchSlot(face: face, slot: slotIndex, itemName: slot.name)

        case "builtInAction":
            guard let actionRaw = payload.action, let builtIn = BuiltInActionTarget(rawValue: actionRaw) else {
                throw AIError.invalidResponse("语音路由返回了无效的内置功能标识。")
            }
            return .builtInAction(builtIn)

        case "aiAction":
            let kind = payload.aiKind ?? ""
            let id = payload.id ?? ""
            if kind == "captureTemplate" || id == "capture-template" {
                return .aiAction(.captureTemplate, title: AIActionTarget.captureTemplate.defaultTitle)
            }
            if kind == "builtIn" || kind.isEmpty, let builtIn = BuiltInAITextAction(rawValue: id) {
                let target = AIActionTarget.builtIn(builtIn)
                return .aiAction(target, title: target.defaultTitle)
            }
            if kind == "custom",
               let uuid = UUID(uuidString: id),
               let custom = context.customAIActions.first(where: { $0.id == uuid }) {
                return .aiAction(.custom(uuid), title: custom.title)
            }
            throw AIError.invalidResponse("语音路由返回了无效的 AI 快捷指令。")

        case "adHocClipboardAI":
            let instruction = (payload.instruction ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !instruction.isEmpty else {
                throw AIError.invalidResponse("语音路由未提供有效的 AI 处理指令。")
            }
            let rawTitle = (payload.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let title = rawTitle.isEmpty ? "语音指令" : String(rawTitle.prefix(20))
            return .adHocClipboardAI(instruction: String(instruction.prefix(600)), title: title)

        case "unsupported":
            let reason = (payload.reason ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return .unsupported(reason: reason.isEmpty ? "暂未识别到可执行的立方体操作。" : String(reason.prefix(120)))

        default:
            throw AIError.invalidResponse("语音路由返回了未知动作类型：\(payload.kind)")
        }
    }

    private static func builtInAIIdentifier(for target: AIActionTarget) -> String {
        switch target {
        case .builtIn(let action): action.rawValue
        case .captureTemplate: "capture-template"
        case .custom(let id): id.uuidString
        }
    }
}
