export const DEFAULT_CLIPBOARD_SYNC_RELAY_URL = 'https://tcube.gd306.cn/api/clipboard-sync';

export const CLIPBOARD_SYNC_LIMITS = {
    minKeyLength: 16,
    maxKeyLength: 128,
    maxDeviceNameLength: 32,
    maxTextBytes: 64 * 1024,
} as const;

export type ClipboardSyncConnectionState =
    | 'disabled'
    | 'needsKey'
    | 'connecting'
    | 'connected'
    | 'sleeping'
    | 'error';

export interface ClipboardSyncSettings {
    version: 1;
    enabled: boolean;
    deviceId: string;
    deviceName: string;
    autoApplyToClipboard: boolean;
    skipSensitiveText: boolean;
    customServerURL: string;
}

/** Write-only snapshot exposed to renderers. Raw sync key NEVER crosses IPC. */
export interface ClipboardSyncState {
    settings: ClipboardSyncSettings;
    hasSyncKey: boolean;
    keyMask?: string;
    connectionState: ClipboardSyncConnectionState;
    lastSyncedAt?: number;
    lastError?: string;
    statusHint?: string;
    settingsLoadError?: string;
    secretLoadError?: string;
    isHistoryPaused: boolean;
    encryptionAvailable: boolean;
}

export interface SaveClipboardSyncSettingsRequest {
    settings: ClipboardSyncSettings;
    newSyncKey?: string;
    clearSyncKey?: boolean;
}

export type ClipboardSyncConnectionTestResult =
    | { ok: true; latencyMs: number }
    | { ok: false; error: string };

export interface ClipboardSyncBridge {
    getClipboardSyncState(): Promise<ClipboardSyncState>;
    saveClipboardSyncSettings(request: SaveClipboardSyncSettingsRequest): Promise<ClipboardSyncState>;
    clearClipboardSyncSecret(): Promise<ClipboardSyncState>;
    generateClipboardSyncKey(): Promise<string>;
    copyClipboardSyncDraftKey(key: string): Promise<void>;
    testClipboardSyncConnection(serverURL?: string): Promise<ClipboardSyncConnectionTestResult>;
    pushClipboardEntryToSync(request: { id: string; confirmedSensitive?: boolean }): Promise<void>;
    onClipboardSyncStateChanged(callback: (state: ClipboardSyncState) => void): () => void;
}

export function normalizeDeviceName(raw: string, fallback = 'Windows'): string {
    let cleaned = raw.replace(/[\r\n\v\f\u0085\u2028\u2029\0]+/g, ' ').trim();
    if (cleaned.toLowerCase().endsWith('.local')) {
        cleaned = cleaned.slice(0, -'.local'.length).trim();
    }
    if (!cleaned) {
        cleaned = fallback;
    }
    const chars = Array.from(cleaned);
    if (chars.length > CLIPBOARD_SYNC_LIMITS.maxDeviceNameLength) {
        cleaned = chars.slice(0, CLIPBOARD_SYNC_LIMITS.maxDeviceNameLength).join('').trim();
    }
    return cleaned || fallback;
}

export function defaultClipboardSyncSettings(
    deviceId = crypto.randomUUID(),
    deviceName = 'Windows',
): ClipboardSyncSettings {
    return {
        version: 1,
        enabled: false,
        deviceId,
        deviceName: normalizeDeviceName(deviceName, 'Windows'),
        autoApplyToClipboard: true,
        skipSensitiveText: true,
        customServerURL: '',
    };
}
