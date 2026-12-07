import test from 'node:test';
import assert from 'node:assert/strict';
import { runDisplayInputJob, type DisplayInputDriver } from '../src/native/display-input';
import { DisplayInputStore } from '../src/main/display-input-store';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const id = '\\\\?\\DISPLAY#IOCFFFF#instance#{e6f07b5f-ee97-4a90-b076-33f57bf4eaa7}';
test('brightness reports the measured value and never substitutes an unverified request', async () => {
    for (const [readback, expected] of [
        [{ current: 75, maximum: 100 }, { status: 'brightness-confirmed', brightness: { current: 75, maximum: 100 } }],
        [{ current: 30, maximum: 100 }, { status: 'brightness-mismatch', brightness: { current: 30, maximum: 100 } }],
        [null, { status: 'brightness-unconfirmed' }],
    ] as const) {
        let reads = 0;
        const calls: string[] = [];
        const driver: DisplayInputDriver<number> = {
            enumerate: () => [{ identity: id, name: 'monitor', handles: [1] }],
            read: () => null, write: () => false,
            readBrightness: () => reads++ ? readback : { current: 30, maximum: 100 },
            writeBrightness: (_handle, value) => { calls.push(`write:${value}`); return true; },
            delay: () => { calls.push('settle'); },
            destroy: () => { calls.push('destroy'); },
        };
        assert.deepEqual(await runDisplayInputJob(driver, { kind: 'brightness', identity: id, percent: 75 }, () => false, () => { calls.push('mark'); }), expected);
        assert.deepEqual(calls, ['mark', 'write:75', 'settle', 'destroy']);
    }
});
test('fresh target preflight writes once and lost readback is unconfirmed; handles are closed', async () => {
    const calls: string[] = []; let reads = 0;
    const driver: DisplayInputDriver<number> = {
        enumerate: () => [{ identity: id, name: 'monitor', handles: [1] }],
        read: () => { calls.push('read'); return reads++ ? null : { current: 5, maximum: 14 }; },
        write: (_handle, value) => { calls.push(`write:${value}`); return true; },
        destroy: () => { calls.push('destroy'); }, delay: () => {}
    };
    const result = await runDisplayInputJob(driver, { kind: 'switch', identity: id.toUpperCase(), mapping: { typeC: 7, hdmi: 5 }, target: 'typeC' });
    assert.equal(result.status, 'sent-unconfirmed');
    assert.deepEqual(calls, ['read', 'write:7', 'read', 'destroy']);
});
test('ambiguous targets never write, and all handles are closed', async () => {
    let writes = 0; let destroyed = 0;
    const driver: DisplayInputDriver<number> = { enumerate: () => [{ identity: id, name: '', handles: [1, 2] }], read: () => ({ current: 16, maximum: 3 }), write: () => { writes++; return true; }, destroy: () => { destroyed++; }, delay: () => {} };
    await assert.rejects(runDisplayInputJob(driver, { kind: 'switch', identity: id, mapping: { typeC: 7, hdmi: 5 }, target: 'typeC' }));
    assert.equal(writes, 0); assert.equal(destroyed, 2);
});
test('mapping store validates and preserves corrupt bytes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tcube-input-')); const file = join(dir, 'display-inputs.json');
    try {
        const store = new DisplayInputStore(file);
        await store.save(id, { typeC: 7, hdmi: 5 });
        assert.deepEqual((await store.load()).mappings[id.toLowerCase()], { typeC: 7, hdmi: 5 });
        await assert.rejects(store.save(id, { typeC: 5, hdmi: 5 }));
        await writeFile(file, '{broken');
        await assert.rejects(store.save(id, { typeC: 7, hdmi: 5 }));
        assert.equal(await readFile(file, 'utf8'), '{broken');
    } finally { await rm(dir, { recursive: true, force: true }); }
});
test('unrecognized source, cancellation, and same source do not send a command', async () => {
    let writes = 0, reads = 0, current = 16;
    const driver: DisplayInputDriver<number> = { enumerate: () => [{ identity: id, name: '', handles: [1] }], read: () => { reads++; return { current, maximum: 3 }; }, write: () => { writes++; return true; }, destroy: () => {}, delay: () => {} };
    const job = { kind: 'switch' as const, identity: id, mapping: { typeC: 7, hdmi: 5 }, target: 'typeC' as const };
    await assert.rejects(runDisplayInputJob(driver, job), /not calibrated/);
    current = 5;
    await assert.rejects(runDisplayInputJob(driver, job, () => true), /cancelled/);
    current = 7;
    assert.equal((await runDisplayInputJob(driver, job)).status, 'no-op');
    assert.equal(writes, 0); assert.equal(reads, 3);
});
test('readback exception after acceptance remains unconfirmed', async () => {
    let reads = 0, writes = 0;
    const driver: DisplayInputDriver<number> = { enumerate: () => [{ identity: id, name: '', handles: [1] }], read: () => { if (reads++) throw new Error('read lost'); return { current: 5, maximum: 14 }; }, write: () => { writes++; return true; }, destroy: () => {}, delay: () => {} };
    const result = await runDisplayInputJob(driver, { kind: 'switch', identity: id, mapping: { typeC: 7, hdmi: 5 }, target: 'typeC' });
    assert.equal(result.status, 'sent-unconfirmed'); assert.equal(writes, 1);
});
test('panel IPC authorizes before payload inspection or service calls', async () => {
    const { handleDisplayInputRequest } = await import('../src/main/display-input-ipc');
    let calls = 0; const service = { list: async () => { calls++; }, save: async () => { calls++; }, switch: async () => { calls++; }, close: () => { calls++; } };
    const hostile = new Proxy({}, { get() { throw new Error('payload accessed'); } });
    await assert.rejects(handleDisplayInputRequest('switch', false, hostile, service), /Unauthorized/);
    await assert.rejects(handleDisplayInputRequest('switch', true, { identity: id, target: 'arbitrary' }, service), /Invalid/);
    await assert.rejects(handleDisplayInputRequest('list', true, { extra: true }, service), /Invalid/);
    assert.equal(calls, 0);
    await handleDisplayInputRequest('switch', true, { identity: id, target: 'typeC' }, service); assert.equal(calls, 1);
});
test('monitor model never supplies guessed input codes without saved calibration', async () => {
    let writes = 0;
    const driver: DisplayInputDriver<number> = { enumerate: () => [{ identity: id, name: '27C1U-D', handles: [1], knownModel: true }], read: () => ({ current: 5, maximum: 14 }), write: () => { writes++; return true; }, destroy: () => {}, delay: () => {} };
    await assert.rejects(runDisplayInputJob(driver, { kind: 'switch', identity: id, target: 'typeC' }), /Configure/);
    assert.equal(writes, 0);
});
test('listing keeps unsupported and ambiguous monitors visible and isolates read failures', async () => {
    const closed: number[] = [];
    const driver: DisplayInputDriver<number> = {
        enumerate: () => [
            { identity: id, name: 'Generic A', handles: [1] },
            { identity: id.replace('instance', 'other'), name: 'No DDC', handles: [2] },
            { identity: '', name: 'No transport', handles: [] },
            { identity: id.replace('instance', 'clone'), name: 'Clone A', handles: [3] },
            { identity: id.replace('instance', 'clone').toUpperCase(), name: 'Clone B', handles: [4] }
        ],
        read: handle => { if (handle === 2) throw new Error('DDC unsupported'); assert.equal(handle, 1); return { current: 17, maximum: 3 }; },
        write: () => { throw new Error('listing must not switch'); }, destroy: handle => { closed.push(handle); }, delay: () => {}
    };
    const result = await runDisplayInputJob(driver, { kind: 'list' });
    assert.equal(result.status, 'listed');
    if (result.status === 'listed') {
        assert.equal(result.displays.length, 5);
        assert.equal(result.displays[0].reading?.current, 17);
        assert.ok(result.displays.slice(1).every(display => display.reading === null));
    }
    assert.deepEqual(closed, [1, 2, 3, 4]);
});
test('service rejects duplicate switch, cancels a running worker and skips queued work', async () => {
    const { DisplayInputService } = await import('../src/main/display-input-service');
    const dir = await mkdtemp(join(tmpdir(), 'tcube-input-queue-')); const file = join(dir, 'display-inputs.json');
    try {
        const store = new DisplayInputStore(file); await store.save(id, { typeC: 7, hdmi: 5 });
        let start!: () => void, release!: () => void, cancelled = 0, calls = 0;
        const started = new Promise<void>(resolve => { start = resolve; });
        const gate = new Promise<void>(resolve => { release = resolve; });
        const service = new DisplayInputService('', store, async (_job, token) => { calls++; start(); await gate; cancelled = Atomics.load(token, 0); return { status: 'no-op', reading: { current: 5, maximum: 14 } }; });
        const first = service.switch(id, 'typeC'); await started;
        await assert.rejects(service.switch(id, 'typeC'), /already in progress/);
        const queued = service.list(); service.cancel(); release(); await assert.rejects(first, /may have been sent/);
        await assert.rejects(queued, /cancelled/); assert.equal(cancelled, 1); assert.equal(calls, 1);
    } finally { await rm(dir, { recursive: true, force: true }); }
});
test('all handles are destroyed when a read or write throws, even if cleanup fails', async () => {
    const destroyed: number[] = [];
    const driver: DisplayInputDriver<number> = { enumerate: () => [{ identity: id, name: '', handles: [1] }, { identity: id.replace('instance', 'other'), name: '', handles: [2] }], read: () => { throw new Error('read failed'); }, write: () => true, destroy: h => { destroyed.push(h); if (h === 1) throw new Error('cleanup failed'); }, delay: () => {} };
    await assert.rejects(runDisplayInputJob(driver, { kind: 'switch', identity: id, mapping: { typeC: 7, hdmi: 5 }, target: 'typeC' }));
    assert.deepEqual(destroyed, [1, 2]);
});
test('IPC accepts only the live panel web contents and its main frame', async () => {
    const { isPanelSender } = await import('../src/main/display-input-ipc');
    const mainFrame = {}; const contents = { mainFrame }; let destroyed = false;
    const panel = { isDestroyed: () => destroyed, webContents: contents };
    assert.equal(isPanelSender(panel, contents, mainFrame), true);
    assert.equal(isPanelSender(panel, {}, mainFrame), false);
    assert.equal(isPanelSender(panel, contents, {}), false);
    destroyed = true; assert.equal(isPanelSender(panel, contents, mainFrame), false);
    assert.equal(isPanelSender(null, contents, mainFrame), false);
});
test('duplicate interface identities are rejected and no write reaches either handle', async () => {
    let writes = 0; const closed: number[] = [];
    const driver: DisplayInputDriver<number> = { enumerate: () => [{ identity: id, name: '', handles: [1] }, { identity: id.toUpperCase(), name: '', handles: [2] }], read: () => ({ current: 5, maximum: 14 }), write: () => { writes++; return true; }, destroy: h => { closed.push(h); }, delay: () => {} };
    await assert.rejects(runDisplayInputJob(driver, { kind: 'switch', identity: id, mapping: { typeC: 7, hdmi: 5 }, target: 'typeC' }), /ambiguous/);
    assert.equal(writes, 0); assert.deepEqual(closed, [1, 2]);
});
test('a matching readback confirms; an unchanged response reports not applied', async () => {
    let after = 7, reads = 0;
    const driver: DisplayInputDriver<number> = { enumerate: () => [{ identity: id, name: '', handles: [1] }], read: () => ({ current: reads++ % 2 ? after : 5, maximum: 14 }), write: () => true, destroy: () => {}, delay: () => {} };
    const job = { kind: 'switch' as const, identity: id, mapping: { typeC: 7, hdmi: 5 }, target: 'typeC' as const };
    assert.equal((await runDisplayInputJob(driver, job)).status, 'confirmed'); after = 5;
    assert.equal((await runDisplayInputJob(driver, job)).status, 'not-applied');
});
test('third valid readback remains unconfirmed and sends only one command', async () => {
    let reads = 0, writes = 0;
    const driver: DisplayInputDriver<number> = { enumerate: () => [{ identity: id, name: '', handles: [1] }], read: () => ({ current: reads++ ? 16 : 5, maximum: 14 }), write: () => { writes++; return true; }, destroy: () => {}, delay: () => {} };
    const result = await runDisplayInputJob(driver, { kind: 'switch', identity: id, mapping: { typeC: 7, hdmi: 5 }, target: 'typeC' });
    assert.equal(result.status, 'sent-unconfirmed'); assert.equal(writes, 1);
});
test('calibration cancelled at atomic commit leaves original file and removes temporary file', async () => {
    const { atomicWriteJSON } = await import('../src/core/atomic-json');
    const { readdir } = await import('node:fs/promises');
    const dir = await mkdtemp(join(tmpdir(), 'tcube-commit-')); const file = join(dir, 'display-inputs.json'); let cancelled = false;
    try {
        const existing = new DisplayInputStore(file); await existing.save(id, { typeC: 7, hdmi: 5 }); const before = await readFile(file, 'utf8');
        const store = new DisplayInputStore(file, (file, data, guard) => atomicWriteJSON(file, data, () => { cancelled = true; guard?.(); }));
        await assert.rejects(store.save(id, { typeC: 1, hdmi: 2 }, () => cancelled), /cancelled/);
        assert.equal(await readFile(file, 'utf8'), before); assert.deepEqual(await readdir(dir), ['display-inputs.json']);
    } finally { await rm(dir, { recursive: true, force: true }); }
});
test('saving and switching serialize so switch uses completed mapping', async () => {
    const { DisplayInputService } = await import('../src/main/display-input-service'); const { atomicWriteJSON } = await import('../src/core/atomic-json');
    const dir = await mkdtemp(join(tmpdir(), 'tcube-order-')); const file = join(dir, 'display-inputs.json');
    try {
        let release!: () => void, start!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); const started = new Promise<void>(resolve => { start = resolve; });
        const store = new DisplayInputStore(file, async (file, data, guard) => { start(); await gate; await atomicWriteJSON(file, data, guard); });
        let used: unknown; const service = new DisplayInputService('', store, async job => {
            if (job.kind === 'list') return { status: 'listed', displays: [{ identity: id.toLowerCase(), name: 'Generic', reading: { current: 5, maximum: 14 } }] };
            if (job.kind === 'switch') used = job.mapping;
            return { status: 'no-op', reading: { current: 5, maximum: 14 } };
        });
        const save = service.save(id, { typeC: 7, hdmi: 5 }); await started; const change = service.switch(id, 'typeC'); release(); await save; await change;
        assert.deepEqual(used, { typeC: 7, hdmi: 5 });
    } finally { await rm(dir, { recursive: true, force: true }); }
});
test('service refuses stale or ambiguous calibration saves and preserves existing bytes', async () => {
    const { DisplayInputService } = await import('../src/main/display-input-service');
    const dir = await mkdtemp(join(tmpdir(), 'tcube-stale-input-')); const file = join(dir, 'display-inputs.json');
    try {
        const store = new DisplayInputStore(file); await store.save(id, { typeC: 7, hdmi: 5 });
        const before = await readFile(file, 'utf8');
        for (const displays of [[], [{ identity: id.toLowerCase(), name: 'Clone', reading: null, unavailable: 'identity' as const }]]) {
            const service = new DisplayInputService('', store, async () => ({ status: 'listed', displays }));
            await assert.rejects(service.save(id, { typeC: 15, hdmi: 17 }), /ambiguous|unavailable/);
            assert.equal(await readFile(file, 'utf8'), before);
        }
    } finally { await rm(dir, { recursive: true, force: true }); }
});
test('write-start marker precedes Set, and a marker failure prevents the write', async () => {
    const calls: string[] = [];
    const driver: DisplayInputDriver<number> = { enumerate: () => [{ identity: id, name: '', handles: [1] }], read: () => ({ current: 5, maximum: 14 }), write: () => { calls.push('write'); return true; }, destroy: () => { calls.push('destroy'); }, delay: () => {} };
    const job = { kind: 'switch' as const, identity: id, mapping: { typeC: 7, hdmi: 5 }, target: 'typeC' as const };
    await runDisplayInputJob(driver, job, () => false, () => { calls.push('marker'); });
    assert.deepEqual(calls, ['marker', 'write', 'destroy']); calls.length = 0;
    await assert.rejects(runDisplayInputJob(driver, job, () => false, () => { throw new Error('marker failed'); }), /marker failed/);
    assert.deepEqual(calls, ['destroy']);
});
test('write false is rejected, cancellation after marker is not attempted, and thrown write is uncertain', async () => {
    const { classifyInputError } = await import('../src/native/display-input');
    let writes = 0, marked = 0, checks = 0;
    const driver: DisplayInputDriver<number> = { enumerate: () => [{ identity: id, name: '', handles: [1] }], read: () => ({ current: 5, maximum: 14 }), write: () => { writes++; return false; }, destroy: () => {}, delay: () => {} };
    const job = { kind: 'switch' as const, identity: id, mapping: { typeC: 7, hdmi: 5 }, target: 'typeC' as const };
    await assert.rejects(runDisplayInputJob(driver, job, () => false, () => { marked++; }), error => classifyInputError(error).kind === 'write-rejected');
    assert.equal(writes, 1); assert.equal(marked, 1);
    writes = 0; marked = 0;
    await assert.rejects(runDisplayInputJob(driver, job, () => ++checks === 2, () => { marked++; }), error => classifyInputError(error).kind === 'not-attempted');
    assert.equal(writes, 0); assert.equal(marked, 1);
    driver.write = () => { writes++; throw new Error('native call error'); };
    await assert.rejects(runDisplayInputJob(driver, job), error => classifyInputError(error).kind === 'uncertain');
    assert.equal(writes, 1);
});

