import { FACES, type Configuration, type Face, type LauncherItem, type Point, type Rect, type Size } from '../shared/contracts';
import type { AICustomTextAction } from '../shared/ai-assistant';
import {
    AI_ACTIONS,
    BUILT_IN_ACTIONS,
    builtInActionTarget,
    matchAIActionTarget,
    websiteURL,
    type BuiltInActionId,
    type BuiltInCubeAIActionId,
    type CubeAIActionTarget,
} from '../shared/shortcut-targets';
import type {
    VoiceClipboardPrediction,
    VoiceClipboardSuggestion,
    VoiceCommandAction,
} from '../shared/voice';
import { extractJSON, isSensitiveText, type AIChatRequest } from './ai-core';

export const VOICE_HUD_DEFAULT_SIZE: Size = { width: 332, height: 132 };
export const VOICE_HUD_EXPANDED_SIZE: Size = { width: 364, height: 192 };
export const VOICE_HUD_GAP = 12;
export const VOICE_HUD_MARGIN = 12;

export function voiceHUDPanelBounds(
    cubeFrame: Rect,
    workArea: Rect,
    panelSize: Size = VOICE_HUD_DEFAULT_SIZE,
): Rect {
    const width = Math.min(panelSize.width, Math.max(1, workArea.width - VOICE_HUD_MARGIN * 2));
    const height = Math.min(panelSize.height, Math.max(1, workArea.height - VOICE_HUD_MARGIN * 2));
    const minX = workArea.x + VOICE_HUD_MARGIN;
    const maxX = workArea.x + workArea.width - width - VOICE_HUD_MARGIN;
    const minY = workArea.y + VOICE_HUD_MARGIN;
    const maxY = workArea.y + workArea.height - height - VOICE_HUD_MARGIN;

    const idealX = Math.max(minX, Math.min(cubeFrame.x + cubeFrame.width / 2 - width / 2, maxX));
    const aboveY = cubeFrame.y - VOICE_HUD_GAP - height;
    const belowY = cubeFrame.y + cubeFrame.height + VOICE_HUD_GAP;

    let y: number;
    if (aboveY >= minY) y = aboveY;
    else if (belowY <= maxY) y = belowY;
    else y = Math.max(minY, Math.min(cubeFrame.y + cubeFrame.height / 2 - height / 2, maxY));

    return {
        x: Math.round(idealX),
        y: Math.round(y),
        width: Math.round(width),
        height: Math.round(height),
    };
}

export const FACE_CHINESE_NAMES: Record<Face, string> = {
    front: '正面',
    right: '右面',
    back: '背面',
    left: '左面',
    top: '顶面',
    bottom: '底面',
};

export function voiceActionSummaryLabel(action: VoiceCommandAction): string {
    switch (action.kind) {
        case 'expandFace':
            return `展开${FACE_CHINESE_NAMES[action.face]}`;
        case 'launchSlot':
            return `打开「${action.itemName}」`;
        case 'builtInAction': {
            if (action.action === 'settings') return '打开「T-Cube 设置」';
            const found = BUILT_IN_ACTIONS.find(item => item.id === action.action);
            return `执行「${found?.name ?? action.action}」`;
        }
        case 'aiAction':
            return `执行「${action.title}」`;
        case 'adHocClipboardAI':
            return `AI 处理剪贴板 · ${action.title}`;
        case 'unsupported':
            return action.reason;
    }
}

export type VoiceHoldPhase = 'idle' | 'armed' | 'active';

export class VoiceHoldGesture {
    readonly holdDurationMs: number;
    readonly movementTolerance: number;
    private _phase: VoiceHoldPhase = 'idle';
    private origin: Point | null = null;
    private _generation = 0;

    constructor(holdDurationMs = 420, movementTolerance = 5) {
        this.holdDurationMs = Math.max(100, holdDurationMs);
        this.movementTolerance = Math.max(0, movementTolerance);
    }

    get phase(): VoiceHoldPhase { return this._phase; }
    get generation(): number { return this._generation; }

    beginPress(point: Point, enabled: boolean): number | null {
        this._generation += 1;
        if (!enabled) {
            this._phase = 'idle';
            this.origin = null;
            return null;
        }
        this._phase = 'armed';
        this.origin = { x: point.x, y: point.y };
        return this._generation;
    }

