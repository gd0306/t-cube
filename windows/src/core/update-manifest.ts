import { createHash, createPublicKey, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';

export const UPDATE_MANIFEST_URL = 'https://download.gd306.cn/t-cube/update-manifest.json';
export const UPDATE_DOWNLOAD_BASE_URL = 'https://download.gd306.cn/t-cube/';
export const OFFICIAL_WEBSITE_URL = 'https://tcube.gd306.cn/';
/** 32-byte raw Ed25519 public key (base64). Matching private key lives only in maintainer Keychain. */
export const PINNED_UPDATE_PUBLIC_KEY_B64 = 'W+EIv5ibxd6M1kFf9aQ+AxcyHX5gbfBSGiPrvahFjfM=';

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
export const MAX_MANIFEST_BYTES = 256 * 1024;
export const MAX_MACOS_ASSET_BYTES = 250 * 1024 * 1024;
export const MAX_WINDOWS_ASSET_BYTES = 500 * 1024 * 1024;

export interface SignedUpdatePlatformAsset {
    name: string;
    url: string;
    size: number;
    sha256: string;
}

export interface SignedUpdateManifest {
    schema: 1;
    version: string;
    publishedAt: string;
    macos: SignedUpdatePlatformAsset;
    windows: SignedUpdatePlatformAsset;
}

export function parseReleaseVersionParts(value: unknown): [number, number, number] | null {
    if (typeof value !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) {
        return null;
    }
    const parts = value.split('.').map(Number);
    if (parts.length !== 3 || !parts.every(Number.isSafeInteger)) return null;
    return [parts[0], parts[1], parts[2]];
}

export function isNewerReleaseVersion(candidate: string, baseline: string): boolean {
    const remote = parseReleaseVersionParts(candidate.replace(/^v/, ''));
    const local = parseReleaseVersionParts(baseline.replace(/^v/, ''));
    if (!remote || !local) return false;
    for (let i = 0; i < 3; i++) {
        if (remote[i] !== local[i]) return remote[i] > local[i];
    }
    return false;
}

function isValidSha256(value: unknown): value is string {
    return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function validateAsset(
    raw: unknown,
    expectedName: string,
    version: string,
    allowedBase: string,
    maxBytes: number,
): SignedUpdatePlatformAsset {
    if (!raw || typeof raw !== 'object') {
        throw new Error(`更新清单缺少 ${expectedName} 资产信息。`);
    }
    const asset = raw as Record<string, unknown>;
    const expectedUrl = `${allowedBase}${version}/${expectedName}`;
    if (
        asset.name !== expectedName ||
        asset.url !== expectedUrl ||
        typeof asset.size !== 'number' ||
        !Number.isSafeInteger(asset.size) ||
        asset.size <= 0 ||
        asset.size > maxBytes ||
        !isValidSha256(asset.sha256)
    ) {
        throw new Error(`更新包元数据校验失败（${expectedName}）。`);
    }
    return {
        name: asset.name,
        url: asset.url,
        size: asset.size,
        sha256: asset.sha256,
    };
}

/**
 * Verifies the Ed25519 signature over the canonical UTF-8 payload string and validates
 * version, COS download URLs, byte sizes, and SHA-256 digests.
 */
export function verifySignedUpdateManifest(
    rawBytes: Uint8Array | Buffer,
    publicKeyB64: string = PINNED_UPDATE_PUBLIC_KEY_B64,
    allowedDownloadBaseUrl: string = UPDATE_DOWNLOAD_BASE_URL,
): SignedUpdateManifest {
    if (rawBytes.byteLength > MAX_MANIFEST_BYTES) {
        throw new Error('更新清单体积超出安全上限。');
    }
    const pubRaw = Buffer.from(publicKeyB64, 'base64');
    if (pubRaw.length !== 32) {
        throw new Error('内置更新验证公钥无效。');
    }
    const publicKey = createPublicKey({
        key: Buffer.concat([ED25519_SPKI_PREFIX, pubRaw]),
        format: 'der',
        type: 'spki',
    });

    let envelope: Record<string, unknown>;
    try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(rawBytes);
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('invalid');
        }
        envelope = parsed as Record<string, unknown>;
    } catch {
        throw new Error('更新清单格式无效。');
    }

    if (typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string') {
        throw new Error('更新清单缺少签名字段。');
    }
    const sigRaw = Buffer.from(envelope.signature, 'base64');
    if (sigRaw.length !== 64) {
        throw new Error('更新清单 Ed25519 签名验证失败，已拒绝本次更新。');
    }
    const payloadBuf = Buffer.from(envelope.payload, 'utf8');
    const valid = verify(null, payloadBuf, publicKey, sigRaw);
    if (!valid) {
        throw new Error('更新清单 Ed25519 签名验证失败，已拒绝本次更新。');
    }

    let parsedPayload: Record<string, unknown>;
    try {
        const parsed = JSON.parse(envelope.payload);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('invalid');
        }
        parsedPayload = parsed as Record<string, unknown>;
    } catch {
        throw new Error('更新清单内容无法解析。');
    }

    if (parsedPayload.schema !== 1 || !parseReleaseVersionParts(parsedPayload.version)) {
        throw new Error('更新清单版本或结构不受支持。');
    }
    const version = parsedPayload.version as string;
    const assets = parsedPayload.assets as Record<string, unknown> | undefined;
    if (!assets || typeof assets !== 'object') {
        throw new Error('更新清单缺少安装包信息。');
    }

    const normalizedBase = allowedDownloadBaseUrl.endsWith('/')
        ? allowedDownloadBaseUrl
        : `${allowedDownloadBaseUrl}/`;
    const macos = validateAsset(
        assets.macos,
        `T-Cube-${version}-macos-arm64.dmg`,
        version,
        normalizedBase,
        MAX_MACOS_ASSET_BYTES,
    );
    const windows = validateAsset(
        assets.windows,
        `T-Cube-${version}-windows-x64-setup.exe`,
        version,
        normalizedBase,
        MAX_WINDOWS_ASSET_BYTES,
    );

    return {
        schema: 1,
        version,
        publishedAt: typeof parsedPayload.publishedAt === 'string' ? parsedPayload.publishedAt : '',
        macos,
        windows,
    };
}

/** Streams a downloaded installer to verify its exact byte length and SHA-256 digest. */
export async function verifyFileDigest(
    filePath: string,
    expectedSize: number,
    expectedSha256: string,
): Promise<void> {
    if (!isValidSha256(expectedSha256)) {
        throw new Error('下载的安装包校验失败（SHA-256 格式无效）。');
    }
    const hash = createHash('sha256');
    let total = 0;
    await new Promise<void>((resolve, reject) => {
        const stream = createReadStream(filePath);
        stream.on('data', chunk => {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            total += buf.byteLength;
            if (total > expectedSize) {
                stream.destroy();
                reject(new Error('下载的安装包校验失败（文件大小不匹配），已丢弃。'));
                return;
            }
            hash.update(buf);
        });
        stream.on('error', reject);
        stream.on('end', () => resolve());
    });
    if (total !== expectedSize) {
        throw new Error('下载的安装包校验失败（文件大小不匹配），已丢弃。');
    }
    const actual = hash.digest('hex');
    if (actual !== expectedSha256) {
        throw new Error('下载的安装包校验失败（SHA-256 不匹配），已丢弃。');
    }
}
