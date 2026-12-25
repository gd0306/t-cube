import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultConfiguration, normalizeConfiguration } from '../src/core/configuration';
import { ConfigurationStore } from '../src/core/store';
import { LauncherHost, type HostServices } from '../src/main/application';
import { CollectibleStore } from '../src/main/collectible-store';
import { CHANNELS, registerIPC } from '../src/main/ipc';
import { computeMascotPackSha256, MascotStore } from '../src/main/mascot-store';
import {
    applyMascotCubeOffsetToFrame,
    clampMascotCubeOffset,
    computeMascotBounds,
    computeMascotEdgePeekBounds,
    computeMascotMenuBounds,
    computeMascotMenuSide,
    DEFAULT_MASCOT_LAYOUT,
    formatMascotVersion,
    MASCOT_BASE_HEIGHT,
    MASCOT_BASE_WIDTH,
    MASCOT_CHASE_SURPRISE_MS,
    MASCOT_DANCE_DURATION_MS,
    MASCOT_DRIBBLE_DURATION_MS,
    MASCOT_EDGE_PEEK_HEIGHT,
    MASCOT_EDGE_PEEK_WIDTH,
    MASCOT_MAX_OFFSET_DX,
    MASCOT_MAX_OFFSET_DY,
    MASCOT_MENU_GAP,
    MASCOT_MENU_HEIGHT,
    MASCOT_MENU_WIDTH,
    MASCOT_MIN_OFFSET_DX,
    MASCOT_MIN_OFFSET_DY,
    MASCOT_POSES,
    MASCOT_SLEEPY_TIMEOUT_MS,
    MascotChaseController,
    MascotStateMachine,
    resolveMascotPoseUrl,
    resolveMascotSpriteUrl,
    type MascotInteractionEvent,
    type MascotPack,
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
            cachedDigests: {},
        });
        const cachedRaw = JSON.parse(await readFile(cacheFile, 'utf8'));
        assert.equal(cachedRaw.version, 2);
        assert.equal(cachedRaw.activePackId, 'capy-tangerine');
        assert.equal(cachedRaw.packs[0].sha256, validSha);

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
    assert.equal(resolveMascotPoseUrl(legacyPack, 'dribble'), 'data:image/png;base64,hold_happy');
    assert.equal(resolveMascotPoseUrl(legacyPack, 'dance_a'), 'data:image/png;base64,hold_happy');
    assert.equal(resolveMascotPoseUrl(legacyPack, 'dance_b'), 'data:image/png;base64,head_balance');
    assert.equal(MASCOT_POSES.length, 12);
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
    assert.equal(scaled.width, Math.round((MASCOT_BASE_WIDTH * 1.25 * 1.1) / 2) * 2);
    assert.equal(scaled.height, Math.round((MASCOT_BASE_HEIGHT * 1.25 * 1.1) / 2) * 2);
    assert.ok(scaled.y > normal.y, 'positive offsetY moves mascot downward');

    const small = computeMascotBounds(widget, 0.65, DEFAULT_MASCOT_LAYOUT, workArea);
    assert.equal(small.width, Math.round((MASCOT_BASE_WIDTH * 0.65) / 2) * 2);
    assert.equal(small.height, Math.round((MASCOT_BASE_HEIGHT * 0.65) / 2) * 2);
    assert.equal(small.x + small.width / 2, widget.x + widget.width / 2);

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
        let mascotMenuOpened = 0;
        let mascotMenuClosed = 0;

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
            openMascotMenu: () => { mascotMenuOpened++; },
            closeMascotMenu: () => { mascotMenuClosed++; },
        } as HostServices);

        const handlers = new Map<string, (event: any, payload?: unknown) => Promise<unknown>>();
        registerIPC(
            { handle: (name: string, fn: any) => handlers.set(name, fn) },
            host,
            sender =>
                sender.id === 1
                    ? 'widget'
                    : sender.id === 2
                      ? 'mascot'
                      : sender.id === 3
                        ? 'settings'
                        : sender.id === 4
                          ? 'mascot-menu'
                          : null,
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

        // Right-click on mascot opens dedicated speech-bubble menu (not settings)
        const rightId = (await handlers.get(CHANNELS.beginMascotPointer)!(event(2), 2)) as number;
        await handlers.get(CHANNELS.endMascotPointer)!(event(2), { gestureId: rightId, button: 2 });
        assert.equal(mascotMenuOpened, 1);
        assert.equal(settingsOpened, 0);

        // Right-click on cube widget still opens settings directly
        const widgetRightId = (await handlers.get(CHANNELS.beginPointer)!(event(1), 2)) as number;
        await handlers.get(CHANNELS.endPointer)!(event(1), { gestureId: widgetRightId, button: 2, hit: null });
        assert.equal(settingsOpened, 1);
        assert.equal(mascotMenuOpened, 1);

        // Mascot menu IPC authorization: only mascot-menu role (id=4) may trigger or close
        await assert.rejects(handlers.get(CHANNELS.triggerMascotAction)!(event(1), 'dribble'), /authorized/);
        await assert.rejects(handlers.get(CHANNELS.triggerMascotAction)!(event(2), 'dribble'), /authorized/);
        await assert.rejects(handlers.get(CHANNELS.triggerMascotAction)!(event(3), 'dribble'), /authorized/);
        await assert.rejects(handlers.get(CHANNELS.closeMascotMenu)!(event(2)), /authorized/);
        await assert.rejects(handlers.get(CHANNELS.triggerMascotAction)!(event(4), 'unknown_action'), /Invalid request/);

        // All 6 interactive bubble actions route quick-action events and close the menu
        const prevClosed = mascotMenuClosed;
        const quickActions = ['dribble', 'dance', 'toss', 'head_balance', 'poke', 'toggle_sleep'] as const;
        for (const action of quickActions) {
            await handlers.get(CHANNELS.triggerMascotAction)!(event(4), action);
            assert.deepEqual(interactions.at(-1), {
                type: 'quick-action',
                action,
                timestamp: interactions.at(-1)!.timestamp,
            });
        }
        assert.equal(mascotMenuClosed, prevClosed + quickActions.length);
        assert.equal(host.isMascotSleeping, true);

        // Toggling sleep again wakes up cleanly
        await handlers.get(CHANNELS.triggerMascotAction)!(event(4), 'toggle_sleep');
        assert.equal(host.isMascotSleeping, false);

        // open_settings closes menu and opens settings without emitting a quick-action
        const countBeforeSettings = interactions.length;
        await handlers.get(CHANNELS.triggerMascotAction)!(event(4), 'open_settings');
        assert.equal(settingsOpened, 2);
        assert.equal(interactions.length, countBeforeSettings);

        // Explicit closeMascotMenu IPC works
        const closedBeforeEsc = mascotMenuClosed;
        await handlers.get(CHANNELS.closeMascotMenu)!(event(4));
        assert.equal(mascotMenuClosed, closedBeforeEsc + 1);

        // Expanded dribble cube bounce offsets pass IPC validation while out-of-range offsets are rejected
        await handlers.get(CHANNELS.setMascotCubeOffset)!(event(2), { dx: 72, dy: 222 });
        await handlers.get(CHANNELS.setMascotCubeOffset)!(event(2), { dx: -200, dy: 380 });
        await handlers.get(CHANNELS.setMascotCubeOffset)!(event(2), { dx: 200, dy: -180 });
        assert.deepEqual(offsets.slice(-3), [
            { dx: 72, dy: 222 },
            { dx: -200, dy: 380 },
            { dx: 200, dy: -180 },
        ]);
        await assert.rejects(handlers.get(CHANNELS.setMascotCubeOffset)!(event(2), { dx: 201, dy: 0 }), /Invalid request/);
        await assert.rejects(handlers.get(CHANNELS.setMascotCubeOffset)!(event(2), { dx: 0, dy: 381 }), /Invalid request/);
        await assert.rejects(handlers.get(CHANNELS.setMascotCubeOffset)!(event(2), { dx: 0, dy: -181 }), /Invalid request/);

        host.dispose();
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('MascotStore parses & validates multi-frame animations and matches pack-mascot-2d.py SHA-256 parity', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-mascot-anim-'));
    const cacheFile = path.join(dir, 'active-mascot.json');
    try {
        const assets = {
            stand_idle: PNG_1X1,
            stand_blink: PNG_ALT_A,
            dribble: PNG_ALT_B,
            hold_happy: PNG_ALT_A,
        };
        const animations = {
            stand_idle: { fps: 3.5, loop: true, frames: [PNG_1X1, PNG_ALT_A] },
            chase_run: { fps: 9, loop: true, frames: [PNG_1X1, PNG_ALT_A, PNG_ALT_B, PNG_ALT_A] },
            dribble: { fps: 9.6, loop: true, frames: [PNG_1X1, PNG_ALT_A, PNG_ALT_B, PNG_1X1] },
            toss: { fps: 6, loop: false, frames: [PNG_1X1, PNG_ALT_A, PNG_ALT_B, PNG_ALT_A] },
        };
        const layout = { offsetX: 0, offsetY: 0, mascotWidthRatio: 1 };

        // Exact pack-mascot-2d.py canonical JSON (sorted keys, integer defaultScale=1)
        const canonicalObj = {
            animations: {
                chase_run: { fps: 9, frames: animations.chase_run.frames, loop: true },
                dribble: { fps: 9.6, frames: animations.dribble.frames, loop: true },
                stand_idle: { fps: 3.5, frames: animations.stand_idle.frames, loop: true },
                toss: { fps: 6, frames: animations.toss.frames, loop: false },
            },
            assets: {
                dribble: assets.dribble,
                hold_happy: assets.hold_happy,
                stand_blink: assets.stand_blink,
                stand_idle: assets.stand_idle,
            },
            defaultScale: 1,
            layout: { mascotWidthRatio: 1, offsetX: 0, offsetY: 0 },
            packId: 'orange-buddy-v1',
            version: '3.0.0',
        };
        const intScaleSha = createHash('sha256').update(JSON.stringify(canonicalObj), 'utf8').digest('hex');

        const rawPack = {
            packId: 'orange-buddy-v1',
            name: '可爱噜噜小助手',
            version: '3.0.0',
            defaultScale: 1,
            layout,
            assets,
            animations,
            sha256: intScaleSha,
        };

        const store = new MascotStore(cacheFile, {
            baseUrl: 'http://127.0.0.1:8787',
            fetchImpl: async () => jsonResponse({ ok: true, assigned: true, sha256: intScaleSha, pack: rawPack }),
        });
        const synced = await store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.3');
        assert.equal(synced.status, 'updated');
        assert.equal(synced.error, null);
        assert.equal(synced.snapshot.pack?.poses.dribble, PNG_ALT_B);
        assert.equal(synced.snapshot.pack?.animations?.dribble?.frames.length, 4);
        assert.equal(synced.snapshot.pack?.animations?.dribble?.fps, 9.6);
        assert.equal(synced.snapshot.pack?.animations?.toss?.loop, false);

        // Reload from disk preserves animations cleanly
        const reloadedStore = new MascotStore(cacheFile, { baseUrl: 'http://127.0.0.1:8787' });
        const loaded = await reloadedStore.load();
        assert.equal(loaded?.animations?.chase_run?.frames.length, 4);
        assert.equal(loaded?.animations?.stand_idle?.fps, 3.5);

        // Also accepts Python float defaultScale=1.0 canonical digest
        const floatCanonical = JSON.stringify(canonicalObj).replace('"defaultScale":1,', '"defaultScale":1.0,');
        const floatScaleSha = createHash('sha256').update(floatCanonical, 'utf8').digest('hex');
        const storeFloat = new MascotStore(path.join(dir, 'float.json'), {
            baseUrl: 'http://127.0.0.1:8787',
            fetchImpl: async () =>
                jsonResponse({
                    ok: true,
                    assigned: true,
                    sha256: floatScaleSha,
                    pack: { ...rawPack, sha256: floatScaleSha },
                }),
        });
        const floatRes = await storeFloat.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.3');
        assert.equal(floatRes.status, 'updated');

        // Rejects animations with > 24 frames or external URL frames
        const tooManyFramesPack = {
            ...rawPack,
            sha256: undefined,
            animations: {
                dribble: { fps: 10, loop: true, frames: Array.from({ length: 25 }, () => PNG_1X1) },
            },
        };
        const tooManySha = computeMascotPackSha256(tooManyFramesPack);
        const storeBad = new MascotStore(path.join(dir, 'bad.json'), {
            baseUrl: 'http://127.0.0.1:8787',
            fetchImpl: async () =>
                jsonResponse({ ok: true, assigned: true, sha256: tooManySha, pack: tooManyFramesPack }),
        });
        const badFramesRes = await storeBad.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.3');
        assert.equal(badFramesRes.status, 'offline');
        assert.match(badFramesRes.error ?? '', /帧数超过上限/);

        // If the real v3 pack produced by scripts/pack-mascot-2d.py is present, verify byte-for-byte SHA-256 parity!
        const v3PackPath = path.resolve(
            process.cwd(),
            'build',
            'mascot-packs',
            'orange-buddy-v1',
            'orange-buddy-v1-v3.mascot.json',
        );
        const v3Exists = await access(v3PackPath).then(() => true, () => false);
        if (v3Exists) {
            const v3Raw = JSON.parse(await readFile(v3PackPath, 'utf8')) as Record<string, unknown>;
            const v3Sha = String(v3Raw.sha256 ?? '');
            const v3Store = new MascotStore(path.join(dir, 'v3-real.json'), {
                baseUrl: 'http://127.0.0.1:8787',
                fetchImpl: async () => jsonResponse({ ok: true, assigned: true, sha256: v3Sha, pack: v3Raw }),
            });
            const v3Res = await v3Store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.3');
            assert.equal(v3Res.status, 'updated', `real v3 pack failed SHA-256 verification: ${v3Res.error}`);
            assert.equal(v3Res.snapshot.pack?.id, 'orange-buddy-v1');
            assert.equal(v3Res.snapshot.pack?.version, '3.0.0');
            assert.equal(v3Res.snapshot.pack?.animations?.dribble?.frames.length, 4);
            assert.equal(v3Res.snapshot.pack?.animations?.chase_run?.frames.length, 4);
            assert.equal(v3Res.snapshot.pack?.animations?.stand_idle?.frames.length, 8);
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('MascotStateMachine drives 5-phase basketball dribble, crossover facingDir, quick actions, and phase-locked sprites', () => {
    const sm = new MascotStateMachine(() => 0.25);
    sm.triggerAction('dribble');

    let sawPhase1Pull = false;
    let sawPhase2High = false;
    let sawPhase2Low = false;
    let sawPhase2Basketball = false;
    let sawPhase3Crossover = false;
    let sawPhase4LeftHigh = false;
    let sawPhase4LeftLow = false;
    let sawPhase5Giggle = false;
    let maxDx = -Infinity;
    let minDx = Infinity;
    let maxDy = -Infinity;
    let minDy = Infinity;

    const animPack: MascotPack = {
        id: 'test-v3',
        name: 'Lulu',
        sha256: 'b'.repeat(64),
        layout: { ...DEFAULT_MASCOT_LAYOUT },
        poses: { stand_idle: PNG_1X1, dribble: PNG_ALT_A, hold_happy: PNG_ALT_B },
        animations: {
            dribble: {
                fps: 9.6,
                loop: true,
                frames: [
                    'data:image/webp;base64,dribble0',
                    'data:image/webp;base64,dribble1',
                    'data:image/webp;base64,dribble2',
                    'data:image/webp;base64,dribble3',
                ],
            },
            poke_giggle: {
                fps: 6.5,
                loop: true,
                frames: ['data:image/webp;base64,giggle0', 'data:image/webp;base64,giggle1'],
            },
            toss: {
                fps: 6,
                loop: false,
                frames: [
                    'data:image/webp;base64,toss0',
                    'data:image/webp;base64,toss1',
                    'data:image/webp;base64,toss2',
                    'data:image/webp;base64,toss3',
                ],
            },
        },
    };

    const dribbleFramesSeen = new Set<string>();

    for (let elapsed = 25; elapsed <= MASCOT_DRIBBLE_DURATION_MS + 100; elapsed += 25) {
        const f = sm.step(25);
        maxDx = Math.max(maxDx, f.cubeOffsetX);
        minDx = Math.min(minDx, f.cubeOffsetX);
        maxDy = Math.max(maxDy, f.cubeOffsetY);
        minDy = Math.min(minDy, f.cubeOffsetY);

        if (f.mode === 'dribble') {
            const url = resolveMascotSpriteUrl(animPack, f, elapsed, false);
            if (url) dribbleFramesSeen.add(url);
        }

        if (elapsed === 425) {
            assert.equal(f.mode, 'dribble');
            assert.equal(f.facingDir, 1);
            assert.ok(f.cubeOffsetX >= 68 && f.cubeOffsetX <= 72);
            assert.ok(f.cubeOffsetY >= 158 && f.cubeOffsetY <= 172);
            sawPhase1Pull = true;
        }
        if (elapsed >= 450 && elapsed < 3200) {
            assert.equal(f.facingDir, 1);
            assert.equal(f.cubeOffsetX, 72);
            if (f.cubeOffsetY <= 165) sawPhase2High = true;
            if (f.cubeOffsetY >= 214) sawPhase2Low = true;
            if (f.particles.some(p => p.kind === 'basketball' && p.symbol === '🏀')) {
                sawPhase2Basketball = true;
            }
        }
        if (elapsed >= 3200 && elapsed < 3700) {
            assert.equal(f.facingDir, -1);
            assert.ok(f.scaleX < 0);
            if (Math.abs(f.cubeOffsetX) <= 18) sawPhase3Crossover = true;
        }
        if (elapsed >= 3700 && elapsed < 5500) {
            assert.equal(f.facingDir, -1);
            assert.equal(f.cubeOffsetX, -72);
            if (f.cubeOffsetY <= 165) sawPhase4LeftHigh = true;
            if (f.cubeOffsetY >= 214) sawPhase4LeftLow = true;
        }
        if (elapsed >= 5500 && elapsed < MASCOT_DRIBBLE_DURATION_MS) {
            assert.equal(f.pose, 'hold_happy');
            assert.equal(f.blush, true);
            assert.equal(f.facingDir, 1);
            sawPhase5Giggle = true;
        }
    }

    assert.equal(sawPhase1Pull, true);
    assert.equal(sawPhase2High, true);
    assert.equal(sawPhase2Low, true);
    assert.equal(sawPhase2Basketball, true);
    assert.equal(sawPhase3Crossover, true);
    assert.equal(sawPhase4LeftHigh, true);
    assert.equal(sawPhase4LeftLow, true);
    assert.equal(sawPhase5Giggle, true);
    assert.equal(sm.currentMode, 'stand');
    assert.ok(maxDx <= MASCOT_MAX_OFFSET_DX && minDx >= MASCOT_MIN_OFFSET_DX);
    assert.ok(maxDy <= MASCOT_MAX_OFFSET_DY && minDy >= MASCOT_MIN_OFFSET_DY);
    assert.ok(dribbleFramesSeen.has('data:image/webp;base64,dribble1'));
    assert.ok(dribbleFramesSeen.has('data:image/webp;base64,dribble2'));
    assert.ok(dribbleFramesSeen.has('data:image/webp;base64,dribble3'));
    assert.ok(dribbleFramesSeen.has('data:image/webp;base64,giggle0'));

    // New quick actions ('poke' and 'toggle_sleep') work alongside legacy aliases
    sm.triggerAction('poke');
    assert.equal(sm.step(16).mode, 'poke_giggle');
    sm.triggerAction('toggle_sleep');
    assert.equal(sm.step(16).mode, 'sleepy');
    sm.triggerAction('toggle_sleep');
    assert.equal(sm.step(16).mode, 'stand');

    // Toss sprite sequence: crouch -> launch -> catch
    assert.equal(
        resolveMascotSpriteUrl(animPack, { mode: 'toss', pose: 'cradle_up', actionElapsedMs: 60 }, 60, false),
        'data:image/webp;base64,toss0',
    );
    assert.equal(
        resolveMascotSpriteUrl(animPack, { mode: 'toss', pose: 'cradle_up', actionElapsedMs: 300 }, 300, false),
        'data:image/webp;base64,toss1',
    );
    assert.equal(
        resolveMascotSpriteUrl(animPack, { mode: 'toss', pose: 'hold_happy', actionElapsedMs: 1100 }, 1100, false),
        'data:image/webp;base64,toss3',
    );
});

test('expanded cube bounce offsets clamp strictly to [-200, 200] x [-180, 380] and never leave monitor workArea', () => {
    assert.deepEqual(clampMascotCubeOffset({ dx: 300, dy: 450 }), { dx: 200, dy: 380 });
    assert.deepEqual(clampMascotCubeOffset({ dx: -300, dy: -250 }), { dx: -200, dy: -180 });

    const workArea: Rect = { x: 0, y: 0, width: 1920, height: 1040 };
    const bottomRightWidget: Rect = { x: 1740, y: 860, width: 164, height: 164 };
    const clampedBR = applyMascotCubeOffsetToFrame(bottomRightWidget, { dx: 200, dy: 380 }, workArea);
    assert.equal(clampedBR.x + clampedBR.width, workArea.width);
    assert.equal(clampedBR.y + clampedBR.height, workArea.height);

    const topLeftWidget: Rect = { x: 10, y: 12, width: 164, height: 164 };
    const clampedTL = applyMascotCubeOffsetToFrame(topLeftWidget, { dx: -200, dy: -180 }, workArea);
    assert.equal(clampedTL.x, workArea.x);
    assert.equal(clampedTL.y, workArea.y);

    // Clicking (poking) Lulu cycles deterministically: dribble -> toss -> head_balance -> dance -> poke_giggle
    const pokeSm = new MascotStateMachine(() => 0.5);
    const expectedOrder = ['dribble', 'toss', 'head_balance', 'dance', 'poke_giggle'] as const;
    for (const expected of expectedOrder) {
        pokeSm.handleEvent({ type: 'poke', timestamp: Date.now() });
        assert.equal(pokeSm.currentMode, expected);
    }

    // Zero offset must never clamp enlarged 656x656 hover/drag frames that legitimately overhang a smaller monitor
    const smallWorkArea: Rect = { x: 0, y: 0, width: 1024, height: 728 };
    const draggedHoverFrame: Rect = { x: 446, y: 132, width: 656, height: 656 };
    assert.deepEqual(
        applyMascotCubeOffsetToFrame(draggedHoverFrame, { dx: 0, dy: 0 }, smallWorkArea),
        draggedHoverFrame,
    );
});

test('MascotStore migrates legacy v1 cache seamlessly into v2 multi-pack state on load()', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-mascot-v1-migrate-'));
    const cacheFile = path.join(dir, 'mascots', 'active-mascot.json');
    try {
        const legacyRaw = makeRawPack({
            id: 'orange-buddy-v1',
            name: '可爱噜噜小助手',
            version: '3.0.0',
            description: '头顶砂糖橘的小伙伴',
        });
        const legacySha = computeMascotPackSha256(legacyRaw);
        await mkdir(path.dirname(cacheFile), { recursive: true });
        await writeFile(
            cacheFile,
            JSON.stringify({
                version: 1,
                savedAt: '2026-12-24T00:00:00.000Z',
                pack: { ...legacyRaw, sha256: legacySha },
            }),
            'utf8',
        );

        const store = new MascotStore(cacheFile, { baseUrl: 'http://127.0.0.1:8787' });
        const loaded = await store.load();
        assert.equal(loaded?.id, 'orange-buddy-v1');
        assert.equal(loaded?.sha256, legacySha);

        const snap = store.snapshot(true);
        assert.equal(snap.activePackId, 'orange-buddy-v1');
        assert.equal(snap.pack?.id, 'orange-buddy-v1');
        assert.equal(snap.packs.length, 1);
        assert.equal(snap.packs[0].id, 'orange-buddy-v1');
        assert.equal(snap.packs[0].name, '可爱噜噜小助手');
        assert.equal(snap.packs[0].version, '3.0.0');
        assert.equal(snap.packs[0].thumbnailUrl, PNG_1X1);
        assert.equal(snap.packs[0].animationCount, 0);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('MascotStore multi-pack incremental sync retains owned mascots, auto-activates new packs, supports switching, and drops only revoked packs', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-mascot-multipack-'));
    const cacheFile = path.join(dir, 'mascots', 'active-mascot.json');
    try {
        const packA = makeRawPack({
            id: 'orange-buddy-v1',
            name: '可爱噜噜小助手',
            version: '3.0.0',
            description: '橘子水豚',
        });
        const shaA = computeMascotPackSha256(packA);

        const packB = makeRawPack({
            id: 'marmalade-cat-v1',
            name: '小橘猫喵喵',
            version: '1.0.0',
            description: '橘猫伙伴',
            poses: {
                stand_idle: PNG_ALT_A,
                stand_blink: PNG_ALT_B,
                hold_happy: PNG_1X1,
            },
            animations: {
                stand_idle: { fps: 4, loop: true, frames: [PNG_ALT_A, PNG_ALT_B] },
                dance: { fps: 8, loop: true, frames: [PNG_1X1, PNG_ALT_A] },
            },
        });
        const shaB = computeMascotPackSha256(packB);

        const requests: Array<Record<string, unknown>> = [];
        let responder: () => Promise<Response> = async () =>
            jsonResponse({
                ok: true,
                assigned: true,
                assignedPackIds: ['orange-buddy-v1'],
                packs: [
                    {
                        packId: 'orange-buddy-v1',
                        sha256: shaA,
                        unchanged: false,
                        assignedAt: '2026-12-25T01:00:00Z',
                        pack: packA,
                    },
                ],
            });

        const store = new MascotStore(cacheFile, {
            baseUrl: 'http://127.0.0.1:8787',
            fetchImpl: async (_url, init) => {
                requests.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
                return responder();
            },
            nowIso: () => '2026-12-25T05:00:00.000Z',
        });

        // 1. Initial sync assigns pack A
        const sync1 = await store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.5');
        assert.equal(sync1.status, 'updated');
        assert.equal(sync1.snapshot.activePackId, 'orange-buddy-v1');
        assert.equal(sync1.snapshot.pack?.id, 'orange-buddy-v1');
        assert.deepEqual(
            sync1.snapshot.packs.map(p => p.id),
            ['orange-buddy-v1'],
        );
        assert.deepEqual(requests[0].cachedDigests, {});

        // 2. Admin assigns pack B (newest-assigned first); server returns pack A as unchanged:true (zero re-download)
        responder = async () =>
            jsonResponse({
                ok: true,
                assigned: true,
                assignedPackIds: ['marmalade-cat-v1', 'orange-buddy-v1'],
                packs: [
                    {
                        packId: 'marmalade-cat-v1',
                        sha256: shaB,
                        unchanged: false,
                        assignedAt: '2026-12-25T02:00:00Z',
                        pack: packB,
                    },
                    {
                        packId: 'orange-buddy-v1',
                        sha256: shaA,
                        unchanged: true,
                        assignedAt: '2026-12-25T01:00:00Z',
                    },
                ],
            });

        const sync2 = await store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.5');
        assert.equal(sync2.status, 'updated');
        assert.deepEqual(requests[1].cachedDigests, { 'orange-buddy-v1': shaA });
        // Auto-activates newly assigned pack B while keeping pack A!
        assert.equal(sync2.snapshot.activePackId, 'marmalade-cat-v1');
        assert.equal(sync2.snapshot.pack?.id, 'marmalade-cat-v1');
        assert.deepEqual(
            sync2.snapshot.packs.map(p => p.id),
            ['marmalade-cat-v1', 'orange-buddy-v1'],
        );
        assert.equal(sync2.snapshot.packs[0].animationCount, 2);
        assert.equal(sync2.snapshot.packs[0].thumbnailUrl, PNG_ALT_A);

        // 3. Subsequent sync with both unchanged sends both digests & returns unchanged without changing activePackId
        responder = async () =>
            jsonResponse({
                ok: true,
                assigned: true,
                assignedPackIds: ['marmalade-cat-v1', 'orange-buddy-v1'],
                packs: [
                    { packId: 'marmalade-cat-v1', sha256: shaB, unchanged: true },
                    { packId: 'orange-buddy-v1', sha256: shaA, unchanged: true },
                ],
            });
        const sync3 = await store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.5');
        assert.equal(sync3.status, 'unchanged');
        assert.deepEqual(requests[2].cachedDigests, {
            'marmalade-cat-v1': shaB,
            'orange-buddy-v1': shaA,
        });
        assert.equal(sync3.snapshot.activePackId, 'marmalade-cat-v1');

        // 4. User manually switches back to pack A via selectPack()
        const switched = await store.selectPack('orange-buddy-v1');
        assert.equal(switched.activePackId, 'orange-buddy-v1');
        assert.equal(switched.pack?.id, 'orange-buddy-v1');
        assert.equal(switched.packs.length, 2);

        // Reloading from disk preserves both packs and the user's activePackId choice
        const reloaded = new MascotStore(cacheFile, { baseUrl: 'http://127.0.0.1:8787' });
        const reloadedActive = await reloaded.load();
        assert.equal(reloadedActive?.id, 'orange-buddy-v1');
        assert.equal(reloaded.snapshot().activePackId, 'orange-buddy-v1');
        assert.deepEqual(
            reloaded.snapshot().packs.map(p => p.id),
            ['marmalade-cat-v1', 'orange-buddy-v1'],
        );

        // Next sync with same 2 packs keeps user's chosen activePackId untouched
        const sync4 = await store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.5');
        assert.equal(sync4.status, 'unchanged');
        assert.equal(sync4.snapshot.activePackId, 'orange-buddy-v1');

        // 5. Admin explicitly revokes pack A (currently active!) -> only pack A is removed, activePackId falls back to pack B
        responder = async () =>
            jsonResponse({
                ok: true,
                assigned: true,
                assignedPackIds: ['marmalade-cat-v1'],
                packs: [{ packId: 'marmalade-cat-v1', sha256: shaB, unchanged: true }],
            });
        const sync5 = await store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.5');
        assert.equal(sync5.status, 'updated');
        assert.equal(sync5.snapshot.activePackId, 'marmalade-cat-v1');
        assert.equal(sync5.snapshot.pack?.id, 'marmalade-cat-v1');
        assert.deepEqual(
            sync5.snapshot.packs.map(p => p.id),
            ['marmalade-cat-v1'],
        );

        // Selecting revoked pack A now rejects cleanly
        await assert.rejects(store.selectPack('orange-buddy-v1'), /未找到指定的桌面玩偶/);

        // 6. Admin revokes all packs -> clears cache cleanly with status 'cleared'
        responder = async () =>
            jsonResponse({
                ok: true,
                assigned: false,
                assignedPackIds: [],
                packs: [],
            });
        const sync6 = await store.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.5');
        assert.equal(sync6.status, 'cleared');
        assert.equal(sync6.snapshot.activePackId, null);
        assert.equal(sync6.snapshot.pack, null);
        assert.deepEqual(sync6.snapshot.packs, []);
        await assert.rejects(access(cacheFile));
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('IPC selectMascotPack authorizes only settings role, validates packId, and broadcasts mascotChanged', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-mascot-select-ipc-'));
    try {
        const configStore = new ConfigurationStore(path.join(dir, 'configuration.json'));
        await configStore.load();

        const packA = makeRawPack({ id: 'orange-buddy-v1', name: '可爱噜噜小助手' });
        const shaA = computeMascotPackSha256(packA);
        const packB = makeRawPack({ id: 'marmalade-cat-v1', name: '小橘猫喵喵', poses: { stand_idle: PNG_ALT_A } });
        const shaB = computeMascotPackSha256(packB);

        const mascotStore = new MascotStore(path.join(dir, 'active-mascot.json'), {
            baseUrl: 'http://127.0.0.1:8787',
            fetchImpl: async () =>
                jsonResponse({
                    ok: true,
                    assigned: true,
                    assignedPackIds: ['marmalade-cat-v1', 'orange-buddy-v1'],
                    packs: [
                        { packId: 'marmalade-cat-v1', sha256: shaB, unchanged: false, pack: packB },
                        { packId: 'orange-buddy-v1', sha256: shaA, unchanged: false, pack: packA },
                    ],
                }),
        });
        await mascotStore.sync('TC-W-AAAA-BBBB-CCCC-D', '0.31.3-mascot.5');

        const broadcasted: Array<string | null> = [];
        const host = new LauncherHost(configStore, {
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
            mascotStore,
            mascotChanged: snap => {
                broadcasted.push(snap.activePackId);
            },
        } as HostServices);

        const handlers = new Map<string, (event: any, payload?: unknown) => Promise<unknown>>();
        registerIPC(
            { handle: (name: string, fn: any) => handlers.set(name, fn) },
            host,
            sender => (sender.id === 1 ? 'widget' : sender.id === 2 ? 'mascot' : sender.id === 3 ? 'settings' : null),
        );
        const frame = {};
        const event = (id: number) => ({ sender: { id, mainFrame: frame }, senderFrame: frame });

        // Reject unauthorized roles
        await assert.rejects(handlers.get(CHANNELS.selectMascotPack)!(event(1), 'orange-buddy-v1'), /authorized/);
        await assert.rejects(handlers.get(CHANNELS.selectMascotPack)!(event(2), 'orange-buddy-v1'), /authorized/);

        // Reject invalid payloads
        await assert.rejects(handlers.get(CHANNELS.selectMascotPack)!(event(3), ''), /Invalid request/);
        await assert.rejects(handlers.get(CHANNELS.selectMascotPack)!(event(3), 'a'.repeat(65)), /Invalid request/);
        await assert.rejects(handlers.get(CHANNELS.selectMascotPack)!(event(3), 123), /Invalid request/);

        // Authorized settings role switches pack and broadcasts mascotChanged
        const nextSnap = (await handlers.get(CHANNELS.selectMascotPack)!(
            event(3),
            'orange-buddy-v1',
        )) as { activePackId: string | null; pack: MascotPack | null; packs: unknown[] };
        assert.equal(nextSnap.activePackId, 'orange-buddy-v1');
        assert.equal(nextSnap.pack?.id, 'orange-buddy-v1');
        assert.equal(nextSnap.packs.length, 2);
        assert.deepEqual(broadcasted, ['orange-buddy-v1']);

        host.dispose();
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('computeMascotMenuBounds places bubble 32px away from mascot, flips near right edge, and stays inside workArea', () => {
    const workArea: Rect = { x: 0, y: 0, width: 1920, height: 1040 };

    // Center-left mascot -> opens on the RIGHT with exact 32px spacing and full unclipped 216x204 bounds
    const leftMascot: Rect = { x: 400, y: 420, width: 176, height: 188 };
    const rightMenu = computeMascotMenuBounds(leftMascot, workArea);
    assert.equal(rightMenu.side, 'right');
    assert.equal(rightMenu.bounds.width, MASCOT_MENU_WIDTH);
    assert.equal(rightMenu.bounds.height, MASCOT_MENU_HEIGHT);
    assert.equal(rightMenu.bounds.x, leftMascot.x + leftMascot.width + MASCOT_MENU_GAP);
    assert.ok(rightMenu.bounds.x - (leftMascot.x + leftMascot.width) === 32);

    // Mascot near right edge -> flips to the LEFT with exact 32px spacing
    const rightMascot: Rect = { x: 1710, y: 420, width: 176, height: 188 };
    const leftMenu = computeMascotMenuBounds(rightMascot, workArea);
    assert.equal(leftMenu.side, 'left');
    assert.equal(leftMenu.bounds.x, rightMascot.x - MASCOT_MENU_GAP - MASCOT_MENU_WIDTH);
    assert.equal(rightMascot.x - (leftMenu.bounds.x + leftMenu.bounds.width), 32);

    // Mascot near top/bottom edges -> bubble stays clamped vertically inside workArea
    const topMascot: Rect = { x: 500, y: 0, width: 120, height: 130 };
    const topMenu = computeMascotMenuBounds(topMascot, workArea);
    assert.ok(topMenu.bounds.y >= workArea.y + 8);
    assert.ok(topMenu.bounds.y + topMenu.bounds.height <= workArea.y + workArea.height - 8);

    const bottomMascot: Rect = { x: 500, y: 900, width: 120, height: 130 };
    const bottomMenu = computeMascotMenuBounds(bottomMascot, workArea);
    assert.ok(bottomMenu.bounds.y >= workArea.y + 8);
    assert.ok(bottomMenu.bounds.y + bottomMenu.bounds.height <= workArea.y + workArea.height - 8);
});
