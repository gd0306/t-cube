import test from 'node:test';
import assert from 'node:assert/strict';
import { registerIPC, CHANNELS } from '../src/main/ipc';
import { validateLocalTarget } from '../src/main/targets';

test('IPC drain waits for admitted target selection before restore and rejects later mutations', async () => {
    const handlers = new Map<string, (event: any, payload?: unknown) => Promise<unknown>>();
    let release!: () => void, restoring = false, committed = false;
    const selection = new Promise<void>(resolve => { release = resolve; });
    const drain = registerIPC({ handle: (name: string, fn: any) => handlers.set(name, fn) }, {
        chooseTarget: async () => { await selection; committed = true; }, reportError: () => {},
    } as any, () => 'settings', undefined, () => restoring);
    const frame = {}, event = { sender: { id: 1, mainFrame: frame }, senderFrame: frame };
    const operation = handlers.get(CHANNELS.chooseTarget)!(event, { face: 'front', slot: 0, kind: 'application' });
    restoring = true;
    let drained = false;
    const waiting = Promise.resolve(drain?.()).then(() => { drained = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(drained, false, 'Restore must not begin while an admitted picker can still mutate configuration');
    await assert.rejects(handlers.get(CHANNELS.chooseTarget)!(event, { face: 'front', slot: 0, kind: 'application' }), /恢复/);
    release(); await operation; await waiting;
    assert.equal(committed, true);
    assert.equal(drained, true);
});

test('installed applications are settings-only and selection uses catalog IDs', async () => {
    const handlers = new Map<string, (event: any, payload?: unknown) => Promise<any>>();
    let added: any;
    const item = { id: 'server', name: 'Editor', path: 'C:\\Editor.exe', kind: 'application' };
    const catalog = {
        list: async () => [{ id: 'known', name: 'Editor', detail: item.path }],
        icons: async () => ({}),
        materialize: async (id: string) => { if (id !== 'known') throw Error('列表'); return item; },
    };
    registerIPC({ handle: (name: string, fn: any) => handlers.set(name, fn) },
        { reportError: () => {}, addApplication: async (destination: any, target: any) => { added = { destination, target }; } } as any,
        sender => sender.id === 1 ? 'widget' : 'settings', catalog as any);
    const frame = {}, event = (id: number) => ({ sender: { id, mainFrame: frame }, senderFrame: frame });
    await assert.rejects(handlers.get(CHANNELS.listApplications)!(event(1)), /authorized/);
    await assert.rejects(handlers.get(CHANNELS.listApplications)!(event(2), 'refresh'), /Invalid/);
    await assert.rejects(handlers.get(CHANNELS.applicationIcons)!(event(2), Array(33).fill('known')), /Invalid/);
    await assert.rejects(handlers.get(CHANNELS.addApplication)!(event(2), { face: 'front', slot: 4, applicationId: 'known' }), /Invalid/);
    await assert.rejects(handlers.get(CHANNELS.addApplication)!(event(2), { face: 'front', slot: 0, applicationId: 'C:\\Arbitrary.exe' }), /列表/);
    await handlers.get(CHANNELS.addApplication)!(event(2), { face: 'front', slot: 2, applicationId: 'known' });
    assert.deepEqual(added, { destination: { face: 'front', slot: 2 }, target: item });
});

test('IPC rejects wrong roles, child frames and unknown web contents before calling host', async () => {
    const handlers = new Map<string, (event: any, payload?: unknown) => Promise<unknown>>();
    let called = 0;
    const host = { applyConfiguration: () => { called++; }, launch: () => { called++; }, reportError: () => {} };
    const mainFrame = {};
    registerIPC({ handle: (name: string, fn: any) => handlers.set(name, fn) }, host as any,
        sender => sender.id === 1 ? 'widget' : sender.id === 2 ? 'settings' : null);
    const event = (id: number, frame = mainFrame) => ({ sender: { id, mainFrame }, senderFrame: frame });
    await assert.rejects(handlers.get(CHANNELS.applyConfiguration)!(event(1), {}), /authorized/);
    await assert.rejects(handlers.get(CHANNELS.launch)!(event(2), { face: 'front', slot: 0 }), /authorized/);
    await assert.rejects(handlers.get(CHANNELS.launch)!(event(99), { face: 'front', slot: 0 }), /authorized/);
    await assert.rejects(handlers.get(CHANNELS.applyConfiguration)!(event(2, {}), {}), /authorized/);
    assert.equal(called, 0);
});

test('IPC bounds-checks gesture IDs, faces, slots and path lists', async () => {
    const handlers = new Map<string, (event: any, payload?: unknown) => Promise<unknown>>();
    let calls = 0;
    registerIPC({ handle: (name: string, fn: any) => handlers.set(name, fn) },
        { endPointer: () => { calls++; }, dropTargets: () => { calls++; }, reportError: () => {} } as any,
        sender => sender.id === 1 ? 'widget' : 'settings');
    const frame = {}, event = (id: number) => ({ sender: { id, mainFrame: frame }, senderFrame: frame });
    for (const payload of [{ gestureId: -1, button: 0, hit: null }, { gestureId: 1, button: 1, hit: null },
        { gestureId: 1, button: 0, hit: null, cancelled: 'yes' }, { gestureId: 1, button: 0, hit: { face: 'other', slot: 0 } }, { gestureId: 1, button: 0, hit: { face: 'front', slot: 4 } }]) {
        await assert.rejects(handlers.get(CHANNELS.endPointer)!(event(1), payload), /Invalid/);
    }
    await assert.rejects(handlers.get(CHANNELS.dropTargets)!(event(2), { face: 'front', paths: Array(5).fill('C:\\A.exe') }), /Invalid/);
    assert.equal(calls, 0);
});

test('target validation rejects commands, URLs, remote paths and incorrect filesystem types', async () => {
    const stats: string[] = [];
    const stat = async (value: string) => { stats.push(value); return { isFile: () => true, isDirectory: () => false }; };
    for (const value of ['calc.exe', 'https://example.com', '\\\\server\\share\\app.exe', 'C:\\app.exe --flag', 'C:\\x.cmd', '\\\\?\\C:\\x.exe']) {
        await assert.rejects(validateLocalTarget(value, 'application', stat), /local|executable|folder/i);
    }
    assert.equal(stats.length, 2); // Absolute candidates are statted; neither is an executable extension.
    assert.equal((await validateLocalTarget('C:\\Apps\\Editor.exe', 'application', stat)).kind, 'application');
    await assert.rejects(validateLocalTarget('C:\\Apps\\Editor.exe', 'folder', stat), /folder/);
});

test('URL IPC is settings-only and validates URI, display name and catalog selection before the host', async () => {
    const handlers = new Map<string, (event: any, payload?: unknown) => Promise<unknown>>();
    const requests: unknown[] = [];
    registerIPC({ handle: (name: string, fn: any) => handlers.set(name, fn) },
        { addURLTarget: (request: unknown) => { requests.push(request); }, reportError: () => {} } as any,
        sender => sender.id === 1 ? 'widget' : 'settings');
    const frame = {}, event = (id: number) => ({ sender: { id, mainFrame: frame }, senderFrame: frame });
    const good = { face: 'front', slot: 3, kind: 'website', name: 'Docs', url: 'https://example.com' };
    assert.ok(handlers.has(CHANNELS.addURLTarget));
    await assert.rejects(handlers.get(CHANNELS.addURLTarget)!(event(1), good), /authorized/);
    for (const bad of [{ ...good, url: 'file:///C:/x' }, { ...good, name: '' }, { ...good, slot: 4 }, { ...good, kind: 'systemSettings', settingsId: 'ms-settings:unknown' }]) {
        await assert.rejects(handlers.get(CHANNELS.addURLTarget)!(event(2), bad));
    }
    assert.deepEqual(requests, []);
    await handlers.get(CHANNELS.addURLTarget)!(event(2), good);
    await handlers.get(CHANNELS.addURLTarget)!(event(2), { face: 'front', slot: 0, kind: 'systemSettings', settingsId: 'wifi' });
    assert.equal(requests.length, 2);
});

test('settings IPC rejections stay with the caller while expanded launch failures still report globally', async () => {
    const handlers = new Map<string, (event: any, payload?: unknown) => Promise<unknown>>();
    const reported: unknown[] = [];
    registerIPC(
        { handle: (name: string, fn: any) => handlers.set(name, fn) },
        {
            addURLTarget: async () => { throw new Error('网址不可用'); },
            launch: async () => { throw new Error('应用未找到'); },
            reportError: (error: unknown) => { reported.push(error); },
        } as any,
        sender => sender.id === 1 ? 'settings' : 'expanded',
    );
    const frame = {}, event = (id: number) => ({ sender: { id, mainFrame: frame }, senderFrame: frame });

    await assert.rejects(
        handlers.get(CHANNELS.addURLTarget)!(event(1), { face: 'front', slot: 0, kind: 'website', name: 'Docs', url: 'https://example.com' }),
        /网址不可用/,
    );
    assert.equal(reported.length, 0);

    await assert.rejects(handlers.get(CHANNELS.launch)!(event(2), { face: 'front', slot: 0 }), /应用未找到/);
    assert.equal(reported.length, 1);
});

test('collectible IPC enforces sender gates and strictly validates theme IDs and payloads', async () => {
    const handlers = new Map<string, (event: any, payload?: unknown) => Promise<unknown>>();
    const calls: string[] = [];
    const host = {
        getCollectibles: async () => { calls.push('get'); return { state: { version: 1 } }; },
        drawCollectible: async () => { calls.push('draw'); return { ok: true }; },
        equipCollectible: async (themeId: string | null) => { calls.push(`equip:${themeId}`); return { themeId }; },
        previewCollectible: async (themeId: string | null) => { calls.push(`preview:${themeId}`); },
        replayCollectibleAwakening: async () => { calls.push('replay'); },
        reloadCollectibles: async () => { calls.push('reload'); return { state: { version: 1 } }; },
        revealCollectiblesFile: async () => { calls.push('reveal'); },
        copyDeviceId: async () => { calls.push('copyDeviceId'); return 'TC-W-TEST-0001-0002-0'; },
        reportError: () => {},
    };
    const mainFrame = {};
    registerIPC(
        { handle: (name: string, fn: any) => handlers.set(name, fn) },
        host as any,
        sender => sender.id === 1 ? 'widget' : sender.id === 2 ? 'settings' : sender.id === 3 ? 'expanded' : null,
    );
    const event = (id: number, frame = mainFrame) => ({ sender: { id, mainFrame }, senderFrame: frame });

    // Read channel allows settings and widget, rejects expanded/unknown/child-frame/extra payload.
    await handlers.get(CHANNELS.getCollectibles)!(event(1));
    await handlers.get(CHANNELS.getCollectibles)!(event(2));
    await assert.rejects(handlers.get(CHANNELS.getCollectibles)!(event(3)), /authorized/);
    await assert.rejects(handlers.get(CHANNELS.getCollectibles)!(event(99)), /authorized/);
    await assert.rejects(handlers.get(CHANNELS.getCollectibles)!(event(2, {})), /authorized/);
    await assert.rejects(handlers.get(CHANNELS.getCollectibles)!(event(2), 'unexpected'), /Invalid/);
    assert.deepEqual(calls, ['get', 'get']);

    calls.length = 0;
    const mutationChannels = [
        [CHANNELS.drawCollectible, undefined],
        [CHANNELS.equipCollectible, 'quantumFrost'],
        [CHANNELS.previewCollectible, 'eventHorizon'],
        [CHANNELS.replayCollectibleAwakening, undefined],
        [CHANNELS.reloadCollectibles, undefined],
        [CHANNELS.revealCollectiblesFile, undefined],
        [CHANNELS.copyDeviceId, undefined],
    ] as const;

    for (const [channel, validPayload] of mutationChannels) {
        await assert.rejects(handlers.get(channel)!(event(1), validPayload), /authorized/);
        await assert.rejects(handlers.get(channel)!(event(3), validPayload), /authorized/);
        await assert.rejects(handlers.get(channel)!(event(2, {}), validPayload), /authorized/);
    }
    assert.deepEqual(calls, []);

    // Reject unknown theme IDs and invalid payload types on equip/preview.
    for (const badTheme of ['unknownTheme', '', 123, {}, [], undefined, '__proto__']) {
        await assert.rejects(handlers.get(CHANNELS.equipCollectible)!(event(2), badTheme), /Invalid/);
        await assert.rejects(handlers.get(CHANNELS.previewCollectible)!(event(2), badTheme), /Invalid/);
    }
    for (const noArgChannel of [
        CHANNELS.drawCollectible,
        CHANNELS.replayCollectibleAwakening,
        CHANNELS.reloadCollectibles,
        CHANNELS.revealCollectiblesFile,
        CHANNELS.copyDeviceId,
    ]) {
        await assert.rejects(handlers.get(noArgChannel)!(event(2), { extra: 1 }), /Invalid/);
    }
    assert.deepEqual(calls, []);

    // Valid settings calls pass through cleanly, including null to unequip / stop preview.
    await handlers.get(CHANNELS.drawCollectible)!(event(2));
    await handlers.get(CHANNELS.equipCollectible)!(event(2), 'astralPrism');
    await handlers.get(CHANNELS.equipCollectible)!(event(2), null);
    await handlers.get(CHANNELS.previewCollectible)!(event(2), 'eventHorizon');
    await handlers.get(CHANNELS.previewCollectible)!(event(2), null);
    await handlers.get(CHANNELS.replayCollectibleAwakening)!(event(2));
    await handlers.get(CHANNELS.reloadCollectibles)!(event(2));
    await handlers.get(CHANNELS.revealCollectiblesFile)!(event(2));
    assert.equal(await handlers.get(CHANNELS.copyDeviceId)!(event(2)), 'TC-W-TEST-0001-0002-0');
    assert.deepEqual(calls, [
        'draw',
        'equip:astralPrism',
        'equip:null',
        'preview:eventHorizon',
        'preview:null',
        'replay',
        'reload',
        'reveal',
        'copyDeviceId',
    ]);
});
