import { randomUUID } from 'node:crypto';
import {
    CLIPBOARD_SYNC_LIMITS,
    DEFAULT_CLIPBOARD_SYNC_RELAY_URL,
    defaultClipboardSyncSettings,
    normalizeDeviceName,
    type ClipboardSyncConnectionState,
    type ClipboardSyncConnectionTestResult,
    type ClipboardSyncSettings,
    type ClipboardSyncState,
    type SaveClipboardSyncSettingsRequest,
} from '../shared/clipboard-sync';
import { isSensitiveText, normalizeBaseURL } from '../core/ai-core';
import {
    defaultDeviceName,
    deriveSyncKeys,
    generateSyncKey,
    openSyncPayload,
    resolveClipboardSyncRelayURL,
    sealSyncPayload,
    validateClipboardSyncSettings,
    validateSyncKey,
    validateSyncRelayURL,
} from '../core/clipboard-sync-core';
import {
    ClipboardSyncSecretStore,
    type ClipboardSyncSettingsStore,
} from '../core/clipboard-sync-stores';
import { SENSITIVE_CONFIRM_PREFIX } from './ai-service';
import { normalizeClipboardLineEndings, type ClipboardHistoryRecorder } from './clipboard-history';

const DEFAULT_BACKOFF_SCHEDULE_MS = [2_000, 4_000, 8_000, 16_000, 30_000] as const;
const MAX_RETRY_AFTER_MS = 60_000;
const DEFAULT_PUSH_RETRY_DELAY_MS = 500;
const ECHO_SUPPRESSION_WINDOW_MS = 3_000;
const MAX_SEEN_MESSAGE_IDS = 200;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const STANDARD_TIMEOUT_MS = 15_000;

const HISTORY_PAUSED_NOTICE = '剪贴板记录已暂停，自动外发同步已随同暂停。';
const SENSITIVE_SKIPPED_NOTICE = '已跳过 1 条疑似敏感文本';
const DECRYPTION_FAILED_NOTICE = '存在无法解密的消息，请确认两端同步密钥一致。';

export interface ClipboardSyncHealthResponse {
    ok: boolean;
    version: number;
}

export interface ClipboardSyncPushResponse {
    ok: boolean;
    seq: number;
    epoch: string;
    serverTime: number;
}

export interface ClipboardSyncPollItem {
    seq: number;
    messageId: string;
    ciphertext: string;
    createdAt: number;
}

export interface ClipboardSyncPollResponse {
    ok: boolean;
    epoch: string;
    reset: boolean;
    latestSeq: number;
    items: ClipboardSyncPollItem[];
}

export interface ClipboardSyncTransport {
    health(baseURL: string, options?: { signal?: AbortSignal }): Promise<ClipboardSyncHealthResponse>;
    push(params: {
        baseURL: string;
        roomId: string;
        authToken: string;
        messageId: string;
        ciphertext: string;
        signal?: AbortSignal;
    }): Promise<ClipboardSyncPushResponse>;
    poll(params: {
        baseURL: string;
        roomId: string;
        authToken: string;
        since: number | null;
        epoch: string | null;
        waitSeconds: number;
        signal?: AbortSignal;
    }): Promise<ClipboardSyncPollResponse>;
}

export type ClipboardSyncErrorCode =
    | 'notEnabled'
    | 'missingSyncKey'
    | 'sensitiveConfirmRequired'
    | 'invalidText'
    | 'invalidServerURL'
    | 'unauthorized'
    | 'rateLimited'
    | 'payloadTooLarge'
    | 'badRequest'
    | 'serverError'
    | 'invalidResponse'
    | 'timeout'
    | 'networkUnavailable'
    | 'cancelled';

export class ClipboardSyncError extends Error {
    readonly code: ClipboardSyncErrorCode;
    readonly retryable: boolean;
    readonly statusCode?: number;
    readonly retryAfterSeconds?: number;

    constructor(
        code: ClipboardSyncErrorCode,
        message: string,
        options?: { retryable?: boolean; statusCode?: number; retryAfterSeconds?: number },
    ) {
        super(message);
        this.name = 'ClipboardSyncError';
        this.code = code;
        this.retryable =
            options?.retryable ??
            (code === 'rateLimited' ||
                code === 'timeout' ||
                code === 'networkUnavailable' ||
                code === 'invalidResponse' ||
                (code === 'serverError' && (options?.statusCode ?? 500) >= 500));
        this.statusCode = options?.statusCode;
        this.retryAfterSeconds = options?.retryAfterSeconds;
    }
}

export class NodeFetchClipboardSyncTransport implements ClipboardSyncTransport {
    constructor(private readonly fetchImpl: typeof fetch = fetch) {}

    async health(baseURL: string, options?: { signal?: AbortSignal }): Promise<ClipboardSyncHealthResponse> {
        const parsed = await this.performJSONRequest(
            `${normalizeBaseURL(baseURL)}/v1/health`,
            {
                method: 'GET',
                headers: { Accept: 'application/json' },
            },
            STANDARD_TIMEOUT_MS,
            options?.signal,
        );
        const doc = asObject(parsed);
        if (!doc || doc.ok !== true || doc.version !== 1) {
            throw new ClipboardSyncError('invalidResponse', '同步中继健康检查返回异常。');
        }
        return { ok: true, version: 1 };
    }

