import { createHash, randomUUID } from 'node:crypto';
import {
    BUILT_IN_AI_TEXT_ACTIONS,
    defaultAISettings,
    sharesCredentialScope,
    type AIAssistantState,
    type AICustomTextAction,
    type AIProviderProfile,
    type AISettings,
    type AISnippetDraft,
    type CalendarWeekRangeDTO,
    modelEndpointLabel,
    type DigestQuery,
    type DigestPreview,
    type ClipboardCategorizeSummary,
    type RunAITextActionRequest,
    type RunDirectAITextActionRequest,
    type SaveAIProfileRequest,
    type SnippetGroupPreview,
    type TestAIConnectionRequest,
    type WeeklyDigestRecord,
    type WeeklyDigestSchedule,
} from '../shared/ai-assistant';
import { CLIPBOARD_HISTORY_LIMITS, type ClipboardHistoryEntry } from '../shared/clipboard-history';
import {
    AI_LIMITS,
    AIPromptBuilder,
    buildAIRequest,
    currentWeekRange,
    decodeAIResponse,
    isSensitiveSnippet,
    isSensitiveText,
    makeWeekRangeDTO,
    previousWeekRange,
    validateAIProfile,
    validateCustomAction,
    validateWeeklySchedule,
    WeeklyDigestPlanner,
    type AIChatRequest,
    type AIChatResponse,
} from '../core/ai-core';
import type {
    AICredentialsStore,
    AISettingsStore,
    ClipboardArchiveStore,
    WeeklyDigestStore,
} from '../core/ai-stores';
import {
    VoiceCommandPromptBuilder,
    type VoiceCommandContext,
} from '../core/voice-command';
import type { VoiceCommandAction } from '../shared/voice';
import type { ClipboardHistoryRecorder } from './clipboard-history';
import type { ContentLibraryService } from './content-library';

export const SENSITIVE_CONFIRM_PREFIX = 'SENSITIVE_CONFIRM_REQUIRED:';

export interface AIChatTransport {
    send(
        profile: AIProviderProfile,
        apiKey: string | undefined,
        request: AIChatRequest,
        options?: { signal?: AbortSignal; timeoutOverrideMs?: number },
    ): Promise<AIChatResponse>;
}

export class NodeFetchAITransport implements AIChatTransport {
    async send(
        profile: AIProviderProfile,
        apiKey: string | undefined,
        request: AIChatRequest,
        options?: { signal?: AbortSignal; timeoutOverrideMs?: number },
    ): Promise<AIChatResponse> {
        const built = buildAIRequest(profile, apiKey, request, options?.timeoutOverrideMs);
        const controller = new AbortController();
        let timedOut = false;

        const onExternalAbort = () => controller.abort();
        if (options?.signal) {
            if (options.signal.aborted) throw new Error('请求已取消。');
            options.signal.addEventListener('abort', onExternalAbort, { once: true });
        }

        const timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, built.timeoutMs);
        timer.unref?.();

        try {
            const response = await fetch(built.url, {
                method: built.method,
                headers: built.headers,
                body: built.body,
                redirect: 'error',
                signal: controller.signal,
            });
            const rawBody = await readBoundedBody(response, AI_LIMITS.maxResponseBytes, controller);
            return decodeAIResponse(profile.protocolKind, response.status, rawBody, profile.model);
        } catch (error) {
            if (timedOut) {
                throw new Error('请求超时，请检查网络或适当调大超时时间。');
            }
            if (options?.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
                throw new Error('请求已取消。');
            }
            if (error instanceof Error) {
                const causeMsg = error.cause instanceof Error ? error.cause.message : '';
                if (/redirect/i.test(error.message) || /redirect/i.test(causeMsg)) {
                    throw new Error('接口返回了重定向响应，出于安全考虑已拦截。请检查 Base URL。');
                }
                if (error.message.includes('模型') || error.message.includes('API Key') || error.message.includes('无法解析') || error.message.includes('请求过于频繁') || error.message.includes('接口地址')) {
                    throw error;
                }
                throw new Error(`网络请求失败：${error.message.slice(0, 140)}`);
            }
            throw new Error('网络请求失败，请检查网络连接与接口地址。');
        } finally {
            clearTimeout(timer);
            options?.signal?.removeEventListener('abort', onExternalAbort);
        }
    }
}

async function readBoundedBody(response: Response, maxBytes: number, controller: AbortController): Promise<string> {
    if (!response.body) return '';
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            total += value.byteLength;
            if (total > maxBytes) {
                controller.abort();
                throw new Error('模型返回内容超过大小限制（2 MiB）。');
            }
            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }
    const combined = Buffer.concat(chunks.map(c => Buffer.from(c.buffer, c.byteOffset, c.byteLength)), total);
    return combined.toString('utf8');
}

