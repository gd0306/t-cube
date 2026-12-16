import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const repoRoot = process.cwd().endsWith('/windows') ? process.cwd().slice(0, -8) : process.cwd();

test('unsigned reminder settings expose default-off checks and a manual release page without installation', { skip: !existsSync(chrome) }, async () => {
    const browser = await chromium.launch({ executablePath: chrome, headless: true });
    try {
        const page = await browser.newPage();
        await page.setContent('<main></main>');
        await page.addScriptTag({ content: 'window.__name = (value) => value;' });
        page.setDefaultTimeout(2000);
        await page.evaluate(() => {
            const state = { loginEnabled: false, loginSupported: true, automaticUpdates: false, updatesEnabled: false, updateReady: false, updateMode: 'reminder', checksSupported: true, version: '0.18.1', releaseURL: 'https://github.com/gd0306/t-cube/releases', status: '自动检查默认关闭' };
            (window as any).calls = { checks: 0, opens: 0, login: 0 };
            (window as any).tcube = { getLifecycleState: async () => state, setAutomaticUpdates: async (enabled: boolean) => ({ ...state, automaticUpdates: enabled }), setLoginEnabled: async (enabled: boolean) => { (window as any).calls.login++; return { ...state, loginEnabled: enabled }; }, checkForUpdates: async () => { (window as any).calls.checks++; return { ...state, latestVersion: '0.19.0', status: '发现新版本 0.19.0' }; }, openReleasePage: async () => { (window as any).calls.opens++; } };
        });
        const built = await build({ stdin: { contents: "import {renderLifecycle} from './windows/src/renderer/lifecycle'; renderLifecycle(document.querySelector('main')!);", resolveDir: repoRoot, loader: 'ts' }, bundle: true, write: false, platform: 'browser', format: 'iife' });
        await page.addScriptTag({ content: built.outputFiles[0].text });
        const automatic = page.getByLabel('自动检查新版本（仅提醒）');
        await automatic.waitFor(); assert.equal(await automatic.isChecked(), false); assert.equal(await automatic.isEnabled(), true);
        const check = page.getByRole('button', { name: '检查更新', exact: true }); assert.equal(await check.isEnabled(), true);
        assert.equal(await page.getByRole('button', { name: '重启并安装更新' }).isVisible(), false);
        assert.deepEqual(await page.evaluate(() => (window as any).calls), { checks: 0, opens: 0, login: 0 });
        await check.click(); await page.getByText('发现新版本 0.19.0', { exact: true }).waitFor(); assert.match(await page.locator('main').innerText(), /最新版本 0.19.0/);
        await page.getByRole('button', { name: '打开发布页面' }).click();
        assert.deepEqual(await page.evaluate(() => (window as any).calls), { checks: 1, opens: 1, login: 0 });
    } finally { await browser.close(); }
});

test('device identity copies through main-process IPC with visible feedback and readable help popover in light and dark mode', { skip: !existsSync(chrome) }, async () => {
    const controlsCss = await readFile(path.join(repoRoot, 'windows/src/renderer/controls.css'), 'utf8');
    const css = await readFile(path.join(repoRoot, 'windows/src/renderer/settings.css'), 'utf8');
    const built = await build({
        stdin: {
            contents: "import {renderLifecycle} from './windows/src/renderer/lifecycle'; (window as any).__cleanupLifecycle = renderLifecycle(document.querySelector('#content')!);",
            resolveDir: repoRoot,
            loader: 'ts',
        },
        bundle: true,
        write: false,
        platform: 'browser',
        format: 'iife',
    });

    const browser = await chromium.launch({ executablePath: chrome, headless: true });
    try {
        for (const scheme of ['light', 'dark'] as const) {
            const context = await browser.newContext({ colorScheme: scheme });
            try {
                const page = await context.newPage();
                await page.setContent(`<!doctype html><html><head><style>${controlsCss}\n${css}</style></head><body><div id="content"></div></body></html>`);
                await page.addScriptTag({ content: 'window.__name = (value) => value;' });
                page.setDefaultTimeout(2000);
                await page.evaluate(() => {
                    const state = { loginEnabled: false, loginSupported: true, automaticUpdates: false, updatesEnabled: false, updateReady: false, updateMode: 'reminder', checksSupported: true, version: '0.27.2', releaseURL: 'https://github.com/gd0306/t-cube/releases', status: '自动检查默认关闭' };
                    (window as any).__copyCalls = 0;
                    (window as any).__failCopy = false;
                    (window as any).tcube = {
                        getLifecycleState: async () => state,
                        setAutomaticUpdates: async () => state,
                        setLoginEnabled: async () => state,
                        checkForUpdates: async () => state,
                        openReleasePage: async () => {},
                        getCollectibles: async () => ({ deviceId: 'TC-W-ABCD-1234-EF56-9' }),
                        copyDeviceId: async () => {
                            (window as any).__copyCalls += 1;
                            if ((window as any).__failCopy) throw new Error('clipboard unavailable');
                            return 'TC-W-ABCD-1234-EF56-9';
                        },
                    };
                });
                await page.addScriptTag({ content: built.outputFiles[0].text });

                await page.getByText('TC-W-ABCD-1234-EF56-9', { exact: true }).waitFor();
                const copyBtn = page.locator('.device-identity-copy-btn');
                await copyBtn.click();
                await page.getByText('已复制到剪贴板', { exact: true }).waitFor();
                assert.equal(await copyBtn.textContent(), '✓ 已复制');
                assert.equal(await page.evaluate(() => (window as any).__copyCalls), 1);

                // Failure feedback must be shown instead of failing silently.
                await page.evaluate(() => { (window as any).__failCopy = true; });
                await copyBtn.click();
                await page.getByText('复制失败，请手动选中复制', { exact: true }).waitFor();
                assert.equal(await page.evaluate(() => (window as any).__copyCalls), 2);

                // Open the '?' help popover and verify readable contrast in both color schemes.
                const helpBtn = page.locator('.device-identity-help-btn');
                await helpBtn.click();
                const popover = page.locator('.device-identity-popover');
                await popover.waitFor({ state: 'visible' });
                const styles = await popover.evaluate(el => {
                    const pop = getComputedStyle(el);
                    const title = getComputedStyle(el.querySelector('.device-identity-popover-title')!);
                    const list = getComputedStyle(el.querySelector('.device-identity-popover-list')!);
                    return {
                        bg: pop.backgroundColor,
                        titleColor: title.color,
                        listColor: list.color,
                        listOpacity: list.opacity,
                    };
                });

                if (scheme === 'light') {
                    assert.equal(styles.bg, 'rgb(255, 255, 255)', 'Light mode popover must use opaque white surface');
                    assert.equal(styles.titleColor, 'rgb(32, 39, 49)', 'Light mode popover title must be dark ink');
                    assert.equal(styles.listColor, 'rgb(86, 99, 118)', 'Light mode popover list must be readable muted ink');
                } else {
                    assert.equal(styles.bg, 'rgb(34, 44, 58)', 'Dark mode popover must use dark slate surface');
                    assert.equal(styles.titleColor, 'rgb(242, 243, 246)', 'Dark mode popover title must be light ink');
                    assert.equal(styles.listColor, 'rgb(182, 192, 205)', 'Dark mode popover list must be light muted ink');
                }
                assert.equal(styles.listOpacity, '1');

                // Escape closes the popover cleanly.
                await page.keyboard.press('Escape');
                assert.equal(await popover.isVisible(), false);
            } finally {
                await context.close();
            }
        }
    } finally {
        await browser.close();
    }
});