    async push(params: {
        baseURL: string;
        roomId: string;
        authToken: string;
        messageId: string;
        ciphertext: string;
        signal?: AbortSignal;
    }): Promise<ClipboardSyncPushResponse> {
        const parsed = await this.performJSONRequest(
            `${normalizeBaseURL(params.baseURL)}/v1/push`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                    'X-TCube-Sync-Room': params.roomId,
                    'X-TCube-Sync-Auth': params.authToken,
                },
                body: JSON.stringify({ messageId: params.messageId, ciphertext: params.ciphertext }),
            },
            STANDARD_TIMEOUT_MS,
            params.signal,
        );
        const doc = asObject(parsed);
        if (
            !doc ||
            doc.ok !== true ||
            typeof doc.seq !== 'number' ||
            typeof doc.epoch !== 'string' ||
            typeof doc.serverTime !== 'number'
        ) {
            throw new ClipboardSyncError('invalidResponse', '同步中继推送返回异常。');
        }
        return {
            ok: true,
            seq: doc.seq,
            epoch: doc.epoch,
            serverTime: doc.serverTime,
        };
    }

    async poll(params: {
        baseURL: string;
        roomId: string;
        authToken: string;
        since: number | null;
        epoch: string | null;
        waitSeconds: number;
        signal?: AbortSignal;
    }): Promise<ClipboardSyncPollResponse> {
        const clampedWait = Math.max(0, Math.min(25, Math.trunc(params.waitSeconds)));
        const url = new URL(`${normalizeBaseURL(params.baseURL)}/v1/poll`);
        url.searchParams.set('since', params.since === null ? 'latest' : String(params.since));
        if (params.epoch) {
            url.searchParams.set('epoch', params.epoch);
        }
        url.searchParams.set('wait', String(clampedWait));

        const timeoutMs = Math.max(15, clampedWait + 15) * 1000;
        const parsed = await this.performJSONRequest(
            url.toString(),
            {
                method: 'GET',
                headers: {
                    Accept: 'application/json',
                    'X-TCube-Sync-Room': params.roomId,
                    'X-TCube-Sync-Auth': params.authToken,
                },
            },
            timeoutMs,
            params.signal,
        );
        const doc = asObject(parsed);
        if (
            !doc ||
            doc.ok !== true ||
            typeof doc.epoch !== 'string' ||
            typeof doc.reset !== 'boolean' ||
            typeof doc.latestSeq !== 'number' ||
            !Array.isArray(doc.items)
        ) {
            throw new ClipboardSyncError('invalidResponse', '同步中继轮询返回异常。');
        }
        const items: ClipboardSyncPollItem[] = [];
        for (const item of doc.items) {
            const rec = asObject(item);
            if (
                !rec ||
                typeof rec.seq !== 'number' ||
                typeof rec.messageId !== 'string' ||
                typeof rec.ciphertext !== 'string' ||
                typeof rec.createdAt !== 'number'
            ) {
                throw new ClipboardSyncError('invalidResponse', '同步中继轮询条目格式异常。');
            }
            items.push({
                seq: rec.seq,
                messageId: rec.messageId,
                ciphertext: rec.ciphertext,
                createdAt: rec.createdAt,
            });
        }
        return {
            ok: true,
            epoch: doc.epoch,
            reset: doc.reset,
            latestSeq: doc.latestSeq,
            items,
        };
    }

    private async performJSONRequest(
        url: string,
        init: RequestInit,
        timeoutMs: number,
        externalSignal?: AbortSignal,
    ): Promise<unknown> {
        if (externalSignal?.aborted) {
            throw new ClipboardSyncError('cancelled', '同步操作已取消。', { retryable: false });
        }

        const controller = new AbortController();
        let timedOut = false;
        const onExternalAbort = () => controller.abort();
        externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

        const timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, timeoutMs);
        timer.unref?.();

        try {
            const response = await this.fetchImpl(url, {
                ...init,
                redirect: 'error',
                cache: 'no-store',
                signal: controller.signal,
            });
            const rawBody = await readBoundedBody(response, MAX_RESPONSE_BYTES, controller);
            return decodeRelayResponse(response.status, response.headers, rawBody);
        } catch (error) {
            if (error instanceof ClipboardSyncError) {
                throw error;
            }
            if (timedOut) {
                throw new ClipboardSyncError('timeout', '连接同步中继超时。');
            }
            if (externalSignal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
                throw new ClipboardSyncError('cancelled', '同步操作已取消。', { retryable: false });
            }
            if (error instanceof Error) {
                const causeMsg = error.cause instanceof Error ? error.cause.message : '';
                if (/redirect/i.test(error.message) || /redirect/i.test(causeMsg)) {
                    throw new ClipboardSyncError(
                        'invalidResponse',
                        '中继服务器返回了重定向响应，出于安全考虑已拦截。',
                        { retryable: false },
                    );
                }
            }
            throw new ClipboardSyncError('networkUnavailable', '无法连接到同步中继，请检查网络或中继地址。');
        } finally {
            clearTimeout(timer);
            externalSignal?.removeEventListener('abort', onExternalAbort);
        }
    }
}

