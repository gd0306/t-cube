import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultConfiguration, normalizeConfiguration } from '../src/core/configuration';
import { ConfigurationStore } from '../src/core/store';
import { LauncherHost, type HostServices } from '../src/main/application';
import { CollectibleStore } from '../src/main/collectible-store';
import { CHANNELS, registerIPC } from '../src/main/ipc';
import { computeMascotPackSha256, MascotStore } from '../src/main/mascot-store';
import {
    computeMascotBounds,
    DEFAULT_MASCOT_LAYOUT,
    formatMascotVersion,
    MASCOT_POSES,
    MASCOT_SLEEPY_TIMEOUT_MS,
    MascotStateMachine,
    resolveMascotPoseUrl,
    type MascotInteractionEvent,
    type MascotPose,
} from '../src/shared/mascot';
import type { Rect } from '../src/shared/contracts';

const PNG_1X1 =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';

function makeRawPack(overrides: Record<string, unknown> = {}) {
    const poses: Record<MascotPose, string> = {
        cradle_up: PNG_1X1,
        hold_idle: PNG_1X1,
        hold_happy: PNG_1X1,
        peek_edge: PNG_1X1,
        head_balance: PNG_1X1,
        sleepy: PNG_1X1,
    };
    return {
        id: 'capy-tangerine',
        name: '小橘水豚',
        version: '1.0.0',
        layout: { defaultScale: 1, offsetX: 0, offsetY: 0, overlapRatio: 0.18 },
        poses,
        ...overrides,
    };
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

test('configuration mascotEnabled defaults to true for legacy files and rejects malformed values', () => {
    const legacy = structuredClone(defaultConfiguration()) as unknown as Record<string, unknown>;
    delete legacy.mascotEnabled;
    const normalized = normalizeConfiguration(legacy);
    assert.equal(normalized.mascotEnabled, true);

    const disabled = normalizeConfiguration({ ...defaultConfiguration(), mascotEnabled: false });
    assert.equal(disabled.mascotEnabled, false);

    for (const bad of ['yes', 1, null, {}, []]) {
        assert.throws(
            () => normalizeConfiguration({ ...defaultConfiguration(), mascotEnabled: bad }),
            /mascot/i,
        );
    }
});

test('toggling mascotEnabled is orthogonal to classic appearance and keeps equipped collectible theme', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-mascot-ortho-'));
    try {
        const store = new ConfigurationStore(path.join(dir, 'configuration.json'));
        await store.load();
        const collectibles = new CollectibleStore(path.join(dir, 'collectibles.json'));
        const host = new LauncherHost(store, {
            platform: 'win32',
            cursor: () => ({ x: 0, y: 0 }),
            input: () => ({ available: false, controlHeld: false, primaryDown: false, secondaryDown: false }),
            screens: () => [{ x: 0, y: 0, width: 1920, height: 1080 }],
            setFrame: () => {},
            setVisible: () => {},
            openPath: async () => '',
            openExternal: async () => {},
            showSettings: () => {},
            showExpanded: () => {},
            closeExpanded: () => {},
            stateChanged: () => {},
            iconsChanged: () => {},
            error: () => {},
            validateTarget: async target => ({ id: 'a', name: 'A', path: target, kind: 'application' }),
            chooseTarget: async () => [],
            quit: () => {},
            refreshIcons: async () => ({}),
            collectibles,
        });
        await host.initializeCollectibles();
        const draw = await host.drawCollectible();
        await host.equipCollectible(draw.record.themeId);
        assert.equal(host.activeCollectiblePresentation?.theme, draw.record.themeId);

        await host.applyConfiguration({ ...host.snapshot.state.configuration, mascotEnabled: false });
        assert.equal(host.snapshot.state.configuration.mascotEnabled, false);
        assert.equal(host.activeCollectiblePresentation?.theme, draw.record.themeId);
        host.dispose();
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('MascotStore sync validates sha256, caches atomically, handles unchanged/offline/unassigned', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-mascot-store-'));
    const cacheFile = path.join(dir, 'mascots', 'active-mascot.json');
    try {
        const rawPack = makeRawPack();
        const validSha = computeMascotPackSha256(rawPack);
        const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
        let responder: () => Promise<Response> = async () =>
            jsonResponse({ ok: true, assigned: true, sha256: validSha, pack: rawPack });

        const store = new MascotStore(cacheFile, {
            baseUrl: 'https://tcube.gd306.cn/api/manage',
            fetchImpl: async (url, init) => {
                requests.push({
                    url,
                    body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
                });
                return responder();
            },
            nowIso: () => '2026-12-24T12:00:00.000Z',
        });

        // 1. Initial sync downloads and atomically writes active-mascot.json
        const first = await store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.1');
        assert.equal(first.status, 'updated');
        assert.equal(first.error, null);
        assert.equal(first.snapshot.pack?.id, 'capy-tangerine');
        assert.equal(first.snapshot.pack?.sha256, validSha);
        assert.equal(requests[0].url, 'https://tcube.gd306.cn/api/manage/v1/client/mascot');
        assert.deepEqual(requests[0].body, {
            deviceId: 'TC-W-AAAA-BBBB-CCCC-D',
            appVersion: '0.31.3-mascot.1',
            currentSha256: null,
        });
        const cachedRaw = JSON.parse(await readFile(cacheFile, 'utf8'));
        assert.equal(cachedRaw.pack.sha256, validSha);

        // 2. Fresh store instance loads cached pack cleanly offline
        const reloaded = new MascotStore(cacheFile, {
            baseUrl: 'https://tcube.gd306.cn/api/manage',
            fetchImpl: async () => {
                throw new Error('network down');
            },
        });
        const loadedPack = await reloaded.load();
        assert.equal(loadedPack?.id, 'capy-tangerine');
        assert.equal(loadedPack?.sha256, validSha);
        const offline = await reloaded.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.1');
        assert.equal(offline.status, 'offline');
        assert.equal(offline.snapshot.pack?.id, 'capy-tangerine');
        assert.match(offline.error ?? '', /network down/);

        // 3. Unchanged response sends currentSha256 and retains cached pack
        responder = async () => jsonResponse({ ok: true, assigned: true, unchanged: true, sha256: validSha });
        const unchanged = await store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.1');
        assert.equal(unchanged.status, 'unchanged');
        assert.equal(requests[1].body.currentSha256, validSha);
        assert.equal(unchanged.snapshot.pack?.sha256, validSha);

        // 4. Tampered SHA-256 is rejected and preserves previous valid cache
        responder = async () =>
            jsonResponse({
                ok: true,
                assigned: true,
                sha256: '0'.repeat(64),
                pack: makeRawPack({ name: '被篡改的玩偶' }),
            });
        const tampered = await store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.1');
        assert.equal(tampered.status, 'offline');
        assert.match(tampered.error ?? '', /SHA-256/);
        assert.equal(tampered.snapshot.pack?.name, '小橘水豚');

        // 5. Remote HTTP image URLs are rejected
        const badPack = makeRawPack({ poses: { cradle_up: 'https://evil.example/a.png' } });
        responder = async () =>
            jsonResponse({
                ok: true,
                assigned: true,
                sha256: computeMascotPackSha256(badPack),
                pack: badPack,
            });
        const badResult = await store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.1');
        assert.equal(badResult.status, 'offline');
        assert.equal(badResult.snapshot.pack?.name, '小橘水豚');

        // 6. Unassigned removes cached file and hides mascot
        responder = async () => jsonResponse({ ok: true, assigned: false });
        const unassigned = await store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.1');
        assert.equal(unassigned.status, 'unassigned');
        assert.equal(unassigned.snapshot.pack, null);
        await assert.rejects(access(cacheFile));
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('MascotStore accepts Python ASCII-escaped JSON sha256 and pose binary sha256', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-mascot-pysha-'));
    try {
        const rawPack = makeRawPack({ name: '橘子水豚' });
        const sortDeep = (val: unknown): unknown => {
            if (Array.isArray(val)) return val.map(sortDeep);
            if (val && typeof val === 'object') {
                return Object.fromEntries(
                    Object.keys(val as Record<string, unknown>)
                        .sort()
                        .map(k => [k, sortDeep((val as Record<string, unknown>)[k])]),
                );
            }
            return val;
        };
        const pythonJson = JSON.stringify(sortDeep(rawPack)).replace(
            /[\u007f-\uffff]/g,
            ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`,
        );
        const pySha = createHash('sha256').update(pythonJson).digest('hex');

        const store = new MascotStore(path.join(dir, 'active-mascot.json'), {
            baseUrl: 'http://127.0.0.1:8787',
            fetchImpl: async () => jsonResponse({ ok: true, assigned: true, sha256: pySha, pack: rawPack }),
        });
        const res = await store.sync('TC-W-AAAA-BBBB-CCCC-D');
        assert.equal(res.status, 'updated');
        assert.equal(res.snapshot.pack?.name, '橘子水豚');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('MascotStore matches exact device_admin_server.py /v1/client/mascot wire schema and Python float digest', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-mascot-server-wire-'));
    try {
        const assets: Record<MascotPose, string> = {
            cradle_up: PNG_1X1,
            hold_idle: PNG_1X1,
            hold_happy: PNG_1X1,
            head_balance: PNG_1X1,
            peek_edge: PNG_1X1,
            sleepy: PNG_1X1,
        };
        const sortedAssets = Object.fromEntries(Object.keys(assets).sort().map(k => [k, assets[k as MascotPose]]));
        // Exact Python json.dumps(..., ensure_ascii=False, separators=(",", ":"), sort_keys=True) with float(1) -> 1.0
        const serverCanonical = `{"assets":${JSON.stringify(sortedAssets)},"defaultScale":1.0,"layout":{"offsetY":-4},"packId":"capybara-orange","version":"1.0.0"}`;
        const serverSha = createHash('sha256').update(serverCanonical, 'utf8').digest('hex');

        const serverResponse = {
            ok: true,
            assigned: true,
            unchanged: false,
            packId: 'capybara-orange',
            sha256: serverSha,
            pack: {
                schemaVersion: 1,
                packId: 'capybara-orange',
                name: '小橘水豚',
                description: '头顶砂糖橘的桌面小伙伴',
                author: 'T-Cube',
                version: '1.0.0',
                minClientVersion: '0.31.3-mascot.1',
                defaultScale: 1,
                layout: { offsetY: -4 },
                sha256: serverSha,
                assets,
            },
        };

        const store = new MascotStore(path.join(dir, 'active-mascot.json'), {
            baseUrl: 'http://127.0.0.1:8787',
            fetchImpl: async () => jsonResponse(serverResponse),
        });
        const res = await store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.1');
        assert.equal(res.status, 'updated');
        assert.equal(res.error, null);
        assert.equal(res.snapshot.pack?.id, 'capybara-orange');
        assert.equal(res.snapshot.pack?.name, '小橘水豚');
        assert.equal(res.snapshot.pack?.sha256, serverSha);
        assert.equal(res.snapshot.pack?.layout.defaultScale, 1);
        assert.equal(res.snapshot.pack?.layout.offsetY, -4);
        assert.equal(res.snapshot.pack?.poses.head_balance, PNG_1X1);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('computeMascotBounds anchors beneath widget, scales proportionally, and clamps to workArea', () => {
    const workArea: Rect = { x: 0, y: 0, width: 1920, height: 1040 };
    const widget: Rect = { x: 800, y: 400, width: 164, height: 164 };

    const normal = computeMascotBounds(widget, 1, DEFAULT_MASCOT_LAYOUT, workArea);
    assert.equal(normal.width, 176);
    assert.equal(normal.height, 160);
    assert.equal(normal.x, 794); // centered with 164px widget
    assert.ok(normal.y < widget.y + widget.height, 'top edge slightly overlaps cube bottom');
    assert.ok(normal.y > widget.y + widget.height - 40, 'overlap stays subtle');

    const scaled = computeMascotBounds(widget, 1.25, { ...DEFAULT_MASCOT_LAYOUT, defaultScale: 1.1 }, workArea);
    assert.equal(scaled.width, Math.round(176 * 1.25 * 1.1));
    assert.equal(scaled.height, Math.round(160 * 1.25 * 1.1));

    const bottomWidget: Rect = { x: 1850, y: 920, width: 164, height: 164 };
    const clamped = computeMascotBounds(bottomWidget, 1, DEFAULT_MASCOT_LAYOUT, workArea);
    assert.equal(clamped.x, workArea.width - clamped.width);
    assert.equal(clamped.y, workArea.height - clamped.height);
    assert.equal(formatMascotVersion('1.2.0'), 'v1.2.0');
    assert.equal(formatMascotVersion('v2'), 'v2');
    assert.equal(resolveMascotPoseUrl({ ...makeRawPack(), sha256: 'a'.repeat(64), poses: { cradle_up: PNG_1X1 } }, 'sleepy'), PNG_1X1);
});

test('MascotStateMachine drives all 7 interactions and honors reducedMotion and idlePowerSaving', () => {
    // Deterministic random = 0.2 -> poke triggers giggle; auto play alternates toss & head_balance
    const sm = new MascotStateMachine(() => 0.2);

    // 1. Overhead Two-Hand Cradle default
    const cradle = sm.step(16);
    assert.equal(cradle.mode, 'cradle');
    assert.equal(cradle.pose, 'cradle_up');
    assert.equal(cradle.cubeOffsetY, 0);

    // 2. Hover Edge-Peek ducks down and switches to peek_edge
    sm.setEnvironment({ hovered: true });
    const peek = sm.step(200);
    assert.equal(peek.mode, 'peek');
    assert.equal(peek.pose, 'peek_edge');
    assert.ok(peek.translateY > 5);
    assert.equal(peek.cubeOffsetY, 0);
    sm.setEnvironment({ hovered: false });
    const afterPeek = sm.step(30);
    assert.equal(afterPeek.mode, 'cradle');

    // 3. Auto Toss & Catch parabolic upward bounce + hold_happy catch + sparkle particles
    sm.startToss(30);
    sm.step(100); // wind-up (t=100ms)
    sm.step(220); // flight start (t=320ms)
    const apex = sm.step(220); // apex mid-flight (t=540ms, u=0.5)
    assert.equal(apex.mode, 'toss');
    assert.equal(apex.cubeOffsetY, -30);
    let caught: ReturnType<MascotStateMachine['step']> = apex;
    for (let i = 0; i < 6; i++) caught = sm.step(100); // past flightEnd (900ms)
    assert.equal(caught.pose, 'hold_happy');
    assert.equal(caught.cubeOffsetY, 0);
    sm.step(1000); // finish celebrate
    sm.step(100);

    // 4. Head Balance Acrobatics lowers cube (+12), sways, wobbles, tosses back
    sm.startHeadBalance(6000);
    sm.step(200);
    sm.step(200);
    const balancing = sm.step(200);
    assert.equal(balancing.mode, 'head_balance');
    assert.equal(balancing.pose, 'head_balance');
    assert.equal(balancing.cubeOffsetY, 12);
    // Advance to wobble & toss-back
    let wobbleSeen = false;
    for (let t = 0; t < 60; t++) {
        const f = sm.step(120);
        if (Math.abs(f.rotateDeg) > 6.5) wobbleSeen = true;
    }
    assert.equal(wobbleSeen, true);

    // 5. Live Reactions: drag inertia tilt, cube spin wiggle, voice listen & done
    sm.handleEvent({ type: 'drag-motion', vx: 40, vy: 0, dragging: true, timestamp: 1 });
    const dragging = sm.step(16);
    assert.equal(dragging.mode, 'drag');
    assert.ok(Math.abs(dragging.rotateDeg) > 0 && Math.abs(dragging.rotateDeg) <= 14);
    sm.handleEvent({ type: 'drag-end', timestamp: 2 });
    assert.equal(sm.step(16).mode, 'cradle');

    sm.handleEvent({ type: 'cube-spin', dx: 12, dy: 0, timestamp: 3 });
    assert.equal(sm.step(60).mode, 'spin_react');
    for (let i = 0; i < 6; i++) sm.step(100);

    sm.handleEvent({ type: 'voice-listen', active: true, timestamp: 4 });
    const listening = sm.step(16);
    assert.equal(listening.mode, 'voice_listen');
    assert.equal(listening.listeningAura, true);
    assert.ok(listening.particles.some(p => p.symbol === '♪'));
    sm.handleEvent({ type: 'voice-done', timestamp: 5 });
    const cheered = sm.step(16);
    assert.equal(cheered.mode, 'voice_cheer');
    assert.equal(cheered.pose, 'hold_happy');
    assert.ok(cheered.particles.some(p => p.symbol === '✦'));
    for (let i = 0; i < 12; i++) sm.step(100);

    // 6. Direct Poke Easter Egg -> blushing hold_happy + pink hearts
    sm.handleEvent({ type: 'poke', timestamp: 6 });
    const poked = sm.step(16);
    assert.equal(poked.mode, 'poke_giggle');
    assert.equal(poked.pose, 'hold_happy');
    assert.equal(poked.blush, true);
    assert.ok(poked.particles.some(p => p.symbol === '♥'));
    for (let i = 0; i < 14; i++) sm.step(100);

    // 7. Idle Sleepy Mode after 75s + instant wake hop on hover
    sm.setEnvironment({ idlePowerSaving: true });
    // Advance 76s in 250ms chunks (idlePowerSaving pauses auto toss/balance, still tracks idle timeout)
    for (let elapsed = 0; elapsed < MASCOT_SLEEPY_TIMEOUT_MS + 1000; elapsed += 250) {
        sm.step(250);
    }
    const sleepy = sm.step(16);
    assert.equal(sleepy.mode, 'sleepy');
    assert.equal(sleepy.pose, 'sleepy');
    sm.setEnvironment({ hovered: true, idlePowerSaving: false });
    const woke = sm.step(16);
    assert.equal(woke.mode, 'peek');
    assert.ok(woke.particles.some(p => p.symbol === '!'));

    // Reduced motion suppresses transforms, particles, and cube offsets
    sm.setEnvironment({ hovered: false, reducedMotion: true });
    sm.startToss(30);
    const reduced = sm.step(100);
    assert.equal(reduced.cubeOffsetX, 0);
    assert.equal(reduced.cubeOffsetY, 0);
    assert.equal(reduced.rotateDeg, 0);
    assert.equal(reduced.scaleX, 1);
    assert.equal(reduced.scaleY, 1);
    assert.equal(MASCOT_POSES.length, 6);
});

test('IPC authorizes mascot role and LauncherHost wires mascot drag, poke, right-click, and safe cube offset', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-mascot-host-'));
    try {
        const store = new ConfigurationStore(path.join(dir, 'configuration.json'));
        await store.load();
        await store.update(c => {
            c.hover.isEnabled = false;
            c.hover.delaySeconds = 0;
        });
        let pointer = { x: 200, y: 300 };
        const input = { available: true, controlHeld: false, primaryDown: false, secondaryDown: false };
        const interactions: MascotInteractionEvent[] = [];
        const offsets: Array<{ dx: number; dy: number }> = [];
        let settingsOpened = 0;
        let expandedOpened = 0;

        const host = new LauncherHost(store, {
            platform: 'win32',
            cursor: () => pointer,
            input: () => input,
            screens: () => [{ x: 0, y: 0, width: 1920, height: 1080 }],
            setFrame: () => {},
            setVisible: () => {},
            openPath: async () => '',
            openExternal: async () => {},
            showSettings: () => { settingsOpened++; },
            showExpanded: () => { expandedOpened++; },
            closeExpanded: () => {},
            stateChanged: () => {},
            iconsChanged: () => {},
            error: () => {},
            validateTarget: async target => ({ id: 'a', name: 'A', path: target, kind: 'application' }),
            chooseTarget: async () => [],
            quit: () => {},
            refreshIcons: async () => ({}),
            mascotInteraction: event => { interactions.push(event); },
            setMascotCubeOffset: offset => { offsets.push(offset); },
        } as HostServices);

        const handlers = new Map<string, (event: any, payload?: unknown) => Promise<unknown>>();
        registerIPC(
            { handle: (name: string, fn: any) => handlers.set(name, fn) },
            host,
            sender => (sender.id === 1 ? 'widget' : sender.id === 2 ? 'mascot' : sender.id === 3 ? 'settings' : null),
        );
        const frame = {};
        const event = (id: number) => ({ sender: { id, mainFrame: frame }, senderFrame: frame });

        // Role authorization checks
        await assert.rejects(handlers.get(CHANNELS.syncMascot)!(event(1)), /authorized/);
        await assert.rejects(handlers.get(CHANNELS.syncMascot)!(event(2)), /authorized/);
        await assert.rejects(handlers.get(CHANNELS.applyConfiguration)!(event(2), defaultConfiguration()), /authorized/);
        await assert.rejects(handlers.get(CHANNELS.setMascotCubeOffset)!(event(1), { dy: -20 }), /authorized/);
        await assert.rejects(handlers.get(CHANNELS.setMascotCubeOffset)!(event(2), { dy: -200 }), /Invalid/);

        // Transient cube bounce offset works without mutating restingFrame or saving windowPosition
        const initialResting = host.geometry.restingFrame;
        await handlers.get(CHANNELS.setMascotCubeOffset)!(event(2), { dy: -28, dx: 2 });
        assert.deepEqual(offsets.at(-1), { dx: 2, dy: -28 });
        assert.deepEqual(host.geometry.restingFrame, initialResting);
        assert.equal(store.snapshot.windowPosition, null);

        // Stationary left-click on mascot emits poke (resets offset, does not open expanded face)
        const pokeId = (await handlers.get(CHANNELS.beginMascotPointer)!(event(2), 0)) as number;
        assert.deepEqual(offsets.at(-1), { dx: 0, dy: 0 });
        await handlers.get(CHANNELS.endMascotPointer)!(event(2), { gestureId: pokeId, button: 0 });
        assert.equal(expandedOpened, 0);
        assert.equal(interactions.at(-1)?.type, 'poke');

        // Right-click on mascot opens Settings
        const rightId = (await handlers.get(CHANNELS.beginMascotPointer)!(event(2), 2)) as number;
        await handlers.get(CHANNELS.endMascotPointer)!(event(2), { gestureId: rightId, button: 2 });
        assert.equal(settingsOpened, 1);

        // Left-drag on mascot moves the widget pair, emits drag-motion & drag-end, and saves position
        const dragId = (await handlers.get(CHANNELS.beginMascotPointer)!(event(2), 0)) as number;
        pointer = { x: 240, y: 350 };
        host.poll();
        assert.ok(interactions.some(e => e.type === 'drag-motion'));
        await handlers.get(CHANNELS.endMascotPointer)!(event(2), { gestureId: dragId, button: 0 });
        await host.whenIdle();
        assert.equal(interactions.at(-1)?.type, 'drag-end');
        assert.deepEqual(store.snapshot.windowPosition, { x: initialResting.x + 40, y: initialResting.y + 50 });

        // Widget wheel spin notification forwards cube-spin to mascot
        await handlers.get(CHANNELS.notifyMascotCubeSpin)!(event(1), { dx: 10, dy: 0 });
        assert.equal(interactions.at(-1)?.type, 'cube-spin');

        host.dispose();
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
