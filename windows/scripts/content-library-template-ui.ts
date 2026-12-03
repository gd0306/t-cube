import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import type { SnippetLibrary } from '../src/shared/productivity';

const library: SnippetLibrary = { version: 1, items: [
    { id: '00000000-0000-4000-8000-000000000001', title: 'Clipboard only', group: '', body: 'before {{clipboard}} after', fields: [], isFavorite: false, isTemplate: true },
    { id: '00000000-0000-4000-8000-000000000002', title: 'Clipboard with field', group: '', body: '{{receiver}}: {{剪贴板}} / {{Clipboard}}', fields: [], isFavorite: false, isTemplate: true },
    { id: '00000000-0000-4000-8000-000000000003', title: 'Plain text', group: '', body: '{{clipboard}} literal', fields: [], isFavorite: false },
] };
const renderer = await build({ entryPoints: ['src/renderer/library.ts'], bundle: true, write: false, format: 'iife', platform: 'browser' });
const browser = await chromium.launch({ headless: true, executablePath: process.env.TCUBE_CHROME_EXECUTABLE ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined) });
try {
    const page = await browser.newPage();
    let clipboard = 'original clipboard', reads = 0;
    const uses: { text: string; paste: boolean }[] = [];
    await page.exposeFunction('fixtureRead', () => { reads++; return clipboard; });
    await page.exposeFunction('fixtureUse', (request: { text: string; paste: boolean }) => { uses.push(request); return { status: `Used fixture ${uses.length}` }; });
    const html = await readFile('src/renderer/library.html', 'utf8');
    await page.setContent(html.replace(/<meta[^>]*Content-Security-Policy[^>]*>/i, '').replace(/<script[^>]*><\/script>/g, ''));
    await page.addScriptTag({ content: 'window.__name = value => value;' });
    await page.evaluate(fixture => {
        const runtime = window as unknown as { fixtureRead: () => Promise<string>; fixtureUse: (request: unknown) => Promise<unknown>; tcube: unknown };
        const subscription = () => () => {};
        runtime.tcube = {
            captureClipboard: runtime.fixtureRead, useSnippetText: runtime.fixtureUse,
            getLibrary: async () => fixture,
            getClipboardHistory: async () => ({ isEnabled: false, entries: [], totalBytes: 0 }),
            onClipboardHistoryChanged: subscription, onShowClipboardHistory: subscription,
            onLibraryCapture: subscription, onLibraryChanged: subscription,
        };
    }, library);
    await page.addScriptTag({ content: renderer.outputFiles[0].text });

    // Opening a clipboard template reads only on request, even if it has no manual fields.
    await page.getByRole('button', { name: '复制全部', exact: true }).click({ timeout: 3000 });
    await page.locator('#detail pre').filter({ hasText: 'before original clipboard after' }).waitFor({ timeout: 3000 });
    assert.equal(reads, 1);
    assert.deepEqual(uses, []);
    clipboard = 'changed during preview';
    await page.getByRole('button', { name: '复制', exact: true }).click();
    await page.getByText('Used fixture 1', { exact: true }).waitFor();
    assert.deepEqual(uses, [{ text: 'before original clipboard after', paste: false }]);
    assert.equal(reads, 1);

    await page.getByRole('button', { name: /Clipboard with field/ }).click();
    await page.getByRole('button', { name: '粘贴全部', exact: true }).click();
    await page.getByRole('textbox', { name: 'receiver' }).fill('Alice');
    await page.locator('#detail pre').filter({ hasText: 'Alice: changed during preview / changed during preview' }).waitFor();
    clipboard = 'later clipboard';
    await page.getByRole('button', { name: '粘贴', exact: true }).click();
    await page.getByText('Used fixture 2', { exact: true }).waitFor();
    assert.deepEqual(uses[1], { text: 'Alice: changed during preview / changed during preview', paste: true });
    assert.equal(reads, 2);

    await page.getByRole('button', { name: /Plain text/ }).click();
    await page.getByRole('button', { name: '复制全部', exact: true }).click();
    await page.getByText('Used fixture 3', { exact: true }).waitFor();
    assert.deepEqual(uses[2], { text: '{{clipboard}} literal', paste: false });
    assert.equal(reads, 2);
    console.log('Content library uses one clipboard snapshot per confirmed template and leaves literal placeholders intact.');
} finally {
    await browser.close();
}
