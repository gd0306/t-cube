import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import {
    CLIPBOARD_SYNC_LIMITS,
    DEFAULT_CLIPBOARD_SYNC_RELAY_URL,
    normalizeDeviceName,
    type ClipboardSyncSettings,
} from '../shared/clipboard-sync';
import { isLoopbackHost, normalizeBaseURL } from './ai-core';

const HKDF_SALT = Buffer.from('t-cube-clipboard-sync-salt-v1', 'utf8');
const HKDF_ROOM_INFO = Buffer.from('t-cube-clip-room-v1', 'utf8');
const HKDF_ENC_INFO = Buffer.from('t-cube-clip-enc-v1', 'utf8');
const AAD_PREFIX = 't-cube-clip-v1:';
const NONCE_BYTE_COUNT = 12;
const GCM_TAG_BYTE_COUNT = 16;
const KEY_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
// Reject bytes >= 252 (36 * 7) so every character in the 36-char alphabet has exact uniform probability.
const MAX_UNBIASED_BYTE = 252;

export interface ClipboardSyncDerivedKeys {
    roomId: string;
    authToken: string;
    encKey: Buffer;
}

export interface ClipboardSyncWirePayload {
    v: 1;
    messageId: string;
    deviceId: string;
    deviceName: string;
    text: string;
    sentAt: number;
}

export function defaultDeviceName(): string {
    return normalizeDeviceName(hostname(), 'Windows');
}

/** Generates `tcube-` followed by 4 groups of 6 lowercase alphanumeric chars via CSPRNG. */
export function generateSyncKey(): string {
    const chars: string[] = [];
    while (chars.length < 24) {
        const bytes = randomBytes(32);
        for (const byte of bytes) {
            if (byte >= MAX_UNBIASED_BYTE) continue;
            chars.push(KEY_ALPHABET[byte % KEY_ALPHABET.length]);
            if (chars.length === 24) break;
        }
    }
    return `tcube-${chars.slice(0, 6).join('')}-${chars.slice(6, 12).join('')}-${chars.slice(12, 18).join('')}-${chars.slice(18, 24).join('')}`;
}

export function validateSyncKey(raw: string): string {
    if (typeof raw !== 'string') {
        throw new Error('同步密钥无效：同步密钥不能为空。');
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        throw new Error('同步密钥无效：同步密钥不能为空。');
    }
    if (/[\r\n\v\f\u0085\u2028\u2029\0]/.test(trimmed)) {
        throw new Error('同步密钥无效：同步密钥不能包含换行或控制字符。');
    }
    const charCount = Array.from(trimmed).length;
    const utf8Bytes = Buffer.byteLength(trimmed, 'utf8');
    if (
        charCount < CLIPBOARD_SYNC_LIMITS.minKeyLength ||
        charCount > CLIPBOARD_SYNC_LIMITS.maxKeyLength ||
        utf8Bytes < CLIPBOARD_SYNC_LIMITS.minKeyLength ||
        utf8Bytes > CLIPBOARD_SYNC_LIMITS.maxKeyLength
    ) {
        throw new Error(
            `同步密钥无效：同步密钥长度需在 ${CLIPBOARD_SYNC_LIMITS.minKeyLength}～${CLIPBOARD_SYNC_LIMITS.maxKeyLength} 个字符之间。`,
        );
    }
    return trimmed;
}

export function deriveSyncKeys(syncKey: string): ClipboardSyncDerivedKeys {
    const normalized = validateSyncKey(syncKey);
    const ikm = Buffer.from(normalized, 'utf8');
    const roomKey = Buffer.from(hkdfSync('sha256', ikm, HKDF_SALT, HKDF_ROOM_INFO, 32));
    const encKey = Buffer.from(hkdfSync('sha256', ikm, HKDF_SALT, HKDF_ENC_INFO, 32));
    const roomId = createHash('sha256').update(Buffer.from('id:', 'utf8')).update(roomKey).digest('hex');
    const authToken = createHash('sha256').update(Buffer.from('auth:', 'utf8')).update(roomKey).digest('hex');
    return { roomId, authToken, encKey };
}