async function readBoundedBody(response: Response, maxBytes: number, controller: AbortController): Promise<string> {
    const contentLengthHeader = response.headers.get('content-length');
    if (contentLengthHeader) {
        const expected = Number(contentLengthHeader);
        if (Number.isFinite(expected) && expected > maxBytes) {
            controller.abort();
            throw new ClipboardSyncError('invalidResponse', '同步中继返回体超出大小限制。');
        }
    }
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
                throw new ClipboardSyncError('invalidResponse', '同步中继返回体超出大小限制。');
            }
            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }
    const combined = Buffer.concat(
        chunks.map(chunk => Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)),
        total,
    );
    return combined.toString('utf8');
}

function decodeRelayResponse(status: number, headers: Headers, rawBody: string): unknown {
    if (status === 200) {
        try {
            return JSON.parse(rawBody);
        } catch {
            throw new ClipboardSyncError('invalidResponse', '无法解析同步中继返回的 JSON 数据。');
        }
    }

    let serverCode: string | undefined;
    try {
        const errDoc = asObject(JSON.parse(rawBody));
        if (errDoc && typeof errDoc.error === 'string' && errDoc.error.trim()) {
            serverCode = errDoc.error.trim();
        }
    } catch {
        // Non-JSON error body is allowed.
    }

    if (status === 403) {
        throw new ClipboardSyncError('unauthorized', '同步密钥认证失败（HTTP 403），请确认各设备同步密钥一致。', {
            retryable: false,
            statusCode: 403,
        });
    }
    if (status === 413) {
        throw new ClipboardSyncError('payloadTooLarge', '同步内容体积超出中继限制（HTTP 413）。', {
            retryable: false,
            statusCode: 413,
        });
    }
    if (status === 429) {
        const retryRaw = headers.get('retry-after')?.trim();
        const retryNum = retryRaw && /^\d+$/.test(retryRaw) ? Number(retryRaw) : undefined;
        const retryAfterSeconds = retryNum !== undefined && retryNum > 0 ? retryNum : undefined;
        const message = retryAfterSeconds
            ? `同步请求过于频繁（HTTP 429），将在 ${retryAfterSeconds} 秒后重试。`
            : '同步请求过于频繁（HTTP 429），正在自动退避重试。';
        throw new ClipboardSyncError('rateLimited', message, {
            retryable: true,
            statusCode: 429,
            retryAfterSeconds,
        });
    }
    if (status === 400 || status === 404 || status === 405) {
        const message = serverCode
            ? `中继拒绝了本次请求（${serverCode}）。`
            : `中继请求参数无效（HTTP ${status}）。`;
        throw new ClipboardSyncError('badRequest', message, { retryable: false, statusCode: status });
    }
    const message = serverCode
        ? `中继服务异常（HTTP ${status}：${serverCode}）。`
        : `中继服务异常（HTTP ${status}）。`;
    throw new ClipboardSyncError('serverError', message, {
        retryable: status >= 500 && status <= 599,
        statusCode: status,
    });
}