    pointerMoved(point: Point): boolean {
        if (this._phase !== 'armed' || !this.origin) return false;
        const distance = Math.hypot(point.x - this.origin.x, point.y - this.origin.y);
        if (distance >= this.movementTolerance) {
            this._phase = 'idle';
            this.origin = null;
            this._generation += 1;
            return true;
        }
        return false;
    }

    activateIfArmed(token: number): boolean {
        if (this._phase !== 'armed' || this._generation !== token) return false;
        this._phase = 'active';
        return true;
    }

    endPress(): boolean {
        const wasActive = this._phase === 'active';
        this._phase = 'idle';
        this.origin = null;
        this._generation += 1;
        return wasActive;
    }

    cancel(): boolean {
        const wasActive = this._phase === 'active';
        this._phase = 'idle';
        this.origin = null;
        this._generation += 1;
        return wasActive;
    }
}

export type VoiceSpeechEndDecision =
    | { kind: 'waiting' }
    | { kind: 'countdown'; progress: number }
    | { kind: 'commit' }
    | { kind: 'idleTimeout' };

export class VoiceSpeechEndDetector {
    readonly quietCommitDelayMs: number;
    readonly stagnantCommitDelayMs: number;
    readonly speechLevelThreshold: number;
    readonly initialSilenceTimeoutMs: number;

    private startedAt = 0;
    private lastTranscript = '';
    private lastTranscriptChangeAt: number | null = null;
    private lastSpeechAudioAt: number | null = null;

    constructor(options?: {
        quietCommitDelayMs?: number;
        stagnantCommitDelayMs?: number;
        speechLevelThreshold?: number;
        initialSilenceTimeoutMs?: number;
    }) {
        this.quietCommitDelayMs = Math.max(100, options?.quietCommitDelayMs ?? 2000);
        this.stagnantCommitDelayMs = Math.max(this.quietCommitDelayMs, options?.stagnantCommitDelayMs ?? 2800);
        this.speechLevelThreshold = Math.max(0.01, options?.speechLevelThreshold ?? 0.08);
        this.initialSilenceTimeoutMs = Math.max(1000, options?.initialSilenceTimeoutMs ?? 12_000);
    }

    reset(nowMs: number): void {
        this.startedAt = nowMs;
        this.lastTranscript = '';
        this.lastTranscriptChangeAt = null;
        this.lastSpeechAudioAt = null;
    }

    recordTranscript(transcript: string, nowMs: number): void {
        const trimmed = transcript.trim();
        if (!trimmed || trimmed === this.lastTranscript) return;
        this.lastTranscript = trimmed;
        this.lastTranscriptChangeAt = nowMs;
    }

    recordAudioLevel(level: number, nowMs: number): void {
        if (level >= this.speechLevelThreshold) {
            this.lastSpeechAudioAt = nowMs;
        }
    }

    evaluate(nowMs: number): VoiceSpeechEndDecision {
        if (this.lastTranscriptChangeAt === null || !this.lastTranscript) {
            const lastActivity = Math.max(this.startedAt, this.lastSpeechAudioAt ?? this.startedAt);
            if (nowMs - lastActivity >= this.initialSilenceTimeoutMs) {
                return { kind: 'idleTimeout' };
            }
            return { kind: 'waiting' };
        }

        const transcriptElapsed = Math.max(0, nowMs - this.lastTranscriptChangeAt);
        const lastVoiceAt = Math.max(this.lastTranscriptChangeAt, this.lastSpeechAudioAt ?? this.lastTranscriptChangeAt);
        const quietElapsed = Math.max(0, nowMs - lastVoiceAt);

        if (quietElapsed >= this.quietCommitDelayMs || transcriptElapsed >= this.stagnantCommitDelayMs) {
            return { kind: 'commit' };
        }

        const quietProgress = quietElapsed / this.quietCommitDelayMs;
        if (quietProgress >= 0.28) {
            return { kind: 'countdown', progress: Math.min(1, Math.max(0, quietProgress)) };
        }
        const stagnantProgress = transcriptElapsed / this.stagnantCommitDelayMs;
        if (stagnantProgress >= 0.65) {
            return { kind: 'countdown', progress: Math.min(1, Math.max(0, stagnantProgress)) };
        }
        return { kind: 'waiting' };
    }
}

