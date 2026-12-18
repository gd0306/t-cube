import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { defaultConfiguration } from '../src/core/configuration';

const chrome = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    path.resolve(process.env.ProgramFiles ?? 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'),
    path.resolve(process.env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe'),
    chromium.executablePath(),
].find(file => existsSync(file));

test('a busy GPU defers widget draws and resizes without blocking gestures or losing the latest equipped theme',
    { skip: !chrome }, async () => {
        const bundle = await build({
            entryPoints: ['src/renderer/widget.ts'], bundle: true, write: false,
            platform: 'browser', format: 'iife', globalName: 'widget',
        });
        const browser = await chromium.launch({ executablePath: chrome, headless: true });
        try {
            const page = await browser.newPage({ viewport: { width: 164, height: 164 } });
            const errors: string[] = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.setContent('<style>body{margin:0}canvas{width:100vw;height:100vh}</style><body></body>');
            await page.addScriptTag({ content: 'window.__name = value => value' });
            await page.evaluate(configuration => {
                let state = {
                    configuration, displayedAppearance: configuration.appearance,
                    hovered: false, interactionActive: false, rotationDrag: null,
                    visible: true, reducedMotion: false, idlePowerSaving: false,
                    collectible: { theme: 'quantumFrost', startedAt: 0, isPreview: false },
                };
                const gestures: unknown[] = [];
                Object.assign(window, {
                    gestures,
                    tcube: {
                        getSnapshot: async () => ({ state, icons: {} }),
                        onState(update: (state: object) => void) {
                            Object.assign(window, { change: (patch: object) => update(state = { ...state, ...patch }) });
                        },
                        onIcons() {}, onError() {},
                        async beginPointer() { return 42; },
                        async endPointer(request: unknown) { gestures.push(request); },
                    },
                });
                // Only delay the driver's completion signal. Use real Three.js draws, picking and DOM input.
                const proto = WebGL2RenderingContext.prototype;
                const wait = proto.clientWaitSync;
                function stallNextFrame() {
                    let stalled: WebGLSync | undefined;
                    proto.clientWaitSync = function (sync, flags, timeout) {
                        stalled ??= sync;
                        return sync === stalled ? this.TIMEOUT_EXPIRED : wait.call(this, sync, flags, timeout);
                    };
                }
                stallNextFrame();
                Object.assign(window, { stallNextFrame, resume: () => { proto.clientWaitSync = wait; } });
            }, defaultConfiguration());
            await page.addScriptTag({ content: bundle.outputFiles[0].text });
            await page.waitForFunction('widget.controller.metrics.frames > 0');
            await page.setViewportSize({ width: 328, height: 328 });
            await page.evaluate('change({hovered:true})');
            await page.mouse.click(164, 164);
            await page.mouse.down({ button: 'right' });
            await page.mouse.move(204, 204);
            await page.mouse.up({ button: 'right' });
            await page.waitForFunction('gestures.length === 2');
            assert.equal(await page.evaluate('gestures[0].hit !== null && gestures[1].button === 2'), true);
            await page.evaluate('change({hovered:false, idlePowerSaving:true, collectible:{theme:"eventHorizon",startedAt:0,isPreview:false}})');
            await page.waitForTimeout(200);
            assert.equal(await page.evaluate('widget.controller.metrics.frames'), 1, 'queued another draw before the GPU finished');
            assert.equal(await page.evaluate('document.querySelector("canvas").width'), 164);
            await page.evaluate('resume()');
            await page.waitForFunction('widget.controller.metrics.frames === 2 && widget.controller.metrics.cadence === 0');
            assert.equal(await page.evaluate('document.querySelector("canvas").width'), 328);
            assert.equal(await page.evaluate('widget.controller.cube.getObjectByName("floating-wings").visible'), true);
            // Cycling the hidden classic palette must not wake a resting collectible.
            await page.evaluate(appearance => {
                (window as any).change({ displayedAppearance: { ...appearance, primaryHex: '#112233' } });
            }, defaultConfiguration().appearance);
            await page.waitForTimeout(200);
            assert.equal(await page.evaluate('widget.controller.metrics.frames'), 2);
            assert.equal(await page.evaluate('widget.controller.cube.getObjectByName("optical-chroma").material.map === null'), true);
            await page.evaluate('change({hovered:true})');
            await page.waitForFunction('widget.controller.metrics.frames > 3');
            // A broken completion signal must not freeze all future draws indefinitely.
            const before = await page.evaluate<number>('stallNextFrame(); widget.controller.metrics.frames');
            await page.waitForFunction(`widget.controller.metrics.frames >= ${before + 2}`, undefined, { timeout: 4500 });

            // Restored contexts must redraw the equipped theme and release only their own buffers.
            await page.evaluate('resume(); window.loss = widget.controller.renderer.getContext().getExtension("WEBGL_lose_context"); loss.loseContext()');
            await page.waitForFunction('!widget.controller.cube.getObjectByName("collectible-shell")');
            await page.evaluate('loss.restoreContext()');
            await page.waitForFunction('widget.controller.cube.getObjectByName("floating-wings")?.visible');
            await page.evaluate('change({collectible:null})');
            await page.waitForFunction('widget.controller.cube.getObjectByName("glass-shell").visible && widget.controller.renderer.info.memory.textures > 0');
            const error = await page.evaluate(`dispatchEvent(new Event("pagehide")); widget.controller.renderer.getContext().getError()`);
            assert.equal(error, 0, 'WebGL error cleaning up after context restoration');
            assert.deepEqual(errors, []);
        } finally {
            await browser.close();
        }
    });
