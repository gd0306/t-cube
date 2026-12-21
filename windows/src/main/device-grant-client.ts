import type { RemoteCollectibleGrant } from '../shared/device-identity';

export const DEFAULT_MANAGE_BASE_URL = 'https://tcube.gd306.cn/api/manage';
export const MAX_APPLIED_GRANT_IDS_PER_CLAIM = 500;
export const MAX_ACK_GRANT_IDS_PER_REQUEST = 200;

export interface DeviceGrantClient {
    claim(
        deviceId: string,
        appVersion: string | undefined,
        appliedGrantIds: readonly string[],
    ): Promise<RemoteCollectibleGrant[]>;
    ack(deviceId: string, grantIds: readonly string[]): Promise<void>;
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

export class HttpDeviceGrantClient implements DeviceGrantClient {
    private readonly baseUrl: URL | null;
    private readonly rawBaseUrl: string;
    private readonly timeoutMs: number;

    constructor(
        baseUrl: string = process.env.TCUBE_MANAGE_BASE_URL || DEFAULT_MANAGE_BASE_URL,
        timeoutMs = 10_000,
    ) {
        this.rawBaseUrl = baseUrl.trim().replace(/\/+$/, '');
        this.baseUrl = validateManageBaseUrl(this.rawBaseUrl);
        this.timeoutMs = timeoutMs;
    }

    async claim(
        deviceId: string,
        appVersion: string | undefined,
        appliedGrantIds: readonly string[],
    ): Promise<RemoteCollectibleGrant[]> {
        const boundedApplied = appliedGrantIds.length > MAX_APPLIED_GRANT_IDS_PER_CLAIM
            ? appliedGrantIds.slice(-MAX_APPLIED_GRANT_IDS_PER_CLAIM)
            : [...appliedGrantIds];
        const body = await this.postJson<{
            ok?: boolean;
            grants?: RemoteCollectibleGrant[];
        }>('/v1/client/claim', {
            deviceId,
            appVersion: appVersion ?? null,
            appliedGrantIds: boundedApplied,
        });
        if (!body || body.ok !== true || !Array.isArray(body.grants)) {
            throw new Error('权益服务返回了无法解析的数据。');
        }
        return body.grants;
    }

    async ack(deviceId: string, grantIds: readonly string[]): Promise<void> {
        if (grantIds.length === 0) return;
        for (let i = 0; i < grantIds.length; i += MAX_ACK_GRANT_IDS_PER_REQUEST) {
            const batch = grantIds.slice(i, i + MAX_ACK_GRANT_IDS_PER_REQUEST);
            await this.postJson('/v1/client/ack', {
                deviceId,
                grantIds: batch,
            });
        }
    }

    private async postJson<T = unknown>(endpointPath: string, payload: unknown): Promise<T> {
        if (!this.baseUrl) {
            throw new Error(`管理接口地址无效：${this.rawBaseUrl}`);
        }
        const target = `${this.baseUrl.toString().replace(/\/+$/, '')}${endpointPath}`;
        const response = await fetch(target, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
            },
            body: JSON.stringify(payload),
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
            throw new Error(
                detail
                    ? `权益同步失败（HTTP ${response.status}）：${detail}`
                    : `权益同步失败（HTTP ${response.status}）。`,
            );
        }
        return parsed as T;
    }
}
