import { runDisplayInputProcess } from './display-input-process';
import path from 'node:path';
import { DisplayInputStore } from './display-input-store';
import { findMappingPort, normalizeIdentity, normalizeMapping, validInputCode, type DisplayInputMapping } from '../shared/display-input';
import type { InputDisplay, InputJob, InputResult } from '../native/display-input';

export interface DisplayInputSnapshot {
    status: 'idle' | 'loading' | 'ready' | 'error';
    displays: InputDisplay[];
    mappings: Record<string, DisplayInputMapping>;
    switching: { identity: string; targetCode: number; targetLabel: string } | null;
    lastError: string | null;
}

type SnapshotListener = (snapshot: DisplayInputSnapshot) => void;

export class DisplayInputService {
    private generation = 0;
    private cancellation: Int32Array | null = null;
    private cancelProcess: (() => void) | null = null;
    private queue: Promise<unknown> = Promise.resolve();
    private busy = false;
    private refreshPromise: Promise<void> | null = null;
    private readonly listeners = new Set<SnapshotListener>();
    private snapshot: DisplayInputSnapshot = {
        status: 'idle',
        displays: [],
        mappings: Object.create(null),
        switching: null,
        lastError: null,
    };

    constructor(
        private readonly directory: string,
        private readonly store: DisplayInputStore,
        private readonly workerExecutor?: (job: InputJob, cancellation: Int32Array) => Promise<InputResult>,
    ) {}

    getSnapshot(): DisplayInputSnapshot {
        const mappings: Record<string, DisplayInputMapping> = Object.create(null);
        for (const [key, value] of Object.entries(this.snapshot.mappings)) {
            mappings[key] = structuredClone(value);
        }
        return {
            status: this.snapshot.status,
            displays: structuredClone(this.snapshot.displays),
            mappings,
            switching: this.snapshot.switching ? { ...this.snapshot.switching } : null,
            lastError: this.snapshot.lastError,
        };
    }

    subscribe(listener: SnapshotListener): () => void {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }

    private emit(): void {
        const current = this.getSnapshot();
        for (const listener of this.listeners) {
            try { listener(current); } catch { /* Isolate listener errors from service queue. */ }
        }
    }

    whenIdle(): Promise<unknown> { return this.queue; }

    cancel(): void {
        this.generation++;
        if (this.cancellation) Atomics.store(this.cancellation, 0, 1);
        this.cancelProcess?.();
        if (this.snapshot.switching || this.snapshot.status === 'loading') {
            this.snapshot.switching = null;
            if (this.snapshot.status === 'loading') {
                this.snapshot.status = this.snapshot.displays.length ? 'ready' : 'idle';
            }
            this.emit();
        }
    }

    private serialize<T>(operation: () => Promise<T>): Promise<T> {
        const generation = this.generation;
        const run = this.queue.then(() => {
            if (generation !== this.generation) throw new Error('Display operation cancelled');
            return operation();
        });
        this.queue = run.catch(() => {});
        return run;
    }

    private worker(job: InputJob): Promise<InputResult> {
        const cancellation = new SharedArrayBuffer(4);
        this.cancellation = new Int32Array(cancellation);
        if (this.workerExecutor) return this.workerExecutor(job, this.cancellation).finally(() => { this.cancellation = null; });
        const operation = runDisplayInputProcess(path.join(this.directory, 'display-input-worker.cjs'), job);
        this.cancelProcess = operation.cancel;
        return operation.result.finally(() => { this.cancellation = null; this.cancelProcess = null; });
    }

    list() {
        const generation = this.generation;
        return this.serialize(async () => {
            this.snapshot.status = 'loading';
            this.emit();
            try {
                const result = await this.worker({ kind: 'list' });
                const mappings = (await this.store.load()).mappings;
                if (generation !== this.generation) throw new Error('Display operation cancelled');
                if (result.status === 'listed') {
                    this.snapshot.displays = structuredClone(result.displays);
                    const nextMappings: Record<string, DisplayInputMapping> = Object.create(null);
                    for (const [key, value] of Object.entries(mappings)) nextMappings[key] = structuredClone(value);
                    this.snapshot.mappings = nextMappings;
                    this.snapshot.status = 'ready';
                    this.snapshot.lastError = null;
                    this.emit();
                }
                return { result, mappings };
            } catch (error) {
                if (generation === this.generation) {
                    this.snapshot.status = 'error';
                    this.snapshot.lastError = error instanceof Error ? error.message : String(error);
                    this.emit();
                }
                throw error;
            }
        });
    }