export interface VoiceCommandSlotSummary {
    face: Face;
    slot: number;
    name: string;
    kind: LauncherItem['kind'];
    builtInAction?: BuiltInActionId;
    aiAction?: CubeAIActionTarget;
}

export interface VoiceCommandFaceSummary {
    face: Face;
    name: string;
    slots: VoiceCommandSlotSummary[];
}

export interface VoiceCommandContext {
    faces: VoiceCommandFaceSummary[];
    customAIActions: AICustomTextAction[];
}

export function buildVoiceCommandContext(
    configuration: Configuration,
    customAIActions: AICustomTextAction[] = [],
): VoiceCommandContext {
    const faces: VoiceCommandFaceSummary[] = FACES.map(face => {
        const group = configuration.groups[face];
        const slots: VoiceCommandSlotSummary[] = [];
        group.slots.forEach((item, slot) => {
            if (!item) return;
            let builtInAction: BuiltInActionId | undefined;
            let aiAction: CubeAIActionTarget | undefined;
            if (item.kind === 'action') {
                const matchedAI = matchAIActionTarget(item.path);
                if (matchedAI) {
                    aiAction = matchedAI;
                } else {
                    try {
                        builtInAction = builtInActionTarget(item.path).id;
                    } catch {
                        // ignore unrecognized legacy action
                    }
                }
            }
            slots.push({ face, slot, name: item.name, kind: item.kind, builtInAction, aiAction });
        });
        return { face, name: group.name, slots };
    });
    return { faces, customAIActions };
}

function builtInAIActionTarget(id: BuiltInCubeAIActionId): CubeAIActionTarget {
    const found = AI_ACTIONS.find(item => item.id === id)!;
    return { kind: 'builtIn', actionId: found.id, name: found.name, uri: found.uri };
}

function normalizePunctuation(text: string): string {
    return text
        .trim()
        .replace(/[\p{P}\p{S}\s]+/gu, '')
        .toLowerCase();
}

const LEADING_FILLERS = [
    '请帮我', '麻烦帮我', '帮我一下', '帮我', '给我', '麻烦', '请', '我想', '我要', '能不能', '可以', '直接', '马上', '立刻',
];
const ACTION_VERBS = [
    '打开', '展开', '切到', '切换到', '转到', '跳到', '进入', '启动', '运行', '查看', '看看', '显示', '唤起', '呼出', '调出', '执行', '使用', '用一下', '开启',
];
const TRAILING_FILLERS = [
    '功能', '面板', '窗口', '界面', '页面', '工具', '一下', '吧', '呀', '啊', '呢', '呗', '谢谢',
];
const CLIPBOARD_PROCESSING_MARKERS = [
    '剪贴板里', '剪切板里', '粘贴板里', '刚才复制', '刚复制', '复制的', '这段', '这些',
    '改成', '改写成', '翻译成', '译成', '写成', '转换成', '整理成', '变成',
    '用英文', '用中文', '用日文', '用韩文', '语气', '口吻', '邮件', '周报', '总结一下这段',
];
const SHORT_BUILTIN_TRIGGERS = new Set([
    '中英互译', '翻译', '翻译一下', '中英文翻译', '翻译功能', '打开翻译', '打开中英互译',
    '润色', '润色改写', '润色一下', '改写',
    '提炼要点', '总结要点', '提炼一下', '总结一下',
    '提取待办', '提取待办与关键信息', '提取待办事项',
    '分析日志', '日志分析', '故障通报', '拟写大纲', '写大纲', '整理成模板', '整理模板', '存成模板',
]);

function stripLeadingFillers(text: string): string {
    let result = text;
    let changed = true;
    while (changed) {
        changed = false;
        for (const filler of LEADING_FILLERS) {
            if (result.startsWith(filler) && result.length > filler.length) {
                result = result.slice(filler.length);
                changed = true;
            }
        }
    }
    return result;
}

function stripActionAndTrailing(text: string): string {
    let result = text;
    for (const verb of ACTION_VERBS) {
        if (result.startsWith(verb) && result.length > verb.length) {
            result = result.slice(verb.length);
            break;
        }
    }
    let changed = true;
    while (changed) {
        changed = false;
        for (const suffix of TRAILING_FILLERS) {
            if (result.endsWith(suffix) && result.length > suffix.length) {
                result = result.slice(0, -suffix.length);
                changed = true;
            }
        }
    }
    return result;
}