export interface AIAssistantServiceOptions {
    settingsStore: AISettingsStore;
    credentialsStore: AICredentialsStore;
    archiveStore: ClipboardArchiveStore;
    digestStore: WeeklyDigestStore;
    clipboardHistory: ClipboardHistoryRecorder;
    library: ContentLibraryService;
    transport?: AIChatTransport;
    now?: () => number;
    onStateChanged?: (state: AIAssistantState) => void;
    onLibraryChanged?: () => void;
    scheduleInterval?: (callback: () => void, ms: number) => () => void;
}

const defaultIntervalScheduler = (callback: () => void, ms: number): (() => void) => {
    const timer = setInterval(callback, ms);
    timer.unref();
    return () => clearInterval(timer);
};

export class AIAssistantService {
    private settings: AISettings = defaultAISettings();
    private keyMasks: Record<string, string> = {};
    private digests: WeeklyDigestRecord[] = [];
    private pendingReminderWeek: CalendarWeekRangeDTO | null = null;
    private settingsLoadError: string | undefined;
    private credentialsLoadError: string | undefined;
    private archiveLoadError: string | undefined;
    private digestsLoadError: string | undefined;
    private settingsChain: Promise<void> = Promise.resolve();

    private autoCategorizeBuffer = new Set<string>();
    private autoCategorizeTimer: NodeJS.Timeout | null = null;
    private autoCategorizeRequest?: AbortController;
    private autoBatchDue = false;
    private activeRequests = 0;
    private weeklyScheduleStop: (() => void) | null = null;
    private weeklyAutoGenerating = false;
    private disposed = false;

    private readonly transport: AIChatTransport;
    private readonly now: () => number;
    private readonly scheduleInterval: (callback: () => void, ms: number) => () => void;

    constructor(private readonly options: AIAssistantServiceOptions) {
        this.transport = options.transport ?? new NodeFetchAITransport();
        this.now = options.now ?? (() => Date.now());
        this.scheduleInterval = options.scheduleInterval ?? defaultIntervalScheduler;
    }

    async start(): Promise<void> {
        try {
            this.settings = await this.options.settingsStore.load();
            this.settingsLoadError = undefined;
        } catch (error) {
            this.settings = defaultAISettings();
            this.settingsLoadError = error instanceof Error ? error.message : String(error);
        }

        try {
            this.keyMasks = await this.options.credentialsStore.getAllMasks();
            this.credentialsLoadError = undefined;
        } catch (error) {
            this.keyMasks = {};
            this.credentialsLoadError = error instanceof Error ? error.message : String(error);
        }

        try {
            this.digests = await this.options.digestStore.load();
            this.digestsLoadError = undefined;
        } catch (error) {
            this.digests = [];
            this.digestsLoadError = error instanceof Error ? error.message : String(error);
        }

        try {
            await this.options.clipboardHistory.attachArchive(
                this.options.archiveStore,
                this.settings.clipboardArchiveEnabled,
            );
            this.archiveLoadError = undefined;
        } catch (error) {
            // Keep session-only clipboard history running if archive file cannot be loaded.
            this.archiveLoadError = error instanceof Error ? error.message : String(error);
        }

        this.options.clipboardHistory.setNewTextListener(
            entry => this.notifyNewClipboardEntry(entry),
            () => this.clearAutoCategorizeQueue(),
        );

        this.weeklyScheduleStop?.();
        this.weeklyScheduleStop = this.scheduleInterval(() => {
            void this.evaluateWeeklySchedule();
        }, 30 * 60 * 1000);

        await this.evaluateWeeklySchedule();
        this.publish();
    }

    getState(): AIAssistantState {
        const now = this.now();
        const active = this.activeProfile();
        const isConfigured = this.isConfigured(active);
        return {
            settings: structuredClone(this.settings),
            keyMasks: { ...this.keyMasks },
            isConfigured,
            activeProfileName: active?.name ?? '',
            digests: structuredClone(this.digests),
            pendingReminderWeek: this.pendingReminderWeek ? { ...this.pendingReminderWeek } : null,
            currentWeek: currentWeekRange(now),
            previousWeek: previousWeekRange(now),
            encryptionAvailable: this.options.credentialsStore.isEncrypted,
            ...(this.settingsLoadError ? { settingsLoadError: this.settingsLoadError } : {}),
            ...(this.credentialsLoadError ? { credentialsLoadError: this.credentialsLoadError } : {}),
            ...(this.archiveLoadError ? { archiveLoadError: this.archiveLoadError } : {}),
            ...(this.digestsLoadError ? { digestsLoadError: this.digestsLoadError } : {}),
        };
    }

    private runSettingsMutation<T>(fn: () => Promise<T>): Promise<T> {
        const run = this.settingsChain.catch(() => {}).then(fn);
        this.settingsChain = run.then(() => undefined, () => undefined);
        return run;
    }

    getDigestById(id: string): WeeklyDigestRecord | undefined {
        return this.digests.find(item => item.id === id);
    }