function validateWirePayload(raw: unknown, enforceDeviceNameLength = true): ClipboardSyncWirePayload {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('剪贴板同步消息载荷无效。');
    }
    const doc = raw as Record<string, unknown>;
    if (doc.v !== 1) {
        throw new Error(`不支持的同步消息版本：${String(doc.v)}。`);
    }
    if (
        typeof doc.messageId !== 'string' ||
        !doc.messageId.trim() ||
        /[\r\n\0]/.test(doc.messageId) ||
        typeof doc.deviceId !== 'string' ||
        !doc.deviceId.trim() ||
        /[\r\n\0]/.test(doc.deviceId) ||
        typeof doc.deviceName !== 'string'
    ) {
        throw new Error('剪贴板同步消息载荷无效。');
    }
    const trimmedDeviceName = doc.deviceName.trim();
    const deviceNameChars = Array.from(trimmedDeviceName).length;
    if (
        !trimmedDeviceName ||
        (enforceDeviceNameLength && deviceNameChars > CLIPBOARD_SYNC_LIMITS.maxDeviceNameLength) ||
        /[\r\n\0]/.test(trimmedDeviceName)
    ) {
        throw new Error('剪贴板同步消息载荷无效。');
    }
    if (
        typeof doc.text !== 'string' ||
        !doc.text.trim() ||
        doc.text.includes('\0') ||
        Buffer.byteLength(doc.text, 'utf8') > CLIPBOARD_SYNC_LIMITS.maxTextBytes
    ) {
        throw new Error('剪贴板同步消息载荷无效。');
    }
    if (typeof doc.sentAt !== 'number' || !Number.isSafeInteger(doc.sentAt)) {
        throw new Error('剪贴板同步消息载荷无效。');
    }
    return {
        v: 1,
        messageId: doc.messageId,
        deviceId: doc.deviceId,
        deviceName: doc.deviceName,
        text: doc.text,
        sentAt: doc.sentAt,
    };
}

export function sealPlaintextBytes(
    plaintext: Uint8Array | Buffer,
    syncKey: string,
    nonce?: Uint8Array | Buffer,
): string {
    const derived = deriveSyncKeys(syncKey);
    let iv: Buffer;
    if (nonce !== undefined) {
        iv = Buffer.from(nonce);
        if (iv.length !== NONCE_BYTE_COUNT) {
            throw new Error('加密随机数长度无效（需要 12 字节）。');
        }
    } else {
        iv = randomBytes(NONCE_BYTE_COUNT);
    }

    const aad = Buffer.from(`${AAD_PREFIX}${derived.roomId}`, 'utf8');
    const cipher = createCipheriv('aes-256-gcm', derived.encKey, iv);
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, ciphertext, tag]).toString('base64');
}

export function sealSyncPayload(
    payload: ClipboardSyncWirePayload,
    syncKey: string,
    nonce?: Uint8Array | Buffer,
): string {
    const validated = validateWirePayload(payload);
    const plaintext = Buffer.from(JSON.stringify(validated), 'utf8');
    return sealPlaintextBytes(plaintext, syncKey, nonce);
}

export function openSyncPayload(ciphertextBase64: string, syncKey: string): ClipboardSyncWirePayload {
    const derived = deriveSyncKeys(syncKey);
    if (typeof ciphertextBase64 !== 'string') {
        throw new Error('密文格式无效或已损坏。');
    }
    const trimmed = ciphertextBase64.trim();
    if (!trimmed || trimmed.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
        throw new Error('密文格式无效或已损坏。');
    }
    const combined = Buffer.from(trimmed, 'base64');
    if (combined.length < NONCE_BYTE_COUNT + GCM_TAG_BYTE_COUNT) {
        throw new Error('密文格式无效或已损坏。');
    }

    const iv = combined.subarray(0, NONCE_BYTE_COUNT);
    const tag = combined.subarray(combined.length - GCM_TAG_BYTE_COUNT);
    const ciphertext = combined.subarray(NONCE_BYTE_COUNT, combined.length - GCM_TAG_BYTE_COUNT);
    const aad = Buffer.from(`${AAD_PREFIX}${derived.roomId}`, 'utf8');

    let plaintext: string;
    try {
        const decipher = createDecipheriv('aes-256-gcm', derived.encKey, iv);
        decipher.setAAD(aad);
        decipher.setAuthTag(tag);
        plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    } catch {
        throw new Error('无法解密同步消息，请确认两端同步密钥一致。');
    }

    let decoded: unknown;
    try {
        decoded = JSON.parse(plaintext);
    } catch {
        throw new Error('剪贴板同步消息载荷无效。');
    }
    return validateWirePayload(decoded, false);
}

