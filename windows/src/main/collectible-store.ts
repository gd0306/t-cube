import { execFile } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { atomicWriteJSON } from '../core/atomic-json';
import {
    collectibleSpec,
    drawCollectibleSpec,
    isCollectibleRarity,
    isCollectibleThemeId,
} from '../core/collectible-catalog';
import { serializeFileOperations } from '../core/configuration-archive';
import {
    createEmptyCollectibleState,
    ticketCost,
    isCollectibleOwned,
    resolveEffectiveEquippedThemeId,
    type CollectibleBatchDrawResult,
    type CollectibleDrawRecord,
    type CollectibleDrawResult,
    type CollectibleOwnership,
    type CollectibleSnapshot,
    type CollectibleState,
    type CollectibleThemeId,
} from '../shared/collectibles';
import type { RemoteCollectibleGrant } from '../shared/device-identity';

export interface StarterGrantAnchor {
    issued: boolean;
    grantId: string;
    issuedAt: string;
}

export interface EntitlementLedger {
    readStarterGrant(): Promise<StarterGrantAnchor | null>;
    recordStarterGrant(anchor: StarterGrantAnchor): Promise<void>;
}

export type ExecFileRunner = (
    file: string,
    args: readonly string[],
    options: { windowsHide: true },
) => Promise<{ stdout: string; stderr: string }>;

export type CollectibleStoreErrorCode =
    | 'unsupportedVersion'
    | 'corruptFile'
    | 'noTicketsAvailable'
    | 'themeNotOwned'
    | 'ledgerUnavailable'
    | 'readOnlyProtected';

export class CollectibleStoreError extends Error {
    constructor(
        readonly code: CollectibleStoreErrorCode,
        message: string,
        readonly detail?: unknown,
    ) {
        super(message);
        this.name = 'CollectibleStoreError';
    }
}

function decodeRegistryText(raw: Buffer | string): string {
    if (typeof raw === 'string') return raw;
    const utf8 = raw.toString('utf8');
    if (!utf8.includes('\uFFFD')) return utf8;
    try {
        return `${utf8}\n${new TextDecoder('gb18030').decode(raw)}`;
    } catch {
        return utf8;
    }
}