    saveProfile(request: SaveAIProfileRequest): Promise<AIAssistantState> {
        return this.runSettingsMutation(async () => {
            const validated = validateAIProfile(request.profile);
            const saved = this.settings.profiles.find(p => p.id === validated.id);
            const changed = !sharesCredentialScope(saved, validated);
            const newKey = validated.requiresAPIKey ? request.newAPIKey?.trim() : undefined;
            if (saved && changed && validated.requiresAPIKey && !newKey && !request.clearAPIKey) {
                throw new Error('模型服务已更改，请重新输入该服务的 API Key。');
            }
            const credentials = this.options.credentialsStore;
            const oldKey = await credentials.getAPIKey(validated.id);

            const previousSettings = structuredClone(this.settings);
            const nextSettings = structuredClone(this.settings);
            const idx = nextSettings.profiles.findIndex(p => p.id === validated.id);
            if (idx >= 0) nextSettings.profiles[idx] = validated;
            else nextSettings.profiles.push(validated);
            if (request.activate || !nextSettings.activeProfileID) nextSettings.activeProfileID = validated.id;

            // Detach the old credential before publishing a different destination to disk.
            if (changed && oldKey) await credentials.removeAPIKey(validated.id);
            try {
                await this.options.settingsStore.save(nextSettings);
            } catch (error) {
                if (changed && oldKey) await credentials.setAPIKey(validated.id, oldKey);
                throw error;
            }
            try {
                if (request.clearAPIKey) await credentials.removeAPIKey(validated.id);
                else if (newKey) await credentials.setAPIKey(validated.id, newKey);
            } catch (error) {
                if (changed) await credentials.removeAPIKey(validated.id);
                await this.options.settingsStore.save(previousSettings);
                if (changed && oldKey) await credentials.setAPIKey(validated.id, oldKey);
                throw error;
            }

            const activeChanged = nextSettings.activeProfileID !== this.settings.activeProfileID;
            if (activeChanged || (nextSettings.activeProfileID === validated.id &&
                (changed || saved?.model !== validated.model || newKey || request.clearAPIKey))) {
                this.clearAutoCategorizeQueue();
            }
            this.settings = nextSettings;
            this.settingsLoadError = undefined;
            await this.refreshKeyMasks();
            this.publish();
            return this.getState();
        });
    }

    deleteProfile(id: string): Promise<AIAssistantState> {
        return this.runSettingsMutation(async () => {
            const nextSettings = structuredClone(this.settings);
            nextSettings.profiles = nextSettings.profiles.filter(p => p.id !== id);
            if (nextSettings.activeProfileID === id) {
                nextSettings.activeProfileID = nextSettings.profiles[0]?.id;
            }
            await this.options.settingsStore.save(nextSettings);
            await this.options.credentialsStore.removeAPIKey(id).catch(() => {});
            if (this.settings.activeProfileID === id) this.clearAutoCategorizeQueue();
            this.settings = nextSettings;
            this.settingsLoadError = undefined;
            await this.refreshKeyMasks();
            if (!this.getState().isConfigured) this.pendingReminderWeek = null;
            this.publish();
            return this.getState();
        });
    }

    setActiveProfile(id: string): Promise<AIAssistantState> {
        return this.runSettingsMutation(async () => {
            if (!this.settings.profiles.some(p => p.id === id)) {
                throw new Error('所选模型配置不存在。');
            }
            const nextSettings: AISettings = { ...structuredClone(this.settings), activeProfileID: id };
            await this.options.settingsStore.save(nextSettings);
            if (this.settings.activeProfileID !== id) this.clearAutoCategorizeQueue();
            this.settings = nextSettings;
            this.settingsLoadError = undefined;
            if (!this.getState().isConfigured) this.pendingReminderWeek = null;
            this.publish();
            return this.getState();
        });
    }

