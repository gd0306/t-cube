export interface DisplayInputPort {
    label: string;
    code: number;
}

export interface DisplayInputMapping {
    typeC: number;
    hdmi: number;
    ports?: DisplayInputPort[];
}

export const DEFAULT_PORT_LABELS = ['Type-C', 'HDMI', 'DP / HDMI 2', '主机 4'] as const;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function validInputCode(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 65535;
}

export function validPort(value: unknown): value is DisplayInputPort {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const entry = value as Record<string, unknown>;
    if (Object.keys(entry).sort().join(',') !== 'code,label') return false;
    if (typeof entry.label !== 'string' || CONTROL_CHARS.test(entry.label)) return false;
    const trimmed = entry.label.trim();
    if (!trimmed || [...trimmed].length > 24) return false;
    return validInputCode(entry.code);
}

export function validMapping(value: unknown): value is DisplayInputMapping {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const entry = value as Record<string, unknown>;
    const keys = Object.keys(entry).sort().join(',');
    if (keys === 'hdmi,typeC') {
        return validInputCode(entry.typeC) && validInputCode(entry.hdmi) && entry.typeC !== entry.hdmi;
    }
    if (keys !== 'hdmi,ports,typeC' && keys !== 'ports') return false;
    if (!Array.isArray(entry.ports) || entry.ports.length < 2 || entry.ports.length > 4) return false;
    if (!entry.ports.every(validPort)) return false;
    const codes = entry.ports.map(port => port.code);
    if (new Set(codes).size !== codes.length) return false;
    if (keys === 'hdmi,ports,typeC') {
        return entry.typeC === codes[0] && entry.hdmi === codes[1];
    }
    return true;
}

export function resolveMappingPorts(mapping: DisplayInputMapping): DisplayInputPort[] {
    if (Array.isArray(mapping.ports) && mapping.ports.length >= 2) {
        return mapping.ports.map(port => ({ label: port.label.trim(), code: port.code }));
    }
    return [
        { label: 'Type-C', code: mapping.typeC },
        { label: 'HDMI', code: mapping.hdmi },
    ];
}

export function normalizeMapping(mapping: DisplayInputMapping): DisplayInputMapping {
    if (!validMapping(mapping)) throw new Error('Input codes must be distinct integers from 0 to 65535');
    const ports = resolveMappingPorts(mapping);
    const isLegacyDefault = ports.length === 2 && ports[0].label === 'Type-C' && ports[1].label === 'HDMI';
    return isLegacyDefault
        ? { typeC: ports[0].code, hdmi: ports[1].code }
        : { typeC: ports[0].code, hdmi: ports[1].code, ports };
}

export function findMappingPort(mapping: DisplayInputMapping | undefined, code: number | null | undefined): DisplayInputPort | undefined {
    if (!mapping || typeof code !== 'number') return undefined;
    return resolveMappingPorts(mapping).find(port => port.code === code);
}

/** Full monitor interface paths only; case does not identify a distinct Windows device. */
export function normalizeIdentity(value: unknown): string {
    if (typeof value !== 'string' || value.length > 512 || !/^\\\\\?\\display#[^#\\]+#[^#\\]+#\{[0-9a-f-]+\}$/i.test(value)) throw new Error('Invalid monitor interface identity');
    return value.toLowerCase();
}
