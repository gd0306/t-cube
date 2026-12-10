import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { normalizeSourceDeviceName } from '../shared/clipboard-history';
import {
    defaultAISettings,
    type AISettings,
    type WeeklyDigestRecord,
} from '../shared/ai-assistant';
import {
    AI_LIMITS,
    ClipboardArchive,
    maskAPIKey,
    validateAISettings,
    type ArchivedClipboardEntry,
} from './ai-core';

export interface SecretCipher {
    encrypt(plain: string): string;
    decrypt(encoded: string): string;
}

async function atomicWriteJSON(filePath: string, data: unknown): Promise<void> {
    const dir = path.dirname(filePath);
    await mkdir(dir, { recursive: true });
    const temp = path.join(dir, `.${path.basename(filePath)}.${randomUUID()}.tmp`);
    try {
        await writeFile(temp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
        await rename(temp, filePath);
    } catch (error) {
        await rm(temp, { force: true }).catch(() => {});
        throw error;
    }
}

async function readJSONIfExists(filePath: string): Promise<unknown | undefined> {
    try {
        const raw = await readFile(filePath, 'utf8');
        return JSON.parse(raw);
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined;
        throw error;
    }
}

export class AISettingsStore {
    constructor(readonly filePath: string) {}

    async load(): Promise<AISettings> {
        const parsed = await readJSONIfExists(this.filePath);
        if (parsed === undefined) return defaultAISettings();
        return validateAISettings(parsed);
    }

    async save(settings: AISettings): Promise<void> {
        const validated = validateAISettings(settings);
        // Refuse to silently overwrite damaged or future-version files.
        await this.load();
        await atomicWriteJSON(this.filePath, validated);
    }
}

interface CredentialsDocument {
    version: 1;
    encrypted: boolean;
    keys: Record<string, string>;
}

export class AICredentialsStore {
    constructor(
        readonly filePath: string,
        private readonly cipher: SecretCipher | null = null,
    ) {}

    get isEncrypted(): boolean {
        return this.cipher !== null;
    }

    async validateReadable(): Promise<void> {
        await this.getAllMasks();
    }

    async getAPIKey(profileId: string): Promise<string | undefined> {
        const doc = await this.loadDocument();
        if (!Object.hasOwn(doc.keys, profileId)) return undefined;
        const stored = doc.keys[profileId];
        if (!stored) return undefined;
        const value = doc.encrypted ? this.decryptValue(stored) : stored;
        const trimmed = value.trim();
        return trimmed || undefined;
    }

    async hasKey(profileId: string): Promise<boolean> {
        return (await this.getAPIKey(profileId)) !== undefined;
    }

    async getMaskedKey(profileId: string): Promise<string | undefined> {
        const key = await this.getAPIKey(profileId);
        return key ? maskAPIKey(key) : undefined;
    }

    async getAllMasks(): Promise<Record<string, string>> {
        const doc = await this.loadDocument();
        const masks: Record<string, string> = Object.create(null);
        for (const [id, stored] of Object.entries(doc.keys)) {
            if (!stored) continue;
            const raw = doc.encrypted ? this.decryptValue(stored) : stored;
            if (raw.trim()) masks[id] = maskAPIKey(raw);
        }
        return { ...masks };
    }

    async setAPIKey(profileId: string, apiKey: string): Promise<void> {
        const trimmed = apiKey.trim();
        if (!trimmed) {
            await this.removeAPIKey(profileId);
            return;
        }
        const doc = await this.loadDocument();
        // Normalize existing keys if encryption state changed.
        const plainKeys: Record<string, string> = Object.create(null);
        for (const [id, stored] of Object.entries(doc.keys)) {
            plainKeys[id] = doc.encrypted ? this.decryptValue(stored) : stored;
        }
        plainKeys[profileId] = trimmed;
        await this.savePlainKeys(plainKeys);
    }

    async removeAPIKey(profileId: string): Promise<void> {
        const doc = await this.loadDocument();
        if (!Object.hasOwn(doc.keys, profileId)) return;
        const plainKeys: Record<string, string> = Object.create(null);
        for (const [id, stored] of Object.entries(doc.keys)) {
            if (id === profileId) continue;
            plainKeys[id] = doc.encrypted ? this.decryptValue(stored) : stored;
        }
        await this.savePlainKeys(plainKeys);
    }

    private decryptValue(stored: string): string {
        if (!this.cipher) throw new Error('当前系统加密服务不可用，无法解密已加密的本地 API Key。');
        return this.cipher.decrypt(stored);
    }

    private async savePlainKeys(plainKeys: Record<string, string>): Promise<void> {
        const encrypted = this.cipher !== null;
        const keys: Record<string, string> = Object.create(null);
        for (const [id, plain] of Object.entries(plainKeys)) {
            keys[id] = encrypted ? this.cipher!.encrypt(plain) : plain;
        }
        const nextDoc: CredentialsDocument = { version: 1, encrypted, keys: { ...keys } };
        await atomicWriteJSON(this.filePath, nextDoc);
    }

    private async loadDocument(): Promise<CredentialsDocument> {
        const parsed = await readJSONIfExists(this.filePath);
        if (parsed === undefined) return { version: 1, encrypted: this.cipher !== null, keys: Object.create(null) };
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('本地凭据文件格式损坏。');
        }
        const rec = parsed as Record<string, unknown>;
        if (rec.version !== 1) throw new Error(`凭据文件版本 ${String(rec.version)} 暂不受支持。`);
        if (!rec.keys || typeof rec.keys !== 'object' || Array.isArray(rec.keys)) {
            throw new Error('本地凭据文件结构无效。');
        }
        const keys: Record<string, string> = Object.create(null);
        for (const [k, v] of Object.entries(rec.keys as Record<string, unknown>)) {
            if (typeof v !== 'string') throw new Error('本地凭据条目无效。');
            keys[k] = v;
        }
        return { version: 1, encrypted: Boolean(rec.encrypted), keys };
    }
}