function looksLikeFreeformClipboardRequest(text: string): boolean {
    if (SHORT_BUILTIN_TRIGGERS.has(text)) return false;
    if (CLIPBOARD_PROCESSING_MARKERS.some(marker => text.includes(marker))) return true;
    return text.length >= 14;
}

export function matchLocalVoiceCommand(
    transcript: string,
    context: VoiceCommandContext,
): VoiceCommandAction | null {
    const cleaned = normalizePunctuation(transcript);
    if (!cleaned) return null;

    const stripped = stripLeadingFillers(cleaned);
    const target = stripActionAndTrailing(stripped);

    if (['隐藏立方体', '隐藏魔方', '收起立方体', '隐藏tcube', '隐藏窗口', '隐藏一下'].includes(stripped)) {
        return { kind: 'builtInAction', action: 'hideCube' };
    }

    const freeform = looksLikeFreeformClipboardRequest(stripped);

    if (!freeform) {
        const builtIn = matchBuiltInAction(stripped, target);
        if (builtIn) return { kind: 'builtInAction', action: builtIn };
    }

    const face = matchFace(stripped, target, context);
    if (face) return { kind: 'expandFace', face };

    if (!freeform) {
        const ai = matchAIAction(stripped, target, context);
        if (ai) return ai;
        const slot = matchSlot(stripped, target, context);
        if (slot) return slot;
    }

    return null;
}

function matchBuiltInAction(raw: string, target: string): BuiltInActionId | 'settings' | null {
    for (const text of [raw, target]) {
        if (['剪贴板', '剪切板', '粘贴板', '剪贴板历史', '剪切板历史', '粘贴板历史', '历史剪贴板', '历史剪切板'].includes(text)) {
            return 'clipboardHistory';
        }
        if (['常用内容', '常用内容库', '内容库', '常用语', '常用语库', '模板库', '常用模板', '话术库'].includes(text)) {
            return 'snippetLibrary';
        }
        if (['每周汇总', '周报', '每周周报', '本周周报', '本周汇总'].includes(text)) {
            return 'weeklyDigest';
        }
        if (['设置', 'tcube设置', '偏好设置', '打开设置'].includes(text) && !raw.includes('系统设置')) {
            return 'settings';
        }
        if (['隐藏立方体', '隐藏魔方', '收起立方体'].includes(text)) {
            return 'hideCube';
        }
    }
    return null;
}

function matchFace(raw: string, target: string, context: VoiceCommandContext): Face | null {
    const matches: Face[] = [];
    for (const summary of context.faces) {
        const normalizedName = normalizePunctuation(summary.name);
        if (!normalizedName) continue;
        const withoutFace = normalizedName.endsWith('面') && normalizedName.length > 1
            ? normalizedName.slice(0, -1)
            : normalizedName;
        const withFace = normalizedName.endsWith('面') ? normalizedName : `${normalizedName}面`;
        if (target === normalizedName || target === withFace || raw === normalizedName || raw === withFace) {
            matches.push(summary.face);
        } else if (target === withoutFace && (raw.startsWith('打开') || raw.startsWith('展开') || raw.startsWith('切')) && raw.includes('面')) {
            matches.push(summary.face);
        }
    }
    if (matches.length === 1) return matches[0];

    const canonical: ReadonlyArray<[Face, string[]]> = [
        ['front', ['正面', '前面', '第一面']],
        ['right', ['右面', '右侧面', '右边面']],
        ['back', ['背面', '后面']],
        ['left', ['左面', '左侧面', '左边面']],
        ['top', ['顶面', '上面', '顶部面']],
        ['bottom', ['底面', '下面', '底部面']],
    ];
    for (const [face, aliases] of canonical) {
        if (aliases.includes(target) || aliases.includes(raw)) return face;
    }
    return null;
}

