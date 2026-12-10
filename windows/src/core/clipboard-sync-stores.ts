import { randomUUID } from 'node:crypto';
import { chmod, readFile } from 'node:fs/promises';
import {
    defaultClipboardSyncSettings,
    type ClipboardSyncSettings,
} from '../shared/clipboard-sync';
import type { SecretCipher } from './ai-stores';
import { atomicWriteJSON } from './atomic-json';
import {
    defaultDeviceName,
    maskSyncKey,
    validateClipboardSyncSettings,
    validateSyncKey,
} from './clipboard-sync-core';
import { serializeFileOperations } from './configuration-archive';

async function readJSONIfExists(filePath: string): Promise<unknown | undefined> {
    try {
        const raw = await readFile(filePath, 'utf8');
        return JSON.parse(raw);
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined;
        throw error;
    }
}

/** Isolated settings store for cross-device sync. Never included in ConfigurationArchiveStore. */
export class ClipboardSyncSettingsStore {
    constructor(readonly filePath: string) {}

    async load(): Promise<ClipboardSyncSettings> {
        return serializeFileOperations([this.filePath], () => this.readCurrent());
    }

    async save(settings: ClipboardSyncSettings): Promise<void> {
        const validated = validateClipboardSyncSettings(settings);
        return serializeFileOperations([this.filePath], async () => {
            // Refuse to silently overwrite damaged or future-version files.
            await this.readCurrent();
            await atomicWriteJSON(this.filePath, validated);
        });
    }

    private async readCurrent(): Promise<ClipboardSyncSettings> {
        const parsed = await readJSONIfExists(this.filePath);
        if (parsed === undefined) {
            return defaultClipboardSyncSettings(randomUUID(), defaultDeviceName());
        }
        return validateClipboardSyncSettings(parsed);
    }
}

interface SecretDocument {
    version: 1;
    encrypted: boolean;
    syncKey?: string;
}

/**
 * Isolated sync key store reusing Windows DPAPI SecretCipher (with 0600 fallback when unavailable).
 * Never included in ConfigurationArchiveStore backups or exports.
 */
export class ClipboardSyncSecretStore {
    constructor(
        readonly filePath: string,
        private readonly cipher: SecretCipher | null = null,
    ) {}

    static mask(key: string): string {
        return maskSyncKey(key);
    }

    get isEncrypted(): boolean {
        return this.cipher !== null;
    }

    async validateReadable(): Promise<void> {
        return serializeFileOperations([this.filePath], async () => {
            await this.readDecryptedSyncKey();
        });
    }

    async getSyncKey(): Promise<string | undefined> {
        return serializeFileOperations([this.filePath], () => this.readDecryptedSyncKey());
    }

    async hasSyncKey(): Promise<boolean> {
        return (await this.getSyncKey()) !== undefined;
    }

    async getMaskedSyncKey(): Promise<string | undefined> {
        const key = await this.getSyncKey();
        return key ? maskSyncKey(key) : undefined;
    }

    async setSyncKey(syncKey: string): Promise<void> {
        const validated = validateSyncKey(syncKey);
        return serializeFileOperations([this.filePath], async () => {
            const doc = await this.loadDocument();
            if (doc.encrypted && !this.cipher && doc.syncKey) {
                throw new Error('当前系统加密服务不可用，无法解密已加密的本地同步密钥。');
            }
            const nextDoc: SecretDocument = {
                version: 1,
                encrypted: this.cipher !== null,
                syncKey: this.cipher ? this.cipher.encrypt(validated) : validated,
            };
            await atomicWriteJSON(this.filePath, nextDoc);
            await chmod(this.filePath, 0o600).catch(() => {});
        });
    }

    async clearSyncKey(): Promise<void> {
        return serializeFileOperations([this.filePath], async () => {
            const doc = await this.loadDocument();
            if (doc.syncKey === undefined) return;
            const nextDoc: SecretDocument = {
                version: 1,
                encrypted: this.cipher !== null,
            };
            await atomicWriteJSON(this.filePath, nextDoc);
            await chmod(this.filePath, 0o600).catch(() => {});
        });
    }

    private async readDecryptedSyncKey(): Promise<string | undefined> {
        const doc = await this.loadDocument();
        if (!doc.syncKey) return undefined;
        const plain = doc.encrypted ? this.decryptValue(doc.syncKey) : doc.syncKey;
        const trimmed = plain.trim();
        return trimmed || undefined;
    }

    private decryptValue(stored: string): string {
        if (!this.cipher) {
            throw new Error('当前系统加密服务不可用，无法解密已加密的本地同步密钥。');
        }
        return this.cipher.decrypt(stored);
    }

    private async loadDocument(): Promise<SecretDocument> {
        const parsed = await readJSONIfExists(this.filePath);
        if (parsed === undefined) {
            return { version: 1, encrypted: this.cipher !== null };
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('本地同步密钥文件格式损坏。');
        }
        const rec = parsed as Record<string, unknown>;
        if (rec.version !== 1) {
            throw new Error(`同步密钥文件版本 ${String(rec.version)} 暂不受支持。`);
        }
        if (typeof rec.encrypted !== 'boolean') {
            throw new Error('本地同步密钥文件结构无效。');
        }
        if (rec.syncKey !== undefined && rec.syncKey !== null && typeof rec.syncKey !== 'string') {
            throw new Error('本地同步密钥条目无效。');
        }
        return {
            version: 1,
            encrypted: rec.encrypted,
            ...(typeof rec.syncKey === 'string' ? { syncKey: rec.syncKey } : {}),
        };
    }
}