export function validateSyncRelayURL(raw: string): string {
    if (typeof raw !== 'string') {
        throw new Error('中继服务器地址无效：请填写有效的 HTTPS 地址（或本机 http://127.0.0.1 / http://localhost 地址）。');
    }
    const cleaned = normalizeBaseURL(raw);
    if (!cleaned || cleaned.length > 512 || /[\u0000-\u001f\u007f\s?#\\]/.test(cleaned) || /^https?:\/\/[^/]*@/i.test(cleaned)) {
        throw new Error('中继服务器地址无效：不能包含空白、控制字符、凭据、查询参数、锚点或反斜杠。');
    }
    let parsed: URL;
    try {
        parsed = new URL(cleaned);
    } catch {
        throw new Error('中继服务器地址无效：请填写有效的 HTTPS 地址（或本机 http://127.0.0.1 / http://localhost 地址）。');
    }
    if (!parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw new Error('中继服务器地址无效：不能包含凭据、查询参数或锚点。');
    }
    if (parsed.port !== '') {
        const port = Number(parsed.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
            throw new Error('中继服务器地址无效：端口号无效。');
        }
    }
    if (parsed.protocol === 'https:') {
        // Allowed for all hosts.
    } else if (parsed.protocol === 'http:') {
        if (!isLoopbackHost(parsed.hostname)) {
            throw new Error('中继服务器地址无效：为保护同步连接安全，非本机地址必须使用 HTTPS。');
        }
    } else {
        throw new Error('中继服务器地址无效：仅支持 HTTPS 或本机 HTTP 地址。');
    }
    return normalizeBaseURL(parsed.toString());
}

export function maskSyncKey(key: string): string {
    const trimmed = key.trim();
    if (trimmed.length <= 4) return '••••';
    return `••••${trimmed.slice(-4)}`;
}

export function validateClipboardSyncSettings(raw: unknown): ClipboardSyncSettings {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('跨设备同步配置格式无效。');
    }
    const doc = raw as Record<string, unknown>;
    if (doc.version !== 1) {
        throw new Error(`跨设备同步配置文件版本 ${String(doc.version)} 暂不受支持，请更新 T-Cube。`);
    }
    if (
        typeof doc.enabled !== 'boolean' ||
        typeof doc.autoApplyToClipboard !== 'boolean' ||
        typeof doc.skipSensitiveText !== 'boolean' ||
        typeof doc.customServerURL !== 'string' ||
        typeof doc.deviceId !== 'string' ||
        typeof doc.deviceName !== 'string'
    ) {
        throw new Error('跨设备同步配置结构无效。');
    }
    const deviceId = doc.deviceId.trim();
    if (!deviceId || deviceId.length > 128 || /[\r\n\0]/.test(deviceId)) {
        throw new Error('本机同步设备标识无效。');
    }
    const deviceName = doc.deviceName.trim();
    const deviceNameChars = Array.from(deviceName).length;
    if (
        !deviceName ||
        deviceNameChars > CLIPBOARD_SYNC_LIMITS.maxDeviceNameLength ||
        /[\r\n\0]/.test(deviceName)
    ) {
        throw new Error(`设备名称不能为空且长度不能超过 ${CLIPBOARD_SYNC_LIMITS.maxDeviceNameLength} 个字符。`);
    }
    const trimmedURL = doc.customServerURL.trim();
    const customServerURL = trimmedURL ? validateSyncRelayURL(trimmedURL) : '';
    return {
        version: 1,
        enabled: doc.enabled,
        deviceId,
        deviceName,
        autoApplyToClipboard: doc.autoApplyToClipboard,
        skipSensitiveText: doc.skipSensitiveText,
        customServerURL,
    };
}

export function resolveClipboardSyncRelayURL(
    settings: Pick<ClipboardSyncSettings, 'customServerURL'>,
): string {
    const trimmed = settings.customServerURL.trim();
    return trimmed ? validateSyncRelayURL(trimmed) : DEFAULT_CLIPBOARD_SYNC_RELAY_URL;
}