function matchAIAction(raw: string, target: string, context: VoiceCommandContext): VoiceCommandAction | null {
    const candidates = [target, raw];
    for (const custom of context.customAIActions) {
        const normalized = normalizePunctuation(custom.title);
        if (normalized && candidates.includes(normalized)) {
            return {
                kind: 'aiAction',
                target: {
                    kind: 'custom',
                    customActionId: custom.id.toLowerCase(),
                    name: custom.title,
                    uri: `tcube-action:ai/custom/${custom.id.toLowerCase()}`,
                },
                title: custom.title,
            };
        }
    }

    const aliases: ReadonlyArray<[BuiltInCubeAIActionId, string[]]> = [
        ['translate', ['中英互译', '中英文互译', '中英翻译', '中英文翻译', '翻译', '互译', '翻译一下']],
        ['polish', ['润色改写', '润色', '改写', '润色一下']],
        ['summarize', ['提炼要点', '总结要点', '提炼', '摘要', '总结']],
        ['extractActions', ['提取待办', '提取待办与关键信息', '提取待办事项', '抽取待办', '待办提取']],
        ['analyzeLog', ['分析日志', '日志分析', '排查日志', '看日志']],
        ['incidentBrief', ['故障通报', '写故障通报', '故障播报', '事故通报']],
        ['outline', ['拟写大纲', '写大纲', '生成大纲', '大纲']],
        ['captureTemplate', ['整理成模板', '整理模板', '存成模板', '保存为模板', '整理入库']],
    ];

    for (const [id, list] of aliases) {
        if (candidates.some(c => list.includes(c))) {
            const actionTarget = builtInAIActionTarget(id);
            return { kind: 'aiAction', target: actionTarget, title: actionTarget.name };
        }
    }
    return null;
}

function matchSlot(raw: string, target: string, context: VoiceCommandContext): VoiceCommandAction | null {
    if (!target) return null;
    const exact: VoiceCommandSlotSummary[] = [];
    for (const face of context.faces) {
        for (const slot of face.slots) {
            const normalized = normalizePunctuation(slot.name);
            if (normalized && (target === normalized || raw === normalized)) {
                exact.push(slot);
            }
        }
    }
    if (exact.length === 1) {
        const matched = exact[0];
        if (matched.builtInAction) return { kind: 'builtInAction', action: matched.builtInAction };
        if (matched.aiAction) return { kind: 'aiAction', target: matched.aiAction, title: matched.name };
        return { kind: 'launchSlot', face: matched.face, slot: matched.slot, itemName: matched.name };
    }
    return null;
}

