import { normalizeIdentity, resolveMappingPorts, validInputCode, validMapping, type DisplayInputMapping } from '../shared/display-input';
export type InputFailureKind = 'not-attempted' | 'write-rejected' | 'uncertain';
export class InputOperationError extends Error {
    constructor(readonly kind: InputFailureKind, message: string, options?: ErrorOptions) { super(message, options); }
}
export function classifyInputError(error: unknown): { kind: InputFailureKind; message: string } {
    return error instanceof InputOperationError ? { kind: error.kind, message: error.message } : { kind: 'not-attempted', message: String(error) };
}
export interface InputReading { current: number; maximum: number }
export interface PhysicalGroup<H> { identity: string; name: string; handles: H[] }
export interface DisplayInputDriver<H> {
    enumerate(): PhysicalGroup<H>[];
    read(handle: H): InputReading | null;
    write(handle: H, value: number): boolean;
    readBrightness?(handle: H): InputReading | null;
    writeBrightness?(handle: H, value: number): boolean;
    destroy(handle: H): void;
    delay(): Promise<void> | void;
}
export type InputJob =
    | { kind: 'list' }
    | { kind: 'switch'; identity: string; mapping?: DisplayInputMapping; target?: 'typeC' | 'hdmi'; targetCode?: number }
    | { kind: 'brightness'; identity: string; percent: number };
export interface InputDisplay { identity: string; name: string; reading: InputReading | null; brightness?: InputReading | null; unavailable?: 'identity' | 'transport' | 'ddc' }
export type InputResult =
    | { status: 'listed'; displays: InputDisplay[] }
    | { status: 'no-op' | 'confirmed' | 'not-applied'; reading: InputReading }
    | { status: 'sent-unconfirmed' }
    | { status: 'brightness-confirmed' | 'brightness-mismatch'; brightness: InputReading }
    | { status: 'brightness-unconfirmed' };