    refreshSnapshot(): Promise<void> {
        if (this.refreshPromise) return this.refreshPromise;
        const task = this.list().then(() => undefined, () => undefined).finally(() => {
            if (this.refreshPromise === task) this.refreshPromise = null;
        });
        this.refreshPromise = task;
        return task;
    }

    save(identity: string, mapping: DisplayInputMapping) {
        const generation = this.generation;
        return this.serialize(async () => {
            const key = normalizeIdentity(identity);
            const normalized = normalizeMapping(mapping);
            const result = await this.worker({ kind: 'list' });
            if (generation !== this.generation) throw new Error('Display operation cancelled');
            const matches = result.status === 'listed' ? result.displays.filter(display => display.identity === key) : [];
            if (matches.length !== 1 || matches[0].unavailable === 'identity' || matches[0].unavailable === 'transport') {
                throw new Error('Display identity is ambiguous or unavailable');
            }
            await this.store.save(key, normalized, () => generation !== this.generation);
            if (generation !== this.generation) throw new Error('Display operation cancelled');
            if (result.status === 'listed') {
                this.snapshot.displays = structuredClone(result.displays);
                this.snapshot.status = 'ready';
                this.snapshot.lastError = null;
            }
            this.snapshot.mappings[key] = structuredClone(normalized);
            this.emit();
        });
    }

    remove(identity: string) {
        const generation = this.generation;
        return this.serialize(async () => {
            const key = normalizeIdentity(identity);
            await this.store.remove(key, () => generation !== this.generation);
            if (generation !== this.generation) throw new Error('Display operation cancelled');
            delete this.snapshot.mappings[key];
            this.emit();
        });
    }

    switch(identity: string, target: 'typeC' | 'hdmi') {
        return this.performSwitch(identity, { target });
    }

    switchCode(identity: string, targetCode: number) {
        if (!validInputCode(targetCode)) return Promise.reject(new Error('Invalid input target'));
        return this.performSwitch(identity, { targetCode });
    }

    private performSwitch(identity: string, spec: { target?: 'typeC' | 'hdmi'; targetCode?: number }) {
        if (this.busy) return Promise.reject(new Error('Display input operation already in progress'));
        this.busy = true;
        const generation = this.generation;
        return this.serialize(async () => {
            const key = normalizeIdentity(identity);
            const mapping = (await this.store.load()).mappings[key];
            if (generation !== this.generation) throw new Error('Display operation cancelled');
            const resolvedCode = spec.targetCode !== undefined
                ? spec.targetCode
                : mapping && spec.target ? mapping[spec.target] : -1;
            const matchedPort = findMappingPort(mapping, resolvedCode);
            const targetLabel = matchedPort?.label ?? (spec.target === 'typeC' ? 'Type-C' : spec.target === 'hdmi' ? 'HDMI' : String(resolvedCode));
            this.snapshot.switching = { identity: key, targetCode: resolvedCode, targetLabel };
            this.emit();
            try {
                const job: InputJob = spec.targetCode !== undefined
                    ? { kind: 'switch', identity, mapping, targetCode: spec.targetCode }
                    : { kind: 'switch', identity, mapping, target: spec.target };
                const result = await this.worker(job);
                if (generation !== this.generation) {
                    throw new Error('Display changed or panel closed; the command may have been sent. Check the monitor.');
                }
                const targetDisplay = this.snapshot.displays.find(display => display.identity === key);
                if (targetDisplay) {
                    if (result.status === 'confirmed' || result.status === 'no-op' || result.status === 'not-applied') {
                        targetDisplay.reading = result.reading;
                    } else {
                        targetDisplay.reading = null;
                    }
                }
                return result;
            } catch (error) {
                if (generation === this.generation) {
                    const targetDisplay = this.snapshot.displays.find(display => display.identity === key);
                    if (targetDisplay) targetDisplay.reading = null;
                }
                throw error;
            } finally {
                if (generation === this.generation) {
                    this.snapshot.switching = null;
                    this.emit();
                }
            }
        }).finally(() => { this.busy = false; });
    }

    setBrightness(identity: string, percent: number) {
        const generation = this.generation;
        return this.serialize(async () => {
            const key = normalizeIdentity(identity);
            const result = await this.worker({ kind: 'brightness', identity: key, percent });
            if (generation !== this.generation) throw new Error('Display operation cancelled');
            const targetDisplay = this.snapshot.displays.find(display => display.identity === key);
            if (targetDisplay) {
                if (result.status === 'brightness-confirmed' || result.status === 'brightness-mismatch') {
                    targetDisplay.brightness = result.brightness;
                } else if (result.status === 'brightness-unconfirmed') {
                    targetDisplay.brightness = null;
                }
            }
            return result;
        });
    }
}
