import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import { promisify } from 'node:util';
import {
    formatDeviceIdFromDigestBytes,
    type DeviceIdentityPlatform,
} from '../shared/device-identity';
import type { ExecFileRunner } from './collectible-store';

export const WINDOWS_MACHINE_GUID_KEY = 'HKLM\\SOFTWARE\\Microsoft\\Cryptography';
export const WINDOWS_FALLBACK_DEVICE_KEY = 'HKCU\\Software\\T-Cube\\DeviceIdentity';
export const WINDOWS_FALLBACK_DEVICE_VALUE = 'FallbackHardwareId';

function defaultExecRunner(): ExecFileRunner {
    const execAsync = promisify(execFile);
    return async (file, args, options) => {
        const result = await execAsync(file, [...args], { ...options, encoding: 'utf8' });
        return {
            stdout: String(result.stdout ?? ''),
            stderr: String(result.stderr ?? ''),
        };
    };
}

/**
 * Derives a deterministic `TC-{M|W}-XXXX-XXXX-XXXX-C` identity code from a raw hardware ID.
 * Bit-for-bit identical across macOS (Swift), Windows (TypeScript), and server (Python).
 */
export function deriveDeviceId(
    platform: DeviceIdentityPlatform,
    rawHardwareId: string,
): string | null {
    const normalized = rawHardwareId.trim().toUpperCase();
    if (!normalized) return null;
    const digest = createHash('sha256')
        .update(`tcube:device-id:v1:${platform}:${normalized}`, 'utf8')
        .digest();
    return formatDeviceIdFromDigestBytes(platform, digest);
}

/** Extracts the string value of `valueName` from `reg.exe query` stdout. */
export function parseRegistryStringValue(stdout: string, valueName: string): string | null {
    const targetLower = valueName.toLowerCase();
    for (const line of stdout.split(/\r?\n/)) {
        const match = /^\s*(\S+)\s+REG_[A-Z0-9_]+\s+(.*)$/.exec(line);
        if (match && match[1].toLowerCase() === targetLower) {
            const value = match[2].trim();
            if (value) return value;
        }
    }
    return null;
}

export interface ResolveWindowsDeviceIdOptions {
    exec?: ExecFileRunner;
    platform?: NodeJS.Platform;
    fallbackKeyPath?: string;
    generateUuid?: () => string;
}

/**
 * Resolves a hardware-bound deterministic `TC-W-...` device identity code.
 * Primary anchor: `HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid` (read-only, no admin needed,
 * survives uninstall/reinstall). Fallback: persisted UUID in `HKCU\Software\T-Cube\DeviceIdentity`.
 */
export async function resolveWindowsDeviceId(
    options: ResolveWindowsDeviceIdOptions = {},
): Promise<string> {
    const useRegistry = (options.platform ?? process.platform) === 'win32' || Boolean(options.exec);
    const exec = options.exec ?? defaultExecRunner();
    const fallbackKeyPath = options.fallbackKeyPath ?? WINDOWS_FALLBACK_DEVICE_KEY;
    const generateUuid = options.generateUuid ?? (() => randomUUID().toUpperCase());

    if (useRegistry) {
        try {
            const { stdout } = await exec(
                'reg.exe',
                ['query', WINDOWS_MACHINE_GUID_KEY, '/v', 'MachineGuid'],
                { windowsHide: true },
            );
            const machineGuid = parseRegistryStringValue(stdout, 'MachineGuid');
            if (machineGuid) {
                const derived = deriveDeviceId('W', machineGuid);
                if (derived) return derived;
            }
        } catch {
            // Fall through to HKCU fallback anchor.
        }

        try {
            const { stdout } = await exec(
                'reg.exe',
                ['query', fallbackKeyPath, '/v', WINDOWS_FALLBACK_DEVICE_VALUE],
                { windowsHide: true },
            );
            const fallbackId = parseRegistryStringValue(stdout, WINDOWS_FALLBACK_DEVICE_VALUE);
            if (fallbackId) {
                const derived = deriveDeviceId('W', fallbackId);
                if (derived) return derived;
            }
        } catch {
            // Fallback key does not exist yet; create it below.
        }

        const generated = generateUuid();
        try {
            await exec(
                'reg.exe',
                [
                    'add',
                    fallbackKeyPath,
                    '/v',
                    WINDOWS_FALLBACK_DEVICE_VALUE,
                    '/t',
                    'REG_SZ',
                    '/d',
                    generated,
                    '/f',
                ],
                { windowsHide: true },
            );
        } catch {
            // Best-effort persistence when HKCU is unavailable.
        }
        return deriveDeviceId('W', generated) ?? 'TC-W-0000-0000-0000-2';
    }

    // Non-Windows development/test fallback: deterministic per host+user.
    let username = 'dev';
    try {
        username = os.userInfo().username || 'dev';
    } catch {
        username = 'dev';
    }
    const devSeed = `non-win32:${os.hostname()}:${username}`;
    return deriveDeviceId('W', devSeed) ?? 'TC-W-0000-0000-0000-2';
}