function validReading(reading: InputReading | null): reading is InputReading {
    // Input Select is non-continuous: Win32 explicitly leaves maximum undefined.
    return reading !== null && Number.isInteger(reading.current) && reading.current >= 0 && reading.current <= 65535;
}
function validBrightness(reading: InputReading | null | undefined): reading is InputReading {
    return !!reading && Number.isInteger(reading.current) && Number.isInteger(reading.maximum) && reading.maximum > 0 && reading.current >= 0 && reading.current <= reading.maximum;
}
/** Each acquired handle is destroyed even when a read, write, or validation fails. */
export async function runDisplayInputJob<H>(driver: DisplayInputDriver<H>, job: InputJob, cancelled: () => boolean = () => false, beforeWrite: () => void = () => {}): Promise<InputResult> {
    const groups = driver.enumerate();
    let accepted = false; let phase: InputFailureKind = 'not-attempted'; let operationFailed = false;
    try {
        const identities = groups.map(group => { try { return normalizeIdentity(group.identity); } catch { return null; } });
        if (job.kind === 'list') return { status: 'listed', displays: groups.map((group, index): InputDisplay => {
            const identity = identities[index];
            const display: InputDisplay = { identity: identity ?? '', name: group.name, reading: null };
            if (!identity || identities.filter(candidate => candidate === identity).length !== 1 || group.handles.length > 1) return { ...display, unavailable: 'identity' };
            if (group.handles.length === 0) return { ...display, unavailable: 'transport' };
            try {
                const reading = driver.read(group.handles[0]);
                let brightness: InputReading | null = null;
                if (driver.readBrightness) {
                    try {
                        const raw = driver.readBrightness(group.handles[0]);
                        if (validBrightness(raw)) brightness = raw;
                    } catch {}
                }
                const extra = driver.readBrightness ? { brightness } : {};
                return validReading(reading) ? { ...display, reading, ...extra } : { ...display, ...extra, unavailable: 'ddc' };
            } catch { return { ...display, unavailable: 'ddc' }; }
        }) };
        if (job.kind === 'brightness') {
            const identity = normalizeIdentity(job.identity);
            if (!Number.isInteger(job.percent) || job.percent < 0 || job.percent > 100) throw new Error('Invalid brightness percent');
            if (!driver.readBrightness || !driver.writeBrightness) throw new Error('Brightness control is unavailable');
            const indexes = identities.flatMap((candidate, index) => candidate === identity ? [index] : []);
            if (indexes.length !== 1 || groups[indexes[0]].handles.length !== 1) throw new Error('Display identity is ambiguous or unavailable');
            const handle = groups[indexes[0]].handles[0];
            const current = driver.readBrightness(handle);
            if (!validBrightness(current)) throw new Error('Monitor does not support hardware brightness');
            const targetRaw = Math.round((job.percent / 100) * current.maximum);
            if (cancelled()) throw new Error('Display brightness operation cancelled');
            beforeWrite();
            if (cancelled()) throw new Error('Display brightness operation cancelled');
            phase = 'uncertain';
            if (!driver.writeBrightness(handle, targetRaw)) throw new InputOperationError('write-rejected', 'Display brightness command failed');
            accepted = true;
            try {
                await driver.delay();
                if (cancelled()) return { status: 'brightness-unconfirmed' };
                const after = driver.readBrightness(handle);
                if (validBrightness(after)) {
                    const confirmed = after.maximum === current.maximum && after.current === targetRaw;
                    return { status: confirmed ? 'brightness-confirmed' : 'brightness-mismatch', brightness: after };
                }
            } catch { /* A failed read does not confirm the write. */ }
            return { status: 'brightness-unconfirmed' };
        }
        const identity = normalizeIdentity(job.identity);
        const hasTargetCode = job.targetCode !== undefined;
        if (hasTargetCode && !validInputCode(job.targetCode)) throw new Error('Invalid input target');
        if (!hasTargetCode && job.target !== 'typeC' && job.target !== 'hdmi') throw new Error('Invalid input target');
        const indexes = identities.flatMap((candidate, index) => candidate === identity ? [index] : []);
        if (indexes.length !== 1 || groups[indexes[0]].handles.length !== 1) throw new Error('Display identity is ambiguous or unavailable');
        const group = groups[indexes[0]];
        const mapping = job.mapping;
        if (!validMapping(mapping)) throw new Error('Configure this display before switching');
        const ports = resolveMappingPorts(mapping);
        const target = hasTargetCode ? job.targetCode! : mapping[job.target!];
        if (!ports.some(port => port.code === target)) throw new Error('Target input code is not calibrated');
        const handle = group.handles[0]; const before = driver.read(handle);
        if (!validReading(before) || !ports.some(port => port.code === before.current)) throw new Error('Current source is unavailable or not calibrated');
        if (before.current === target) return { status: 'no-op', reading: before };
        if (cancelled()) throw new Error('Display input operation cancelled');
        beforeWrite();
        if (cancelled()) throw new Error('Display input operation cancelled');
        phase = 'uncertain';
        if (!driver.write(handle, target)) throw new InputOperationError('write-rejected', 'Display input command failed');
        accepted = true;
        try { await driver.delay(); } catch { return { status: 'sent-unconfirmed' }; }
        let after: InputReading | null;
        try { after = driver.read(handle); } catch { after = null; }
        if (!validReading(after)) return { status: 'sent-unconfirmed' };
        if (after.current === target) return { status: 'confirmed', reading: after };
        if (after.current === before.current) return { status: 'not-applied', reading: after };
        return { status: 'sent-unconfirmed' };
    } catch (error) {
        operationFailed = true;
        if (error instanceof InputOperationError) throw error;
        throw new InputOperationError(phase, String(error), { cause: error });
    } finally {
        let failure: unknown;
        for (const group of groups) for (const handle of group.handles) try { driver.destroy(handle); } catch (error) { failure ??= error; }
        if (failure && !accepted && !operationFailed) throw new InputOperationError(phase, String(failure), { cause: failure });
    }
}