export const VoiceCommandPromptBuilder = {
    maxTranscriptChars: 500,

    routeRequest(transcript: string, context: VoiceCommandContext): AIChatRequest {
        const catalog = {
            faces: context.faces.map(face => ({
                face: face.face,
                displayName: FACE_CHINESE_NAMES[face.face],
                name: face.name,
                slots: face.slots.map(slot => ({
                    slot: slot.slot,
                    name: slot.name,
                    kind: slot.kind,
                })),
            })),
            builtInTools: [
                ...BUILT_IN_ACTIONS.map(item => ({ id: item.id, title: item.name })),
                { id: 'settings', title: 'T-Cube 设置' },
            ],
            builtInAIActions: AI_ACTIONS.map(item => ({ id: item.id, title: item.name })),
            customAIActions: context.customAIActions.map(item => ({ id: item.id, title: item.title })),
        };

        const systemPrompt = [
            '你是 T-Cube 桌面 3D 立方体启动器的语音指令路由器。请根据用户的语音转写文本和下方立方体配置目录，选择最合适的一个动作，并严格只输出单个 JSON 对象（不要输出 Markdown 代码块或任何解释）。',
            '',
            '可选动作 kind（6 选 1）：',
            '1. 展开某个面（例如「打开运维面」「看看左面」）：',
            '   {"kind":"expandFace","face":"front|right|back|left|top|bottom"}',
            '2. 打开某个面上的具体快捷入口（应用/网页/文件夹/文件/系统设置）：',
            '   {"kind":"launchSlot","face":"front|right|back|left|top|bottom","slot":0}',
            '3. 执行 T-Cube 内置功能（剪贴板历史、常用内容库、每周汇总、设置、隐藏立方体）：',
            '   {"kind":"builtInAction","action":"clipboardHistory|snippetLibrary|weeklyDigest|settings|hideCube"}',
            '4. 执行内置或已保存的自定义 AI 快捷指令（会自动读取用户剪贴板文本并在卡片中处理）：',
            '   {"kind":"aiAction","aiKind":"builtIn|custom","id":"translate|summarize|polish|extractActions|analyzeLog|incidentBrief|outline|captureTemplate|<自定义ID>"}',
            '5. 用户口述了一段自由要求，想让 AI 处理当前剪贴板内容（例如「把复制的内容改成正式英文邮件」「总结一下这段会议记录并列出风险」）：',
            '   {"kind":"adHocClipboardAI","title":"简短标题(不超过12字)","instruction":"给文本处理模型的清晰指令"}',
            '6. 语音内容为空、无关闲聊、或当前立方体无法完成的操作：',
            '   {"kind":"unsupported","reason":"简短中文原因说明"}',
            '',
            '路由规则：',
            '- 如果用户说打开某个面名称（如运维面、办公面、写作面等），优先返回 expandFace。',
            '- 如果用户说打开剪贴板/常用内容/周报/设置/隐藏立方体，返回 builtInAction。',
            '- 如果用户说打开中英互译/翻译/润色/分析日志/故障通报/提炼要点/提取待办/拟写大纲/整理成模板，或提到自定义 AI 指令名称，返回 aiAction。',
            '- 如果用户针对复制的内容/剪贴板提出了自定义改写、总结、翻译到指定语种或特定格式要求，返回 adHocClipboardAI。',
            '- 只允许引用目录中实际存在的 face、slot 和 custom ID。',
            '',
            '当前立方体目录：',
            JSON.stringify(catalog),
        ].join('\n');

        return {
            systemPrompt,
            userPrompt: `用户语音指令：${transcript.trim().slice(0, this.maxTranscriptChars)}`,
            temperature: 0.1,
            maxTokens: 256,
            expectJSON: true,
        };
    },

    parseRouteResponse(rawText: string, context: VoiceCommandContext): VoiceCommandAction {
        const jsonString = extractJSON(rawText);
        if (!jsonString) throw new Error('未在语音路由返回中找到有效 JSON。');
        let payload: Record<string, unknown>;
        try {
            const parsed = JSON.parse(jsonString);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                throw new Error('not object');
            }
            payload = parsed as Record<string, unknown>;
        } catch {
            throw new Error('语音路由 JSON 格式无效。');
        }

        const kind = payload.kind;
        switch (kind) {
            case 'expandFace': {
                const face = payload.face as Face;
                if (!FACES.includes(face)) throw new Error('语音路由返回了无效的立方体面。');
                return { kind: 'expandFace', face };
            }
            case 'launchSlot': {
                const face = payload.face as Face;
                const slotIndex = payload.slot;
                if (!FACES.includes(face) || typeof slotIndex !== 'number' || !Number.isInteger(slotIndex)) {
                    throw new Error('语音路由返回了不存在的立方体入口槽位。');
                }
                const faceSummary = context.faces.find(item => item.face === face);
                const slot = faceSummary?.slots.find(item => item.slot === slotIndex);
                if (!slot) throw new Error('语音路由返回了不存在的立方体入口槽位。');
                if (slot.builtInAction) return { kind: 'builtInAction', action: slot.builtInAction };
                if (slot.aiAction) return { kind: 'aiAction', target: slot.aiAction, title: slot.name };
                return { kind: 'launchSlot', face, slot: slotIndex, itemName: slot.name };
            }
            case 'builtInAction': {
                const actionRaw = payload.action;
                if (actionRaw === 'contentLibrary') return { kind: 'builtInAction', action: 'snippetLibrary' };
                if (actionRaw === 'settings') return { kind: 'builtInAction', action: 'settings' };
                if (typeof actionRaw === 'string' && BUILT_IN_ACTIONS.some(item => item.id === actionRaw)) {
                    return { kind: 'builtInAction', action: actionRaw as BuiltInActionId };
                }
                throw new Error('语音路由返回了无效的内置功能标识。');
            }
            case 'aiAction': {
                const aiKind = typeof payload.aiKind === 'string' ? payload.aiKind : '';
                const id = typeof payload.id === 'string' ? payload.id : '';
                if (aiKind === 'captureTemplate' || id === 'capture-template' || id === 'captureTemplate') {
                    const target = builtInAIActionTarget('captureTemplate');
                    return { kind: 'aiAction', target, title: target.name };
                }
                if ((aiKind === 'builtIn' || !aiKind) && AI_ACTIONS.some(item => item.id === id)) {
                    const target = builtInAIActionTarget(id as BuiltInCubeAIActionId);
                    return { kind: 'aiAction', target, title: target.name };
                }
                if (aiKind === 'custom' && id) {
                    const custom = context.customAIActions.find(item => item.id.toLowerCase() === id.toLowerCase());
                    if (custom) {
                        return {
                            kind: 'aiAction',
                            target: {
                                kind: 'custom',
                                customActionId: custom.id.toLowerCase(),
                                name: custom.title,
                                uri: `tcube-action:ai/custom/${custom.id.toLowerCase()}`,
                            },
                            title: custom.title,
                        };
                    }
                }
                throw new Error('语音路由返回了无效的 AI 快捷指令。');
            }
            case 'adHocClipboardAI': {
                const instruction = typeof payload.instruction === 'string' ? payload.instruction.trim() : '';
                if (!instruction) throw new Error('语音路由未提供有效的 AI 处理指令。');
                const rawTitle = typeof payload.title === 'string' ? payload.title.trim() : '';
                return {
                    kind: 'adHocClipboardAI',
                    instruction: instruction.slice(0, 600),
                    title: rawTitle ? rawTitle.slice(0, 20) : '语音指令',
                };
            }
            case 'unsupported': {
                const reason = typeof payload.reason === 'string' ? payload.reason.trim() : '';
                return {
                    kind: 'unsupported',
                    reason: reason ? reason.slice(0, 120) : '暂未识别到可执行的立方体操作。',
                };
            }
            default:
                throw new Error(`语音路由返回了未知动作类型：${String(kind)}`);
        }
    },
};

