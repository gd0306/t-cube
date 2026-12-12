import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { makeDefaultAIProfile } from '../src/shared/ai-assistant';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const chrome = [
    chromium.executablePath(),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    resolve(process.env.ProgramFiles ?? 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'),
    resolve(process.env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe'),
].find(file => existsSync(file));

test('a compact AI card keeps the model destination and Run button visible with a long slot name', { skip: !chrome }, async () => {
    const browser = await chromium.launch({ executablePath: chrome });
    try {
        const page = await browser.newPage({ viewport: { width: 320, height: 320 }, deviceScaleFactor: 1.5 });
        const dir = resolve('src/renderer');
        const built = await build({ entryPoints: [resolve(dir, 'cube-ai.ts')], bundle: true, write: false });
        await page.setContent('<main id="app" class="cube-ai-shell"></main>');
        await page.addStyleTag({ path: resolve(dir, 'cube-ai.css') });
        await page.evaluate(profile => {
            (window as any).tcube = {
                onAIStateChanged(handler: (state: unknown) => void) {
                    (window as any).changeProfile = (name?: string) => {
                        const remote = { ...profile, name: name ?? profile.name, baseURL: 'https://example.invalid/v1' };
                        handler({
                            isConfigured: true, activeProfileName: remote.name,
                            settings: { profiles: [remote], activeProfileID: remote.id },
                        });
                    };
                },
                onCubeAIActionOpened(open: (value: unknown) => void) {
                    open({
                        target: { kind: 'builtIn', actionId: 'translate', name: '中英互译' },
                        slotTitle: '翻译外部服务故障报告并提取待办'.repeat(3),
                        aiState: {
                            isConfigured: true, activeProfileName: profile.name,
                            settings: { profiles: [profile], activeProfileID: profile.id },
                        },
                        sourceText: '', existingGroups: [], truncated: false,
                    });
                },
            };
        }, makeDefaultAIProfile('ollama'));
        await page.addScriptTag({ content: built.outputFiles[0].text });
        const run = page.getByRole('button', { name: /执行/ });
        await run.waitFor({ timeout: 2000 });
        const badge = page.locator('.model-pill');
        assert.ok(await badge.evaluate(element => element.scrollWidth <= element.clientWidth));
        assert.equal(await badge.innerText(), '本机 · Ollama');
        await page.evaluate(() => (window as any).changeProfile());
        assert.equal(await badge.innerText(), '远端 · Ollama');
        assert.equal(await badge.getAttribute('title'), 'example.invalid');
        await page.evaluate(() => (window as any).changeProfile('工作站'));
        assert.equal(await badge.innerText(), '远端 · 工作站');
        const bounds = await run.boundingBox();
        assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 320);
        assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 320);
        await page.locator('textarea').first().fill('Sample');
        await run.click({ trial: true, timeout: 2000 });
    } finally { await browser.close(); }
});
