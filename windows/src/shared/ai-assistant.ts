import type { SnippetField } from './productivity';
import type { CubeAIActionTarget } from './shortcut-targets';

export type AIProtocolKind = 'openAICompatible' | 'anthropic' | 'gemini';

export type AIProviderPresetId =
    | 'openai'
    | 'anthropic'
    | 'gemini'
    | 'deepseek'
    | 'qwen'
    | 'zhipu'
    | 'kimi'
    | 'openrouter'
    | 'ollama'
    | 'custom';

export interface AIProviderPresetSpec {
    readonly id: AIProviderPresetId;
    readonly displayName: string;
    readonly protocolKind: AIProtocolKind;
    readonly baseURL: string;
    readonly model: string;
    readonly requiresAPIKey: boolean;
}

export const AI_PROVIDER_PRESETS: readonly AIProviderPresetSpec[] = [
    { id: 'openai', displayName: 'OpenAI', protocolKind: 'openAICompatible', baseURL: 'https://api.openai.com/v1', model: 'gpt-4o-mini', requiresAPIKey: true },
    { id: 'anthropic', displayName: 'Anthropic Claude', protocolKind: 'anthropic', baseURL: 'https://api.anthropic.com/v1', model: 'claude-3-5-haiku-latest', requiresAPIKey: true },
    { id: 'gemini', displayName: 'Google Gemini', protocolKind: 'gemini', baseURL: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash', requiresAPIKey: true },
    { id: 'deepseek', displayName: 'DeepSeek', protocolKind: 'openAICompatible', baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-chat', requiresAPIKey: true },
    { id: 'qwen', displayName: '通义千问 Qwen', protocolKind: 'openAICompatible', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', requiresAPIKey: true },
    { id: 'zhipu', displayName: '智谱 GLM', protocolKind: 'openAICompatible', baseURL: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', requiresAPIKey: true },
    { id: 'kimi', displayName: 'Kimi (Moonshot)', protocolKind: 'openAICompatible', baseURL: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', requiresAPIKey: true },
    { id: 'openrouter', displayName: 'OpenRouter', protocolKind: 'openAICompatible', baseURL: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini', requiresAPIKey: true },
    { id: 'ollama', displayName: '本地 Ollama', protocolKind: 'openAICompatible', baseURL: 'http://localhost:11434/v1', model: 'qwen2.5:7b', requiresAPIKey: false },
    { id: 'custom', displayName: '自定义配置', protocolKind: 'openAICompatible', baseURL: '', model: '', requiresAPIKey: true },
] as const;

export const MAX_AI_CUSTOM_ACTIONS = 20;

export const AI_PROTOCOL_LABELS: Record<AIProtocolKind, string> = {
    openAICompatible: 'OpenAI 兼容',
    anthropic: 'Anthropic',
    gemini: 'Google Gemini',
};

export const CLIPBOARD_CATEGORIES = [
    '开发与代码',
    '链接与资料',
    '沟通与文档',
    '待办与灵感',
    '账号与编号',
    '其他',
] as const;

export type BuiltInAITextActionId = 'translate' | 'summarize' | 'polish' | 'extractActions' | 'analyzeLog' | 'incidentBrief' | 'outline';

export const BUILT_IN_AI_TEXT_ACTIONS: ReadonlyArray<{ id: BuiltInAITextActionId; title: string }> = [
    { id: 'translate', title: '中英互译' },
    { id: 'summarize', title: '提炼要点' },
    { id: 'polish', title: '润色改写' },
    { id: 'analyzeLog', title: '分析日志' },
    { id: 'incidentBrief', title: '故障通报' },
    { id: 'outline', title: '拟写大纲' },
    { id: 'extractActions', title: '提取待办与关键信息' },
] as const;

export interface AIProviderProfile {
    id: string;
    name: string;
    preset: AIProviderPresetId;
    protocolKind: AIProtocolKind;
    baseURL: string;
    model: string;
    requiresAPIKey: boolean;
    timeoutSeconds: number;
}

export type WeeklyDigestMode = 'manual' | 'reminder' | 'autoGenerate';

export interface WeeklyDigestSchedule {
    mode: WeeklyDigestMode;
    /** 1 = 周日, 2 = 周一, ..., 7 = 周六 */
    weekday: number;
    hour: number;
    lastTriggeredWeekKey?: string;
}

export interface AICustomTextAction {
    id: string;
    title: string;
    instruction: string;
}

export interface AISettings {
    version: 1;
    activeProfileID?: string;
    profiles: AIProviderProfile[];
    clipboardArchiveEnabled: boolean;
    autoCategorizeEnabled: boolean;
    weeklyDigestSchedule: WeeklyDigestSchedule;
    customTextActions: AICustomTextAction[];
    voiceControlEnabled: boolean;
    voiceAutoSubmitEnabled: boolean;
}

export interface CalendarWeekRangeDTO {
    weekKey: string;
    start: number;
    end: number;
    displayLabel: string;
    shortLabel: string;
    archiveExpired: boolean;
}

export interface WeeklyDigestRecord {
    id: string;
    weekKey: string;
    weekStart: number;
    weekEnd: number;
    generatedAt: number;
    profileName: string;
    model: string;
    clipboardItemCount: number;
    snippetItemCount: number;
    skippedSensitiveCount: number;
    summaryMarkdown: string;
}

export interface SnippetGroupSuggestion {
    id: string;
    title: string;
    currentGroup: string;
    suggestedGroup: string;
}

export interface SnippetGroupPreview {
    suggestions: SnippetGroupSuggestion[];
    skippedSensitiveCount: number;
}

export interface AISnippetDraft {
    title: string;
    group: string;
    body: string;
    fields: SnippetField[];
    isTemplate: boolean;
}

export interface ClipboardCategorizeSummary {
    categorizedCount: number;
    skippedSensitiveCount: number;
}

/** Write-only snapshot exposed to renderers. Raw API keys NEVER cross IPC. */
export interface AIAssistantState {
    settings: AISettings;
    keyMasks: Record<string, string>;
    isConfigured: boolean;
    activeProfileName: string;
    digests: WeeklyDigestRecord[];
    pendingReminderWeek: CalendarWeekRangeDTO | null;
    currentWeek: CalendarWeekRangeDTO;
    previousWeek: CalendarWeekRangeDTO;
    encryptionAvailable: boolean;
    settingsLoadError?: string;
    credentialsLoadError?: string;
    archiveLoadError?: string;
    digestsLoadError?: string;
}

export interface DigestQuery {
    target: string;
    includeSnippetOverview: boolean;
}

export interface DigestPreview {
    id: string;
    displayLabel: string;
    destination: string;
    clipboardItemCount: number;
    snippetItemCount: number;
}

export interface SaveAIProfileRequest {
    activate?: boolean;
    profile: AIProviderProfile;
    newAPIKey?: string;
    clearAPIKey?: boolean;
}

export interface TestAIConnectionRequest {
    profile: AIProviderProfile;
    draftAPIKey?: string;
    clearAPIKey?: boolean;
}

export interface RunAITextActionRequest {
    id: string;
    builtInAction?: BuiltInAITextActionId;
    customActionId?: string;
    confirmedSensitive?: boolean;
}

export interface RunDirectAITextActionRequest {
    text: string;
    builtInAction?: BuiltInAITextActionId;
    customActionId?: string;
    adHocInstruction?: string;
    confirmedSensitive?: boolean;
}

export interface CubeAITemplateDraftInput {
    title: string;
    group: string;
    body: string;
    fields: SnippetField[];
    isTemplate: boolean;
}

export interface CubeAIActionOpenPayload {
    target: CubeAIActionTarget | null;
    adHocInstruction?: string;
    slotTitle: string;
    sourceText: string;
    truncated: boolean;
    aiState: AIAssistantState;
    existingGroups: string[];
}

export interface AIAssistantBridge {
    getAIState(): Promise<AIAssistantState>;
    saveAIProfile(request: SaveAIProfileRequest): Promise<AIAssistantState>;
    deleteAIProfile(id: string): Promise<AIAssistantState>;
    setActiveAIProfile(id: string): Promise<AIAssistantState>;
    testAIConnection(request: TestAIConnectionRequest): Promise<{ ok: true; latencyMs: number } | { ok: false; error: string }>;
    setClipboardArchiveEnabled(request: { enabled: boolean; clearExistingArchive: boolean }): Promise<AIAssistantState>;
    clearClipboardArchive(): Promise<AIAssistantState>;
    setAutoCategorizeEnabled(enabled: boolean): Promise<AIAssistantState>;
    updateWeeklyDigestSchedule(schedule: WeeklyDigestSchedule): Promise<AIAssistantState>;
    saveAICustomAction(action: AICustomTextAction): Promise<AIAssistantState>;
    deleteAICustomAction(id: string): Promise<AIAssistantState>;
    categorizeClipboardEntries(): Promise<ClipboardCategorizeSummary>;
    setClipboardEntryCategory(request: { id: string; category: string | null }): Promise<void>;
    suggestSnippetGroups(onlyUngrouped: boolean): Promise<SnippetGroupPreview>;
    applySnippetGroups(updates: Record<string, string>): Promise<{ updated: number }>;
    generateStructuredSnippet(request: { text: string; confirmedSensitive?: boolean }): Promise<AISnippetDraft>;
    runAITextAction(request: RunAITextActionRequest): Promise<{ output: string }>;
    runDirectAITextAction(request: RunDirectAITextActionRequest): Promise<{ output: string }>;
    readCubeAIClipboard(): Promise<{ text: string; truncated: boolean }>;
    useCubeAIText(request: { text: string; paste: boolean }): Promise<{ status: 'copied' | 'pasted' | 'copied-fallback'; message?: string }>;
    dismissCubeAI(): Promise<void>;
    saveCubeAITemplate(draft: CubeAITemplateDraftInput): Promise<void>;
    openCubeAIDraftInLibrary(draft: CubeAITemplateDraftInput): Promise<void>;
    previewWeeklyDigest(request: DigestQuery): Promise<DigestPreview>;
    cancelWeeklyDigest(): Promise<void>;
    cancelCubeAIRequest(): Promise<void>;
    generateWeeklyDigest(request: DigestQuery & { previewID: string }): Promise<WeeklyDigestRecord>;
    deleteWeeklyDigest(id: string): Promise<AIAssistantState>;
    exportWeeklyDigest(id: string): Promise<{ status: string }>;
    dismissWeeklyReminder(): Promise<AIAssistantState>;
    showWeeklyDigest(): Promise<void>;
    openAISettings(): Promise<void>;
    showLibraryWithAI(text: string): Promise<void>;
    useClipboardQuickText(request: { text: string; paste: boolean }): Promise<{ status: string }>;
    onAIStateChanged(callback: (state: AIAssistantState) => void): () => void;
    onShowWeeklyDigest(callback: () => void): () => void;
    onLibraryAICapture(callback: (text: string) => void): () => void;
    onLibraryDraft(callback: (draft: CubeAITemplateDraftInput) => void): () => void;
    onCubeAIActionOpened(callback: (payload: CubeAIActionOpenPayload) => void): () => void;
    onSelectSettingsPage(callback: (page: string) => void): () => void;
}

export function makeDefaultAIProfile(presetId: AIProviderPresetId, id = crypto.randomUUID()): AIProviderProfile {
    const spec = AI_PROVIDER_PRESETS.find(item => item.id === presetId) ?? AI_PROVIDER_PRESETS[AI_PROVIDER_PRESETS.length - 1];
    return {
        id,
        name: spec.displayName,
        preset: spec.id,
        protocolKind: spec.protocolKind,
        baseURL: spec.baseURL,
        model: spec.model,
        requiresAPIKey: spec.requiresAPIKey,
        timeoutSeconds: 45,
    };
}

export function isLoopbackHost(host: string): boolean {
    const lower = host.toLowerCase();
    return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower === '[::1]';
}

export function modelEndpointLabel(profile: AIProviderProfile): string {
    const host = new URL(profile.baseURL).hostname;
    return isLoopbackHost(host) ? '本机' : '远端';
}

export function sharesCredentialScope(saved: AIProviderProfile | undefined, next: AIProviderProfile): boolean {
    return saved?.id === next.id && saved.preset === next.preset && saved.protocolKind === next.protocolKind
        && saved.baseURL.replace(/\/+$/, '') === next.baseURL.trim().replace(/\/+$/, '');
}

export function defaultAISettings(): AISettings {
    return {
        version: 1,
        profiles: [],
        clipboardArchiveEnabled: false,
        autoCategorizeEnabled: false,
        weeklyDigestSchedule: { mode: 'reminder', weekday: 1, hour: 20 },
        customTextActions: [],
        voiceControlEnabled: true,
        voiceAutoSubmitEnabled: false,
    };
}