export function predictClipboardVoiceSuggestions(clipboardText: string): VoiceClipboardPrediction | null {
    const trimmed = clipboardText.trim();
    if (!trimmed) return null;

    const sensitive = isSensitiveText(trimmed);
    const previewText = sensitive ? null : singleLinePreview(trimmed);

    if (looksLikeLogOrError(trimmed)) {
        return {
            categoryBadge: sensitive ? '疑似敏感日志' : '日志 / 报错',
            previewText,
            isSensitive: sensitive,
            suggestions: [
                aiSuggestion('analyzeLog', '志'),
                aiSuggestion('incidentBrief', '报'),
                aiSuggestion('summarize', '要'),
            ],
        };
    }

    if (looksLikeURL(trimmed)) {
        return {
            categoryBadge: '网页链接',
            previewText,
            isSensitive: sensitive,
            suggestions: [
                aiSuggestion('captureTemplate', '模', '存为常用内容'),
                builtInSuggestion('snippetLibrary', '库', '常用内容库'),
                builtInSuggestion('clipboardHistory', '剪', '剪贴板历史'),
            ],
        };
    }

    if (looksLikeStructuredTemplate(trimmed)) {
        return {
            categoryBadge: sensitive ? '疑似敏感结构文本' : '结构化 / 模板',
            previewText,
            isSensitive: sensitive,
            suggestions: [
                aiSuggestion('captureTemplate', '模'),
                aiSuggestion('extractActions', '办', '提取关键信息'),
                aiSuggestion('polish', '润'),
            ],
        };
    }

    if (looksLikeEnglishDominant(trimmed)) {
        return {
            categoryBadge: '英文文本',
            previewText,
            isSensitive: sensitive,
            suggestions: [
                aiSuggestion('translate', '译', '中英互译'),
                aiSuggestion('summarize', '要'),
                aiSuggestion('polish', '润'),
            ],
        };
    }

    if (looksLikeMeetingOrTasks(trimmed)) {
        return {
            categoryBadge: '沟通 / 纪要',
            previewText,
            isSensitive: sensitive,
            suggestions: [
                aiSuggestion('extractActions', '办', '提取待办'),
                aiSuggestion('summarize', '要'),
                aiSuggestion('polish', '润'),
            ],
        };
    }

    if (looksLikeCodeOrCommand(trimmed)) {
        return {
            categoryBadge: sensitive ? '疑似敏感代码/配置' : '代码 / 命令',
            previewText,
            isSensitive: sensitive,
            suggestions: [
                aiSuggestion('captureTemplate', '模', '存成模板'),
                aiSuggestion('analyzeLog', '志', '排查分析'),
                aiSuggestion('summarize', '要', '提炼说明'),
            ],
        };
    }

    if (trimmed.length >= 120) {
        return {
            categoryBadge: '长文本',
            previewText,
            isSensitive: sensitive,
            suggestions: [
                aiSuggestion('summarize', '要'),
                aiSuggestion('outline', '纲'),
                aiSuggestion('polish', '润'),
            ],
        };
    }

    return {
        categoryBadge: sensitive ? '疑似敏感文本' : '已复制文本',
        previewText,
        isSensitive: sensitive,
        suggestions: [
            aiSuggestion('translate', '译'),
            aiSuggestion('polish', '润'),
            aiSuggestion('captureTemplate', '模'),
        ],
    };
}