    async testConnection(request: TestAIConnectionRequest): Promise<{ ok: true; latencyMs: number } | { ok: false; error: string }> {
        const start = Date.now();
        try {
            const validated = validateAIProfile(request.profile);
            const apiKey = await this.runSettingsMutation(async () => {
                if (!validated.requiresAPIKey || request.clearAPIKey) return undefined;
                if (request.draftAPIKey?.trim()) return request.draftAPIKey.trim();
                const saved = this.settings.profiles.find(p => p.id === validated.id);
                if (!sharesCredentialScope(saved, validated)) return undefined;
                return this.options.credentialsStore.getAPIKey(validated.id);
            });
            if (validated.requiresAPIKey && !apiKey) throw new Error('请填写当前模型服务的 API Key。');
            await this.transport.send(validated, apiKey, AIPromptBuilder.connectionTestRequest(), {
                timeoutOverrideMs: validated.timeoutSeconds * 1000,
            });
            return { ok: true, latencyMs: Math.max(1, Date.now() - start) };
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
    }

    setClipboardArchiveEnabled(request: { enabled: boolean; clearExistingArchive: boolean }): Promise<AIAssistantState> {
        return this.runSettingsMutation(async () => {
            const nextSettings = structuredClone(this.settings);
            nextSettings.clipboardArchiveEnabled = Boolean(request.enabled);
            if (!nextSettings.clipboardArchiveEnabled) {
                nextSettings.autoCategorizeEnabled = false;
                this.clearAutoCategorizeQueue();
            }
            if (nextSettings.clipboardArchiveEnabled) {
                // Validate/load disk archive BEFORE persisting settings so corrupt archive files don't desync state.
                await this.options.clipboardHistory.setArchiveEnabled(true, false);
                try {
                    await this.options.settingsStore.save(nextSettings);
                } catch (error) {
                    await this.options.clipboardHistory.setArchiveEnabled(false, false).catch(() => {});
                    throw error;
                }
                this.archiveLoadError = undefined;
                this.settings = nextSettings;
            } else {
                await this.options.settingsStore.save(nextSettings);
                // Captures can arrive while settings are being saved. Drop those IDs before
                // queued credential reads resume, even when the user keeps the archive.
                this.settings = nextSettings;
                this.clearAutoCategorizeQueue();
                await this.options.clipboardHistory.setArchiveEnabled(false, Boolean(request.clearExistingArchive));
                if (request.clearExistingArchive) this.archiveLoadError = undefined;
            }
            this.settingsLoadError = undefined;
            this.publish();
            return this.getState();
        });
    }

    async clearClipboardArchive(): Promise<AIAssistantState> {
        await this.options.clipboardHistory.clearArchiveOnly();
        this.archiveLoadError = undefined;
        this.publish();
        return this.getState();
    }

    setAutoCategorizeEnabled(enabled: boolean): Promise<AIAssistantState> {
        return this.runSettingsMutation(async () => {
            if (enabled && !this.settings.clipboardArchiveEnabled) {
                throw new Error('请先开启「剪贴板本地 7 天归档」，再启用后台低频自动分类。');
            }
            const nextSettings = structuredClone(this.settings);
            nextSettings.autoCategorizeEnabled = Boolean(enabled);
            await this.options.settingsStore.save(nextSettings);
            this.settings = nextSettings;
            if (!enabled) this.clearAutoCategorizeQueue();
            this.publish();
            return this.getState();
        });
    }

    setVoiceControlEnabled(enabled: boolean): Promise<AIAssistantState> {
        return this.runSettingsMutation(async () => {
            const nextSettings = structuredClone(this.settings);
            nextSettings.voiceControlEnabled = Boolean(enabled);
            await this.options.settingsStore.save(nextSettings);
            this.settings = nextSettings;
            this.publish();
            return this.getState();
        });
    }

    setVoiceAutoSubmitEnabled(enabled: boolean): Promise<AIAssistantState> {
        return this.runSettingsMutation(async () => {
            const nextSettings = structuredClone(this.settings);
            nextSettings.voiceAutoSubmitEnabled = Boolean(enabled);
            await this.options.settingsStore.save(nextSettings);
            this.settings = nextSettings;
            this.publish();
            return this.getState();
        });
    }

    async routeVoiceCommand(
        transcript: string,
        context: VoiceCommandContext,
        signal?: AbortSignal,
    ): Promise<VoiceCommandAction> {
        const { profile, apiKey } = await this.requireActiveCredentials();
        const prompt = VoiceCommandPromptBuilder.routeRequest(transcript, context);
        if (signal?.aborted) throw new Error('请求已取消。');
        const response = await this.sendRequest(profile, apiKey, prompt, { signal });
        if (signal?.aborted) throw new Error('请求已取消。');
        return VoiceCommandPromptBuilder.parseRouteResponse(response.text, context);
    }

    async updateWeeklyDigestSchedule(schedule: WeeklyDigestSchedule): Promise<AIAssistantState> {
        await this.runSettingsMutation(async () => {
            const validated = validateWeeklySchedule(schedule);
            const nextSettings = structuredClone(this.settings);
            nextSettings.weeklyDigestSchedule = {
                ...validated,
                ...(validated.lastTriggeredWeekKey
                    ? { lastTriggeredWeekKey: validated.lastTriggeredWeekKey }
                    : nextSettings.weeklyDigestSchedule.lastTriggeredWeekKey
                        ? { lastTriggeredWeekKey: nextSettings.weeklyDigestSchedule.lastTriggeredWeekKey }
                        : {}),
            };
            await this.options.settingsStore.save(nextSettings);
            this.settings = nextSettings;
        });
        // Generating a digest also writes settings. Never wait for it inside the write queue.
        await this.evaluateWeeklySchedule();
        this.publish();
        return this.getState();
    }

    saveCustomAction(action: AICustomTextAction): Promise<AIAssistantState> {
        return this.runSettingsMutation(async () => {
            const validated = validateCustomAction(action);
            const nextSettings = structuredClone(this.settings);
            const idx = nextSettings.customTextActions.findIndex(item => item.id === validated.id);
            if (idx >= 0) {
                nextSettings.customTextActions[idx] = validated;
            } else {
                if (nextSettings.customTextActions.length >= AI_LIMITS.maxCustomActions) {
                    throw new Error(`自定义 AI 快捷指令最多保存 ${AI_LIMITS.maxCustomActions} 条。`);
                }
                nextSettings.customTextActions.push(validated);
            }
            await this.options.settingsStore.save(nextSettings);
            this.settings = nextSettings;
            this.publish();
            return this.getState();
        });
    }

    deleteCustomAction(id: string): Promise<AIAssistantState> {
        return this.runSettingsMutation(async () => {
            const nextSettings = structuredClone(this.settings);
            nextSettings.customTextActions = nextSettings.customTextActions.filter(item => item.id !== id);
            await this.options.settingsStore.save(nextSettings);
            this.settings = nextSettings;
            this.publish();
            return this.getState();
        });
    }

    async categorizeClipboardEntries(targetIds?: Set<string>, signal?: AbortSignal): Promise<ClipboardCategorizeSummary> {
        const { profile, apiKey } = await this.requireActiveCredentials();
        if (signal?.aborted) return { categorizedCount: 0, skippedSensitiveCount: 0 };
        const entries = this.options.clipboardHistory.state.entries;
        const candidates: Array<{ id: string; text: string }> = [];
        let skippedSensitiveCount = 0;

        for (const entry of entries) {
            if (targetIds && !targetIds.has(entry.id)) continue;
            if (entry.category || entry.sourceDeviceName) continue;
            if (isSensitiveText(entry.text)) {
                skippedSensitiveCount++;
                continue;
            }
            candidates.push({ id: entry.id, text: entry.text });
            if (candidates.length >= AI_LIMITS.maxBatchCategorize) break;
        }

        if (!candidates.length) {
            return { categorizedCount: 0, skippedSensitiveCount };
        }

        const request = AIPromptBuilder.clipboardCategorizeRequest(candidates);
        const response = await this.sendRequest(profile, apiKey, request, { signal });
        if (signal?.aborted) return { categorizedCount: 0, skippedSensitiveCount };
        const validIds = new Set(candidates.map(c => c.id));
        const candidateTextById = new Map(candidates.map(c => [c.id, c.text]));
        const assignments = AIPromptBuilder.parseCategoryAssignments(response.text, validIds);
        const categorizedCount = this.options.clipboardHistory.applyAICategories(assignments, candidateTextById);
        return { categorizedCount, skippedSensitiveCount };
    }

    setClipboardEntryCategory(request: { id: string; category: string | null }): void {
        this.options.clipboardHistory.setCategory(
            request.id,
            request.category,
            request.category ? 'manual' : null,
        );
    }

    async suggestSnippetGroups(onlyUngrouped: boolean): Promise<SnippetGroupPreview> {
        const { profile, apiKey } = await this.requireActiveCredentials();
        const library = await this.options.library.get();
        const existingGroups = [...new Set(library.items.map(item => item.group.trim()).filter(Boolean))];
        const targets = onlyUngrouped
            ? library.items.filter(item => !item.group.trim())
            : library.items;

        const candidates = [];
        let skippedSensitiveCount = 0;
        for (const snippet of targets) {
            if (isSensitiveSnippet(snippet)) {
                skippedSensitiveCount++;
                continue;
            }
            candidates.push(snippet);
        }

        if (!candidates.length) {
            return { suggestions: [], skippedSensitiveCount };
        }

        const request = AIPromptBuilder.snippetGroupRequest(candidates, existingGroups);
        const response = await this.sendRequest(profile, apiKey, request);
        const suggestions = AIPromptBuilder.parseSnippetGroupSuggestions(response.text, candidates);
        return { suggestions, skippedSensitiveCount };
    }

    async applySnippetGroups(updates: Record<string, string>): Promise<{ updated: number }> {
        const result = await this.options.library.applyGroupUpdates(updates);
        return { updated: result.updated };
    }

    async generateStructuredSnippet(request: { text: string; confirmedSensitive?: boolean }, signal?: AbortSignal): Promise<AISnippetDraft> {
        const text = request.text ?? '';
        if (!text.trim()) throw new Error('请先提供需要整理的文本内容。');
        if (isSensitiveText(text) && !request.confirmedSensitive) {
            throw new Error(`${SENSITIVE_CONFIRM_PREFIX}检测到可能包含密钥、令牌或敏感凭证。确定要发送到当前配置的 AI 模型吗？`);
        }
        const { profile, apiKey } = await this.requireActiveCredentials();
        const library = await this.options.library.get();
        const existingGroups = [...new Set(library.items.map(item => item.group.trim()).filter(Boolean))];
        const prompt = AIPromptBuilder.structuredSnippetRequest(text, existingGroups);
        if (signal?.aborted) throw new Error('请求已取消。');
        const response = await this.sendRequest(profile, apiKey, prompt, { signal });
        if (signal?.aborted) throw new Error('请求已取消。');
        return AIPromptBuilder.parseStructuredSnippet(response.text, text);
    }

    async runAITextAction(request: RunAITextActionRequest): Promise<{ output: string }> {
        const text = this.options.clipboardHistory.text(request.id);
        return this.runDirectAITextAction({
            text,
            builtInAction: request.builtInAction,
            customActionId: request.customActionId,
            confirmedSensitive: request.confirmedSensitive,
        });
    }

    async runDirectAITextAction(request: RunDirectAITextActionRequest, signal?: AbortSignal): Promise<{ output: string }> {
        const raw = typeof request.text === 'string' ? request.text : '';
        if (!raw.trim()) throw new Error('处理文本不能为空。');
        const text = raw.length > AI_LIMITS.maxCubeSourceChars ? raw.slice(0, AI_LIMITS.maxCubeSourceChars) : raw;
        if (isSensitiveText(text) && !request.confirmedSensitive) {
            throw new Error(`${SENSITIVE_CONFIRM_PREFIX}检测到可能包含密钥、令牌或敏感凭证。确定要发送到当前配置的 AI 模型吗？`);
        }
        const { profile, apiKey } = await this.requireActiveCredentials();
        let prompt: AIChatRequest;
        if (request.builtInAction) {
            if (!BUILT_IN_AI_TEXT_ACTIONS.some(a => a.id === request.builtInAction)) {
                throw new Error('不支持的内置 AI 快捷处理操作。');
            }
            prompt = AIPromptBuilder.textActionRequest(text, request.builtInAction);
        } else if (request.customActionId) {
            const normalized = request.customActionId.toLowerCase();
            const custom = this.settings.customTextActions.find(a => a.id.toLowerCase() === normalized);
            if (!custom) throw new Error('该自定义 AI 快捷指令不存在或已删除。');
            prompt = AIPromptBuilder.customTextActionRequest(text, custom);
        } else if (request.adHocInstruction?.trim()) {
            prompt = AIPromptBuilder.adHocTextActionRequest(text, request.adHocInstruction.trim());
        } else {
            throw new Error('未指定 AI 快捷处理操作。');
        }
        if (signal?.aborted) throw new Error('请求已取消。');
        const response = await this.sendRequest(profile, apiKey, prompt, { signal });
        if (signal?.aborted) throw new Error('请求已取消。');
        return { output: response.text };
    }

    private async prepareDigest(request: DigestQuery) {
        const now = this.now();
        let week: CalendarWeekRangeDTO;
        if (request.target === 'current') {
            week = currentWeekRange(now);
        } else if (request.target === 'previous') {
            week = previousWeekRange(now);
        } else {
            const existing = this.digests.find(d => d.weekKey === request.target);
            if (!existing) throw new Error('未找到对应的历史周期。');
            week = makeWeekRangeDTO(existing.weekStart, existing.weekEnd, existing.weekKey, now);
            if (week.archiveExpired) {
                throw new Error('该周已超出 7 天本地归档保留期，无法重新生成。');
            }
        }

        const sessionEntries = this.options.clipboardHistory.state.entries.filter(entry => !entry.sourceDeviceName);
        // Never read disk archive when clipboardArchiveEnabled is false.
        const archivedEntries = this.settings.clipboardArchiveEnabled
            ? this.options.clipboardHistory.getArchivedEntries(now).filter(entry => !entry.sourceDeviceName)
            : [];
        const snippets = (await this.options.library.get()).items;

        const bundle = WeeklyDigestPlanner.buildSourceBundle({
            week,
            sessionEntries,
            archivedEntries,
            snippets,
            includeSnippetOverviewIfEmpty: Boolean(request.includeSnippetOverview),
        });

        if (bundle.clipboardItemCount === 0 && bundle.snippetItemCount === 0) {
            throw new Error('该周期内暂无可汇总的剪贴板归档或常用内容变更。');
        }

        return { week, bundle };
    }

    private digestPreviewID(profile: AIProviderProfile, week: CalendarWeekRangeDTO, bundle: unknown): string {
        return createHash('sha256').update(JSON.stringify([profile, week.weekKey, bundle])).digest('hex');
    }

    async previewWeeklyDigest(request: DigestQuery): Promise<DigestPreview> {
        const { week, bundle } = await this.prepareDigest(request);
        const profile = this.activeProfile();
        if (!profile) throw new Error('请先配置模型。');
        return {
            id: this.digestPreviewID(profile, week, bundle),
            displayLabel: week.displayLabel,
            destination: modelEndpointLabel(profile) + ' · ' + profile.model + '（' + new URL(profile.baseURL).host + '）',
            clipboardItemCount: bundle.clipboardItemCount,
            snippetItemCount: bundle.snippetItemCount,
        };
    }

    async generateWeeklyDigest(request: DigestQuery & { previewID?: string }, signal?: AbortSignal): Promise<WeeklyDigestRecord> {
        const { week, bundle } = await this.prepareDigest(request);
        const { profile, apiKey } = await this.requireActiveCredentials();
        if (request.previewID !== undefined && request.previewID !== this.digestPreviewID(profile, week, bundle)) {
            throw new Error('模型或汇总内容已变化，请重新预览后生成。');
        }
        const prompt = AIPromptBuilder.weeklyDigestRequest(
            week.displayLabel,
            bundle.clipboardContext,
            bundle.snippetContext,
        );
        if (signal?.aborted) throw new Error('请求已取消。');
        const response = await this.sendRequest(profile, apiKey, prompt, { signal });
        if (signal?.aborted) throw new Error('请求已取消。');

        const record: WeeklyDigestRecord = {
            id: randomUUID(),
            weekKey: week.weekKey,
            weekStart: week.start,
            weekEnd: week.end,
            generatedAt: this.now(),
            profileName: profile.name,
            model: response.model || profile.model,
            clipboardItemCount: bundle.clipboardItemCount,
            snippetItemCount: bundle.snippetItemCount,
            skippedSensitiveCount: bundle.skippedSensitiveCount,
            summaryMarkdown: response.text,
        };

        this.digests = await this.options.digestStore.upsert(record);
        this.digestsLoadError = undefined;
        if (this.pendingReminderWeek?.weekKey === week.weekKey) {
            this.pendingReminderWeek = null;
        }
        await this.runSettingsMutation(async () => {
            if (this.settings.weeklyDigestSchedule.lastTriggeredWeekKey !== week.weekKey) {
                const nextSettings = structuredClone(this.settings);
                nextSettings.weeklyDigestSchedule.lastTriggeredWeekKey = week.weekKey;
                await this.options.settingsStore.save(nextSettings).catch(() => {});
                this.settings = nextSettings;
            }
        });
        this.publish();
        return record;
    }

    async deleteWeeklyDigest(id: string): Promise<AIAssistantState> {
        this.digests = await this.options.digestStore.delete(id);
        this.digestsLoadError = undefined;
        this.publish();
        return this.getState();
    }

    dismissWeeklyReminder(): Promise<AIAssistantState> {
        return this.runSettingsMutation(async () => {
            if (this.pendingReminderWeek) {
                const dismissedKey = this.pendingReminderWeek.weekKey;
                this.pendingReminderWeek = null;
                const nextSettings = structuredClone(this.settings);
                nextSettings.weeklyDigestSchedule.lastTriggeredWeekKey = dismissedKey;
                await this.options.settingsStore.save(nextSettings).catch(() => {});
                this.settings = nextSettings;
                this.publish();
            }
            return this.getState();
        });
    }

    async evaluateWeeklySchedule(): Promise<void> {
        if (this.disposed) return;
        const state = this.getState();
        if (!state.isConfigured) {
            this.pendingReminderWeek = null;
            return;
        }
        const now = this.now();
        const existingKeys = new Set(this.digests.map(d => d.weekKey));
        const sessionEntries = this.options.clipboardHistory.state.entries.filter(entry => !entry.sourceDeviceName);
        const archivedEntries = this.settings.clipboardArchiveEnabled
            ? this.options.clipboardHistory.getArchivedEntries(now).filter(entry => !entry.sourceDeviceName)
            : [];
        const snippets = await this.options.library.get().then(l => l.items).catch(() => []);

        const hasContentForWeek = (week: CalendarWeekRangeDTO) => {
            const bundle = WeeklyDigestPlanner.buildSourceBundle({
                week,
                sessionEntries,
                archivedEntries,
                snippets,
                includeSnippetOverviewIfEmpty: false,
            });
            return bundle.clipboardItemCount + bundle.snippetItemCount >= 3;
        };

        const target = WeeklyDigestPlanner.scheduledTargetWeek(
            this.settings.weeklyDigestSchedule,
            existingKeys,
            hasContentForWeek,
            now,
        );

        if (!target) {
            if (this.pendingReminderWeek) {
                this.pendingReminderWeek = null;
                this.publish();
            }
            return;
        }

        if (this.settings.weeklyDigestSchedule.mode === 'reminder') {
            if (this.pendingReminderWeek?.weekKey !== target.weekKey) {
                this.pendingReminderWeek = target;
                this.publish();
            }
        } else if (this.settings.weeklyDigestSchedule.mode === 'autoGenerate' && !this.weeklyAutoGenerating) {
            this.weeklyAutoGenerating = true;
            try {
                const current = currentWeekRange(now);
                const targetArg = target.weekKey === current.weekKey ? 'current' : 'previous';
                await this.generateWeeklyDigest({ target: targetArg, includeSnippetOverview: false });
            } catch {
                // Fall back to reminder banner if automatic generation fails.
                this.pendingReminderWeek = target;
                this.publish();
            } finally {
                this.weeklyAutoGenerating = false;
            }
        }
    }

    notifyNewClipboardEntry(entry: ClipboardHistoryEntry): void {
        if (this.disposed) return;
        if (!this.settings.clipboardArchiveEnabled || !this.settings.autoCategorizeEnabled) return;
        if (!this.isConfigured(this.activeProfile())) return;
        if (entry.sourceDeviceName || entry.category || isSensitiveText(entry.text)) return;

        if (this.autoCategorizeBuffer.size >= CLIPBOARD_HISTORY_LIMITS.entries) {
            const current = new Set(this.options.clipboardHistory.state.entries.map(item => item.id));
            for (const id of this.autoCategorizeBuffer) if (!current.has(id)) this.autoCategorizeBuffer.delete(id);
        }
        this.autoCategorizeBuffer.add(entry.id);
        if (this.autoCategorizeBuffer.size >= 5) {
            this.autoBatchDue = true;
            void this.flushAutoCategorize();
        } else if (!this.autoCategorizeTimer) {
            this.autoCategorizeTimer = setTimeout(() => {
                this.autoCategorizeTimer = null;
                this.autoBatchDue = true;
                void this.flushAutoCategorize();
            }, 10 * 60 * 1000);
            this.autoCategorizeTimer.unref?.();
        }
    }

    dispose(): void {
        this.disposed = true;
        this.options.clipboardHistory.setNewTextListener(undefined);
        this.clearAutoCategorizeQueue();
        this.weeklyScheduleStop?.();
        this.weeklyScheduleStop = null;
    }

    private clearAutoCategorizeQueue(): void {
        this.autoCategorizeRequest?.abort();
        this.autoBatchDue = false;
        this.autoCategorizeBuffer.clear();
        if (this.autoCategorizeTimer) {
            clearTimeout(this.autoCategorizeTimer);
            this.autoCategorizeTimer = null;
        }
    }

    private async flushAutoCategorize(): Promise<void> {
        if (this.disposed || this.activeRequests || this.autoCategorizeRequest || !this.autoBatchDue) return;
        if (this.autoCategorizeTimer) {
            clearTimeout(this.autoCategorizeTimer);
            this.autoCategorizeTimer = null;
        }
        const batch = new Set([...this.autoCategorizeBuffer].slice(0, AI_LIMITS.maxBatchCategorize));
        for (const id of batch) this.autoCategorizeBuffer.delete(id);
        // A ready backlog may span several requests. Its tail has already met the trigger.
        this.autoBatchDue = this.autoCategorizeBuffer.size > 0;
        this.autoCategorizeRequest = new AbortController();
        try {
            await this.categorizeClipboardEntries(batch, this.autoCategorizeRequest.signal);
        } catch {
            // Failed batches are not retried automatically. Manual classification remains available.
        } finally {
            this.autoCategorizeRequest = undefined;
            void this.flushAutoCategorize();
        }
    }

    private async sendRequest(...args: Parameters<AIChatTransport['send']>): Promise<AIChatResponse> {
        this.activeRequests++;
        try {
            return await this.transport.send(...args);
        } finally {
            this.activeRequests--;
            if (!this.activeRequests && this.autoBatchDue) void this.flushAutoCategorize();
        }
    }

    private isConfigured(profile: AIProviderProfile | undefined): boolean {
        return profile !== undefined && (!profile.requiresAPIKey || Object.hasOwn(this.keyMasks, profile.id));
    }

    private activeProfile(): AIProviderProfile | undefined {
        if (this.settings.activeProfileID) {
            const match = this.settings.profiles.find(p => p.id === this.settings.activeProfileID);
            if (match) return match;
        }
        return this.settings.profiles[0];
    }

    private async requireActiveCredentials(): Promise<{ profile: AIProviderProfile; apiKey: string | undefined }> {
        return this.runSettingsMutation(async () => {
            const profile = this.activeProfile();
            if (!profile) throw new Error('尚未配置大模型，请前往「设置 → AI 助手」添加模型配置。');
            const apiKey = profile.requiresAPIKey ? await this.options.credentialsStore.getAPIKey(profile.id) : undefined;
            if (profile.requiresAPIKey && !apiKey) {
                throw new Error(`模型「${profile.name}」尚未保存 API Key，请前往「设置 → AI 助手」填写。`);
            }
            return { profile, apiKey };
        });
    }

    private async refreshKeyMasks(): Promise<void> {
        try {
            this.keyMasks = await this.options.credentialsStore.getAllMasks();
            this.credentialsLoadError = undefined;
        } catch (error) {
            this.credentialsLoadError = error instanceof Error ? error.message : String(error);
        }
    }

    private publish(): void {
        if (!this.disposed) this.options.onStateChanged?.(this.getState());
    }
}