test('undefined noncontinuous VCP maximum cannot reject a valid current input', async () => {
    const driver: DisplayInputDriver<number> = {
        enumerate: () => [{ identity: id, name: 'Generic', handles: [1] }],
        read: () => ({ current: 16, maximum: 0xffffffff }),
        write: () => { throw new Error('active input must not be written'); }, destroy: () => {}, delay: () => {}
    };
    const listing = await runDisplayInputJob(driver, { kind: 'list' });
    assert.equal(listing.status, 'listed');
    if (listing.status === 'listed') assert.equal(listing.displays[0].reading?.current, 16);
    assert.equal((await runDisplayInputJob(driver, { kind: 'switch', identity: id, mapping: { typeC: 16, hdmi: 17 }, target: 'typeC' })).status, 'no-op');
});

test('multi-port mapping validation, normalization, and store remove preserve legacy compatibility', async () => {
    const { normalizeMapping, resolveMappingPorts, validMapping } = await import('../src/shared/display-input');
    assert.equal(validMapping({ typeC: 15, hdmi: 17 }), true);
    assert.deepEqual(resolveMappingPorts({ typeC: 15, hdmi: 17 }), [
        { label: 'Type-C', code: 15 },
        { label: 'HDMI', code: 17 },
    ]);
    assert.deepEqual(normalizeMapping({
        typeC: 15,
        hdmi: 17,
        ports: [{ label: ' Type-C ', code: 15 }, { label: 'HDMI', code: 17 }],
    }), { typeC: 15, hdmi: 17 });

    const threePorts = {
        typeC: 27,
        hdmi: 17,
        ports: [
            { label: 'MacBook', code: 27 },
            { label: 'Windows', code: 17 },
            { label: 'DP / 游戏机', code: 15 },
        ],
    };
    assert.equal(validMapping(threePorts), true);
    assert.deepEqual(normalizeMapping(threePorts), threePorts);

    assert.equal(validMapping({ typeC: 27, hdmi: 17, ports: [{ label: 'A', code: 27 }] }), false);
    assert.equal(validMapping({ typeC: 27, hdmi: 17, ports: [{ label: 'A', code: 1 }, { label: 'B', code: 2 }, { label: 'C', code: 3 }, { label: 'D', code: 4 }, { label: 'E', code: 5 }] }), false);
    assert.equal(validMapping({ typeC: 27, hdmi: 17, ports: [{ label: 'A', code: 27 }, { label: 'B', code: 27 }] }), false);
    assert.equal(validMapping({ typeC: 27, hdmi: 17, ports: [{ label: '   ', code: 27 }, { label: 'B', code: 17 }] }), false);
    assert.equal(validMapping({ typeC: 27, hdmi: 17, ports: [{ label: 'A'.repeat(25), code: 27 }, { label: 'B', code: 17 }] }), false);
    assert.equal(validMapping({ typeC: 27, hdmi: 17, ports: [{ label: 'A\nB', code: 27 }, { label: 'B', code: 17 }] }), false);
    assert.equal(validMapping({ typeC: 99, hdmi: 17, ports: [{ label: 'A', code: 27 }, { label: 'B', code: 17 }] }), false);

    const dir = await mkdtemp(join(tmpdir(), 'tcube-multi-port-'));
    const file = join(dir, 'display-inputs.json');
    try {
        const store = new DisplayInputStore(file);
        await store.save(id, threePorts);
        assert.deepEqual((await store.load()).mappings[id.toLowerCase()], threePorts);
        await store.remove(id);
        assert.deepEqual(Object.keys((await store.load()).mappings), []);
        await store.remove(id); // No-op when absent
        await writeFile(file, '{broken');
        await assert.rejects(store.remove(id), /corrupt|unreadable/);
        assert.equal(await readFile(file, 'utf8'), '{broken');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('worker switches calibrated 3rd/4th ports by targetCode and rejects uncalibrated codes', async () => {
    const written: number[] = [];
    let current = 27;
    const mapping = {
        typeC: 27,
        hdmi: 17,
        ports: [
            { label: 'Mac', code: 27 },
            { label: 'Win', code: 17 },
            { label: 'DP', code: 15 },
            { label: 'HDMI 2', code: 18 },
        ],
    };
    const driver: DisplayInputDriver<number> = {
        enumerate: () => [{ identity: id, name: 'DELL U2723QE', handles: [1] }],
        read: () => ({ current, maximum: 255 }),
        write: (_h, value) => { written.push(value); current = value; return true; },
        destroy: () => {},
        delay: () => {},
    };
    const switched = await runDisplayInputJob(driver, { kind: 'switch', identity: id, mapping, targetCode: 18 });
    assert.deepEqual(switched, { status: 'confirmed', reading: { current: 18, maximum: 255 } });
    assert.deepEqual(written, [18]);

    const noop = await runDisplayInputJob(driver, { kind: 'switch', identity: id, mapping, targetCode: 18 });
    assert.equal(noop.status, 'no-op');
    assert.deepEqual(written, [18]);

    await assert.rejects(
        runDisplayInputJob(driver, { kind: 'switch', identity: id, mapping, targetCode: 99 }),
        /not calibrated/,
    );
    assert.deepEqual(written, [18]);
});

test('panel IPC supports targetCode switch, multi-port save, and remove with strict validation', async () => {
    const { handleDisplayInputRequest } = await import('../src/main/display-input-ipc');
    const calls: string[] = [];
    const service = {
        list: async () => { calls.push('list'); },
        save: async (_identity: string, mapping: unknown) => { calls.push(`save:${JSON.stringify(mapping)}`); },
        remove: async (identity: string) => { calls.push(`remove:${identity}`); },
        switch: async (_identity: string, target: string) => { calls.push(`switch:${target}`); },
        switchCode: async (_identity: string, code: number) => { calls.push(`switchCode:${code}`); },
        close: () => { calls.push('close'); },
    };
    const multi = { typeC: 15, hdmi: 17, ports: [{ label: 'DP', code: 15 }, { label: 'HDMI', code: 17 }, { label: 'USB-C', code: 27 }] };
    await handleDisplayInputRequest('save', true, { identity: id, mapping: multi }, service);
    await handleDisplayInputRequest('switch', true, { identity: id, targetCode: 27 }, service);
    await handleDisplayInputRequest('remove', true, { identity: id }, service);
    assert.deepEqual(calls, [`save:${JSON.stringify(multi)}`, 'switchCode:27', `remove:${id.toLowerCase()}`]);

    await assert.rejects(handleDisplayInputRequest('switch', true, { identity: id, targetCode: 70000 }, service), /Invalid/);
    await assert.rejects(handleDisplayInputRequest('switch', true, { identity: id, targetCode: '27' }, service), /Invalid/);
    await assert.rejects(handleDisplayInputRequest('remove', false, { identity: id }, service), /Unauthorized/);
    await assert.rejects(handleDisplayInputRequest('remove', true, { identity: id, extra: 1 }, service), /Invalid/);
});

test('service snapshot caches state, updates on switchCode/save/remove, and notifies subscribers', async () => {
    const { DisplayInputService } = await import('../src/main/display-input-service');
    const dir = await mkdtemp(join(tmpdir(), 'tcube-snapshot-'));
    const file = join(dir, 'display-inputs.json');
    try {
        const store = new DisplayInputStore(file);
        let current = 15;
        let mode: 'confirmed' | 'sent-unconfirmed' = 'confirmed';
        const seenSwitching: Array<string | null> = [];
        const service = new DisplayInputService('', store, async job => {
            if (job.kind === 'list') {
                return { status: 'listed', displays: [{ identity: id.toLowerCase(), name: 'DELL U2723QE', reading: { current, maximum: 255 } }] };
            }
            if (job.kind === 'switch') {
                if (mode === 'sent-unconfirmed') return { status: 'sent-unconfirmed' };
                current = job.targetCode ?? current;
                return { status: 'confirmed', reading: { current, maximum: 255 } };
            }
            return { status: 'brightness-unconfirmed' };
        });
        const unsubscribe = service.subscribe(snap => {
            seenSwitching.push(snap.switching ? snap.switching.targetLabel : null);
        });
        await service.refreshSnapshot();
        assert.equal(service.getSnapshot().status, 'ready');
        assert.equal(service.getSnapshot().displays.length, 1);

        await service.save(id, {
            typeC: 15,
            hdmi: 17,
            ports: [{ label: 'Mac', code: 15 }, { label: 'PC', code: 17 }, { label: 'PS5', code: 18 }],
        });
        assert.equal(service.getSnapshot().mappings[id.toLowerCase()]?.ports?.length, 3);

        const result = await service.switchCode(id, 18);
        assert.equal(result.status, 'confirmed');
        assert.equal(service.getSnapshot().displays[0]?.reading?.current, 18);
        assert.ok(seenSwitching.includes('PS5'));
        assert.equal(service.getSnapshot().switching, null);

        mode = 'sent-unconfirmed';
        const uncertain = await service.switchCode(id, 17);
        assert.equal(uncertain.status, 'sent-unconfirmed');
        assert.equal(service.getSnapshot().displays[0]?.reading, null);

        await service.remove(id);
        assert.equal(service.getSnapshot().mappings[id.toLowerCase()], undefined);
        unsubscribe();
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('tray menu builder filters internal displays, flattens single display, groups multi-displays, and handles errors', async () => {
    const { buildDisplayInputTrayItems, escapeTrayLabel } = await import('../src/main/display-input-tray');
    const id2 = id.replace('instance', 'second');
    const internalId = id.replace('instance', 'internal');
    const calls: string[] = [];
    const actions = {
        switchCode: (identity: string, code: number, label: string) => { calls.push(`switch:${identity}:${code}:${label}`); },
        refresh: () => { calls.push('refresh'); },
        openPanel: () => { calls.push('open'); },
    };

    assert.equal(escapeTrayLabel('Mac & PC'), 'Mac && PC');

    // Only unavailable internal display with no mapping -> empty tray section
    assert.deepEqual(buildDisplayInputTrayItems({
        status: 'ready',
        displays: [{ identity: internalId.toLowerCase(), name: 'Internal', reading: null, unavailable: 'transport' }],
        mappings: {},
        switching: null,
        lastError: null,
    }, actions), []);

    // Single calibrated external display (+ internal display filtered out) -> flattened at top
    const singleItems = buildDisplayInputTrayItems({
        status: 'ready',
        displays: [
            { identity: internalId.toLowerCase(), name: 'Internal', reading: null, unavailable: 'transport' },
            { identity: id.toLowerCase(), name: 'LG & Studio', reading: { current: 15, maximum: 255 } },
        ],
        mappings: {
            [id.toLowerCase()]: {
                typeC: 15,
                hdmi: 17,
                ports: [{ label: 'Mac & Work', code: 15 }, { label: 'PC', code: 17 }, { label: 'DP', code: 18 }],
            },
        },
        switching: null,
        lastError: null,
    }, actions);
    assert.equal(singleItems[0].label, '显示器输入源 · LG && Studio');
    assert.equal(singleItems[0].enabled, false);
    assert.equal(singleItems[1].label, 'Mac && Work');
    assert.equal(singleItems[1].type, 'radio');
    assert.equal(singleItems[1].checked, true);
    assert.equal(singleItems[2].label, 'PC');
    assert.equal(singleItems[2].checked, false);
    assert.equal(singleItems[3].label, 'DP');
    assert.equal(singleItems[singleItems.length - 1].type, 'separator');
    // Clicking active port is a no-op; clicking inactive port dispatches switchCode
    (singleItems[1].click as (() => void) | undefined)?.();
    (singleItems[3].click as (() => void) | undefined)?.();
    assert.deepEqual(calls, [`switch:${id.toLowerCase()}:18:DP`]);
    calls.length = 0;

    // Unmatched reading uses normal disabled items (avoid Win32 radio auto-check)
    const unmatchedItems = buildDisplayInputTrayItems({
        status: 'ready',
        displays: [{ identity: id.toLowerCase(), name: 'DELL', reading: { current: 99, maximum: 255 } }],
        mappings: { [id.toLowerCase()]: { typeC: 15, hdmi: 17 } },
        switching: null,
        lastError: null,
    }, actions);
    assert.equal(unmatchedItems[1].type, 'normal');
    assert.equal(unmatchedItems[1].enabled, false);
    assert.equal(unmatchedItems[3].label, '当前输入源尚未匹配已保存代码');

    // Switching disables ports and updates header
    const switchingItems = buildDisplayInputTrayItems({
        status: 'ready',
        displays: [{ identity: id.toLowerCase(), name: 'DELL', reading: { current: 15, maximum: 255 } }],
        mappings: { [id.toLowerCase()]: { typeC: 15, hdmi: 17 } },
        switching: { identity: id.toLowerCase(), targetCode: 17, targetLabel: 'HDMI' },
        lastError: null,
    }, actions);
    assert.equal(switchingItems[0].label, '显示器输入源 · 正在切换至 HDMI…');
    assert.equal(switchingItems[1].enabled, false);
    assert.equal(switchingItems[3].enabled, false);

    // Multiple external displays -> submenus
    const multiItems = buildDisplayInputTrayItems({
        status: 'ready',
        displays: [
            { identity: id.toLowerCase(), name: 'DELL', reading: { current: 15, maximum: 255 } },
            { identity: id2.toLowerCase(), name: 'LG', reading: { current: 17, maximum: 255 } },
        ],
        mappings: { [id.toLowerCase()]: { typeC: 15, hdmi: 17 } },
        switching: null,
        lastError: null,
    }, actions);
    assert.equal(multiItems[0].label, '显示器输入源');
    assert.equal(multiItems[1].label, 'DELL（当前：Type-C）');
    assert.ok(Array.isArray(multiItems[1].submenu));
    assert.equal(multiItems[2].label, 'LG（未校准）');
    assert.ok(Array.isArray(multiItems[2].submenu));

    // Corrupt file shows actionable notice
    const corruptItems = buildDisplayInputTrayItems({
        status: 'error',
        displays: [],
        mappings: {},
        switching: null,
        lastError: 'Display input settings are corrupt or unreadable',
    }, actions);
    assert.equal(corruptItems[0].label, '显示器输入源配置无法读取（点击查看…）');
    (corruptItems[0].click as (() => void) | undefined)?.();
    assert.deepEqual(calls, ['open']);
});
