import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_MANAGE_BASE_URL } from './device-grant-client';
import {
    clamp,
    MASCOT_ANIMATION_NAMES,
    MASCOT_POSES,
    normalizeMascotLayout,
    summarizeMascotPack,
    type MascotAnchorOffset,
    type MascotAnimationClip,
    type MascotAnimationName,
    type MascotLayout,
    type MascotPack,
    type MascotPose,
    type MascotSnapshot,
    type MascotSyncResult,
} from '../shared/mascot';

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const IMAGE_DATA_URL_RE = /^data:image\/(png|webp|jpeg|jpg);base64,([A-Za-z0-9+/=\s]+)$/i;
const RAW_BASE64_RE = /^[A-Za-z0-9+/=\s]{16,}$/;
const MAX_PACK_BYTES = 4 * 1024 * 1024;
const MAX_ANIMATION_FRAMES = 24;

export interface MascotFetchLike {
    (input: string, init?: RequestInit): Promise<Response>;
}

export interface MascotStoreOptions {
    baseUrl?: string;
    timeoutMs?: number;
    fetchImpl?: MascotFetchLike;
    nowIso?: () => string;
}

interface CachedMascotFileV2 {
    version: 2;
    savedAt: string;
    activePackId: string | null;
    packs: MascotPack[];
}

function validateManageBaseUrl(raw: string): URL | null {
    try {
        const url = new URL(raw.trim().replace(/\/+$/, ''));
        if (url.protocol === 'https:') return url;
        if (
            url.protocol === 'http:' &&
            (url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]')
        ) {
            return url;
        }
        return null;
    } catch {
        return null;
    }
}

function sha256Hex(data: string | Buffer): string {
    return createHash('sha256').update(data).digest('hex');
}

function sortJsonValue(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(sortJsonValue);
    if (value && typeof value === 'object') {
        const sorted: Record<string, unknown> = {};
        for (const key of Object.keys(value as Record<string, unknown>).sort()) {
            const entry = (value as Record<string, unknown>)[key];
            if (entry !== undefined) sorted[key] = sortJsonValue(entry);
        }
        return sorted;
    }
    return value;
}

