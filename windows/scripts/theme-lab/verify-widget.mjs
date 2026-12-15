import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';

const root = fileURLToPath(new URL('../../', import.meta.url));
const output = path.resolve(root, '../.build/collectible-previews/windows');
await mkdir(output, { recursive: true });
const data = await mkdtemp(path.join(tmpdir(), 'tcube-collectible-widget-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const THEMES = [
    { id: 'quantumFrost', ordinal: 0, halo: false, core: false, rings: false, wings: false, particles: false },
    { id: 'fusionCore', ordinal: 1, halo: false, core: true, rings: false, wings: false, particles: false },
    { id: 'arcOverdrive', ordinal: 2, halo: true, core: true, rings: true, wings: false, particles: true },
    { id: 'astralPrism', ordinal: 3, halo: true, core: true, rings: true, wings: false, particles: true },
    { id: 'eventHorizon', ordinal: 4, halo: true, core: true, rings: true, wings: true, particles: true },
];

const env = { ...process.env, TCUBE_USER_DATA_DIR: data };
delete env.ELECTRON_RUN_AS_NODE;

let app;
try {
    app = await _electron.launch({ args: [root], env });
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), data);

    async function waitForWindow(name) {
        for (let i = 0; i < 120; i++) {
            const win = app.windows().find((w) => w.url().endsWith('/' + name + '.html'));
            if (win) {
                await win.waitForLoadState();
                return win;
            }
            await sleep(100);
        }
        throw new Error('Missing window: ' + name);
    }

    const widget = await waitForWindow('widget');
    const errors = [];
    widget.on('pageerror', (e) => errors.push(`widget pageerror: ${e.message}`));
    widget.on('console', (m) => {
        if (m.type() === 'error') errors.push(`widget console: ${m.text()}`);
    });

    await widget.evaluate(() => window.tcube.showSettings());
    const settings = await waitForWindow('settings');
    settings.setDefaultTimeout(5000);
    settings.on('pageerror', (e) => errors.push(`settings pageerror: ${e.message}`));
    settings.on('console', (m) => {
        if (m.type() === 'error') errors.push(`settings console: ${m.text()}`);
    });

    await settings.evaluate(async () => {
        await window.tcube.setPerformanceSettings(true);
        const { state } = await window.tcube.getSnapshot();
        state.configuration.autoRotatesWhenIdle = false;
        state.configuration.themeCycle.isEnabled = false;
        await window.tcube.applyConfiguration(state.configuration);
    });

    const getState = () => widget.evaluate(async () => (await window.tcube.getSnapshot()).state);

    // Place the temporary widget away from the cursor so hover does not keep the cube at 30 Hz.
    const placement = await app.evaluate(({ screen }) => {
        const cursor = screen.getCursorScreenPoint();
        const bounds = screen.getDisplayNearestPoint(cursor).workArea;
        const upper = cursor.y < bounds.y + bounds.height / 2;
        const left = cursor.x < bounds.x + bounds.width / 2;
        return upper ? (left ? 'bottomRight' : 'bottomLeft') : (left ? 'topRight' : 'topLeft');
    });
    await settings.evaluate((p) => window.tcube.place(p), placement);
    await sleep(500);

    async function waitForPointerExit() {
        for (let i = 0; i < 40; i++) {
            if (!(await getState()).hovered) return;
            await sleep(100);
        }
        throw new Error('Cursor remained over the widget during the idle measurement');
    }

    const readWidget = () =>
        widget.evaluate(async () => {
            const { controller: c } = await import(new URL('widget.js', location.href).href);
            const root = c.cube.getObjectByName('collectible-shell');
            const front = root?.getObjectByName('energy-shell-front');
            const halo = root?.getObjectByName('outer-halo');
            const core = root?.getObjectByName('inner-core');
            const rings = root?.getObjectByName('orbital-rings');
            const wings = root?.getObjectByName('floating-wings');
            const particles = root?.getObjectByName('floating-particles');
            const glass = c.cube.getObjectByName('glass-shell');
            return {
                shellPresent: Boolean(root),
                uTheme: front?.material?.uniforms?.uTheme?.value ?? null,
                uPhase: front?.material?.uniforms?.uPhase?.value ?? null,
                uHovered: front?.material?.uniforms?.uHovered?.value ?? null,
                haloVisible: halo?.visible ?? false,
                coreVisible: core?.visible ?? false,
                ringsVisible: rings?.visible ?? false,
                wingsVisible: wings?.visible ?? false,
                particlesVisible: particles?.visible ?? false,
                glassVisible: glass?.visible ?? false,
                memory: { ...c.renderer.info.memory },
                ...c.metrics,
            };
        });

    const captureWidget = async (name) => {
        const png = await app.evaluate(async ({ BrowserWindow }, url) => {
            const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() === url);
            return (await win.webContents.capturePage()).toPNG().toString('base64');
        }, widget.url());
        await writeFile(path.join(output, `electron-${name}.png`), Buffer.from(png, 'base64'));
    };

    const savedConfig = (await getState()).configuration;
    await sleep(600);
    const baseline = await readWidget();
    assert.equal(baseline.shellPresent, false, 'CollectibleShell must be lazily created only when collectible is active');
    assert.equal(baseline.glassVisible, true);

    for (const tier of THEMES) {
        await settings.evaluate((id) => window.tcube.previewCollectible(id), tier.id);
        await sleep(1150);

        const awake = await readWidget();
        assert.equal(awake.shellPresent, true);
        assert.equal(awake.glassVisible, false);
        assert.equal(awake.uTheme, tier.ordinal);
        assert.equal(awake.haloVisible, tier.halo);
        assert.equal(awake.coreVisible, tier.core);
        assert.equal(awake.ringsVisible, tier.rings);
        assert.equal(awake.wingsVisible, tier.wings);
        assert.equal(awake.particlesVisible, tier.particles);
        await captureWidget(`${tier.id}-awakening`);

        await waitForPointerExit();
        for (let i = 0; i < 60 && ((await readWidget()).cadence !== 0 || (await readWidget()).uPhase !== 1); i++) {
            await sleep(80);
        }
        const idle = await readWidget();
        assert.equal(idle.uPhase, 1, `${tier.id} awakening must settle to phase 1`);
        assert.equal(idle.cadence, 0, `${tier.id} must reach 0 Hz cadence at idle`);
        await captureWidget(`${tier.id}-idle`);

        if (tier.id === 'eventHorizon') {
            // Verify awakening replay wakes to 30 Hz then freezes strictly at 0 Hz (0 new frames over 600 ms).
            await settings.evaluate(() => window.tcube.replayCollectibleAwakening());
            await sleep(250);
            const replaying = await readWidget();
            assert.ok(replaying.uPhase < 1, 'replayCollectibleAwakening must restart phase < 1');
            assert.equal(replaying.cadence, 30);
            for (let i = 0; i < 60 && ((await readWidget()).cadence !== 0 || (await readWidget()).uPhase !== 1); i++) {
                await sleep(80);
            }
            const settled = await readWidget();
            assert.equal(settled.cadence, 0);
            await sleep(600);
            assert.equal((await readWidget()).frames, settled.frames, '0 new frames allowed over 600 ms idle');
        }
    }

    // Cancelling preview immediately disposes CollectibleShell and restores classic glass shell.
    await settings.evaluate(() => window.tcube.previewCollectible(null));
    await sleep(300);
    const afterCancel = await readWidget();
    assert.equal(afterCancel.shellPresent, false);
    assert.equal(afterCancel.glassVisible, true);
    assert.deepEqual(afterCancel.memory, baseline.memory);

    // 80 theme switches across all 5 tiers must keep WebGL memory strictly bounded.
    let activeMemoryBaseline = null;
    for (let i = 0; i < 80; i++) {
        const tier = THEMES[i % THEMES.length];
        await settings.evaluate((id) => window.tcube.previewCollectible(id), tier.id);
        for (let n = 0; n < 40 && (await readWidget()).uTheme !== tier.ordinal; n++) {
            await sleep(15);
        }
        const snap = await readWidget();
        assert.equal(snap.uTheme, tier.ordinal);
        if (i === 4) {
            activeMemoryBaseline = snap.memory;
        } else if (i > 4) {
            assert.deepEqual(snap.memory, activeMemoryBaseline, `WebGL memory drifted on switch ${i}`);
        }
    }

    // Clear preview and confirm full disposal back to baseline memory & saved configuration.
    await settings.evaluate(() => window.tcube.previewCollectible(null));
    await sleep(300);
    const afterSwitches = await readWidget();
    assert.equal(afterSwitches.shellPresent, false);
    assert.equal(afterSwitches.glassVisible, true);
    assert.deepEqual(afterSwitches.memory, baseline.memory);
    assert.deepEqual((await getState()).collectible, undefined);
    assert.deepEqual((await getState()).configuration, savedConfig);

    assert.deepEqual(errors, []);
    console.log('Electron widget 5-tier verification passed: lazy create, all 5 themes, awakening replay, 0 Hz freeze (600 ms), 80 switches zero leak, full dispose.');
} finally {
    await app?.close();
    await rm(data, { recursive: true, force: true });
}