function aiSuggestion(id: BuiltInCubeAIActionId, icon: string, title?: string): VoiceClipboardSuggestion {
    const target = builtInAIActionTarget(id);
    return {
        id: `ai-${target.uri}`,
        title: title ?? target.name,
        icon,
        action: { kind: 'aiAction', target, title: target.name },
    };
}

function builtInSuggestion(action: BuiltInActionId, icon: string, title: string): VoiceClipboardSuggestion {
    return {
        id: `builtin-${action}`,
        title,
        icon,
        action: { kind: 'builtInAction', action },
    };
}

function singleLinePreview(text: string): string {
    const collapsed = text.replace(/\s+/g, ' ').trim();
    return collapsed.length <= 26 ? collapsed : `${collapsed.slice(0, 26)}…`;
}

function looksLikeLogOrError(text: string): boolean {
    const lower = text.toLowerCase();
    const markers = [
        'traceback', 'exception', 'stack trace', 'panic:', 'segfault', 'sigtrap',
        'fatal', 'nullpointerexception', 'err_connection', 'http 500', 'http 502',
        'http 503', 'http 504', '502 bad gateway', '504 gateway', 'oomkilled',
        'crashloopbackoff', 'caused by:', 'error:', '[error]', '[warn]', 'level=error',
    ];
    if (markers.some(marker => lower.includes(marker))) return true;
    const lines = text.split(/\r?\n/);
    const timestampLogLines = lines.filter(line =>
        line.includes('202') && line.includes(':') && (line.includes('ERROR') || line.includes('WARN') || line.includes('INFO')),
    );
    return timestampLogLines.length >= 2;
}

function looksLikeURL(text: string): boolean {
    if (/\s/.test(text)) return false;
    try {
        websiteURL(text);
        return true;
    } catch {
        return false;
    }
}

function looksLikeStructuredTemplate(text: string): boolean {
    if (text.includes('{{') && text.includes('}}')) return true;
    const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (lines.length < 2) return false;
    const kvLines = lines.filter(line => {
        if (line.startsWith('http://') || line.startsWith('https://')) return false;
        const match = /^([^：:]{1,14})[：:]\s*(\S.*)$/.exec(line);
        return Boolean(match);
    });
    return kvLines.length >= 2;
}

function looksLikeEnglishDominant(text: string): boolean {
    let latin = 0;
    let cjk = 0;
    for (const ch of text) {
        const code = ch.codePointAt(0) ?? 0;
        if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) latin += 1;
        else if (code >= 0x4e00 && code <= 0x9fff) cjk += 1;
    }
    if (latin < 12) return false;
    const words = text.split(/\s+/).filter(Boolean).length;
    if (words < 3) return false;
    return cjk === 0 || latin / (latin + cjk * 3) > 0.72;
}

function looksLikeMeetingOrTasks(text: string): boolean {
    const markers = [
        '待办', 'todo', '行动项', '跟进', '负责人', '截止', '会议纪要',
        '排期', '下一步', 'action item', '里程碑', '本周完成', '下周计划',
    ];
    const lower = text.toLowerCase();
    const hits = markers.filter(marker => lower.includes(marker)).length;
    return hits >= 2 || (hits === 1 && text.length >= 40);
}

function looksLikeCodeOrCommand(text: string): boolean {
    if ((text.startsWith('{') && text.endsWith('}')) || (text.startsWith('[') && text.endsWith(']'))) {
        return true;
    }
    const markers = [
        'func ', 'class ', 'struct ', 'import ', 'const ', 'let ', 'def ', 'return ',
        'select ', 'kubectl ', 'docker ', 'curl ', 'ssh ', 'git ', 'npm ', 'swift ',
    ];
    const lower = text.toLowerCase();
    return markers.some(marker => lower.includes(marker));
}
