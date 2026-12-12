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
        await page.addStyleTag({ path: resolve(dir, 'controls.css') });
        await page.addStyleTag({ path: resolve(dir, 'cube-ai.css') });
        await page.addScriptTag({ content: "window.__name = value => value;" });
        await page.evaluate(profile => {
            (window as any).sent = [];
            (window as any).tcube = {
                readCubeAIClipboard: async () => ({ text: 'Updated log', truncated: false }),
                runDirectAITextAction: async ({ text }: { text: string }) => {
                    (window as any).sent.push(text);
                    return { output: 'Summary' };
                },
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
                    (window as any).preview = (actionId: string) => open({
                        target: { kind: 'builtIn', actionId, name: '运维' },
                        aiState: { isConfigured: true, activeProfileName: profile.name },
                        sourceText: 'Original log', existingGroups: [], truncated: false,
                    });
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
        for (const id of ['analyzeLog', 'incidentBrief']) {
            await page.evaluate(id => (window as any).preview(id), id);
            const input = page.locator('textarea').first();
            assert.equal(await input.inputValue(), 'Original log');
            await page.getByRole('button', { name: '重读剪贴板' }).click({ timeout: 2000 });
            assert.equal(await input.inputValue(), 'Updated log');
            assert.deepEqual(await page.evaluate(() => (window as any).sent), []);
        }
        await page.locator('textarea').first().fill('Edited log');
        await run.click({ timeout: 2000 });
        assert.deepEqual(await page.evaluate(() => (window as any).sent), ['Edited log']);
    } finally { await browser.close(); }
});

test('loading snippets after history preserves history controls and room for the selected text', { skip: !chrome }, async () => {
    const browser = await chromium.launch({ executablePath: chrome });
    try {
        const page = await browser.newPage({ viewport: { width: 800, height: 560 }, colorScheme: 'dark' });
        page.setDefaultTimeout(3000);
        const dir = resolve('src/renderer');
        const bundle = await build({ entryPoints: [resolve(dir, 'library.ts')], bundle: true, write: false });
        await page.route('https://library.invalid/**', route => {
            const name = new URL(route.request().url()).pathname.slice(1);
            if (name === 'library.js') return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text });
            if (['library.html', 'library.css', 'controls.css'].includes(name)) return route.fulfill({ path: resolve(dir, name) });
            return route.abort();
        });
        await page.addInitScript(() => {
            (window as any).__name = (fn: unknown) => fn;
            const entries = Array.from({length: 8}, (_, i) => ({
                id: crypto.randomUUID(), text: '交接记录 ' + i, copiedAt: Date.now() - i * 60000, category: '沟通与文档',
            }));
            (window as any).tcube = new Proxy({
                getLibrary: () => new Promise(resolve => {
                    (window as any).finishLibrary = () => resolve({ version: 1, items: [] });
                }),
                getClipboardHistory: async () => ({ isEnabled: true, entries, images: [], totalBytes: 84, archiveEnabled: true }),
                getAIState: async () => ({ isConfigured: true, settings: { clipboardArchiveEnabled: true }, digests: [],
                    currentWeek: { shortLabel: '本周' }, previousWeek: { shortLabel: '上周' } }),
                showLibraryWithAI: async () => {},
            }, { get: (obj, key: string) => Reflect.get(obj, key) ?? (key.startsWith('on') ? () => () => {} : undefined) });
        });
        await page.goto('https://library.invalid/library.html');
        await page.locator('.history-row').first().waitFor({ state: 'attached' });
        await page.evaluate(() => (window as any).finishLibrary());
        await page.locator('#history-mode').click();
        assert.ok(await page.getByRole('button', { name: '清空历史' }).isEnabled());
        assert.ok(await page.getByRole('button', { name: /AI 分类/ }).isEnabled());
        const region = await page.locator('#history-panel .history-columns').boundingBox();
        assert.ok(region && region.height >= 340);
        assert.ok(await page.locator('#history-panel .history-detail').evaluate(el => el.scrollHeight <= el.clientHeight));
        await page.locator('.archive-info').click();
        assert.ok(await page.locator('.history-privacy').isVisible());
        await page.keyboard.press('Escape');
        await page.locator('#library-mode').click();
        await page.getByRole('button', { name: /导入与导出/ }).click();
        assert.ok(await page.locator('#import-replace').isVisible());
        await page.keyboard.press('Escape');
        assert.ok(await page.locator('#add').isVisible());
        assert.equal(await page.evaluate(() => document.body.scrollWidth), 800);
    } finally { await browser.close(); }
});
