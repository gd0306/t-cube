// Isolated renderer smoke: no Electron main process, native driver, or user files.
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const root = path.resolve('dist/renderer');
const files: Record<string, string> = { '/display-input.html': 'text/html', '/display-input.js': 'text/javascript', '/display-input.css': 'text/css' };
const server = createServer((request, response) => {
    const name = request.url ?? ''; if (!files[name]) { response.writeHead(404).end(); return; }
    void readFile(path.join(root, name)).then(data => { response.writeHead(200, { 'content-type': files[name] }); response.end(data); }, () => response.writeHead(404).end());
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const address = server.address(); if (!address || typeof address === 'string') throw new Error('No preview port');
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
interface Fixture { requests: { id: string; target: string | number }[]; result: unknown; complete(): void; displays: { identity: string; name: string; reading: { current: number; maximum: number } | null; unavailable?: string }[]; changed(): void }
type PreviewWindow = Window & { fixture: Fixture };
try {
    await mkdir('.cache/display-input-preview', { recursive: true });
    for (const theme of ['light', 'dark'] as const) {
        const page = await browser.newPage({ viewport: { width: 400, height: 520 }, colorScheme: theme });
        page.setDefaultTimeout(5000);
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript({ content: `
            const identity = 'preview-monitor';
            window.fixture = { requests: [], result: null, complete: null, changed: null, displays: [{ identity, name: 'Studio monitor · DISPLAY1', reading: { current: 5, maximum: 14 }, brightness: { current: 40, maximum: 100 } }] };
            window.displayInput = {
                list: async () => ({ result: { status: 'listed', displays: structuredClone(window.fixture.displays) }, mappings: { [identity]: { typeC: 7, hdmi: 5 } } }),
                save: async () => {}, remove: async () => {}, close: async () => {}, onDisplaysChanged: callback => { window.fixture.changed = callback; },
                switch: (id, target) => {
                    window.fixture.requests.push({id, target});
                    return new Promise(resolve => { window.fixture.complete = () => resolve(window.fixture.result); });
                },
                brightness: async () => window.fixture.result
            };` });
        for (const scenario of [
            { status: 'confirmed', reading: { current: 7, maximum: 14 }, text: '输入源已切换。', checked: 'typeC', disabled: false },
            { status: 'no-op', reading: { current: 7, maximum: 14 }, text: '当前已使用此输入源。', checked: 'typeC', disabled: false },
            { status: 'not-applied', reading: { current: 5, maximum: 14 }, text: '显示器没有切换输入源。', checked: 'hdmi', disabled: false },
            { status: 'sent-unconfirmed', text: '切换请求未确认，可能已执行；请查看画面。', checked: null, disabled: true }
        ]) {
            await page.goto(`http://127.0.0.1:${address.port}/display-input.html`);
            const group = page.getByRole('radiogroup', { name: '输入源', exact: true });
            const left = page.getByRole('radio', { name: 'Type-C', exact: true });
            const right = page.getByRole('radio', { name: 'HDMI', exact: true });
            await group.waitFor(); await page.locator('#source:not([disabled])').waitFor();
            assert.equal(await right.isChecked(), true);
            assert.equal(await left.isChecked(), false);
            await right.click();
            assert.deepEqual(await page.evaluate(() => (window as unknown as PreviewWindow).fixture.requests), []);
            if (scenario.status === 'confirmed') await page.screenshot({ path: `.cache/display-input-preview/${theme}-generic.png`, fullPage: true, animations: 'disabled' });
            await page.evaluate(value => { (window as unknown as PreviewWindow).fixture.result = value; }, scenario);
            if (scenario.status === 'confirmed') { await right.focus(); await page.keyboard.press('ArrowLeft'); }
            else await left.click();
            assert.equal(await left.isDisabled(), true);
            assert.equal(await right.isDisabled(), true);
            assert.equal(await right.isChecked(), true, 'Keep confirmed input until readback');
            await left.dispatchEvent('change');
            assert.deepEqual(await page.evaluate(() => (window as unknown as PreviewWindow).fixture.requests), [{ id: 'preview-monitor', target: 7 }]);
            await page.evaluate(() => (window as unknown as PreviewWindow).fixture.complete());
            await page.getByText(scenario.text, { exact: true }).waitFor();
            assert.equal(await left.isDisabled(), scenario.disabled);
            assert.equal(await right.isDisabled(), scenario.disabled);
            assert.equal(await left.isChecked(), scenario.checked === 'typeC');
            assert.equal(await right.isChecked(), scenario.checked === 'hdmi');
            if (scenario.status === 'confirmed') {
                await left.focus(); await page.keyboard.press('ArrowRight');
                assert.deepEqual(await page.evaluate(() => (window as unknown as PreviewWindow).fixture.requests), [
                    { id: 'preview-monitor', target: 7 }, { id: 'preview-monitor', target: 5 }
                ]);
                await page.evaluate(() => {
                    (window as unknown as PreviewWindow).fixture.result = { status: 'confirmed', reading: { current: 5, maximum: 14 } };
                    (window as unknown as PreviewWindow).fixture.complete();
                });
                await page.locator('#source:not([disabled])').waitFor();
                assert.equal(await right.isChecked(), true);
                await page.emulateMedia({ reducedMotion: 'reduce' });
                assert.equal(await page.locator('.source-selection').evaluate(element => getComputedStyle(element).transitionDuration), '0s');
                await page.emulateMedia({ reducedMotion: 'no-preference' });
            }
            if (scenario.status === 'sent-unconfirmed') await page.screenshot({ path: `.cache/display-input-preview/${theme}-unconfirmed.png`, fullPage: true, animations: 'disabled' });
        }
        await page.goto(`http://127.0.0.1:${address.port}/display-input.html`);
        const brightness = page.locator('#brightness');
        const preset = page.locator('[data-brightness-preset="90"]');
        for (const scenario of [
            { result: { status: 'brightness-confirmed', brightness: { current: 90, maximum: 100 } }, text: '已确认显示器亮度为 90%。', value: '90%' },
            { result: { status: 'brightness-mismatch', brightness: { current: 30, maximum: 100 } }, text: '目标亮度 90%，显示器回读为 30%。', value: '30%' },
            { result: { status: 'brightness-unconfirmed' }, text: '已发送调节指令，但无法确认亮度。请刷新显示器。', value: '无法读取' },
        ]) {
            await page.evaluate(result => { (window as unknown as PreviewWindow).fixture.result = result; }, scenario.result);
            await preset.click();
            await page.getByText(scenario.text, { exact: true }).waitFor();
            assert.equal(await page.locator('#brightness-value').textContent(), scenario.value);
        }
        assert.equal(await brightness.isDisabled(), true);
        await page.getByRole('button', { name: '刷新', exact: true }).click();
        await page.locator('#brightness:not([disabled])').waitFor();
        assert.equal(await page.locator('#brightness-value').textContent(), '40%');
        // Hot-plug preserves an existing identity and never selects a different monitor on removal.
        await page.goto(`http://127.0.0.1:${address.port}/display-input.html`);
        await page.locator('#source:not([disabled])').waitFor();
        await page.evaluate(() => {
            const fixture = (window as unknown as PreviewWindow).fixture;
            fixture.displays.push({ identity: 'second-monitor', name: 'Generic monitor · DISPLAY2', reading: { current: 17, maximum: 3 } });
            fixture.changed();
        });
        await page.locator('#display option').nth(2).waitFor({ state: 'attached' });
        assert.equal(await page.locator('#display').inputValue(), '0');
        await page.locator('#display').selectOption('1');
        assert.equal(await page.getByRole('radio', { name: 'Type-C', exact: true }).isDisabled(), true);
        await page.locator('#help summary').click();
        await page.locator('#help ol').waitFor({ state: 'visible' });
        await page.locator('#setup summary').click();
        await page.screenshot({ path: `.cache/display-input-preview/${theme}-help.png`, fullPage: true, animations: 'disabled' });
        await page.evaluate(() => {
            const fixture = (window as unknown as PreviewWindow).fixture;
            fixture.displays = fixture.displays.slice(0, 1);
            fixture.changed();
        });
        await page.locator('#display option').nth(2).waitFor({ state: 'detached' });
        assert.equal(await page.locator('#display').inputValue(), '', 'Removed selection must not fall back to another monitor');
        assert.equal(await page.getByRole('radio', { name: 'HDMI', exact: true }).isDisabled(), true);
        await page.getByRole('button', { name: '刷新', exact: true }).click();
        await page.locator('#display:not([disabled])').waitFor();
        assert.equal(await page.locator('#display').inputValue(), '', 'Later refresh must preserve the explicit empty selection');
        assert.deepEqual(await page.evaluate(() => (window as unknown as PreviewWindow).fixture.requests), []);
        await page.evaluate(() => {
            const fixture = (window as unknown as PreviewWindow).fixture;
            fixture.displays = [{ identity: '', name: 'Ambiguous monitor', reading: null, unavailable: 'identity' }];
            fixture.changed();
        });
        await page.locator('#display option', { hasText: 'Ambiguous monitor' }).waitFor({ state: 'attached' });
        await page.locator('#display').selectOption('0');
        assert.equal(await page.locator('#save').isDisabled(), true);
        assert.equal(await page.getByRole('radio', { name: 'HDMI', exact: true }).isDisabled(), true);
        assert.deepEqual(errors, []);
        await page.close();
    }
} finally { await browser.close(); server.close(); }