function escapeNonAscii(json: string): string {
    return json.replace(/[\u007f-\uffff]/g, ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function pythonSpacedJson(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(pythonSpacedJson).join(', ')}]`;
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
        .sort()
        .filter(key => record[key] !== undefined)
        .map(key => `${JSON.stringify(key)}: ${pythonSpacedJson(record[key])}`);
    return `{${entries.join(', ')}}`;
}

export function computeMascotPackSha256(pack: Record<string, unknown>): string {
    const withoutDigest: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(pack)) {
        if (key === 'sha256' || value === undefined) continue;
        withoutDigest[key] = value;
    }
    return sha256Hex(JSON.stringify(sortJsonValue(withoutDigest)));
}

function decodePoseBytes(dataUrl: string): Buffer | null {
    const match = IMAGE_DATA_URL_RE.exec(dataUrl);
    if (!match) return null;
    const cleaned = match[2].replace(/\s+/g, '');
    return Buffer.from(cleaned, 'base64');
}

function normalizePoseImage(raw: unknown): string | null {
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!trimmed) return null;
        const dataMatch = IMAGE_DATA_URL_RE.exec(trimmed);
        if (dataMatch) {
            const mime = dataMatch[1].toLowerCase() === 'jpg' ? 'jpeg' : dataMatch[1].toLowerCase();
            const b64 = dataMatch[2].replace(/\s+/g, '');
            if (b64.length < 8) return null;
            return `data:image/${mime};base64,${b64}`;
        }
        if (RAW_BASE64_RE.test(trimmed) && !trimmed.includes(':')) {
            const b64 = trimmed.replace(/\s+/g, '');
            return `data:image/png;base64,${b64}`;
        }
        return null;
    }
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const obj = raw as Record<string, unknown>;
        if (typeof obj.dataUrl === 'string') return normalizePoseImage(obj.dataUrl);
        if (typeof obj.data_url === 'string') return normalizePoseImage(obj.data_url);
        if (typeof obj.base64 === 'string') {
            const mimeRaw = typeof obj.mimeType === 'string'
                ? obj.mimeType
                : typeof obj.mime_type === 'string'
                    ? obj.mime_type
                    : 'image/png';
            const mimeMatch = /^image\/(png|webp|jpeg|jpg)$/i.exec(mimeRaw.trim());
            const mime = mimeMatch ? (mimeMatch[1].toLowerCase() === 'jpg' ? 'jpeg' : mimeMatch[1].toLowerCase()) : 'png';
            const b64 = obj.base64.trim().replace(/\s+/g, '');
            if (!RAW_BASE64_RE.test(b64)) return null;
            return `data:image/${mime};base64,${b64}`;
        }
    }
    return null;
}

function extractPoses(rawPack: Record<string, unknown>): {
    poses: Partial<Record<MascotPose, string>>;
    totalBytes: number;
} {
    const rawPoses =
        (rawPack.assets && typeof rawPack.assets === 'object' && !Array.isArray(rawPack.assets)
            ? (rawPack.assets as Record<string, unknown>)
            : null) ??
        (rawPack.poses && typeof rawPack.poses === 'object' && !Array.isArray(rawPack.poses)
            ? (rawPack.poses as Record<string, unknown>)
            : null) ??
        (rawPack.images && typeof rawPack.images === 'object' && !Array.isArray(rawPack.images)
            ? (rawPack.images as Record<string, unknown>)
            : null);

    if (!rawPoses) {
        throw new Error('玩偶资源包缺少姿态图像数据。');
    }

    const poses: Partial<Record<MascotPose, string>> = {};
    let totalBytes = 0;
    for (const pose of MASCOT_POSES) {
        if (!(pose in rawPoses) || rawPoses[pose] === undefined || rawPoses[pose] === null) continue;
        const normalized = normalizePoseImage(rawPoses[pose]);
        if (!normalized) {
            throw new Error(`玩偶姿态「${pose}」包含不受支持的图像格式。`);
        }
        totalBytes += normalized.length;
        if (totalBytes > MAX_PACK_BYTES) {
            throw new Error('玩偶资源包体积超出安全上限。');
        }
        poses[pose] = normalized;
    }

    if (Object.keys(poses).length === 0) {
        throw new Error('玩偶资源包未包含任何有效姿态图像。');
    }
    return { poses, totalBytes };
}

function extractAnimations(
    rawPack: Record<string, unknown>,
    initialBytes: number,
): Partial<Record<MascotAnimationName, MascotAnimationClip>> | undefined {
    const rawAnimations = rawPack.animations;
    if (rawAnimations === undefined || rawAnimations === null) return undefined;
    if (typeof rawAnimations !== 'object' || Array.isArray(rawAnimations)) {
        throw new Error('玩偶动画数据格式无效。');
    }

    const record = rawAnimations as Record<string, unknown>;
    const animations: Partial<Record<MascotAnimationName, MascotAnimationClip>> = {};
    let totalBytes = initialBytes;

    for (const name of MASCOT_ANIMATION_NAMES) {
        if (!(name in record) || record[name] === undefined || record[name] === null) continue;
        const entry = record[name];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            throw new Error(`玩偶动画「${name}」结构无效。`);
        }
        const clipObj = entry as Record<string, unknown>;
        if (!Array.isArray(clipObj.frames) || clipObj.frames.length === 0) {
            throw new Error(`玩偶动画「${name}」缺少有效帧列表。`);
        }
        if (clipObj.frames.length > MAX_ANIMATION_FRAMES) {
            throw new Error(`玩偶动画「${name}」帧数超过上限（最多 ${MAX_ANIMATION_FRAMES} 帧）。`);
        }
        if (clipObj.fps !== undefined && (typeof clipObj.fps !== 'number' || !Number.isFinite(clipObj.fps))) {
            throw new Error(`玩偶动画「${name}」帧率配置无效。`);
        }
        if (clipObj.loop !== undefined && typeof clipObj.loop !== 'boolean') {
            throw new Error(`玩偶动画「${name}」循环配置无效。`);
        }

        const frames: string[] = [];
        for (const rawFrame of clipObj.frames) {
            const normalized = normalizePoseImage(rawFrame);
            if (!normalized) {
                throw new Error(`玩偶动画「${name}」包含不受支持的帧图像格式。`);
            }
            totalBytes += normalized.length;
            if (totalBytes > MAX_PACK_BYTES) {
                throw new Error('玩偶资源包体积超出安全上限。');
            }
            frames.push(normalized);
        }

        animations[name] = {
            fps: clamp(typeof clipObj.fps === 'number' ? clipObj.fps : 6, 1, 24),
            loop: clipObj.loop !== false,
            frames,
        };
    }

    return Object.keys(animations).length > 0 ? animations : undefined;
}

function extractAnchors(raw: unknown): Record<string, MascotAnchorOffset> | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const result: Record<string, MascotAnchorOffset> = {};
    for (const [key, entry] of Object.entries(raw as Record<string, unknown>)) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const obj = entry as Record<string, unknown>;
        const anchor: MascotAnchorOffset = {};
        if (typeof obj.cubeOffsetX === 'number' && Number.isFinite(obj.cubeOffsetX)) {
            anchor.cubeOffsetX = obj.cubeOffsetX;
        }
        if (typeof obj.cubeOffsetY === 'number' && Number.isFinite(obj.cubeOffsetY)) {
            anchor.cubeOffsetY = obj.cubeOffsetY;
        }
        if (typeof obj.mascotOffsetX === 'number' && Number.isFinite(obj.mascotOffsetX)) {
            anchor.mascotOffsetX = obj.mascotOffsetX;
        }
        if (typeof obj.mascotOffsetY === 'number' && Number.isFinite(obj.mascotOffsetY)) {
            anchor.mascotOffsetY = obj.mascotOffsetY;
        }
        if (Object.keys(anchor).length > 0) {
            result[key] = anchor;
        }
    }
    return Object.keys(result).length > 0 ? result : undefined;
}

function extractLayout(rawPack: Record<string, unknown>): MascotLayout {
    const layoutObj =
        rawPack.layout && typeof rawPack.layout === 'object' && !Array.isArray(rawPack.layout)
            ? (rawPack.layout as Record<string, unknown>)
            : rawPack;

    const readNum = (...keys: string[]): number | undefined => {
        for (const key of keys) {
            const val = layoutObj[key] ?? rawPack[key];
            if (typeof val === 'number' && Number.isFinite(val)) return val;
        }
        return undefined;
    };

    const anchors = extractAnchors(layoutObj.anchors ?? rawPack.anchors);
    const explicitOffsetY = readNum('offsetY', 'offset_y');
    let offsetY = explicitOffsetY;
    if (offsetY === undefined && anchors) {
        const cubeOffsetY = anchors.stand_idle?.cubeOffsetY ?? anchors.cradle_up?.cubeOffsetY;
        if (typeof cubeOffsetY === 'number' && Number.isFinite(cubeOffsetY)) {
            offsetY = Math.round((cubeOffsetY - -0.44) * 120);
        }
    }

    return normalizeMascotLayout({
        defaultScale: readNum('defaultScale', 'default_scale', 'scale'),
        offsetX: readNum('offsetX', 'offset_x'),
        offsetY,
        overlapRatio: readNum('overlapRatio', 'overlap_ratio'),
        mascotWidthRatio: readNum('mascotWidthRatio', 'mascot_width_ratio'),
        anchors,
    });
}

function serializeCanonicalServerPack(
    packId: string,
    version: string,
    defaultScale: number,
    layout: unknown,
    assets: unknown,
    pythonFloat: boolean,
    animations?: unknown,
): string {
    const assetsJson = JSON.stringify(sortJsonValue(assets));
    const layoutJson = JSON.stringify(sortJsonValue(layout));
    const scaleToken =
        pythonFloat && Number.isInteger(defaultScale)
            ? defaultScale.toFixed(1)
            : JSON.stringify(defaultScale);
    if (animations !== undefined) {
        const animationsJson = JSON.stringify(sortJsonValue(animations));
        return `{"animations":${animationsJson},"assets":${assetsJson},"defaultScale":${scaleToken},"layout":${layoutJson},"packId":${JSON.stringify(packId)},"version":${JSON.stringify(version)}}`;
    }
    return `{"assets":${assetsJson},"defaultScale":${scaleToken},"layout":${layoutJson},"packId":${JSON.stringify(packId)},"version":${JSON.stringify(version)}}`;
}

export function verifyMascotPackSha256(
    expectedSha256: string,
    rawPack: Record<string, unknown>,
    poses: Partial<Record<MascotPose, string>>,
    rawPackJson?: string,
): boolean {
    if (!SHA256_HEX_RE.test(expectedSha256)) return false;
    const expected = expectedSha256.toLowerCase();

    if (typeof rawPack.sha256 === 'string' && rawPack.sha256.trim().toLowerCase() !== expected) {
        return false;
    }

    if (typeof rawPackJson === 'string' && sha256Hex(rawPackJson) === expected) {
        return true;
    }

    // Match pack-mascot-2d.py & device_admin_server.py exact canonical schema:
    // - Multi-frame packs (with non-empty animations): {"animations":..., "assets":..., "defaultScale":..., "layout":..., "packId":..., "version":...}
    // - Legacy single-frame packs: {"assets":..., "defaultScale":..., "layout":..., "packId":..., "version":...}
    // Tolerates both integer (1) and Python float (1.0) defaultScale encodings.
    const canonicalPackId =
        typeof rawPack.packId === 'string'
            ? rawPack.packId
            : typeof rawPack.id === 'string'
                ? rawPack.id
                : null;
    const canonicalVersion =
        typeof rawPack.version === 'string'
            ? rawPack.version
            : typeof rawPack.version === 'number'
                ? String(rawPack.version)
                : null;
    const canonicalScale =
        typeof rawPack.defaultScale === 'number' && Number.isFinite(rawPack.defaultScale)
            ? rawPack.defaultScale
            : rawPack.layout &&
                typeof rawPack.layout === 'object' &&
                !Array.isArray(rawPack.layout) &&
                typeof (rawPack.layout as Record<string, unknown>).defaultScale === 'number' &&
                Number.isFinite((rawPack.layout as Record<string, unknown>).defaultScale)
                ? ((rawPack.layout as Record<string, unknown>).defaultScale as number)
                : null;
    const rawAssets = rawPack.assets ?? rawPack.poses ?? rawPack.images;
    const rawAnimations =
        rawPack.animations &&
        typeof rawPack.animations === 'object' &&
        !Array.isArray(rawPack.animations) &&
        Object.keys(rawPack.animations as Record<string, unknown>).length > 0
            ? rawPack.animations
            : undefined;

    if (
        canonicalPackId !== null &&
        canonicalVersion !== null &&
        canonicalScale !== null &&
        rawAssets &&
        typeof rawAssets === 'object'
    ) {
        const canonicalLayout = rawPack.layout ?? {};
        for (const pythonFloat of [false, true]) {
            const canonical = serializeCanonicalServerPack(
                canonicalPackId,
                canonicalVersion,
                canonicalScale,
                canonicalLayout,
                rawAssets,
                pythonFloat,
                rawAnimations,
            );
            if (sha256Hex(canonical) === expected || sha256Hex(escapeNonAscii(canonical)) === expected) {
                return true;
            }
        }
    }

    const withoutSha: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(rawPack)) {
        if (key === 'sha256' || value === undefined) continue;
        withoutSha[key] = value;
    }

    const candidates: string[] = [];
    for (const obj of [withoutSha, rawPack]) {
        const sortedCompact = JSON.stringify(sortJsonValue(obj));
        candidates.push(sortedCompact);
        candidates.push(escapeNonAscii(sortedCompact));

        const spaced = pythonSpacedJson(obj);
        candidates.push(spaced);
        candidates.push(escapeNonAscii(spaced));

        const rawOrder = JSON.stringify(obj);
        candidates.push(rawOrder);
        candidates.push(escapeNonAscii(rawOrder));
    }

    const rawPoses = rawPack.assets ?? rawPack.poses ?? rawPack.images;
    if (rawPoses && typeof rawPoses === 'object') {
        const sortedPoses = JSON.stringify(sortJsonValue(rawPoses));
        candidates.push(sortedPoses);
        candidates.push(escapeNonAscii(sortedPoses));
        candidates.push(pythonSpacedJson(rawPoses));
        candidates.push(escapeNonAscii(pythonSpacedJson(rawPoses)));
    }

    for (const candidate of candidates) {
        if (sha256Hex(candidate) === expected) return true;
    }

    // Also support deterministic hash over sorted pose binary payloads.
    const binaryHash = createHash('sha256');
    const namedBinaryHash = createHash('sha256');
    for (const pose of [...MASCOT_POSES].sort()) {
        const url = poses[pose];
        if (!url) continue;
        const bytes = decodePoseBytes(url);
        if (!bytes) continue;
        binaryHash.update(bytes);
        namedBinaryHash.update(`${pose}:`);
        namedBinaryHash.update(bytes);
        namedBinaryHash.update('\n');
    }
    if (binaryHash.digest('hex') === expected) return true;
    if (namedBinaryHash.digest('hex') === expected) return true;

    return false;
}

function normalizePack(
    rawPack: Record<string, unknown>,
    expectedSha256: string,
    rawPackJson?: string,
    verifyDigest = true,
): MascotPack {
    if (!SHA256_HEX_RE.test(expectedSha256)) {
        throw new Error('玩偶资源包缺少有效的 SHA-256 校验值。');
    }
    const id = typeof rawPack.packId === 'string' && rawPack.packId.trim()
        ? rawPack.packId.trim()
        : typeof rawPack.id === 'string' && rawPack.id.trim()
            ? rawPack.id.trim()
            : typeof rawPack.mascotId === 'string' && rawPack.mascotId.trim()
                ? rawPack.mascotId.trim()
                : typeof rawPack.mascot_id === 'string' && rawPack.mascot_id.trim()
                    ? rawPack.mascot_id.trim()
                    : '';
    if (!id) throw new Error('玩偶资源包缺少标识 id。');

    const name = typeof rawPack.name === 'string' && rawPack.name.trim()
        ? rawPack.name.trim()
        : typeof rawPack.displayName === 'string' && rawPack.displayName.trim()
            ? rawPack.displayName.trim()
            : id;

    const { poses, totalBytes } = extractPoses(rawPack);
    const animations = extractAnimations(rawPack, totalBytes);
    if (verifyDigest && !verifyMascotPackSha256(expectedSha256, rawPack, poses, rawPackJson)) {
        throw new Error('玩偶资源包校验失败（SHA-256 不匹配）。');
    }

    const versionRaw = rawPack.version ?? rawPack.packVersion ?? rawPack.pack_version;
    const version =
        typeof versionRaw === 'string' || typeof versionRaw === 'number'
            ? String(versionRaw).trim() || undefined
            : undefined;
    const description =
        typeof rawPack.description === 'string' && rawPack.description.trim()
            ? rawPack.description.trim()
            : undefined;
    const assignedAt =
        typeof rawPack.assignedAt === 'string'
            ? rawPack.assignedAt
            : typeof rawPack.assigned_at === 'string'
                ? rawPack.assigned_at
                : undefined;
    const updatedAt =
        typeof rawPack.updatedAt === 'string'
            ? rawPack.updatedAt
            : typeof rawPack.updated_at === 'string'
                ? rawPack.updated_at
                : undefined;

    return {
        id,
        name,
        ...(version ? { version } : {}),
        ...(description ? { description } : {}),
        sha256: expectedSha256.toLowerCase(),
        ...(assignedAt ? { assignedAt } : {}),
        ...(updatedAt ? { updatedAt } : {}),
        layout: extractLayout(rawPack),
        poses,
        ...(animations ? { animations } : {}),
    };
}

export class MascotStore {
    private readonly baseUrl: URL | null;
    private readonly rawBaseUrl: string;
    private readonly timeoutMs: number;
    private readonly fetchImpl: MascotFetchLike;
    private readonly nowIso: () => string;
    private packs: MascotPack[] = [];
    private activePackId: string | null = null;
    private lastSyncAt: string | null = null;
    private lastError: string | null = null;
    private syncing = false;
    private activeSync: Promise<MascotSyncResult> | null = null;

    constructor(readonly filePath: string, options: MascotStoreOptions = {}) {
        const raw = options.baseUrl ?? process.env.TCUBE_MANAGE_BASE_URL ?? DEFAULT_MANAGE_BASE_URL;
        this.rawBaseUrl = raw.trim().replace(/\/+$/, '');
        this.baseUrl = validateManageBaseUrl(this.rawBaseUrl);
        this.timeoutMs = options.timeoutMs ?? 15_000;
        this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
        this.nowIso = options.nowIso ?? (() => new Date().toISOString());
    }

    private get activePack(): MascotPack | null {
        if (this.packs.length === 0) return null;
        if (this.activePackId) {
            const match = this.packs.find(pack => pack.id === this.activePackId);
            if (match) return match;
        }
        return this.packs[0] ?? null;
    }

    snapshot(enabled = true): MascotSnapshot {
        const active = this.activePack;
        return {
            enabled,
            pack: active ? structuredClone(active) : null,
            activePackId: active?.id ?? null,
            packs: this.packs.map(summarizeMascotPack),
            lastSyncAt: this.lastSyncAt,
            lastError: this.lastError,
            syncing: this.syncing,
            storagePath: this.filePath,
        };
    }

    async load(): Promise<MascotPack | null> {
        try {
            const raw = await readFile(this.filePath, 'utf8');
            const parsed = JSON.parse(raw) as unknown;
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                throw new Error('缓存文件格式无效');
            }
            const record = parsed as Record<string, unknown>;
            if (record.version === 2 && Array.isArray(record.packs)) {
                const loadedPacks: MascotPack[] = [];
                const seen = new Set<string>();
                for (const item of record.packs) {
                    if (!item || typeof item !== 'object' || Array.isArray(item)) {
                        throw new Error('缓存文件中的玩偶数据格式无效');
                    }
                    const rawItem = item as Record<string, unknown>;
                    const sha = typeof rawItem.sha256 === 'string' ? rawItem.sha256 : '';
                    const validated = normalizePack(rawItem, sha, undefined, false);
                    if (seen.has(validated.id)) continue;
                    seen.add(validated.id);
                    loadedPacks.push(validated);
                }
                const storedActiveId =
                    typeof record.activePackId === 'string' && record.activePackId.trim()
                        ? record.activePackId.trim()
                        : null;
                this.packs = loadedPacks;
                this.activePackId =
                    storedActiveId && loadedPacks.some(pack => pack.id === storedActiveId)
                        ? storedActiveId
                        : (loadedPacks[0]?.id ?? null);
                this.lastError = null;
                const active = this.activePack;
                return active ? structuredClone(active) : null;
            }

            const rawPack =
                record.version === 1 && record.pack && typeof record.pack === 'object' && !Array.isArray(record.pack)
                    ? (record.pack as Record<string, unknown>)
                    : record;
            const sha = typeof rawPack.sha256 === 'string' ? rawPack.sha256 : '';
            // Cached normalized file already passed SHA-256 verification on write; validate structure & poses.
            const legacyPack = normalizePack(rawPack, sha, undefined, false);
            this.packs = [legacyPack];
            this.activePackId = legacyPack.id;
            this.lastError = null;
            return structuredClone(legacyPack);
        } catch (error) {
            if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
                this.packs = [];
                this.activePackId = null;
                this.lastError = null;
                return null;
            }
            this.packs = [];
            this.activePackId = null;
            this.lastError = error instanceof Error ? error.message : String(error);
            return null;
        }
    }

    private async writeCacheAtomic(packs: MascotPack[], activePackId: string | null): Promise<void> {
        const directory = path.dirname(this.filePath);
        await mkdir(directory, { recursive: true });
        const payload: CachedMascotFileV2 = {
            version: 2,
            savedAt: this.nowIso(),
            activePackId,
            packs,
        };
        const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
        try {
            await writeFile(tempPath, JSON.stringify(payload), 'utf8');
            await rename(tempPath, this.filePath);
        } catch (error) {
            await rm(tempPath, { force: true }).catch(() => undefined);
            throw error;
        }
    }

    private async clearCache(): Promise<void> {
        await rm(this.filePath, { force: true });
    }

    async selectPack(packId: string, enabled = true): Promise<MascotSnapshot> {
        const trimmed = packId.trim();
        const target = this.packs.find(pack => pack.id === trimmed);
        if (!target) {
            throw new Error('未找到指定的桌面玩偶，请先同步后再试。');
        }
        if (this.activePackId !== target.id) {
            await this.writeCacheAtomic(this.packs, target.id);
            this.activePackId = target.id;
        }
        return this.snapshot(enabled);
    }

    private async applyMultiPackResponse(
        parsed: Record<string, unknown>,
        now: string,
        enabled: boolean,
    ): Promise<MascotSyncResult> {
        const rawAssignedIds = parsed.assignedPackIds as unknown[];
        const assignedPackIds: string[] = [];
        const seenAssigned = new Set<string>();
        for (const item of rawAssignedIds) {
            if (typeof item !== 'string') continue;
            const trimmed = item.trim();
            if (!trimmed || seenAssigned.has(trimmed)) continue;
            seenAssigned.add(trimmed);
            assignedPackIds.push(trimmed);
        }

        if (parsed.assigned === false || assignedPackIds.length === 0) {
            await this.clearCache();
            this.packs = [];
            this.activePackId = null;
            this.lastSyncAt = now;
            this.lastError = null;
            return { status: 'cleared', snapshot: this.snapshot(enabled), error: null };
        }

        if (parsed.assigned !== true) {
            const message = '玩偶服务返回了未知的分配状态。';
            this.lastError = message;
            return { status: 'offline', snapshot: this.snapshot(enabled), error: message };
        }

        const rawEntries = parsed.packs as unknown[];
        const entriesById = new Map<string, Record<string, unknown>>();
        for (const rawEntry of rawEntries) {
            if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
                throw new Error('玩偶列表条目格式无效。');
            }
            const entry = rawEntry as Record<string, unknown>;
            const nestedPack =
                entry.pack && typeof entry.pack === 'object' && !Array.isArray(entry.pack)
                    ? (entry.pack as Record<string, unknown>)
                    : entry.mascot && typeof entry.mascot === 'object' && !Array.isArray(entry.mascot)
                        ? (entry.mascot as Record<string, unknown>)
                        : null;
            const entryId =
                (typeof entry.packId === 'string' && entry.packId.trim()) ||
                (typeof entry.id === 'string' && entry.id.trim()) ||
                (nestedPack && typeof nestedPack.packId === 'string' && nestedPack.packId.trim()) ||
                (nestedPack && typeof nestedPack.id === 'string' && nestedPack.id.trim()) ||
                '';
            if (!entryId) {
                throw new Error('玩偶列表条目缺少 packId。');
            }
            entriesById.set(entryId, entry);
        }

        const existingById = new Map(this.packs.map(pack => [pack.id, pack]));
        const nextPacks: MascotPack[] = [];

        for (const packId of assignedPackIds) {
            const entry = entriesById.get(packId);
            if (!entry) {
                throw new Error(`玩偶服务未返回「${packId}」的资源信息。`);
            }
            const entryAssignedAt =
                typeof entry.assignedAt === 'string' && entry.assignedAt.trim()
                    ? entry.assignedAt.trim()
                    : typeof entry.assigned_at === 'string' && entry.assigned_at.trim()
                        ? entry.assigned_at.trim()
                        : undefined;

            if (entry.unchanged === true) {
                const existing = existingById.get(packId);
                const expectedSha = typeof entry.sha256 === 'string' ? entry.sha256.trim().toLowerCase() : '';
                if (!existing || !expectedSha || existing.sha256.toLowerCase() !== expectedSha) {
                    throw new Error(`本地玩偶「${packId}」缓存缺失或校验不一致，请重试同步。`);
                }
                if (entryAssignedAt && existing.assignedAt !== entryAssignedAt) {
                    nextPacks.push({ ...existing, assignedAt: entryAssignedAt });
                } else {
                    nextPacks.push(existing);
                }
                continue;
            }

            const nestedPack =
                entry.pack && typeof entry.pack === 'object' && !Array.isArray(entry.pack)
                    ? (entry.pack as Record<string, unknown>)
                    : entry.mascot && typeof entry.mascot === 'object' && !Array.isArray(entry.mascot)
                        ? (entry.mascot as Record<string, unknown>)
                        : null;
            const hasInlinePoses = Boolean(entry.assets || entry.poses || entry.images);
            const rawPackObj = nestedPack ?? (hasInlinePoses ? entry : null);
            if (!rawPackObj) {
                throw new Error(`玩偶「${packId}」缺少有效的资源包内容。`);
            }
            const sha256 =
                (typeof entry.sha256 === 'string' && entry.sha256.trim()) ||
                (typeof rawPackObj.sha256 === 'string' && rawPackObj.sha256.trim()) ||
                '';
            const rawPackJson = typeof entry.packJson === 'string' ? entry.packJson : undefined;
            const validated = normalizePack(rawPackObj, sha256, rawPackJson, true);
            if (validated.id !== packId) {
                throw new Error(`玩偶资源包标识与分配列表不一致（${validated.id} ≠ ${packId}）。`);
            }
            if (entryAssignedAt && !validated.assignedAt) {
                validated.assignedAt = entryAssignedAt;
            }
            nextPacks.push(validated);
        }

        const prevIds = new Set(this.packs.map(pack => pack.id));
        const newlyAddedIds = assignedPackIds.filter(id => !prevIds.has(id));
        const nextIdSet = new Set(nextPacks.map(pack => pack.id));

        let nextActivePackId: string | null;
        if (newlyAddedIds.length > 0) {
            nextActivePackId = newlyAddedIds[0];
        } else if (this.activePackId && nextIdSet.has(this.activePackId)) {
            nextActivePackId = this.activePackId;
        } else {
            nextActivePackId = nextPacks[0]?.id ?? null;
        }

        const changed =
            this.activePackId !== nextActivePackId ||
            this.packs.length !== nextPacks.length ||
            this.packs.some((prev, idx) => {
                const next = nextPacks[idx];
                return !next || prev.id !== next.id || prev.sha256 !== next.sha256;
            });

        if (changed) {
            await this.writeCacheAtomic(nextPacks, nextActivePackId);
            this.packs = nextPacks;
            this.activePackId = nextActivePackId;
            this.lastSyncAt = now;
            this.lastError = null;
            return { status: 'updated', snapshot: this.snapshot(enabled), error: null };
        }

        this.lastSyncAt = now;
        this.lastError = null;
        return { status: 'unchanged', snapshot: this.snapshot(enabled), error: null };
    }

    async sync(
        deviceId: string,
        appVersion?: string,
        enabled = true,
    ): Promise<MascotSyncResult> {
        if (this.activeSync) {
            return await this.activeSync;
        }

        const task = (async (): Promise<MascotSyncResult> => {
            this.syncing = true;
            try {
                if (!this.baseUrl) {
                    const message = `管理接口地址无效：${this.rawBaseUrl}`;
                    this.lastError = message;
                    return { status: 'offline', snapshot: this.snapshot(enabled), error: message };
                }

                const cachedDigests: Record<string, string> = {};
                for (const pack of this.packs) {
                    cachedDigests[pack.id] = pack.sha256;
                }

                const target = `${this.baseUrl.toString().replace(/\/+$/, '')}/v1/client/mascot`;
                const response = await this.fetchImpl(target, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Accept: 'application/json',
                    },
                    body: JSON.stringify({
                        deviceId,
                        appVersion: appVersion ?? null,
                        currentSha256: this.activePack?.sha256 ?? null,
                        cachedDigests,
                    }),
                    signal: AbortSignal.timeout(this.timeoutMs),
                });

                const text = await response.text();
                let parsed: Record<string, unknown> | null = null;
                try {
                    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
                } catch {
                    parsed = null;
                }

                if (!response.ok) {
                    const detail =
                        (typeof parsed?.message === 'string' && parsed.message) ||
                        (typeof parsed?.error === 'string' && parsed.error) ||
                        '';
                    const message = detail
                        ? `玩偶同步失败（HTTP ${response.status}）：${detail}`
                        : `玩偶同步失败（HTTP ${response.status}）。`;
                    this.lastError = message;
                    return { status: 'offline', snapshot: this.snapshot(enabled), error: message };
                }

                if (!parsed || parsed.ok === false) {
                    const message =
                        (typeof parsed?.message === 'string' && parsed.message) ||
                        '玩偶服务返回了无法解析的数据。';
                    this.lastError = message;
                    return { status: 'offline', snapshot: this.snapshot(enabled), error: message };
                }

                const now = this.nowIso();

                if (Array.isArray(parsed.packs) && Array.isArray(parsed.assignedPackIds)) {
                    return await this.applyMultiPackResponse(parsed, now, enabled);
                }

                if (parsed.assigned === false) {
                    await this.clearCache();
                    this.packs = [];
                    this.activePackId = null;
                    this.lastSyncAt = now;
                    this.lastError = null;
                    return { status: 'unassigned', snapshot: this.snapshot(enabled), error: null };
                }

                if (parsed.assigned === true && parsed.unchanged === true) {
                    if (!this.activePack) {
                        const message = '本地缺少玩偶缓存，请重试同步。';
                        this.lastError = message;
                        return { status: 'offline', snapshot: this.snapshot(enabled), error: message };
                    }
                    this.lastSyncAt = now;
                    this.lastError = null;
                    return { status: 'unchanged', snapshot: this.snapshot(enabled), error: null };
                }

                if (parsed.assigned !== true) {
                    const message = '玩偶服务返回了未知的分配状态。';
                    this.lastError = message;
                    return { status: 'offline', snapshot: this.snapshot(enabled), error: message };
                }

                const rawPackObj =
                    parsed.pack && typeof parsed.pack === 'object' && !Array.isArray(parsed.pack)
                        ? (parsed.pack as Record<string, unknown>)
                        : parsed.mascot && typeof parsed.mascot === 'object' && !Array.isArray(parsed.mascot)
                            ? (parsed.mascot as Record<string, unknown>)
                            : null;
                if (!rawPackObj) {
                    const message = '玩偶服务未返回有效的资源包内容。';
                    this.lastError = message;
                    return { status: 'offline', snapshot: this.snapshot(enabled), error: message };
                }

                const sha256 =
                    (typeof parsed.sha256 === 'string' && parsed.sha256.trim()) ||
                    (typeof rawPackObj.sha256 === 'string' && rawPackObj.sha256.trim()) ||
                    '';
                const rawPackJson = typeof parsed.packJson === 'string' ? parsed.packJson : undefined;

                const validated = normalizePack(rawPackObj, sha256, rawPackJson, true);
                if (typeof parsed.assignedAt === 'string' && !validated.assignedAt) {
                    validated.assignedAt = parsed.assignedAt;
                }
                const nextPacks = [validated];
                await this.writeCacheAtomic(nextPacks, validated.id);
                this.packs = nextPacks;
                this.activePackId = validated.id;
                this.lastSyncAt = now;
                this.lastError = null;
                return { status: 'updated', snapshot: this.snapshot(enabled), error: null };
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                this.lastError = message;
                return { status: 'offline', snapshot: this.snapshot(enabled), error: message };
            } finally {
                this.syncing = false;
            }
        })();

        this.activeSync = task;
        try {
            return await task;
        } finally {
            if (this.activeSync === task) {
                this.activeSync = null;
            }
        }
    }
}