function asObject(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    if (signal?.aborted) {
        return Promise.reject(new ClipboardSyncError('cancelled', '同步操作已取消。', { retryable: false }));
    }
    return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            reject(new ClipboardSyncError('cancelled', '同步操作已取消。', { retryable: false }));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

function mapToSyncError(error: unknown): ClipboardSyncError {
    if (error instanceof ClipboardSyncError) return error;
    if (error instanceof Error && error.name === 'AbortError') {
        return new ClipboardSyncError('cancelled', '同步操作已取消。', { retryable: false });
    }
    return new ClipboardSyncError('networkUnavailable', '无法连接到同步中继，请检查网络或中继地址。');
}

function resolveItemTimestamp(sentAtMs: number, nowMs: number): number {
    if (!Number.isFinite(sentAtMs) || sentAtMs <= 0) return nowMs;
    // Clamp wildly skewed peer clocks so 7-day archive neither expires immediately nor pins at top.
    if (nowMs - sentAtMs > 86_400_000 || sentAtMs - nowMs > 300_000) return nowMs;
    return sentAtMs;
}

export interface ClipboardSyncServiceOptions {
    settingsStore: ClipboardSyncSettingsStore;
    secretStore: ClipboardSyncSecretStore;
    clipboardHistory: ClipboardHistoryRecorder;
    applyToClipboard: (text: string) => Promise<void>;
    transport?: ClipboardSyncTransport;
    now?: () => number;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    onStateChanged?: (state: ClipboardSyncState) => void;
    backoffScheduleMs?: readonly number[];
    pushRetryDelayMs?: number;
}

interface PreparedPush {
    baseURL: string;
    roomId: string;
    authToken: string;
    messageId: string;
    ciphertext: string;
}

export class ClipboardSyncService {
    private settings: ClipboardSyncSettings = defaultClipboardSyncSettings(randomUUID(), defaultDeviceName());
    private cachedSyncKey: string | undefined;
    private keyMask: string | undefined;
    private connectionState: ClipboardSyncConnectionState = 'disabled';
    private lastSyncedAt: number | undefined;
    private lastError: string | undefined;
    private statusHint: string | undefined;
    private settingsLoadError: string | undefined;
    private secretLoadError: string | undefined;
    private isHistoryPaused = false;

    private settingsChain: Promise<void> = Promise.resolve();
    private generation = 0;
    private isSleeping = false;
    private disposed = false;

    private activePollController: AbortController | null = null;
    private pollEpoch: string | null = null;
    private pollSince: number | null = null;

    private outboundController: AbortController | null = null;
    private outboundChain: Promise<void> = Promise.resolve();
    private outboundPending = new Set<Promise<void>>();
    private testControllers = new Set<AbortController>();

    private seenMessageOrder: string[] = [];
    private seenMessageSet = new Set<string>();
    private lastReceivedText: { text: string; receivedAt: number } | null = null;

    private unsubNewText: (() => void) | undefined;
    private unsubEnabled: (() => void) | undefined;

    private readonly transport: ClipboardSyncTransport;
    private readonly now: () => number;
    private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
    private readonly backoffScheduleMs: readonly number[];
    private readonly pushRetryDelayMs: number;

    constructor(private readonly options: ClipboardSyncServiceOptions) {
        this.transport = options.transport ?? new NodeFetchClipboardSyncTransport();
        this.now = options.now ?? (() => Date.now());
        this.sleep = options.sleep ?? defaultSleep;
        this.backoffScheduleMs =
            options.backoffScheduleMs && options.backoffScheduleMs.length > 0
                ? options.backoffScheduleMs
                : DEFAULT_BACKOFF_SCHEDULE_MS;
        this.pushRetryDelayMs = Math.max(0, options.pushRetryDelayMs ?? DEFAULT_PUSH_RETRY_DELAY_MS);
    }

    async start(): Promise<void> {
        try {
            this.settings = await this.options.settingsStore.load();
            this.settingsLoadError = undefined;
        } catch (error) {
            this.settings = defaultClipboardSyncSettings(randomUUID(), defaultDeviceName());
            this.settingsLoadError = `无法读取跨设备同步配置：${error instanceof Error ? error.message : String(error)}`;
            this.lastError = this.settingsLoadError;
        }

        try {
            const loadedKey = await this.options.secretStore.getSyncKey();
            this.cachedSyncKey = loadedKey;
            this.keyMask = loadedKey ? ClipboardSyncSecretStore.mask(loadedKey) : undefined;
            this.secretLoadError = undefined;
        } catch (error) {
            this.cachedSyncKey = undefined;
            this.keyMask = undefined;
            this.secretLoadError = `无法读取本地同步密钥文件：${error instanceof Error ? error.message : String(error)}`;
            this.lastError = this.lastError ?? this.secretLoadError;
        }

        if (this.disposed) return;

        this.unsubNewText?.();
        this.unsubNewText = this.options.clipboardHistory.addNewTextListener(entry => {
            this.handleLocalTextCaptured(entry.text);
        });
        this.unsubEnabled?.();
        this.unsubEnabled = this.options.clipboardHistory.addEnabledListener(enabled => {
            this.handleHistoryRecordingChanged(enabled);
        });

        this.isHistoryPaused = !this.options.clipboardHistory.state.isEnabled;
        this.isSleeping = false;

        if (this.settingsLoadError || this.secretLoadError) {
            this.connectionState = 'error';
        } else if (!this.settings.enabled) {
            this.connectionState = 'disabled';
        } else if (!this.cachedSyncKey) {
            this.connectionState = 'needsKey';
        } else {
            this.refreshHistoryPauseHint();
            this.startPollingIfReady();
        }
        this.publish();
    }

    getState(): ClipboardSyncState {
        return {
            settings: structuredClone(this.settings),
            hasSyncKey: this.keyMask !== undefined,
            ...(this.keyMask !== undefined ? { keyMask: this.keyMask } : {}),
            connectionState: this.connectionState,
            ...(this.lastSyncedAt !== undefined ? { lastSyncedAt: this.lastSyncedAt } : {}),
            ...(this.lastError !== undefined ? { lastError: this.lastError } : {}),
            ...(this.statusHint !== undefined ? { statusHint: this.statusHint } : {}),
            ...(this.settingsLoadError !== undefined ? { settingsLoadError: this.settingsLoadError } : {}),
            ...(this.secretLoadError !== undefined ? { secretLoadError: this.secretLoadError } : {}),
            isHistoryPaused: this.isHistoryPaused,
            encryptionAvailable: this.options.secretStore.isEncrypted,
        };
    }

    generateDraftKey(): string {
        return generateSyncKey();
    }

    async copyDraftKey(rawKey: string): Promise<void> {
        const validated = validateSyncKey(rawKey);
        await this.options.clipboardHistory.performOwnWrite(() => this.options.applyToClipboard(validated), validated);
    }

    saveSettings(request: SaveClipboardSyncSettingsRequest): Promise<ClipboardSyncState> {
        return this.runSettingsMutation(async () => {
            if (this.disposed) {
                throw new ClipboardSyncError('cancelled', '同步服务已停止。', { retryable: false });
            }
            const cleaned = validateClipboardSyncSettings(request?.settings);

            const clearSyncKey = Boolean(request.clearSyncKey);
            const trimmedNewKey = typeof request.newSyncKey === 'string' ? request.newSyncKey.trim() : '';
            const willSetNewKey = !clearSyncKey && trimmedNewKey.length > 0;

            if (clearSyncKey || willSetNewKey) {
                await this.options.secretStore.validateReadable();
                if (this.disposed) {
                    throw new ClipboardSyncError('cancelled', '同步服务已停止。', { retryable: false });
                }
            }
            if (willSetNewKey) {
                validateSyncKey(trimmedNewKey);
            }

            const previousSettings = structuredClone(this.settings);
            const previousKey = this.cachedSyncKey;

            await this.options.settingsStore.save(cleaned);
            if (clearSyncKey || willSetNewKey) {
                try {
                    if (clearSyncKey) {
                        await this.options.secretStore.clearSyncKey();
                    } else {
                        await this.options.secretStore.setSyncKey(trimmedNewKey);
                    }
                } catch (error) {
                    await this.options.settingsStore.save(previousSettings).catch(() => {});
                    throw error;
                }
            }
            if (this.disposed) {
                throw new ClipboardSyncError('cancelled', '同步服务已停止。', { retryable: false });
            }

            const updatedKey = clearSyncKey ? undefined : willSetNewKey ? trimmedNewKey : previousKey;
            const keyChanged = updatedKey !== previousKey;
            const urlChanged =
                resolveClipboardSyncRelayURL(cleaned) !== resolveClipboardSyncRelayURL(previousSettings);
            const deviceIdChanged = cleaned.deviceId !== previousSettings.deviceId;
            const enabledChanged = cleaned.enabled !== previousSettings.enabled;

            this.settings = cleaned;
            this.cachedSyncKey = updatedKey;
            this.keyMask = updatedKey ? ClipboardSyncSecretStore.mask(updatedKey) : undefined;
            this.settingsLoadError = undefined;
            if (clearSyncKey || willSetNewKey) {
                this.secretLoadError = undefined;
            }
            this.lastError = undefined;
            if ((keyChanged || urlChanged || deviceIdChanged) && this.statusHint === DECRYPTION_FAILED_NOTICE) {
                this.statusHint = undefined;
            }

            if (this.secretLoadError && cleaned.enabled) {
                this.invalidateSyncSession(true);
                this.connectionState = 'error';
                this.lastError = this.secretLoadError;
                this.publish();
                return this.getState();
            }

            if (!cleaned.enabled || !updatedKey) {
                this.invalidateSyncSession(true);
                this.isSleeping = false;
                this.connectionState = cleaned.enabled ? 'needsKey' : 'disabled';
                if (clearSyncKey) {
                    this.statusHint =
                        this.isHistoryPaused && cleaned.enabled ? HISTORY_PAUSED_NOTICE : '已清除本地同步密钥。';
                } else {
                    this.refreshHistoryPauseHint();
                }
                this.publish();
                return this.getState();
            }

            if (keyChanged || urlChanged || deviceIdChanged || enabledChanged) {
                this.invalidateSyncSession(true);
                this.isSleeping = false;
                this.refreshHistoryPauseHint();
                this.startPollingIfReady();
            } else if (!this.activePollController && !this.isSleeping) {
                this.refreshHistoryPauseHint();
                this.startPollingIfReady();
            }

            this.publish();
            return this.getState();
        });
    }

    clearSecret(): Promise<ClipboardSyncState> {
        return this.runSettingsMutation(async () => {
            if (this.disposed) {
                throw new ClipboardSyncError('cancelled', '同步服务已停止。', { retryable: false });
            }
            await this.options.secretStore.clearSyncKey();
            if (this.disposed) {
                throw new ClipboardSyncError('cancelled', '同步服务已停止。', { retryable: false });
            }
            this.cachedSyncKey = undefined;
            this.keyMask = undefined;
            this.secretLoadError = undefined;
            this.invalidateSyncSession(true);
            this.isSleeping = false;
            if (this.settingsLoadError) {
                this.lastError = this.settingsLoadError;
                this.connectionState = 'error';
            } else {
                this.lastError = undefined;
                this.connectionState = this.settings.enabled ? 'needsKey' : 'disabled';
            }
            this.statusHint =
                this.isHistoryPaused && this.settings.enabled ? HISTORY_PAUSED_NOTICE : '已清除本地同步密钥。';
            this.publish();
            return this.getState();
        });
    }

    async testConnection(serverURL?: string): Promise<ClipboardSyncConnectionTestResult> {
        if (this.disposed) {
            return { ok: false, error: '同步服务已停止。' };
        }
        let targetURL: string;
        try {
            if (serverURL !== undefined) {
                const trimmed = serverURL.trim();
                targetURL = trimmed ? validateSyncRelayURL(trimmed) : DEFAULT_CLIPBOARD_SYNC_RELAY_URL;
            } else {
                targetURL = resolveClipboardSyncRelayURL(this.settings);
            }
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }

        const controller = new AbortController();
        this.testControllers.add(controller);
        const started = this.now();
        try {
            const response = await this.transport.health(targetURL, { signal: controller.signal });
            if (!response.ok || response.version !== 1) {
                return { ok: false, error: '同步中继健康检查返回异常。' };
            }
            const latencyMs = Math.max(0, Math.round(this.now() - started));
            return { ok: true, latencyMs };
        } catch (error) {
            const mapped = mapToSyncError(error);
            return { ok: false, error: mapped.message };
        } finally {
            this.testControllers.delete(controller);
        }
    }

    async pushEntry(request: { id: string; confirmedSensitive?: boolean }): Promise<void> {
        if (this.disposed) {
            throw new ClipboardSyncError('cancelled', '同步服务已停止。', { retryable: false });
        }
        if (!this.settings.enabled) {
            throw new ClipboardSyncError('notEnabled', '跨设备剪贴板同步尚未启用。', { retryable: false });
        }
        const loadErr = this.settingsLoadError ?? this.secretLoadError;
        if (loadErr) {
            throw new ClipboardSyncError('invalidResponse', loadErr, { retryable: false });
        }
        const syncKey = this.cachedSyncKey;
        if (!syncKey) {
            throw new ClipboardSyncError('missingSyncKey', '尚未配置同步密钥。', { retryable: false });
        }

        const text = this.options.clipboardHistory.text(request.id);
        if (!text.trim() || text.includes('\0') || Buffer.byteLength(text, 'utf8') > CLIPBOARD_SYNC_LIMITS.maxTextBytes) {
            throw new ClipboardSyncError('invalidText', '剪贴板文本为空、包含无效字符或超过 64 KiB 同步上限。', {
                retryable: false,
            });
        }
        if (isSensitiveText(text) && !request.confirmedSensitive) {
            throw new Error(
                `${SENSITIVE_CONFIRM_PREFIX}检测到可能包含密钥、令牌或敏感凭证，确定通过端到端加密同步到其他设备吗？`,
            );
        }

        const prepared = this.preparePushEnvelope(text, syncKey);
        const expectedGeneration = this.generation;
        const controller = this.ensureOutboundController();

        try {
            await this.transport.push({
                ...prepared,
                signal: controller.signal,
            });
            if (this.disposed || this.generation !== expectedGeneration || controller.signal.aborted) {
                throw new ClipboardSyncError('cancelled', '同步操作已取消。', { retryable: false });
            }
            this.lastSyncedAt = this.now();
            this.lastError = undefined;
            this.statusHint = this.isHistoryPaused ? HISTORY_PAUSED_NOTICE : '已手动发送到同步设备。';
            this.publish();
        } catch (error) {
            const mapped = mapToSyncError(error);
            if (mapped.code !== 'cancelled' && !this.disposed && this.generation === expectedGeneration) {
                this.lastError = mapped.message;
                this.publish();
            }
            throw mapped;
        }
    }

    handleSleep(): void {
        if (this.isSleeping || this.disposed) return;
        this.isSleeping = true;
        this.invalidateSyncSession(false);
        if (this.settings.enabled && this.cachedSyncKey && !this.settingsLoadError && !this.secretLoadError) {
            this.connectionState = 'sleeping';
            this.publish();
        }
    }

    handleWake(): void {
        if (!this.isSleeping || this.disposed) return;
        this.isSleeping = false;
        if (!this.settings.enabled || !this.cachedSyncKey || this.settingsLoadError || this.secretLoadError) {
            return;
        }
        this.startPollingIfReady();
        this.publish();
    }

    async whenIdle(): Promise<void> {
        while (this.outboundPending.size > 0) {
            await Promise.allSettled([...this.outboundPending]);
        }
    }

    async waitForIdleOutbound(): Promise<void> {
        await this.whenIdle();
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.unsubNewText?.();
        this.unsubNewText = undefined;
        this.unsubEnabled?.();
        this.unsubEnabled = undefined;
        this.invalidateSyncSession(true);
        for (const controller of this.testControllers) {
            controller.abort();
        }
        this.testControllers.clear();
    }

    private runSettingsMutation<T>(fn: () => Promise<T>): Promise<T> {
        const run = this.settingsChain.catch(() => {}).then(fn);
        this.settingsChain = run.then(
            () => undefined,
            () => undefined,
        );
        return run;
    }

    private handleHistoryRecordingChanged(isRecording: boolean): void {
        const nextPaused = !isRecording;
        if (this.isHistoryPaused === nextPaused) return;
        this.isHistoryPaused = nextPaused;
        this.refreshHistoryPauseHint();
        this.publish();
    }

    private refreshHistoryPauseHint(): void {
        if (this.isHistoryPaused && this.settings.enabled) {
            this.statusHint = HISTORY_PAUSED_NOTICE;
        } else if (this.statusHint === HISTORY_PAUSED_NOTICE) {
            this.statusHint = undefined;
        }
    }

    private handleLocalTextCaptured(text: string): void {
        if (this.disposed || !this.settings.enabled || this.isSleeping || this.settingsLoadError || this.secretLoadError) {
            return;
        }
        if (!this.options.clipboardHistory.state.isEnabled) {
            this.handleHistoryRecordingChanged(false);
            return;
        }
        const syncKey = this.cachedSyncKey;
        if (!syncKey) return;
        if (!text.trim() || text.includes('\0') || Buffer.byteLength(text, 'utf8') > CLIPBOARD_SYNC_LIMITS.maxTextBytes) {
            return;
        }
        if (this.isRecentRemoteEcho(text)) return;
        if (this.settings.skipSensitiveText && isSensitiveText(text)) {
            this.statusHint = SENSITIVE_SKIPPED_NOTICE;
            this.publish();
            return;
        }

        let prepared: PreparedPush;
        try {
            prepared = this.preparePushEnvelope(text, syncKey);
        } catch (error) {
            this.lastError = error instanceof Error ? error.message : String(error);
            this.publish();
            return;
        }
        this.enqueueOutboundPush(prepared);
    }

    private preparePushEnvelope(text: string, syncKey: string): PreparedPush {
        const baseURL = resolveClipboardSyncRelayURL(this.settings);
        const derived = deriveSyncKeys(syncKey);
        const messageId = randomUUID();
        const sentAt = this.now();
        const ciphertext = sealSyncPayload(
            {
                v: 1,
                messageId,
                deviceId: this.settings.deviceId,
                deviceName: this.settings.deviceName,
                text,
                sentAt,
            },
            syncKey,
        );
        return {
            baseURL,
            roomId: derived.roomId,
            authToken: derived.authToken,
            messageId,
            ciphertext,
        };
    }

    private ensureOutboundController(): AbortController {
        if (!this.outboundController || this.outboundController.signal.aborted) {
            this.outboundController = new AbortController();
        }
        return this.outboundController;
    }

    private enqueueOutboundPush(prepared: PreparedPush): void {
        const expectedGeneration = this.generation;
        const controller = this.ensureOutboundController();
        const task = this.outboundChain
            .catch(() => {})
            .then(() => this.performOutboundPush(prepared, expectedGeneration, controller.signal));
        this.outboundChain = task.catch(() => {});
        this.outboundPending.add(task);
        void task.finally(() => {
            this.outboundPending.delete(task);
        });
    }

    private async performOutboundPush(
        prepared: PreparedPush,
        expectedGeneration: number,
        signal: AbortSignal,
    ): Promise<void> {
        if (signal.aborted || this.disposed || this.generation !== expectedGeneration || !this.settings.enabled) {
            return;
        }

        let lastCaughtError: ClipboardSyncError | undefined;
        for (let attempt = 0; attempt < 2; attempt += 1) {
            if (signal.aborted || this.disposed || this.generation !== expectedGeneration || !this.settings.enabled) {
                return;
            }
            try {
                await this.transport.push({
                    ...prepared,
                    signal,
                });
                if (signal.aborted || this.disposed || this.generation !== expectedGeneration) {
                    return;
                }
                this.lastSyncedAt = this.now();
                this.lastError = undefined;
                if (this.statusHint === SENSITIVE_SKIPPED_NOTICE) {
                    this.statusHint = undefined;
                }
                this.publish();
                return;
            } catch (error) {
                if (signal.aborted || this.disposed || this.generation !== expectedGeneration || !this.settings.enabled) {
                    return;
                }
                const mapped = mapToSyncError(error);
                if (mapped.code === 'cancelled') return;
                lastCaughtError = mapped;
                if (attempt === 0 && mapped.retryable) {
                    if (this.pushRetryDelayMs > 0) {
                        try {
                            await this.sleep(this.pushRetryDelayMs, signal);
                        } catch {
                            return;
                        }
                    }
                    continue;
                }
                break;
            }
        }

        if (lastCaughtError && !this.disposed && this.generation === expectedGeneration) {
            this.lastError = lastCaughtError.message;
            this.publish();
        }
    }

    private invalidateSyncSession(resetCursor: boolean): void {
        this.generation += 1;
        if (this.activePollController) {
            this.activePollController.abort();
            this.activePollController = null;
        }
        if (this.outboundController) {
            this.outboundController.abort();
            this.outboundController = null;
        }
        if (resetCursor) {
            this.pollEpoch = null;
            this.pollSince = null;
            this.seenMessageOrder = [];
            this.seenMessageSet.clear();
            this.lastReceivedText = null;
        }
    }

    private startPollingIfReady(): void {
        if (this.activePollController || this.disposed) return;
        if (!this.settings.enabled || this.isSleeping || this.settingsLoadError || this.secretLoadError) return;
        const syncKey = this.cachedSyncKey;
        if (!syncKey) {
            this.connectionState = 'needsKey';
            return;
        }

        let baseURL: string;
        let derived: { roomId: string; authToken: string };
        try {
            baseURL = resolveClipboardSyncRelayURL(this.settings);
            derived = deriveSyncKeys(syncKey);
        } catch (error) {
            this.lastError = error instanceof Error ? error.message : String(error);
            this.connectionState = 'error';
            return;
        }

        const controller = new AbortController();
        const loopGeneration = this.generation;
        this.activePollController = controller;
        this.connectionState = 'connecting';

        void this.runPollLoop({
            loopGeneration,
            controller,
            baseURL,
            roomId: derived.roomId,
            authToken: derived.authToken,
            syncKey,
        });
    }

    private async runPollLoop(params: {
        loopGeneration: number;
        controller: AbortController;
        baseURL: string;
        roomId: string;
        authToken: string;
        syncKey: string;
    }): Promise<void> {
        const { loopGeneration, controller, baseURL, roomId, authToken, syncKey } = params;
        let failureCount = 0;

        try {
            while (
                !controller.signal.aborted &&
                !this.disposed &&
                this.generation === loopGeneration &&
                this.settings.enabled &&
                !this.isSleeping
            ) {
                const currentSince = this.pollSince;
                const currentEpoch = this.pollEpoch;
                const waitSeconds = currentSince === null ? 0 : 25;

                if (this.connectionState !== 'connected') {
                    this.connectionState = 'connecting';
                    this.publish();
                }

                try {
                    const response = await this.transport.poll({
                        baseURL,
                        roomId,
                        authToken,
                        since: currentSince,
                        epoch: currentEpoch,
                        waitSeconds,
                        signal: controller.signal,
                    });
                    if (
                        controller.signal.aborted ||
                        this.disposed ||
                        this.generation !== loopGeneration ||
                        !this.settings.enabled ||
                        this.isSleeping
                    ) {
                        return;
                    }
                    failureCount = 0;
                    const wasConnected = this.connectionState === 'connected';
                    const hadError = this.lastError !== undefined;
                    this.connectionState = 'connected';
                    this.lastError = undefined;
                    const updated = await this.applyPollResponse(response, syncKey, loopGeneration, controller.signal);
                    if (!wasConnected || hadError || updated) {
                        this.publish();
                    }
                } catch (error) {
                    if (
                        controller.signal.aborted ||
                        this.disposed ||
                        this.generation !== loopGeneration ||
                        !this.settings.enabled ||
                        this.isSleeping
                    ) {
                        return;
                    }
                    const mapped = mapToSyncError(error);
                    if (mapped.code === 'cancelled') return;

                    this.lastError = mapped.message;
                    this.connectionState = 'error';
                    this.publish();

                    const idx = Math.min(failureCount, this.backoffScheduleMs.length - 1);
                    let delayMs = this.backoffScheduleMs[idx];
                    if (mapped.code === 'rateLimited' && mapped.retryAfterSeconds && mapped.retryAfterSeconds > 0) {
                        delayMs = Math.min(MAX_RETRY_AFTER_MS, Math.max(delayMs, mapped.retryAfterSeconds * 1000));
                    }
                    failureCount += 1;

                    try {
                        await this.sleep(delayMs, controller.signal);
                    } catch {
                        return;
                    }
                }
            }
        } finally {
            if (this.generation === loopGeneration && this.activePollController === controller) {
                this.activePollController = null;
            }
        }
    }

    private async applyPollResponse(
        response: ClipboardSyncPollResponse,
        syncKey: string,
        loopGeneration: number,
        signal: AbortSignal,
    ): Promise<boolean> {
        this.pollEpoch = response.epoch;
        this.pollSince = response.latestSeq;

        if (!response.items.length) return false;
        const orderedItems = [...response.items].sort((a, b) => a.seq - b.seq);

        const accepted: Array<{ text: string; sourceDeviceName: string; copiedAt: number }> = [];
        let sawDecryptionFailure = false;
        const nowMs = this.now();

        for (const item of orderedItems) {
            let payload;
            try {
                payload = openSyncPayload(item.ciphertext, syncKey);
            } catch {
                sawDecryptionFailure = true;
                continue;
            }
            if (payload.deviceId === this.settings.deviceId) {
                continue;
            }
            if (!this.markSeenIfNew(payload.messageId)) {
                continue;
            }
            const sourceDeviceName = normalizeDeviceName(payload.deviceName, '其他设备');
            const copiedAt = resolveItemTimestamp(payload.sentAt, nowMs);
            accepted.push({ text: payload.text, sourceDeviceName, copiedAt });
        }

        let stateDirty = false;
        if (sawDecryptionFailure && !this.isHistoryPaused) {
            this.statusHint = DECRYPTION_FAILED_NOTICE;
            stateDirty = true;
        } else if (!sawDecryptionFailure && accepted.length > 0 && this.statusHint === DECRYPTION_FAILED_NOTICE) {
            this.statusHint = this.isHistoryPaused ? HISTORY_PAUSED_NOTICE : undefined;
            stateDirty = true;
        }
        if (!accepted.length) return stateDirty;

        this.lastSyncedAt = nowMs;
        stateDirty = true;

        for (let i = 0; i < accepted.length; i += 1) {
            if (signal.aborted || this.disposed || this.generation !== loopGeneration) break;
            const item = accepted[i];
            const isLatest = i === accepted.length - 1;
            if (this.options.clipboardHistory.state.isEnabled) {
                this.options.clipboardHistory.recordRemoteText(item.text, item.sourceDeviceName, item.copiedAt);
            }
            if (isLatest && this.settings.autoApplyToClipboard) {
                this.lastReceivedText = { text: item.text, receivedAt: this.now() };
                try {
                    await this.options.clipboardHistory.performOwnWrite(() => this.options.applyToClipboard(item.text), item.text);
                    if (!signal.aborted && !this.disposed && this.generation === loopGeneration) {
                        this.lastReceivedText = { text: item.text, receivedAt: this.now() };
                    }
                } catch {
                    if (!signal.aborted && !this.disposed && this.generation === loopGeneration) {
                        this.lastError = '写入本机剪贴板失败，请稍后重试。';
                    }
                }
            }
        }
        return stateDirty;
    }

    private markSeenIfNew(messageId: string): boolean {
        if (this.seenMessageSet.has(messageId)) {
            const idx = this.seenMessageOrder.indexOf(messageId);
            if (idx >= 0) {
                this.seenMessageOrder.splice(idx, 1);
                this.seenMessageOrder.push(messageId);
            }
            return false;
        }
        this.seenMessageSet.add(messageId);
        this.seenMessageOrder.push(messageId);
        while (this.seenMessageOrder.length > MAX_SEEN_MESSAGE_IDS) {
            const evicted = this.seenMessageOrder.shift();
            if (evicted !== undefined) this.seenMessageSet.delete(evicted);
        }
        return true;
    }

    private isRecentRemoteEcho(text: string): boolean {
        if (!this.lastReceivedText) return false;
        const elapsed = this.now() - this.lastReceivedText.receivedAt;
        if (elapsed < 0 || elapsed > ECHO_SUPPRESSION_WINDOW_MS) return false;
        return normalizeClipboardLineEndings(this.lastReceivedText.text) === normalizeClipboardLineEndings(text);
    }

    private publish(): void {
        if (!this.disposed) {
            this.options.onStateChanged?.(this.getState());
        }
    }
}
