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
    computeMascotEdgePeekBounds,
    computeMascotMenuSide,
    DEFAULT_MASCOT_LAYOUT,
    formatMascotVersion,
    MASCOT_BASE_HEIGHT,
    MASCOT_BASE_WIDTH,
    MASCOT_CHASE_SURPRISE_MS,
    MASCOT_DANCE_DURATION_MS,
    MASCOT_EDGE_PEEK_HEIGHT,
    MASCOT_EDGE_PEEK_WIDTH,
    MASCOT_POSES,
    MASCOT_SLEEPY_TIMEOUT_MS,
    MascotChaseController,
    MascotStateMachine,
    resolveMascotPoseUrl,
    type MascotInteractionEvent,
    type MascotPose,
} from '../src/shared/mascot';
import type { Rect } from '../src/shared/contracts';

const PNG_1X1 =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';

const PNG_ALT_A =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPgPAAEDAQAIicLsAAAAASUVORK5CYII=';

const PNG_ALT_B =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==';

function makeRawPack(overrides: Record<string, unknown> = {}) {
    const poses: Partial<Record<MascotPose, string>> = {
        stand_idle: PNG_1X1,
        stand_blink: PNG_ALT_A,
        run_right: PNG_ALT_B,
        dance_a: PNG_ALT_A,
        dance_b: PNG_ALT_B,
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

        const first = await store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.2');
        assert.equal(first.status, 'updated');
        assert.equal(first.error, null);
        assert.equal(first.snapshot.pack?.id, 'capy-tangerine');
        assert.equal(first.snapshot.pack?.sha256, validSha);
        assert.equal(requests[0].url, 'https://tcube.gd306.cn/api/manage/v1/client/mascot');
        assert.deepEqual(requests[0].body, {
            deviceId: 'TC-W-AAAA-BBBB-CCCC-D',
            appVersion: '0.31.3-mascot.2',
            currentSha256: null,
        });
        const cachedRaw = JSON.parse(await readFile(cacheFile, 'utf8'));
        assert.equal(cachedRaw.pack.sha256, validSha);

        const reloaded = new MascotStore(cacheFile, {
            baseUrl: 'https://tcube.gd306.cn/api/manage',
            fetchImpl: async () => {
                throw new Error('network down');
            },
        });
        const loadedPack = await reloaded.load();
        assert.equal(loadedPack?.id, 'capy-tangerine');
        assert.equal(loadedPack?.sha256, validSha);
        const offline = await reloaded.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.2');
        assert.equal(offline.status, 'offline');
        assert.equal(offline.snapshot.pack?.id, 'capy-tangerine');
        assert.match(offline.error ?? '', /network down/);

        responder = async () => jsonResponse({ ok: true, assigned: true, unchanged: true, sha256: validSha });
        const unchanged = await store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.2');
        assert.equal(unchanged.status, 'unchanged');
        assert.equal(requests[1].body.currentSha256, validSha);
        assert.equal(unchanged.snapshot.pack?.sha256, validSha);

        responder = async () =>
            jsonResponse({
                ok: true,
                assigned: true,
                sha256: '0'.repeat(64),
                pack: makeRawPack({ name: '被篡改的玩偶' }),
            });
        const tampered = await store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.2');
        assert.equal(tampered.status, 'offline');
        assert.match(tampered.error ?? '', /SHA-256/);
        assert.equal(tampered.snapshot.pack?.name, '小橘水豚');

        const badPack = makeRawPack({ poses: { cradle_up: 'https://evil.example/a.png' } });
        responder = async () =>
            jsonResponse({
                ok: true,
                assigned: true,
                sha256: computeMascotPackSha256(badPack),
                pack: badPack,
            });
        const badResult = await store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.2');
        assert.equal(badResult.status, 'offline');
        assert.equal(badResult.snapshot.pack?.name, '小橘水豚');

        responder = async () => jsonResponse({ ok: true, assigned: false });
        const unassigned = await store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.2');
        assert.equal(unassigned.status, 'unassigned');
        assert.equal(unassigned.snapshot.pack, null);
        await assert.rejects(access(cacheFile));
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('MascotStore extracts admin layout anchors, derives offsetY when omitted, and respects explicit offsetY', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-mascot-layout-sync-'));
    try {
        // 1. Derive offsetY from layout.anchors.cradle_up.cubeOffsetY relative to -0.44
        const anchorPack = makeRawPack({
            defaultScale: 1.25,
            layout: {
                mascotWidthRatio: 0.85,
                offsetX: 14,
                anchors: {
                    cradle_up: { cubeOffsetX: 0, cubeOffsetY: -0.24, mascotOffsetX: 0, mascotOffsetY: 0.42 },
                },
            },
        });
        const anchorSha = computeMascotPackSha256(anchorPack);
        const store = new MascotStore(path.join(dir, 'active-mascot.json'), {
            baseUrl: 'http://127.0.0.1:8787',
            fetchImpl: async () => jsonResponse({ ok: true, assigned: true, sha256: anchorSha, pack: anchorPack }),
        });

        const first = await store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.2');
        assert.equal(first.status, 'updated');
        assert.equal(first.snapshot.pack?.layout.defaultScale, 1.25);
        assert.equal(first.snapshot.pack?.layout.offsetX, 14);
        assert.equal(first.snapshot.pack?.layout.offsetY, Math.round((-0.24 - -0.44) * 120)); // +24
        assert.equal(first.snapshot.pack?.layout.mascotWidthRatio, 0.85);
        assert.equal(first.snapshot.pack?.layout.anchors?.cradle_up?.cubeOffsetY, -0.24);

        // 2. Prefer stand_idle anchor over cradle_up when both exist
        const standAnchorPack = makeRawPack({
            defaultScale: 1.1,
            layout: {
                anchors: {
                    stand_idle: { cubeOffsetY: -0.64 },
                    cradle_up: { cubeOffsetY: -0.24 },
                },
            },
        });
        const standSha = computeMascotPackSha256(standAnchorPack);
        const store2 = new MascotStore(path.join(dir, 'active-mascot-2.json'), {
            baseUrl: 'http://127.0.0.1:8787',
            fetchImpl: async () => jsonResponse({ ok: true, assigned: true, sha256: standSha, pack: standAnchorPack }),
        });
        const second = await store2.sync('TC-W-AAAA-BBBB-CCCC-D');
        assert.equal(second.status, 'updated');
        assert.equal(second.snapshot.pack?.layout.offsetY, Math.round((-0.64 - -0.44) * 120)); // -24

        // 3. Explicit layout.offsetY takes precedence over anchors
        const explicitPack = makeRawPack({
            defaultScale: 0.9,
            layout: {
                offsetY: -18,
                anchors: {
                    stand_idle: { cubeOffsetY: -0.24 },
                },
            },
        });
        const explicitSha = computeMascotPackSha256(explicitPack);
        const store3 = new MascotStore(path.join(dir, 'active-mascot-3.json'), {
            baseUrl: 'http://127.0.0.1:8787',
            fetchImpl: async () => jsonResponse({ ok: true, assigned: true, sha256: explicitSha, pack: explicitPack }),
        });
        const third = await store3.sync('TC-W-AAAA-BBBB-CCCC-D');
        assert.equal(third.status, 'updated');
        assert.equal(third.snapshot.pack?.layout.offsetY, -18);
        assert.equal(third.snapshot.pack?.layout.defaultScale, 0.9);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('MascotStore matches exact device_admin_server.py /v1/client/mascot wire schema and Python float digest', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-mascot-server-wire-'));
    try {
        const assets: Partial<Record<MascotPose, string>> = {
            cradle_up: PNG_1X1,
            hold_idle: PNG_1X1,
            hold_happy: PNG_1X1,
            head_balance: PNG_1X1,
            peek_edge: PNG_1X1,
            sleepy: PNG_1X1,
        };
        const sortedAssets = Object.fromEntries(Object.keys(assets).sort().map(k => [k, assets[k as MascotPose]]));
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
        const res = await store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.2');
        assert.equal(res.status, 'updated');
        assert.equal(res.error, null);
        assert.equal(res.snapshot.pack?.id, 'capybara-orange');
        assert.equal(res.snapshot.pack?.layout.offsetY, -4);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('resolveMascotPoseUrl preserves backward-compatible fallbacks for legacy 6-pose packs', () => {
    const legacyPack = {
        id: 'legacy',
        name: 'Legacy 6-Pose',
        sha256: 'a'.repeat(64),
        layout: { ...DEFAULT_MASCOT_LAYOUT },
        poses: {
            cradle_up: 'data:image/png;base64,cradle',
            hold_idle: 'data:image/png;base64,hold_idle',
            hold_happy: 'data:image/png;base64,hold_happy',
            peek_edge: 'data:image/png;base64,peek_edge',
            head_balance: 'data:image/png;base64,head_balance',
            sleepy: 'data:image/png;base64,sleepy',
        },
    };
    assert.equal(resolveMascotPoseUrl(legacyPack, 'stand_idle'), 'data:image/png;base64,hold_idle');
    assert.equal(resolveMascotPoseUrl(legacyPack, 'stand_blink'), 'data:image/png;base64,sleepy');
    assert.equal(resolveMascotPoseUrl(legacyPack, 'run_right'), 'data:image/png;base64,hold_idle');
    assert.equal(resolveMascotPoseUrl(legacyPack, 'dance_a'), 'data:image/png;base64,hold_happy');
    assert.equal(resolveMascotPoseUrl(legacyPack, 'dance_b'), 'data:image/png;base64,head_balance');
    assert.equal(MASCOT_POSES.length, 11);
});

test('computeMascotBounds centers widened gutter window under cube, computes menuSide, and edge-peek bounds', () => {
    const workArea: Rect = { x: 0, y: 0, width: 1920, height: 1040 };
    const widget: Rect = { x: 800, y: 400, width: 164, height: 164 };

    const normal = computeMascotBounds(widget, 1, DEFAULT_MASCOT_LAYOUT, workArea);
    assert.equal(normal.width, MASCOT_BASE_WIDTH);
    assert.equal(normal.height, MASCOT_BASE_HEIGHT);
    // Sprite center (normal.x + normal.width/2) aligns directly with widget center (widget.x + widget.width/2)
    assert.equal(normal.x + normal.width / 2, widget.x + widget.width / 2);
    assert.ok(normal.y < widget.y + widget.height, 'top edge slightly overlaps cube bottom');
    assert.equal(computeMascotMenuSide(normal, workArea), 'right');

    const scaled = computeMascotBounds(widget, 1.25, { ...DEFAULT_MASCOT_LAYOUT, defaultScale: 1.1, offsetY: 20 }, workArea);
    assert.equal(scaled.width, Math.round(MASCOT_BASE_WIDTH * 1.25 * 1.1));
    assert.equal(scaled.height, Math.round(MASCOT_BASE_HEIGHT * 1.25 * 1.1));
    assert.ok(scaled.y > normal.y, 'positive offsetY moves mascot downward');

    const rightWidget: Rect = { x: 1850, y: 920, width: 164, height: 164 };
    const clamped = computeMascotBounds(rightWidget, 1, DEFAULT_MASCOT_LAYOUT, workArea);
    assert.equal(clamped.x, workArea.width - clamped.width);
    assert.equal(clamped.y, workArea.height - clamped.height);
    assert.equal(computeMascotMenuSide(clamped, workArea), 'left');

    // Edge-collapse peeking bounds on left and right edges
    const leftHandle: Rect = { x: 0, y: 420, width: 10, height: 56 };
    const leftPeek = computeMascotEdgePeekBounds(leftHandle, 'left', 1, DEFAULT_MASCOT_LAYOUT, workArea);
    assert.equal(leftPeek.x, workArea.x);
    assert.equal(leftPeek.width, MASCOT_EDGE_PEEK_WIDTH);
    assert.equal(leftPeek.height, MASCOT_EDGE_PEEK_HEIGHT);
    assert.equal(Math.round(leftPeek.y + leftPeek.height / 2), Math.round(leftHandle.y + leftHandle.height / 2));

    const rightHandle: Rect = { x: 1910, y: 420, width: 10, height: 56 };
    const rightPeek = computeMascotEdgePeekBounds(rightHandle, 'right', 1, DEFAULT_MASCOT_LAYOUT, workArea);
    assert.equal(rightPeek.x, workArea.x + workArea.width - rightPeek.width);
    assert.equal(formatMascotVersion('1.2.0'), 'v1.2.0');
});

test('MascotStateMachine defaults to relaxed stand with natural blinking and occasional stroll', () => {
    // random() = 0.1 -> triggers double-blink (< 0.22) and short blink/stroll delays
    const sm = new MascotStateMachine(() => 0.1);

    const initial = sm.step(16);
    assert.equal(initial.mode, 'stand');
    assert.equal(initial.pose, 'stand_idle');
    assert.equal(initial.cubeOffsetY, 0);

    // Advance past blink countdown (2.4s + 0.1 * 2.4s = 2640ms) to verify blinking & double-blink
    let blinkCount = 0;
    let wasBlinking = false;
    for (let t = 0; t < 3500; t += 40) {
        const f = sm.step(40);
        const isBlink = f.pose === 'stand_blink';
        if (isBlink && !wasBlinking) blinkCount++;
        wasBlinking = isBlink;
    }
    assert.ok(blinkCount >= 2, `expected double-blink, got ${blinkCount} blinks`);

    // Advance until stroll triggers (~13s total from start)
    let sawStroll = false;
    let sawSidewaysOffset = false;
    let sawDustOrSparkle = false;
    for (let t = 0; t < 14_000; t += 100) {
        const f = sm.step(100);
        if (f.mode === 'stroll') {
            sawStroll = true;
            if (Math.abs(f.translateX) >= 5) sawSidewaysOffset = true;
            if (f.particles.some(p => p.kind === 'dust' || p.kind === 'sparkle')) sawDustOrSparkle = true;
        }
    }
    assert.equal(sawStroll, true);
    assert.equal(sawSidewaysOffset, true);
    assert.equal(sawDustOrSparkle, true);
});

test('MascotStateMachine drives 4-phase disco dance with cube sync, spin illusion, and finale hearts', () => {
    const sm = new MascotStateMachine(() => 0.3);
    sm.triggerAction('dance');

    let sawPhase1Note = false;
    let sawPhase2CubeBounce = false;
    let sawPhase2CubeSway = false;
    let sawPhase3Spin = false;
    let sawPhase4Finale = false;
    let sawPhase4Heart = false;

    for (let elapsed = 50; elapsed <= MASCOT_DANCE_DURATION_MS + 300; elapsed += 50) {
        const f = sm.step(50);
        if (elapsed < 1700 && f.particles.some(p => p.symbol === '♪')) sawPhase1Note = true;
        if (elapsed >= 1700 && elapsed < 3400) {
            if (f.cubeOffsetY <= -8) sawPhase2CubeBounce = true;
            if (Math.abs(f.cubeOffsetX) >= 6) sawPhase2CubeSway = true;
        }
        if (elapsed >= 3400 && elapsed < 5000 && f.scaleX < 0) sawPhase3Spin = true;
        if (elapsed >= 5000 && elapsed < MASCOT_DANCE_DURATION_MS) {
            if (f.pose === 'hold_happy' && f.blush) sawPhase4Finale = true;
            if (f.particles.some(p => p.symbol === '♥')) sawPhase4Heart = true;
        }
    }

    assert.equal(sawPhase1Note, true);
    assert.equal(sawPhase2CubeBounce, true);
    assert.equal(sawPhase2CubeSway, true);
    assert.equal(sawPhase3Spin, true);
    assert.equal(sawPhase4Finale, true);
    assert.equal(sawPhase4Heart, true);
    assert.equal(sm.currentMode, 'stand');
});

test('MascotStateMachine supports hover quick-actions, edge-peek mode, chase reactions, and reducedMotion', () => {
    const sm = new MascotStateMachine(() => 0.2);

    // Quick-action: poke_giggle
    sm.triggerAction('poke_giggle');
    const giggle = sm.step(16);
    assert.equal(giggle.mode, 'poke_giggle');
    assert.equal(giggle.pose, 'hold_happy');
    assert.equal(giggle.blush, true);
    assert.ok(giggle.particles.some(p => p.symbol === '♥'));

    // Quick-action: sleep_toggle -> sleepy -> wake
    sm.triggerAction('sleep_toggle');
    assert.equal(sm.step(16).mode, 'sleepy');
    sm.triggerAction('sleep_toggle');
    const woke = sm.step(16);
    assert.equal(woke.mode, 'stand');
    assert.ok(woke.particles.some(p => p.symbol === '!'));

    // Quick-action: toss & head_balance
    sm.triggerAction('toss');
    assert.equal(sm.step(16).mode, 'toss');
    sm.triggerAction('head_balance');
    assert.equal(sm.step(16).mode, 'head_balance');

    // Chase mode: surprised -> running with dust -> arrived cheer -> stand
    sm.handleEvent({ type: 'chase', active: true, phase: 'surprised', dirX: -1, progress: 0, timestamp: 10 });
    const surprised = sm.step(50);
    assert.equal(surprised.mode, 'chase');
    assert.ok(surprised.scaleX < 0);
    assert.ok(surprised.particles.some(p => p.symbol === '!'));

    sm.handleEvent({ type: 'chase', active: true, phase: 'running', dirX: 1, progress: 0.3, timestamp: 250 });
    let sawRunningDust = false;
    let sawRunPose = false;
    for (let i = 0; i < 6; i++) {
        const f = sm.step(60);
        if (f.pose === 'run_right') sawRunPose = true;
        if (f.particles.some(p => p.kind === 'dust' || p.kind === 'sparkle')) sawRunningDust = true;
    }
    assert.equal(sawRunPose, true);
    assert.equal(sawRunningDust, true);

    sm.handleEvent({ type: 'chase', active: false, arrived: true, dirX: 1, progress: 1, timestamp: 900 });
    const arrived = sm.step(50);
    assert.equal(arrived.mode, 'chase');
    assert.equal(arrived.pose, 'hold_happy');
    assert.equal(arrived.blush, true);
    assert.ok(arrived.particles.some(p => p.symbol === '✦'));
    for (let i = 0; i < 10; i++) sm.step(100);
    assert.equal(sm.currentMode, 'stand');

    // Edge-collapse peeking: left (+22°) and right (-22° mirrored) + blinking
    sm.handleEvent({ type: 'edge-peek', edge: 'left', timestamp: 1000 });
    const peekLeft = sm.step(16);
    assert.equal(peekLeft.mode, 'edge_peek');
    assert.equal(peekLeft.pose, 'peek_edge');
    assert.equal(peekLeft.scaleX, 1);
    assert.ok(peekLeft.rotateDeg > 18 && peekLeft.rotateDeg < 26);

    sm.handleEvent({ type: 'edge-peek', edge: 'right', timestamp: 1100 });
    const peekRight = sm.step(16);
    assert.equal(peekRight.mode, 'edge_peek');
    assert.equal(peekRight.scaleX, -1);
    assert.ok(peekRight.rotateDeg < -18 && peekRight.rotateDeg > -26);

    sm.handleEvent({ type: 'edge-peek', edge: null, timestamp: 1200 });
    assert.equal(sm.step(16).mode, 'stand');

    // Idle sleepy timeout after 75s
    sm.setEnvironment({ idlePowerSaving: true });
    for (let elapsed = 0; elapsed < MASCOT_SLEEPY_TIMEOUT_MS + 1000; elapsed += 250) {
        sm.step(250);
    }
    assert.equal(sm.step(16).mode, 'sleepy');

    // Reduced motion suppresses cube offsets and motion
    sm.setEnvironment({ idlePowerSaving: false, reducedMotion: true });
    sm.handleEvent({ type: 'wake', timestamp: 2000 });
    sm.startToss(30);
    const reduced = sm.step(100);
    assert.equal(reduced.cubeOffsetX, 0);
    assert.equal(reduced.cubeOffsetY, 0);
    assert.equal(reduced.rotateDeg, 0);
});

test('MascotChaseController waits for threshold, runs surprised->running->arrived, and retargets seamlessly mid-chase', () => {
    const chase = new MascotChaseController();
    const start: Rect = { x: 100, y: 200, width: 268, height: 160 };

    // Small movement (< 36px) mid-drag does not start chase
    const smallTarget: Rect = { x: 120, y: 210, width: 268, height: 160 };
    assert.equal(chase.startOrRetarget(start, smallTarget, 0, false), null);
    assert.equal(chase.isActive, false);

    // Larger movement (>= 36px) triggers surprised phase facing right
    const target1: Rect = { x: 500, y: 200, width: 268, height: 160 };
    const startEvent = chase.startOrRetarget(start, target1, 100, false);
    assert.equal(startEvent?.phase, 'surprised');
    assert.equal(startEvent?.dirX, 1);
    assert.equal(chase.currentPhase, 'surprised');

    // Still surprised before 220ms
    const stillSurprised = chase.step(120, 220);
    assert.equal(stillSurprised.phase, 'surprised');
    assert.equal(stillSurprised.bounds.x, 100);

    // Crosses 220ms -> starts running
    const beginRun = chase.step(MASCOT_CHASE_SURPRISE_MS, 440);
    assert.equal(beginRun.phase, 'running');
    assert.equal(beginRun.event?.phase, 'running');

    // Advance partway across the screen
    const midRun = chase.step(300, 740);
    assert.equal(midRun.phase, 'running');
    assert.ok(midRun.bounds.x > 150 && midRun.bounds.x < 500);

    // Retarget mid-chase to the LEFT without teleporting!
    const midX = midRun.bounds.x;
    const target2: Rect = { x: 50, y: 300, width: 268, height: 160 };
    const retargetEvent = chase.startOrRetarget(midRun.bounds, target2, 740, false);
    assert.equal(retargetEvent?.phase, 'running');
    assert.equal(retargetEvent?.dirX, -1);
    assert.equal(chase.bounds?.x, midX, 'mid-chase retarget must not teleport');

    // Step until arrival
    let finalStep = midRun;
    for (let i = 0; i < 40 && chase.isActive; i++) {
        finalStep = chase.step(64, 800 + i * 64);
    }
    assert.equal(finalStep.phase, 'arrived');
    assert.equal(finalStep.event?.arrived, true);
    assert.deepEqual(finalStep.bounds, target2);
    assert.equal(chase.isActive, false);
});

test('IPC authorizes mascot role, decouples widget drag from mascot drag, and wires edge-peek restore', async () => {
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
        let widgetDragEnds = 0;
        let edgeRestores = 0;
        let settingsOpened = 0;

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
            showExpanded: () => {},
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
            onWidgetDragEnd: () => { widgetDragEnds++; },
            restoreFromMascotEdgePeek: () => { edgeRestores++; },
        } as HostServices);

        const handlers = new Map<string, (event: any, payload?: unknown) => Promise<unknown>>();
        registerIPC(
            { handle: (name: string, fn: any) => handlers.set(name, fn) },
            host,
            sender => (sender.id === 1 ? 'widget' : sender.id === 2 ? 'mascot' : sender.id === 3 ? 'settings' : null),
        );
        const frame = {};
        const event = (id: number) => ({ sender: { id, mainFrame: frame }, senderFrame: frame });

        // Authorization checks including restoreFromMascotEdgePeek
        await assert.rejects(handlers.get(CHANNELS.syncMascot)!(event(1)), /authorized/);
        await assert.rejects(handlers.get(CHANNELS.restoreFromMascotEdgePeek)!(event(1)), /authorized/);
        await assert.rejects(handlers.get(CHANNELS.restoreFromMascotEdgePeek)!(event(3)), /authorized/);
        await handlers.get(CHANNELS.restoreFromMascotEdgePeek)!(event(2));
        assert.equal(edgeRestores, 1);

        // Left-dragging the WIDGET directly reports activeDragSource='widget', does NOT emit drag-motion to mascot, and calls onWidgetDragEnd
        const widgetDragId = (await handlers.get(CHANNELS.beginPointer)!(event(1), 0)) as number;
        pointer = { x: 340, y: 360 };
        host.poll();
        assert.equal(host.activeDragSource, 'widget');
        assert.equal(interactions.some(e => e.type === 'drag-motion'), false);
        await handlers.get(CHANNELS.endPointer)!(event(1), { gestureId: widgetDragId, button: 0, hit: null });
        await host.whenIdle();
        assert.equal(widgetDragEnds, 1);
        assert.equal(host.activeDragSource, null);

        // Left-dragging the MASCOT directly reports activeDragSource='mascot' and emits drag-motion & drag-end
        const mascotDragId = (await handlers.get(CHANNELS.beginMascotPointer)!(event(2), 0)) as number;
        pointer = { x: 390, y: 410 };
        host.poll();
        assert.equal(host.activeDragSource, 'mascot');
        assert.equal(interactions.some(e => e.type === 'drag-motion'), true);
        await handlers.get(CHANNELS.endMascotPointer)!(event(2), { gestureId: mascotDragId, button: 0 });
        await host.whenIdle();
        assert.equal(interactions.at(-1)?.type, 'drag-end');

        // Right-click on mascot still opens settings
        const rightId = (await handlers.get(CHANNELS.beginMascotPointer)!(event(2), 2)) as number;
        await handlers.get(CHANNELS.endMascotPointer)!(event(2), { gestureId: rightId, button: 2 });
        assert.equal(settingsOpened, 1);

        host.dispose();
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
