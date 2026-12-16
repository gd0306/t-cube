export const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export type DeviceIdentityPlatform = 'M' | 'W';

export interface RemoteCollectibleGrant {
    grantId: string;
    type: string;
    amount?: number;
    clearTickets?: boolean | null;
    reason?: string | null;
    createdAt?: string | null;
}

export interface RemoteGrantSyncResult {
    snapshot: import('./collectibles').CollectibleSnapshot;
    addedTickets: number;
    newlyAppliedGrantIds: string[];
    didResetCollection?: boolean;
    error?: string | null;
}

const CROCKFORD_INDEX: ReadonlyMap<string, number> = new Map(
    [...CROCKFORD_ALPHABET].map((ch, idx) => [ch, idx]),
);

export function computeDeviceIdCheckChar(
    platform: DeviceIdentityPlatform,
    payloadValues: readonly number[],
): string {
    const platformWeight = platform === 'M' ? 1 : 2;
    let acc = platformWeight * 1;
    for (let i = 0; i < payloadValues.length; i++) {
        acc += payloadValues[i] * (i + 2);
    }
    return CROCKFORD_ALPHABET[acc % 32];
}

/**
 * Formats a `TC-{M|W}-XXXX-XXXX-XXXX-C` code from the raw 32-byte SHA-256 digest
 * of `tcube:device-id:v1:{M|W}:{NORMALIZED_HARDWARE_ID}`.
 */
export function formatDeviceIdFromDigestBytes(
    platform: DeviceIdentityPlatform,
    digest: Uint8Array,
): string {
    let top64 = 0n;
    for (let i = 0; i < 8; i++) {
        top64 = (top64 << 8n) | BigInt(digest[i]);
    }
    const bits60 = top64 >> 4n;

    const payloadValues: number[] = [];
    const payloadChars: string[] = [];
    for (let shift = 55n; shift >= 0n; shift -= 5n) {
        const value = Number((bits60 >> shift) & 0x1fn);
        payloadValues.push(value);
        payloadChars.push(CROCKFORD_ALPHABET[value]);
    }

    const checkChar = computeDeviceIdCheckChar(platform, payloadValues);
    const joined = payloadChars.join('');
    return `TC-${platform}-${joined.slice(0, 4)}-${joined.slice(4, 8)}-${joined.slice(8, 12)}-${checkChar}`;
}

export function normalizeAndValidateDeviceId(
    raw: string,
): { deviceId: string; platform: DeviceIdentityPlatform } | null {
    if (typeof raw !== 'string') return null;
    const candidate = raw.trim().toUpperCase();
    const parts = candidate.split('-');
    if (
        parts.length !== 6 ||
        parts[0] !== 'TC' ||
        (parts[1] !== 'M' && parts[1] !== 'W') ||
        parts[2].length !== 4 ||
        parts[3].length !== 4 ||
        parts[4].length !== 4 ||
        parts[5].length !== 1
    ) {
        return null;
    }

    const platform: DeviceIdentityPlatform = parts[1];
    const payloadString = `${parts[2]}${parts[3]}${parts[4]}`;
    const payloadValues: number[] = [];
    for (const ch of payloadString) {
        const value = CROCKFORD_INDEX.get(ch);
        if (value === undefined) return null;
        payloadValues.push(value);
    }

    const checkChar = parts[5];
    if (!CROCKFORD_INDEX.has(checkChar)) return null;
    if (computeDeviceIdCheckChar(platform, payloadValues) !== checkChar) {
        return null;
    }

    return { deviceId: candidate, platform };
}