export class ClipboardArchiveStore {
    constructor(readonly filePath: string) {}

    async load(now?: number): Promise<ArchivedClipboardEntry[]> {
        const parsed = await readJSONIfExists(this.filePath);
        if (parsed === undefined) return [];
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('剪贴板归档文件格式损坏。');
        }
        const rec = parsed as Record<string, unknown>;
        if (rec.version !== 1 || !Array.isArray(rec.entries)) {
            throw new Error(`剪贴板归档版本 ${String(rec.version)} 暂不受支持。`);
        }
        const entries: ArchivedClipboardEntry[] = [];
        for (const item of rec.entries) {
            if (!item || typeof item !== 'object') continue;
            const e = item as Record<string, unknown>;
            if (typeof e.id !== 'string' || typeof e.text !== 'string' || typeof e.capturedAt !== 'number') continue;
            const sourceDeviceName = normalizeSourceDeviceName(e.sourceDeviceName);
            entries.push({
                id: e.id,
                text: e.text,
                capturedAt: e.capturedAt,
                isPinned: Boolean(e.isPinned),
                ...(typeof e.category === 'string' ? { category: e.category } : {}),
                ...(e.categorySource === 'ai' || e.categorySource === 'manual' ? { categorySource: e.categorySource } : {}),
                ...(typeof e.categorizedAt === 'number' ? { categorizedAt: e.categorizedAt } : {}),
                ...(sourceDeviceName ? { sourceDeviceName } : {}),
            });
        }
        const archive = new ClipboardArchive(entries);
        if (now !== undefined) archive.pruneExpired(now);
        return archive.snapshot();
    }

    async save(entries: ArchivedClipboardEntry[]): Promise<void> {
        await this.load();
        const archive = new ClipboardArchive(entries);
        await atomicWriteJSON(this.filePath, { version: 1, entries: archive.snapshot() });
    }

    async removeFile(): Promise<void> {
        await rm(this.filePath, { force: true });
    }
}

export class WeeklyDigestStore {
    constructor(readonly filePath: string) {}

    async load(): Promise<WeeklyDigestRecord[]> {
        const parsed = await readJSONIfExists(this.filePath);
        if (parsed === undefined) return [];
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('周报存档文件格式损坏。');
        }
        const rec = parsed as Record<string, unknown>;
        if (rec.version !== 1 || !Array.isArray(rec.records)) {
            throw new Error(`周报存档版本 ${String(rec.version)} 暂不受支持。`);
        }
        return (rec.records as WeeklyDigestRecord[]).slice().sort((a, b) =>
            b.weekStart !== a.weekStart ? b.weekStart - a.weekStart : b.generatedAt - a.generatedAt
        );
    }

    async save(records: WeeklyDigestRecord[]): Promise<void> {
        await this.load();
        const sorted = records
            .slice()
            .sort((a, b) => (b.weekStart !== a.weekStart ? b.weekStart - a.weekStart : b.generatedAt - a.generatedAt))
            .slice(0, AI_LIMITS.digestMaxRecords);
        await atomicWriteJSON(this.filePath, { version: 1, records: sorted });
    }

    async upsert(record: WeeklyDigestRecord): Promise<WeeklyDigestRecord[]> {
        const existing = (await this.load()).filter(r => r.weekKey !== record.weekKey && r.id !== record.id);
        existing.push(record);
        await this.save(existing);
        return this.load();
    }

    async delete(id: string): Promise<WeeklyDigestRecord[]> {
        const existing = (await this.load()).filter(r => r.id !== id);
        await this.save(existing);
        return this.load();
    }
}