function defaultExecFileRunner(): ExecFileRunner {
    const execAsync = promisify(execFile);
    return async (file, args, options) => {
        try {
            const result = await execAsync(file, [...args], { ...options, encoding: 'buffer' });
            return {
                stdout: decodeRegistryText(result.stdout ?? Buffer.alloc(0)),
                stderr: decodeRegistryText(result.stderr ?? Buffer.alloc(0)),
            };
        } catch (error) {
            if (error && typeof error === 'object') {
                const err = error as { stdout?: unknown; stderr?: unknown };
                if (Buffer.isBuffer(err.stdout)) err.stdout = decodeRegistryText(err.stdout);
                if (Buffer.isBuffer(err.stderr)) err.stderr = decodeRegistryText(err.stderr);
            }
            throw error;
        }
    };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

const ISO8601_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function isValidIsoTimestamp(value: unknown): value is string {
    return typeof value === 'string' && ISO8601_PATTERN.test(value) && Number.isFinite(Date.parse(value));
}

function formatIsoTimestamp(date: Date): string {
    const flooredMs = Math.floor(date.getTime() / 1000) * 1000;
    return new Date(flooredMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function assertSafeRegistryString(value: string, label: string): void {
    if (/[\0\r\n]/.test(value)) {
        throw new CollectibleStoreError('ledgerUnavailable', `系统防重凭证${label}包含非法字符。`);
    }
}

export interface WindowsRegistryLedgerOptions {
    keyPath?: string;
    exec?: ExecFileRunner;
    platform?: NodeJS.Platform;
}

/**
 * Windows Anchor 2 ledger stored under `HKCU\Software\T-Cube\Collectibles` via `reg.exe`.
 * On non-win32 platforms without an injected runner, falls back to in-memory state for dev previews.
 */
export class WindowsRegistryEntitlementLedger implements EntitlementLedger {
    static readonly defaultKeyPath = 'HKCU\\Software\\T-Cube\\Collectibles';

    private readonly keyPath: string;
    private readonly exec: ExecFileRunner;
    private readonly useRegistry: boolean;
    private memoryFallback: StarterGrantAnchor | null = null;

    constructor(options: WindowsRegistryLedgerOptions = {}) {
        this.keyPath = options.keyPath ?? WindowsRegistryEntitlementLedger.defaultKeyPath;
        assertSafeRegistryString(this.keyPath, '注册表路径');
        const hasCustomExec = Boolean(options.exec);
        const isWindows = (options.platform ?? process.platform) === 'win32';
        this.useRegistry = isWindows || hasCustomExec;
        this.exec = options.exec ?? defaultExecFileRunner();
    }

    async readStarterGrant(): Promise<StarterGrantAnchor | null> {
        if (!this.useRegistry) {
            return this.memoryFallback ? { ...this.memoryFallback } : null;
        }

        let stdout: string;
        try {
            ({ stdout } = await this.exec('reg.exe', ['query', this.keyPath], { windowsHide: true }));
        } catch (error) {
            if (isRegistryKeyMissingError(error)) return null;
            const detail = error instanceof Error ? error.message : String(error);
            throw new CollectibleStoreError('ledgerUnavailable', `系统防重凭证不可用：${detail}`, error);
        }

        return parseRegistryQueryOutput(stdout);
    }

    async recordStarterGrant(anchor: StarterGrantAnchor): Promise<void> {
        assertSafeRegistryString(anchor.grantId, 'ID');
        assertSafeRegistryString(anchor.issuedAt, '时间');

        if (!this.useRegistry) {
            this.memoryFallback = { ...anchor };
            return;
        }

        const entries: Array<readonly [string, 'REG_DWORD' | 'REG_SZ', string]> = [
            ['StarterGrantIssued', 'REG_DWORD', anchor.issued ? '1' : '0'],
            ['StarterGrantId', 'REG_SZ', anchor.grantId],
            ['StarterGrantIssuedAt', 'REG_SZ', anchor.issuedAt],
        ];
        try {
            for (const [name, type, data] of entries) {
                await this.exec('reg.exe', ['add', this.keyPath, '/v', name, '/t', type, '/d', data, '/f'], {
                    windowsHide: true,
                });
            }
        } catch (error) {
            if (error instanceof CollectibleStoreError) throw error;
            const detail = error instanceof Error ? error.message : String(error);
            throw new CollectibleStoreError('ledgerUnavailable', `系统防重凭证不可用：${detail}`, error);
        }
    }
}

export function isRegistryKeyMissingError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const err = error as { stderr?: unknown; stdout?: unknown; message?: unknown };
    const text = [err.stderr, err.stdout, err.message]
        .map(part => (Buffer.isBuffer(part) || typeof part === 'string' ? decodeRegistryText(part) : ''))
        .filter(Boolean)
        .join('\n');
    if (/access is denied|permission denied|拒绝访问|invalid key/i.test(text)) {
        return false;
    }
    return /unable to find|cannot find|not found|找不到/i.test(text);
}

function parseRegistryQueryOutput(stdout: string): StarterGrantAnchor | null {
    const parsed = new Map<string, { type: string; value: string }>();
    for (const line of stdout.split(/\r?\n/)) {
        const match = /^\s*(\S+)\s+(REG_[A-Z0-9_]+)\s+(.*)$/.exec(line);
        if (match) {
            parsed.set(match[1], { type: match[2], value: match[3].trim() });
        }
    }
    const issuedEntry = parsed.get('StarterGrantIssued');
    if (!issuedEntry) return null;
    const rawIssued = issuedEntry.value;
    const issuedNumber = rawIssued.toLowerCase().startsWith('0x')
        ? Number.parseInt(rawIssued, 16)
        : Number.parseInt(rawIssued, 10);
    if (!Number.isFinite(issuedNumber) || issuedNumber !== 1) return null;

    const grantId = parsed.get('StarterGrantId')?.value ?? '';
    const rawAt = parsed.get('StarterGrantIssuedAt')?.value ?? parsed.get('StarterGrantAt')?.value;
    const issuedAt = isValidIsoTimestamp(rawAt) ? rawAt : '1970-01-01T00:00:00Z';
    return { issued: true, grantId, issuedAt };
}

export interface CollectibleStoreOptions {
    ledger?: EntitlementLedger;
    now?: () => Date;
    roll?: (maxExclusive: number) => number;
    generateId?: () => string;
}

/**
 * Manages `%APPDATA%\T-Cube\collectibles.json` and reconciles the dual-anchor starter-grant ledger.
 */
export class CollectibleStore {
    static readonly currentVersion = 1;

    private readonly ledger: EntitlementLedger;
    private readonly now: () => Date;
    private readonly roll: (maxExclusive: number) => number;
    private readonly generateId: () => string;

    private queue: Promise<unknown> = Promise.resolve();
    private cachedState: CollectibleState | null = null;
    private readOnlyProtected = false;
    private lastLoadError: CollectibleStoreError | null = null;

    constructor(readonly filePath: string, options: CollectibleStoreOptions = {}) {
        this.ledger = options.ledger ?? new WindowsRegistryEntitlementLedger();
        this.now = options.now ?? (() => new Date());
        this.roll = options.roll ?? ((maxExclusive: number) => randomInt(0, maxExclusive));
        this.generateId = options.generateId ?? (() => randomUUID().toLowerCase());
    }

    get isReadOnly(): boolean {
        return this.readOnlyProtected;
    }

    get lastError(): CollectibleStoreError | null {
        return this.lastLoadError;
    }

    // Pointer polling only needs the validated ID. Keep the inventory and draw log private.
    get effectiveEquippedThemeId(): CollectibleThemeId | null {
        if (this.readOnlyProtected || this.lastLoadError || !this.cachedState) return null;
        return resolveEffectiveEquippedThemeId(this.cachedState);
    }

    get snapshot(): CollectibleSnapshot {
        if (this.readOnlyProtected || this.lastLoadError || !this.cachedState) {
            return {
                state: createEmptyCollectibleState(),
                readOnlyError: this.lastLoadError?.message ?? null,
                storagePath: this.filePath,
                effectiveEquippedThemeId: null,
            };
        }
        return {
            state: structuredClone(this.cachedState),
            readOnlyError: null,
            storagePath: this.filePath,
            effectiveEquippedThemeId: this.effectiveEquippedThemeId,
        };
    }

    private serialize<T>(operation: () => Promise<T>): Promise<T> {
        const result = this.queue.then(() => serializeFileOperations([this.filePath], operation));
        this.queue = result.catch(() => undefined);
        return result;
    }

    private currentTimestamp(): string {
        return formatIsoTimestamp(this.now());
    }

    loadOrBootstrap(): Promise<CollectibleSnapshot> {
        return this.serialize(async () => {
            if (this.readOnlyProtected) return this.snapshot;
            if (this.cachedState && !this.lastLoadError) return this.snapshot;
            try {
                await this.loadOrBootstrapLocked();
            } catch (error) {
                this.recordFailure(error);
            }
            return this.snapshot;
        });
    }

    reload(): Promise<CollectibleSnapshot> {
        return this.serialize(async () => {
            this.cachedState = null;
            this.readOnlyProtected = false;
            this.lastLoadError = null;
            try {
                await this.loadOrBootstrapLocked();
            } catch (error) {
                this.recordFailure(error);
            }
            return this.snapshot;
        });
    }

    draw(): Promise<CollectibleDrawResult> {
        return this.drawBatch(1).then(result => ({
            snapshot: result.snapshot,
            record: result.records[0],
        }));
    }

    drawBatch(count: number): Promise<CollectibleBatchDrawResult> {
        return this.serialize(async () => {
            const current = await this.requireWritableStateLocked();
            if (!Number.isSafeInteger(count) || count < 1 || count > 10 || current.drawTickets < ticketCost(current, count)) {
                throw new CollectibleStoreError('noTicketsAvailable', '当前没有可用的星穹祈愿次数。');
            }

            const timestamp = this.currentTimestamp();
            const next = structuredClone(current);
            next.drawTickets -= ticketCost(current, count);
            next.resetFreeDrawPending = false;
            next.stats.totalDraws += count;

            const records: CollectibleDrawRecord[] = [];
            for (let i = 0; i < count; i++) {
                const spec = drawCollectibleSpec(this.roll);
                const existing = next.owned[spec.id];
                if (existing) {
                    existing.count += 1;
                } else {
                    next.owned[spec.id] = { firstObtainedAt: timestamp, count: 1 };
                }

                const record: CollectibleDrawRecord = {
                    id: this.generateId(),
                    themeId: spec.id,
                    rarity: spec.rarity,
                    source: 'starter',
                    drawnAt: timestamp,
                };
                next.history.push(record);
                records.push(record);
            }

            await atomicWriteJSON(this.filePath, next);
            this.cachedState = next;
            this.lastLoadError = null;
            this.readOnlyProtected = false;
            return { snapshot: this.snapshot, records };
        });
    }

    equip(themeId: CollectibleThemeId | null): Promise<CollectibleSnapshot> {
        return this.serialize(async () => {
            const current = await this.requireWritableStateLocked();
            if (themeId !== null) {
                if (!isCollectibleThemeId(themeId)) {
                    throw new CollectibleStoreError('corruptFile', '无效的收藏主题 ID。');
                }
                if (!isCollectibleOwned(current, themeId)) {
                    throw new CollectibleStoreError(
                        'themeNotOwned',
                        `尚未拥有「${collectibleSpec(themeId).displayName}」，无法佩戴。`,
                    );
                }
            }

            const next = structuredClone(current);
            next.equippedThemeId = themeId;
            await atomicWriteJSON(this.filePath, next);
            this.cachedState = next;
            this.lastLoadError = null;
            this.readOnlyProtected = false;
            return this.snapshot;
        });
    }

    /**
     * Atomically applies remotely issued grants with strict `grantId` deduplication.
     * Persists to disk before returning so callers only send `/v1/client/ack` after durable write.
     */
    applyRemoteGrants(
        grants: readonly RemoteCollectibleGrant[],
    ): Promise<{
        snapshot: CollectibleSnapshot;
        newlyAppliedGrantIds: string[];
        addedTickets: number;
        didResetCollection: boolean;
    }> {
        return this.serialize(async () => {
            const current = await this.requireWritableStateLocked();
            const existingIds = current.appliedGrantIds ?? [];
            const seen = new Set<string>(existingIds);
            const next = structuredClone(current);
            next.appliedGrantIds = [...existingIds];

            const newlyAppliedGrantIds: string[] = [];
            let addedTickets = 0;
            let didResetCollection = false;

            for (const grant of grants) {
                if (!grant || typeof grant.grantId !== 'string') continue;
                const trimmedId = grant.grantId.trim();
                if (!trimmedId || seen.has(trimmedId)) continue;

                if (grant.type === 'draw_tickets') {
                    if (
                        typeof grant.amount !== 'number' ||
                        !Number.isSafeInteger(grant.amount) ||
                        grant.amount < 1 ||
                        grant.amount > 1000
                    ) {
                        continue;
                    }
                    seen.add(trimmedId);
                    next.drawTickets += grant.amount;
                    next.hasUnseenGrantBadge = true;
                    next.appliedGrantIds.push(trimmedId);
                    newlyAppliedGrantIds.push(trimmedId);
                    addedTickets += grant.amount;
                } else if (grant.type === 'reset_collection') {
                    seen.add(trimmedId);
                    next.resetFreeDrawPending = true;
                    next.owned = {};
                    next.history = [];
                    next.stats = { totalDraws: 0, pityCounter: 0 };
                    next.equippedThemeId = null;
                    if (grant.clearTickets === true) {
                        next.drawTickets = 0;
                        next.hasUnseenGrantBadge = false;
                    }
                    next.appliedGrantIds.push(trimmedId);
                    newlyAppliedGrantIds.push(trimmedId);
                    didResetCollection = true;
                }
            }

            if (newlyAppliedGrantIds.length > 0) {
                await atomicWriteJSON(this.filePath, next);
                this.cachedState = next;
                this.lastLoadError = null;
                this.readOnlyProtected = false;
            }

            return {
                snapshot: this.snapshot,
                newlyAppliedGrantIds,
                addedTickets,
                didResetCollection,
            };
        });
    }

    /** Clears the red-dot indicator after the user opens the Astral Awakening modal. */
    clearUnseenGrantBadge(): Promise<CollectibleSnapshot> {
        return this.serialize(async () => {
            const current = await this.requireWritableStateLocked();
            if (!current.hasUnseenGrantBadge) {
                return this.snapshot;
            }
            const next = structuredClone(current);
            next.hasUnseenGrantBadge = false;
            await atomicWriteJSON(this.filePath, next);
            this.cachedState = next;
            this.lastLoadError = null;
            this.readOnlyProtected = false;
            return this.snapshot;
        });
    }

    private recordFailure(error: unknown): CollectibleStoreError {
        const normalized = error instanceof CollectibleStoreError
            ? error
            : new CollectibleStoreError('corruptFile', error instanceof Error ? error.message : String(error), error);
        this.lastLoadError = normalized;
        this.cachedState = null;
        return normalized;
    }

    private async requireWritableStateLocked(): Promise<CollectibleState> {
        if (this.readOnlyProtected) {
            throw new CollectibleStoreError(
                'readOnlyProtected',
                '收藏存档处于只读保护模式，请先检查或移走损坏文件后再重新读取。',
            );
        }
        if (this.cachedState) {
            return this.cachedState;
        }
        try {
            return await this.loadOrBootstrapLocked();
        } catch (error) {
            const normalized = this.recordFailure(error);
            if (this.readOnlyProtected) {
                throw new CollectibleStoreError(
                    'readOnlyProtected',
                    '收藏存档处于只读保护模式，请先检查或移走损坏文件后再重新读取。',
                    normalized,
                );
            }
            throw normalized;
        }
    }

    private async loadOrBootstrapLocked(): Promise<CollectibleState> {
        let bytes: Buffer;
        try {
            bytes = await readFile(this.filePath);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                return await this.bootstrapWhenFileMissingLocked();
            }
            this.readOnlyProtected = true;
            throw new CollectibleStoreError(
                'corruptFile',
                error instanceof Error ? error.message : String(error),
                error,
            );
        }

        let state: CollectibleState;
        try {
            state = decodeAndValidateState(bytes);
        } catch (error) {
            // Preserve damaged or future-version files untouched in strict read-only mode.
            this.readOnlyProtected = true;
            throw error;
        }

        return await this.reconcileExistingFileLocked(state);
    }

    private async bootstrapWhenFileMissingLocked(): Promise<CollectibleState> {
        const existingAnchor = await this.ledger.readStarterGrant();
        if (existingAnchor && existingAnchor.issued) {
            const reconciled: CollectibleState = {
                version: CollectibleStore.currentVersion,
                starterGrant: {
                    issued: true,
                    grantId: existingAnchor.grantId,
                    issuedAt: existingAnchor.issuedAt,
                },
                drawTickets: 0,
                resetFreeDrawPending: false,
                equippedThemeId: null,
                owned: {},
                stats: { totalDraws: 0, pityCounter: 0 },
                history: [],
                appliedGrantIds: [],
                hasUnseenGrantBadge: false,
            };
            await atomicWriteJSON(this.filePath, reconciled);
            this.readOnlyProtected = false;
            this.lastLoadError = null;
            this.cachedState = reconciled;
            return reconciled;
        }

        // True first launch: write Anchor 2 before Anchor 1 so mid-flight failure fails closed.
        const timestamp = this.currentTimestamp();
        const grantId = this.generateId();
        await this.ledger.recordStarterGrant({
            issued: true,
            grantId,
            issuedAt: timestamp,
        });

        const initial: CollectibleState = {
            version: CollectibleStore.currentVersion,
            starterGrant: {
                issued: true,
                grantId,
                issuedAt: timestamp,
            },
            drawTickets: 3,
            resetFreeDrawPending: false,
            equippedThemeId: null,
            owned: {},
            stats: { totalDraws: 0, pityCounter: 0 },
            history: [],
            appliedGrantIds: [],
            hasUnseenGrantBadge: false,
        };
        await atomicWriteJSON(this.filePath, initial);
        this.readOnlyProtected = false;
        this.lastLoadError = null;
        this.cachedState = initial;
        return initial;
    }

    private async reconcileExistingFileLocked(state: CollectibleState): Promise<CollectibleState> {
        if (state.starterGrant.issued) {
            let existingAnchor: StarterGrantAnchor | null = null;
            try {
                existingAnchor = await this.ledger.readStarterGrant();
            } catch {
                existingAnchor = null;
            }
            if (!existingAnchor?.issued) {
                const rawGrantId = state.starterGrant.grantId?.trim();
                const resolvedGrantId = rawGrantId ? rawGrantId : this.generateId();
                try {
                    await this.ledger.recordStarterGrant({
                        issued: true,
                        grantId: resolvedGrantId,
                        issuedAt: state.starterGrant.issuedAt ?? this.currentTimestamp(),
                    });
                } catch {
                    // Best-effort silent backfill when Anchor 1 is already issued.
                }
            }
            this.readOnlyProtected = false;
            this.lastLoadError = null;
            this.cachedState = state;
            return state;
        }

        const existingAnchor = await this.ledger.readStarterGrant();
        const updated = structuredClone(state);
        if (existingAnchor && existingAnchor.issued) {
            updated.starterGrant = {
                issued: true,
                grantId: existingAnchor.grantId,
                issuedAt: existingAnchor.issuedAt,
            };
        } else {
            const timestamp = this.currentTimestamp();
            const grantId = this.generateId();
            await this.ledger.recordStarterGrant({
                issued: true,
                grantId,
                issuedAt: timestamp,
            });
            updated.starterGrant = {
                issued: true,
                grantId,
                issuedAt: timestamp,
            };
            updated.drawTickets += 3;
        }

        await atomicWriteJSON(this.filePath, updated);
        this.readOnlyProtected = false;
        this.lastLoadError = null;
        this.cachedState = updated;
        return updated;
    }
}

function decodeAndValidateState(bytes: Buffer): CollectibleState {
    let parsed: unknown;
    try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        parsed = JSON.parse(text);
    } catch (error) {
        throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。', error);
    }

    if (!isPlainRecord(parsed)) {
        throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
    }

    if (typeof parsed.version !== 'number' || !Number.isSafeInteger(parsed.version)) {
        throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
    }
    if (parsed.version !== CollectibleStore.currentVersion) {
        throw new CollectibleStoreError(
            'unsupportedVersion',
            `收藏存档版本 ${parsed.version} 暂不受支持，请更新 T-Cube。`,
        );
    }

    if (!isPlainRecord(parsed.starterGrant) || typeof parsed.starterGrant.issued !== 'boolean') {
        throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
    }
    const rawGrantId = parsed.starterGrant.grantId ?? null;
    if (rawGrantId !== null && typeof rawGrantId !== 'string') {
        throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
    }
    const rawIssuedAt = parsed.starterGrant.issuedAt ?? null;
    if (rawIssuedAt !== null && !isValidIsoTimestamp(rawIssuedAt)) {
        throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
    }

    if (!isNonNegativeInt(parsed.drawTickets)) {
        throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
    }

    const rawEquipped = parsed.equippedThemeId ?? null;
    if (rawEquipped !== null && !isCollectibleThemeId(rawEquipped)) {
        throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
    }

    if (!isPlainRecord(parsed.owned)) {
        throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
    }
    const owned: Partial<Record<CollectibleThemeId, CollectibleOwnership>> = {};
    for (const [key, entry] of Object.entries(parsed.owned)) {
        if (!isCollectibleThemeId(key) || !isPlainRecord(entry)) {
            throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
        }
        if (!isValidIsoTimestamp(entry.firstObtainedAt) || !isNonNegativeInt(entry.count)) {
            throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
        }
        const ownership: CollectibleOwnership = {
            firstObtainedAt: entry.firstObtainedAt,
            count: entry.count,
        };
        if (entry.serialNumber !== undefined && entry.serialNumber !== null) {
            if (!isNonNegativeInt(entry.serialNumber) || entry.serialNumber < 1) {
                throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
            }
            ownership.serialNumber = entry.serialNumber;
        }
        if (entry.editionLimit !== undefined && entry.editionLimit !== null) {
            if (!isNonNegativeInt(entry.editionLimit) || entry.editionLimit < 1) {
                throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
            }
            ownership.editionLimit = entry.editionLimit;
        }
        if (
            ownership.serialNumber !== undefined &&
            ownership.editionLimit !== undefined &&
            ownership.serialNumber > ownership.editionLimit
        ) {
            throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
        }
        owned[key] = ownership;
    }

    if (!isPlainRecord(parsed.stats) || !isNonNegativeInt(parsed.stats.totalDraws) || !isNonNegativeInt(parsed.stats.pityCounter)) {
        throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
    }

    if (!Array.isArray(parsed.history)) {
        throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
    }
    const history: CollectibleDrawRecord[] = [];
    for (const item of parsed.history) {
        if (!isPlainRecord(item)) {
            throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
        }
        if (
            typeof item.id !== 'string' ||
            !item.id.trim() ||
            !isCollectibleThemeId(item.themeId) ||
            !isCollectibleRarity(item.rarity) ||
            typeof item.source !== 'string' ||
            !item.source.trim() ||
            !isValidIsoTimestamp(item.drawnAt)
        ) {
            throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
        }
        history.push({
            id: item.id,
            themeId: item.themeId,
            rarity: item.rarity,
            source: item.source,
            drawnAt: item.drawnAt,
        });
    }

    let appliedGrantIds: string[] = [];
    if (parsed.appliedGrantIds !== undefined) {
        if (!Array.isArray(parsed.appliedGrantIds)) {
            throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
        }
        appliedGrantIds = [];
        for (const entry of parsed.appliedGrantIds) {
            if (typeof entry !== 'string' || !entry.trim()) {
                throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
            }
            appliedGrantIds.push(entry);
        }
    }

    if (parsed.resetFreeDrawPending !== undefined && typeof parsed.resetFreeDrawPending !== 'boolean') {
        throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
    }
    let hasUnseenGrantBadge = false;
    if (parsed.hasUnseenGrantBadge !== undefined) {
        if (typeof parsed.hasUnseenGrantBadge !== 'boolean') {
            throw new CollectibleStoreError('corruptFile', '收藏存档文件已损坏，已进入只读保护模式。');
        }
        hasUnseenGrantBadge = parsed.hasUnseenGrantBadge;
    }

    return {
        version: 1,
        starterGrant: {
            issued: parsed.starterGrant.issued,
            grantId: rawGrantId,
            issuedAt: rawIssuedAt,
        },
        drawTickets: parsed.drawTickets,
        // Legacy saves lack grant types. Honor the free label on untouched remote balances.
        resetFreeDrawPending: parsed.resetFreeDrawPending ??
            (parsed.stats.totalDraws === 0 && parsed.drawTickets > 0 && appliedGrantIds.length > 0),
        equippedThemeId: rawEquipped,
        owned,
        stats: {
            totalDraws: parsed.stats.totalDraws,
            pityCounter: parsed.stats.pityCounter,
        },
        history,
        appliedGrantIds,
        hasUnseenGrantBadge,
    };
}
