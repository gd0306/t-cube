import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitWebsiteTitle, padTransparentRGB, wheelDelta } from '../src/renderer/util';

test('website captions normalize whitespace and truncate measured graphemes with an ellipsis', () => {
    const fit = fitWebsiteTitle;
    const measure = (text: string) => Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)).length * 10;
    assert.equal(fit('  文档\n  入口  ', 100, measure), '文档 入口');
    assert.equal(fit('文档入口很长', 40, measure), '文档入…');
    assert.equal(fit('👨‍👩‍👧‍👦ABC', 30, measure), '👨‍👩‍👧‍👦A…');
    assert.equal(fit('A'.repeat(10000), 100000, measure), 'A'.repeat(119) + '…');
    assert.equal(fit('文档', 5, measure), '');
    assert.equal(fit('文档', NaN, measure), '');
});

test('transparent padding extends color without changing coverage', () => {
    const data = new Uint8ClampedArray(5 * 4);
    data.set([100, 150, 200, 255], 8);
    padTransparentRGB(data, 5, 1, 1);
    assert.deepEqual(
        Array.from(data),
        [0, 0, 0, 0, 100, 150, 200, 0, 100, 150, 200, 255, 100, 150, 200, 0, 0, 0, 0, 0],
    );
});
test('wheel maps Chrome vertical and shift wheel to native axes', () => {
    assert.deepEqual(wheelDelta(0, 3, false, 0), { dx: 0, dy: -3, precise: true });
    assert.deepEqual(wheelDelta(0, 1, true, 1), { dx: -1, dy: 0, precise: false });
});

import {
    PreferenceQueue,
    NameDraft,
    cubeGroupsRenderKey,
    extractSensitiveConfirmPrompt,
    formatSettingsError,
    gestureHit,
    shouldDeferFormRender,
    shouldDeferSettingsRender,
} from '../src/renderer/state';
import { defaultConfiguration } from '../src/core/configuration';

test('cancelled or lost pointer capture never sends a picked hit', () => {
    const hit = { face: 'front' as const, slot: 1 };
    assert.deepEqual(
        gestureHit('pointerup', () => hit),
        hit,
    );
    assert.equal(
        gestureHit('pointercancel', () => {
            throw new Error('must not pick');
        }),
        null,
    );
    assert.equal(
        gestureHit('lostpointercapture', () => {
            throw new Error('must not pick');
        }),
        null,
    );
});

test('rapid preference edits are serialized and rebased on acknowledged configuration', async () => {
    let stored = defaultConfiguration();
    let release!: () => void;
    const first = new Promise<void>((resolve) => {
        release = resolve;
    });
    let calls = 0;
    const queue = new PreferenceQueue(
        stored,
        async (config) => {
            calls++;
            if (calls === 1) await first;
            stored = structuredClone(config);
        },
        async () => structuredClone(stored),
    );
    const a = queue.edit((c) => {
        c.hover.multiplier = 2;
    });
    const b = queue.edit((c) => {
        c.autoRotatesWhenIdle = false;
    });
    assert.equal(queue.draft.hover.multiplier, 2);
    assert.equal(queue.draft.autoRotatesWhenIdle, false);
    release();
    await Promise.all([a, b]);
    assert.equal(stored.hover.multiplier, 2);
    assert.equal(stored.autoRotatesWhenIdle, false);
});

test('name draft survives unrelated refresh until its rename is confirmed', () => {
    const draft = new NameDraft();
    draft.change('front', '正在输入');
    assert.equal(draft.value('front', '旧名称'), '正在输入');
    draft.commit('front', '正在输入');
    draft.observe('front', '旧名称');
    assert.equal(draft.value('front', '旧名称'), '正在输入');
    draft.observe('front', '正在输入');
    assert.equal(draft.value('front', '新名称'), '新名称');
});

test('icon refresh defers settings redraw while group name is focused', () => {
    assert.equal(shouldDeferSettingsRender('groups', 'group-name'), true);
    assert.equal(shouldDeferSettingsRender('groups', null), false);
    assert.equal(shouldDeferSettingsRender('appearance', 'group-name'), false);
});

test('settings refresh preserves focused native select menus on every page', () => {
    assert.equal(shouldDeferSettingsRender('appearance', 'material', 'SELECT'), true);
    assert.equal(shouldDeferSettingsRender('appearance', 'style', 'SELECT'), true);
    assert.equal(shouldDeferSettingsRender('behavior', null, 'SELECT'), true);
    assert.equal(shouldDeferSettingsRender('appearance', null, 'BUTTON'), false);
});

test('website globe uses a monochrome bounded canvas path rather than a text prefix', async () => {
    const { drawWebsiteGlobe } = await import('../src/renderer/util');
    const ellipses: number[][] = [];
    let strokes = 0, text = 0;
    const context = {
        save() {}, restore() {}, beginPath() {},
        ellipse(...values: number[]) { ellipses.push(values); },
        moveTo() {}, lineTo() {}, stroke() { strokes++; },
        fillText() { text++; }, strokeStyle: '', lineWidth: 0,
    };
    drawWebsiteGlobe(context as unknown as CanvasRenderingContext2D, 10, 20, 16);
    assert.equal(context.strokeStyle, 'white');
    assert.equal(strokes, 1); assert.equal(text, 0);
    assert.equal(ellipses.length, 2);
    for (const [x, y, rx, ry] of ellipses) {
        assert.equal(x, 18); assert.equal(y, 28);
        assert.ok(x - rx >= 10 && x + rx <= 26 && y - ry >= 20 && y + ry <= 36);
    }
});

test('formatSettingsError strips Electron IPC wrappers and suppresses internal sensitive-confirm signals', () => {
    assert.equal(formatSettingsError(new Error('保存失败')), '保存失败');
    assert.equal(
        formatSettingsError(new Error("Error invoking remote method 'tcube:rename': Error: 名称不能为空")),
        '名称不能为空',
    );
    assert.equal(
        formatSettingsError('SENSITIVE_CONFIRM_REQUIRED:检测到可能包含密钥、令牌或敏感凭证。确定要发送到当前配置的 AI 模型吗？'),
        '',
    );
    assert.equal(
        formatSettingsError(new Error("Error invoking remote method 'tcube:ai:run-direct-text-action': Error: SENSITIVE_CONFIRM_REQUIRED:检测到可能包含密钥")),
        '',
    );
    assert.equal(
        extractSensitiveConfirmPrompt(new Error("Error invoking remote method 'tcube:clipboard-sync-push-entry': Error: SENSITIVE_CONFIRM_REQUIRED:检测到可能包含密钥")),
        '检测到可能包含密钥',
    );
    assert.equal(extractSensitiveConfirmPrompt(new Error('普通网络错误')), null);
});

test('settings error banner is dismissible and clears when switching pages', async () => {
    const { readFile } = await import('node:fs/promises');
    const path = await import('node:path');
    const ts = await readFile(path.resolve('src/renderer/settings.ts'), 'utf8');
    const css = await readFile(path.resolve('src/renderer/settings.css'), 'utf8');
    assert.match(ts, /error-dismiss/);
    assert.match(ts, /function selectPage\([\s\S]*?clearError\(\)/);
    assert.match(css, /\.error-dismiss/);
});

test('cubeGroupsRenderKey ignores hover, controlHeld, and non-group changes while tracking group slot edits', () => {
    const base = defaultConfiguration();
    const moved = structuredClone(base);
    moved.windowPosition = { x: 500, y: 300 };
    assert.equal(cubeGroupsRenderKey(base.groups), cubeGroupsRenderKey(moved.groups));

    const renamed = structuredClone(base);
    renamed.groups.front.name = '沟通';
    assert.notEqual(cubeGroupsRenderKey(base.groups), cubeGroupsRenderKey(renamed.groups));

    const pinned = structuredClone(base);
    pinned.groups.front.slots[0] = { id: '1', name: '中英互译', path: 'tcube-action://ai/translate', kind: 'action' };
    assert.notEqual(cubeGroupsRenderKey(base.groups), cubeGroupsRenderKey(pinned.groups));
});

test('shouldDeferFormRender protects focused form inputs from background DOM rebuilds', () => {
    assert.equal(shouldDeferFormRender(true, 'INPUT'), true);
    assert.equal(shouldDeferFormRender(true, 'TEXTAREA'), true);
    assert.equal(shouldDeferFormRender(true, 'SELECT'), true);
    assert.equal(shouldDeferFormRender(true, 'BUTTON'), false);
    assert.equal(shouldDeferFormRender(false, 'INPUT'), false);
});

test('ai-settings filters onState updates by group key and defers background redraws while editing inputs', async () => {
    const { readFile } = await import('node:fs/promises');
    const path = await import('node:path');
    const aiSettings = await readFile(path.resolve('src/renderer/ai-settings.ts'), 'utf8');
    assert.match(aiSettings, /cubeGroupsRenderKey/);
    assert.match(aiSettings, /shouldDeferFormRender/);
    assert.match(aiSettings, /focusout/);
});

test('settings.html adds sync sidebar tab between ai and maintenance and settings.ts wires renderClipboardSyncSettings', async () => {
    const { readFile } = await import('node:fs/promises');
    const path = await import('node:path');
    const html = await readFile(path.resolve('src/renderer/settings.html'), 'utf8');
    const ts = await readFile(path.resolve('src/renderer/settings.ts'), 'utf8');
    const css = await readFile(path.resolve('src/renderer/settings.css'), 'utf8');

    const aiIdx = html.indexOf('data-page="ai"');
    const syncIdx = html.indexOf('data-page="sync"');
    const maintIdx = html.indexOf('data-page="maintenance"');
    assert.ok(aiIdx !== -1 && syncIdx !== -1 && maintIdx !== -1, 'sync nav item must exist');
    assert.ok(aiIdx < syncIdx && syncIdx < maintIdx, 'sync nav item must sit between ai and maintenance');
    assert.match(html, /data-page="sync"[^>]*><svg[^>]*>[\s\S]*?<\/svg><span>跨设备同步<\/span><\/button>/);

    assert.match(ts, /renderClipboardSyncSettings/);
    assert.match(ts, /page === 'sync' && content\.querySelector\('\.sync-settings-root'\)/);
    assert.match(css, /\.sync-settings-root/);

    const smoke = await readFile(path.resolve('scripts/smoke.ts'), 'utf8');
    assert.match(smoke, /locator\('nav svg'\)\.count\(\), 8/);
});

test('clipboard-sync-settings renders states, write-only key flows, validation draft preservation, and focus protection', async (t) => {
    const { existsSync } = await import('node:fs');
    const { readFile } = await import('node:fs/promises');
    const path = await import('node:path');
    const { build } = await import('esbuild');
    const { chromium } = await import('playwright');
    const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    if (!existsSync(chrome)) {
        t.skip('Google Chrome not found');
        return;
    }

    const syncSettingsSource = await readFile(path.resolve('src/renderer/clipboard-sync-settings.ts'), 'utf8');
    assert.match(syncSettingsSource, /shouldDeferFormRender/);
    assert.match(syncSettingsSource, /focusout/);

    const built = await build({
        stdin: {
            contents: `
                import { renderClipboardSyncSettings } from './src/renderer/clipboard-sync-settings';
                (window as any).__renderSync = renderClipboardSyncSettings;
            `,
            resolveDir: process.cwd(),
            loader: 'ts',
        },
        bundle: true,
        write: false,
        platform: 'browser',
        format: 'iife',
    });

    const browser = await chromium.launch({ executablePath: chrome, headless: true });
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(3000);
        await page.setContent('<main id="content"></main>');
        await page.addScriptTag({ content: 'window.__name = (value) => value;' });
        await page.evaluate(() => {
            let state: any = {
                settings: {
                    version: 1,
                    enabled: true,
                    deviceId: 'dev-1',
                    deviceName: 'Windows-PC',
                    autoApplyToClipboard: true,
                    skipSensitiveText: true,
                    customServerURL: '',
                },
                hasSyncKey: true,
                keyMask: '••••abcd',
                connectionState: 'connected',
                lastSyncedAt: Date.now(),
                statusHint: '已自动同步 1 条记录',
                lastError: '上次连接曾短暂超时',
                settingsLoadError: '配置读取 warning',
                secretLoadError: '密钥读取 warning',
                isHistoryPaused: true,
                encryptionAvailable: false,
            };
            const listeners: Array<(s: any) => void> = [];
            const calls: Record<string, any[]> = {
                save: [],
                clear: [],
                generate: [],
                copyDraft: [],
                testConn: [],
            };
            let rejectNextSave = false;
            let deferTest = false;
            let resolveDeferredTest: ((value: any) => void) | null = null;
            (window as any).__syncTest = {
                calls,
                emit(patch: any) {
                    state = { ...state, ...patch };
                    listeners.forEach(fn => fn(structuredClone(state)));
                },
                setRejectNextSave(v: boolean) { rejectNextSave = v; },
                setDeferTest(v: boolean) { deferTest = v; },
                resolveTest(res: any) {
                    const fn = resolveDeferredTest;
                    resolveDeferredTest = null;
                    fn?.(res);
                },
            };
            (window as any).tcube = {
                getClipboardSyncState: async () => structuredClone(state),
                onClipboardSyncStateChanged: (cb: (s: any) => void) => {
                    listeners.push(cb);
                    return () => {};
                },
                saveClipboardSyncSettings: async (req: any) => {
                    calls.save.push(req);
                    if (rejectNextSave) {
                        rejectNextSave = false;
                        throw new Error("Error invoking remote method 'tcube:clipboard-sync-save-settings': Error: 自定义中继地址不可用");
                    }
                    state = {
                        ...state,
                        settings: structuredClone(req.settings),
                        hasSyncKey: req.clearSyncKey ? false : (Boolean(req.newSyncKey) || state.hasSyncKey),
                        keyMask: req.clearSyncKey ? undefined : req.newSyncKey ? `••••${req.newSyncKey.slice(-4)}` : state.keyMask,
                        connectionState: req.settings.enabled ? 'connected' : 'disabled',
                        settingsLoadError: undefined,
                        secretLoadError: undefined,
                        lastError: undefined,
                    };
                    listeners.forEach(fn => fn(structuredClone(state)));
                    return structuredClone(state);
                },
                clearClipboardSyncSecret: async () => {
                    calls.clear.push(true);
                    state = { ...state, hasSyncKey: false, keyMask: undefined, connectionState: 'needsKey' };
                    listeners.forEach(fn => fn(structuredClone(state)));
                    return structuredClone(state);
                },
                generateClipboardSyncKey: async () => {
                    calls.generate.push(true);
                    return 'tcube-aaaaaa-bbbbbb-cccccc-dddddd';
                },
                copyClipboardSyncDraftKey: async (key: string) => {
                    calls.copyDraft.push(key);
                },
                testClipboardSyncConnection: (url?: string) => {
                    calls.testConn.push(url);
                    if (deferTest) {
                        deferTest = false;
                        return new Promise(resolve => { resolveDeferredTest = resolve; });
                    }
                    return Promise.resolve({ ok: true, latencyMs: 42 });
                },
            };
        });
        await page.addScriptTag({ content: built.outputFiles[0].text });
        await page.evaluate(() => {
            (window as any).__cleanupSync = (window as any).__renderSync(document.querySelector('#content'));
        });

        await page.getByText('已连接', { exact: true }).waitFor();
        const rootText = await page.locator('.sync-settings-root').innerText();
        assert.match(rootText, /配置读取 warning/);
        assert.match(rootText, /密钥读取 warning/);
        assert.match(rootText, /上次连接曾短暂超时/);
        assert.match(rootText, /已自动同步 1 条记录/);
        assert.match(rootText, /剪贴板记录已暂停/);
        assert.match(rootText, /安全加密服务不可用/);
        assert.match(rootText, /已配置：••••abcd/);
        assert.match(rootText, /AES-256-GCM/);
        assert.match(rootText, /30 分钟/);

        // Focus protection during passive state updates (both typing and moving between inputs)
        const keyInput = page.locator('.sync-key-input');
        await keyInput.focus();
        await keyInput.fill('partial-key-typing');
        await page.evaluate(() => {
            (window as any).__syncTest.emit({ connectionState: 'sleeping', lastSyncedAt: Date.now() + 5000 });
        });
        assert.equal(await keyInput.evaluate(el => el === document.activeElement), true);
        assert.equal(await keyInput.inputValue(), 'partial-key-typing');
        assert.equal(await page.locator('.sync-status-label').textContent(), '已连接');

        // Moving to another input still preserves focus; blurring out of form inputs flushes deferred render
        await page.locator('.sync-device-input').focus();
        assert.equal(await page.locator('.sync-device-input').evaluate(el => el === document.activeElement), true);
        await page.getByRole('button', { name: '测试连接', exact: true }).focus();
        await page.waitForFunction(() => document.querySelector('.sync-status-label')?.textContent === '休眠中');
        assert.equal(await keyInput.inputValue(), 'partial-key-typing');

        // All connection state labels render cleanly
        for (const [connState, expectedLabel] of [
            ['disabled', '未启用'],
            ['needsKey', '需配置密钥'],
            ['connecting', '连接中'],
            ['connected', '已连接'],
            ['sleeping', '休眠中'],
            ['error', '连接异常'],
        ] as const) {
            await page.evaluate((s) => (window as any).__syncTest.emit({ connectionState: s }), connState);
            await page.waitForFunction((lbl) => document.querySelector('.sync-status-label')?.textContent === lbl, expectedLabel);
        }

        // Generate, toggle visibility, and copy draft key
        await page.getByRole('button', { name: '生成新密钥', exact: true }).click();
        await page.waitForFunction(() => (document.querySelector('.sync-key-input') as HTMLInputElement)?.value === 'tcube-aaaaaa-bbbbbb-cccccc-dddddd');
        assert.equal(await keyInput.getAttribute('type'), 'text');
        await page.getByRole('button', { name: '隐藏', exact: true }).click();
        assert.equal(await keyInput.getAttribute('type'), 'password');
        await page.getByRole('button', { name: '显示', exact: true }).click();
        assert.equal(await keyInput.getAttribute('type'), 'text');
        await page.getByRole('button', { name: '复制密钥', exact: true }).click();
        assert.deepEqual(await page.evaluate(() => (window as any).__syncTest.calls.copyDraft), ['tcube-aaaaaa-bbbbbb-cccccc-dddddd']);

        // Client validation failure preserves draft edits without invoking IPC
        await keyInput.fill('too-short');
        await page.getByRole('button', { name: '保存配置', exact: true }).click();
        await page.getByText(/16～128/).waitFor();
        assert.equal(await keyInput.inputValue(), 'too-short');
        assert.equal(await page.evaluate(() => (window as any).__syncTest.calls.save.length), 0);
        await keyInput.fill('tcube-aaaaaa-bbbbbb-cccccc-dddddd');

        // Advanced relay URL + restore default + test connection
        await page.locator('.sync-advanced summary').click();
        const urlInput = page.locator('.sync-url-input');
        await urlInput.fill('https://relay.example.com/sync');
        await page.getByRole('button', { name: '恢复默认地址', exact: true }).click();
        assert.equal(await urlInput.inputValue(), '');
        await urlInput.fill('https://relay.example.com/sync');
        await page.getByRole('button', { name: '测试连接', exact: true }).click();
        await page.getByText(/42 ms/).waitFor();
        assert.deepEqual(await page.evaluate(() => (window as any).__syncTest.calls.testConn), ['https://relay.example.com/sync']);

        // Clicking 恢复默认地址 clears visible test result and cancels in-flight deferred test
        await page.getByRole('button', { name: '恢复默认地址', exact: true }).click();
        assert.equal(await page.locator('.sync-test-result').count(), 0);
        await urlInput.fill('https://relay.example.com/sync');
        await page.evaluate(() => (window as any).__syncTest.setDeferTest(true));
        await page.getByRole('button', { name: '测试连接', exact: true }).click();
        await keyInput.focus();
        await keyInput.fill('typing-during-test');
        await page.evaluate(() => (window as any).__syncTest.resolveTest({ ok: true, latencyMs: 99 }));
        // Async test completion while typing must NOT steal focus or rebuild DOM prematurely
        assert.equal(await keyInput.evaluate(el => el === document.activeElement), true);
        assert.equal(await keyInput.inputValue(), 'typing-during-test');
        assert.equal(await page.locator('.sync-test-result').count(), 0);
        // Blurring flushes deferred test result, then restore clears it and bumps testGeneration
        await page.getByRole('button', { name: '生成新密钥', exact: true }).focus();
        await page.getByText(/99 ms/).waitFor();
        await page.evaluate(() => (window as any).__syncTest.setDeferTest(true));
        await page.getByRole('button', { name: '测试连接', exact: true }).click();
        await page.getByRole('button', { name: '恢复默认地址', exact: true }).click();
        await page.evaluate(() => (window as any).__syncTest.resolveTest({ ok: true, latencyMs: 77 }));
        assert.equal(await page.locator('.sync-test-result').count(), 0);
        assert.equal(await page.getByRole('button', { name: '测试连接', exact: true }).isEnabled(), true);
        await urlInput.fill('https://relay.example.com/sync');
        await keyInput.fill('tcube-aaaaaa-bbbbbb-cccccc-dddddd');

        // Save failure preserves draft edits and strips IPC error wrapper
        await page.evaluate(() => (window as any).__syncTest.setRejectNextSave(true));
        await page.getByRole('button', { name: '保存配置', exact: true }).click();
        await page.getByText('自定义中继地址不可用').waitFor();
        assert.equal(await keyInput.inputValue(), 'tcube-aaaaaa-bbbbbb-cccccc-dddddd');
        assert.equal(await urlInput.inputValue(), 'https://relay.example.com/sync');

        // Save success clears draft key so saved key remains write-only
        await page.getByRole('button', { name: '保存配置', exact: true }).click();
        await page.waitForFunction(() => (document.querySelector('.sync-key-input') as HTMLInputElement)?.value === '');
        assert.match(await page.locator('.sync-settings-root').innerText(), /已配置：••••dddd/);

        // Saving while a connection test is in-flight cancels it so late test resolution cannot overwrite UI
        await page.evaluate(() => (window as any).__syncTest.setDeferTest(true));
        await page.getByRole('button', { name: '测试连接', exact: true }).click();
        assert.equal(await page.getByRole('button', { name: '测试中…', exact: true }).isDisabled(), true);
        await page.getByRole('button', { name: '保存配置', exact: true }).click();
        await page.waitForFunction(() => {
            const btn = document.querySelector('[data-sync-focus="test-conn"]') as HTMLButtonElement | null;
            return Boolean(btn && !btn.disabled && btn.textContent === '测试连接');
        });
        await page.evaluate(() => (window as any).__syncTest.resolveTest({ ok: true, latencyMs: 88 }));
        assert.equal(await page.locator('.sync-test-result').count(), 0);
        assert.equal(await page.getByRole('button', { name: '测试连接', exact: true }).isEnabled(), true);

        // Clear secret requires confirmation
        await page.getByRole('button', { name: '清除密钥', exact: true }).click();
        assert.equal(await page.evaluate(() => (window as any).__syncTest.calls.clear.length), 0);
        await page.getByRole('button', { name: '确认清除', exact: true }).click();
        await page.waitForFunction(() => (window as any).__syncTest.calls.clear.length === 1);
    } finally {
        await browser.close();
    }
});

test('clipboard-history and clipboard-quick render sourceDeviceName pills, search by device, and confirm sensitive manual push', async (t) => {
    const { existsSync } = await import('node:fs');
    const { build } = await import('esbuild');
    const { chromium } = await import('playwright');
    const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    if (!existsSync(chrome)) {
        t.skip('Google Chrome not found');
        return;
    }

    const built = await build({
        stdin: {
            contents: `
                import { ClipboardHistoryPanel } from './src/renderer/clipboard-history';
                import { ClipboardQuickPanel } from './src/renderer/clipboard-quick';
                (window as any).__panels = { ClipboardHistoryPanel, ClipboardQuickPanel };
            `,
            resolveDir: process.cwd(),
            loader: 'ts',
        },
        bundle: true,
        write: false,
        platform: 'browser',
        format: 'iife',
    });

    const browser = await chromium.launch({ executablePath: chrome, headless: true });
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(3000);
        await page.setContent('<div id="history"></div><div id="quick"></div>');
        await page.addScriptTag({ content: 'window.__name = (value) => value;' });
        await page.addScriptTag({ content: built.outputFiles[0].text });

        await page.evaluate(() => {
            const historyState = {
                isEnabled: true,
                totalBytes: 60,
                entries: [
                    { id: '11111111-1111-4111-8111-111111111111', text: 'local snippet', copiedAt: 2 },
                    { id: '22222222-2222-4222-8222-222222222222', text: 'sk-live-secret-token', copiedAt: 1, sourceDeviceName: 'MacBook Pro' },
                ],
                images: [],
            };
            const syncState = {
                settings: {
                    version: 1,
                    enabled: true,
                    deviceId: 'win-1',
                    deviceName: 'Windows',
                    autoApplyToClipboard: true,
                    skipSensitiveText: true,
                    customServerURL: '',
                },
                hasSyncKey: true,
                keyMask: '••••1234',
                connectionState: 'connected',
                isHistoryPaused: false,
                encryptionAvailable: true,
            };
            const pushCalls: any[] = [];
            let pushMode: 'sensitive' | 'error' | 'ok' = 'sensitive';
            const syncListeners: Array<(s: any) => void> = [];
            (window as any).__historyTest = {
                pushCalls,
                setPushMode(m: 'sensitive' | 'error' | 'ok') { pushMode = m; },
                emitSync(patch: any) {
                    const next = {
                        ...syncState,
                        ...patch,
                        settings: { ...syncState.settings, ...(patch.settings ?? {}) },
                    };
                    syncListeners.forEach(fn => fn(structuredClone(next)));
                },
            };

            const historyBridge: any = {
                getClipboardHistory: async () => structuredClone(historyState),
                onClipboardHistoryChanged: () => () => {},
                setClipboardHistoryEnabled: async () => {},
                clearClipboardHistory: async () => {},
                deleteClipboardHistoryEntry: async () => {},
                editClipboardHistoryEntry: async () => {},
                useClipboardHistoryEntry: async () => ({ status: 'ok' }),
                useClipboardHistoryText: async () => ({ status: 'ok' }),
                getClipboardHistoryImage: async () => null,
                previewClipboardHistoryMerge: async () => '',
                useClipboardHistoryMerge: async () => ({ status: 'ok' }),
                setClipboardEntryCategory: async () => {},
                getClipboardSyncState: async () => structuredClone(syncState),
                onClipboardSyncStateChanged: (cb: (s: any) => void) => {
                    syncListeners.push(cb);
                    return () => {};
                },
                pushClipboardEntryToSync: async (req: any) => {
                    pushCalls.push(req);
                    if (pushMode === 'sensitive' && !req.confirmedSensitive) {
                        throw new Error("Error invoking remote method 'tcube:clipboard-sync-push-entry': Error: SENSITIVE_CONFIRM_REQUIRED:检测到可能包含密钥，确定发送？");
                    }
                    if (pushMode === 'error') {
                        throw new Error("Error invoking remote method 'tcube:clipboard-sync-push-entry': Error: 同步密钥认证失败（HTTP 403）");
                    }
                },
            };

            // Partial mock without sync methods for quick panel compatibility check
            const quickBridge: any = {
                getClipboardHistory: async () => structuredClone(historyState),
                onClipboardHistoryChanged: () => () => {},
                setClipboardHistoryEnabled: async () => {},
                editClipboardHistoryEntry: async () => {},
                deleteClipboardHistoryEntry: async () => {},
                copyClipboardQuickEntry: async () => {},
                dismissClipboardQuick: async () => {},
                showClipboardHistory: async () => {},
            };

            const { ClipboardHistoryPanel, ClipboardQuickPanel } = (window as any).__panels;
            new ClipboardHistoryPanel(document.querySelector('#history'), historyBridge, () => {});
            new ClipboardQuickPanel(document.querySelector('#quick'), quickBridge);
        });

        // Both panels render device badge only for remote entry
        await page.locator('#history .history-device-badge').waitFor();
        assert.equal(await page.locator('#history .history-device-badge').count(), 1);
        assert.equal(await page.locator('#history .history-device-badge').textContent(), 'MacBook Pro');
        assert.equal(await page.locator('#quick .quick-device-badge').count(), 1);
        assert.equal(await page.locator('#quick .quick-device-badge').textContent(), 'MacBook Pro');

        // Search by sourceDeviceName in both panels
        await page.locator('#history input[type="search"]').fill('macbook');
        assert.equal(await page.locator('#history .history-row').count(), 1);
        await page.locator('#quick .quick-search').fill('macbook');
        assert.equal(await page.locator('#quick .quick-row').count(), 1);

        // Manual push -> SENSITIVE_CONFIRM_REQUIRED -> cancel -> push again -> confirm -> success
        await page.getByRole('button', { name: '发送到同步设备', exact: true }).click();
        await page.locator('#history .history-sync-confirm').waitFor();
        assert.match(await page.locator('#history .history-sync-confirm').innerText(), /检测到可能包含密钥/);
        await page.getByRole('button', { name: '取消', exact: true }).click();
        assert.equal(await page.locator('#history .history-sync-confirm').count(), 0);
        await page.getByRole('button', { name: '发送到同步设备', exact: true }).click();
        await page.locator('#history .history-sync-confirm').waitFor();
        await page.getByRole('button', { name: '确认加密同步', exact: true }).click();
        await page.waitForFunction(() => (window as any).__historyTest.pushCalls.length === 3);
        assert.deepEqual(await page.evaluate(() => (window as any).__historyTest.pushCalls), [
            { id: '22222222-2222-4222-8222-222222222222', confirmedSensitive: false },
            { id: '22222222-2222-4222-8222-222222222222', confirmedSensitive: false },
            { id: '22222222-2222-4222-8222-222222222222', confirmedSensitive: true },
        ]);

        // Error strips Electron IPC wrapper cleanly and sets .error class
        await page.evaluate(() => (window as any).__historyTest.setPushMode('error'));
        await page.getByRole('button', { name: '发送到同步设备', exact: true }).click();
        await page.waitForFunction(() => document.querySelector('#history .history-status')?.textContent === '同步密钥认证失败（HTTP 403）');
        assert.equal(await page.locator('#history .history-status.error').count(), 1);

        // Non-error status update (e.g. beginProcessing) clears stale .error class
        await page.locator('#history .clipboard-text-tools').first().selectOption('uppercase');
        await page.waitForFunction(() => !document.querySelector('#history .history-status')?.classList.contains('error'));
        await page.getByRole('button', { name: '取消处理', exact: true }).click();

        // Disabled or missing key hides manual sync button dynamically
        await page.locator('#history input[type="search"]').fill('');
        assert.equal(await page.getByRole('button', { name: '发送到同步设备', exact: true }).count(), 1);
        await page.evaluate(() => (window as any).__historyTest.emitSync({ settings: { enabled: false } }));
        assert.equal(await page.getByRole('button', { name: '发送到同步设备', exact: true }).count(), 0);
        await page.evaluate(() => (window as any).__historyTest.emitSync({ settings: { enabled: true }, hasSyncKey: false }));
        assert.equal(await page.getByRole('button', { name: '发送到同步设备', exact: true }).count(), 0);
    } finally {
        await browser.close();
    }
});

test('clipboard-quick supports manual sync push, sensitive confirmation, escape/reset cleanup, and unsubscribe on dispose', async (t) => {
    const { existsSync } = await import('node:fs');
    const { build } = await import('esbuild');
    const { chromium } = await import('playwright');
    const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    if (!existsSync(chrome)) {
        t.skip('Google Chrome not found');
        return;
    }

    const built = await build({
        stdin: {
            contents: `
                import { ClipboardQuickPanel } from './src/renderer/clipboard-quick';
                (window as any).__QuickPanel = ClipboardQuickPanel;
            `,
            resolveDir: process.cwd(),
            loader: 'ts',
        },
        bundle: true,
        write: false,
        platform: 'browser',
        format: 'iife',
    });

    const browser = await chromium.launch({ executablePath: chrome, headless: true });
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(3000);
        await page.setContent('<div id="quick"></div>');
        await page.addScriptTag({ content: 'window.__name = (value) => value;' });
        await page.addScriptTag({ content: built.outputFiles[0].text });

        await page.evaluate(() => {
            const historyState = {
                isEnabled: true,
                totalBytes: 80,
                entries: [
                    { id: '11111111-1111-4111-8111-111111111111', text: 'plain quick note', copiedAt: 2 },
                    { id: '22222222-2222-4222-8222-222222222222', text: 'ghp_1234567890abcdef', copiedAt: 1, sourceDeviceName: 'MacBook Pro' },
                ],
                images: [],
            };
            const syncState = {
                settings: {
                    version: 1,
                    enabled: true,
                    deviceId: 'win-1',
                    deviceName: 'Windows',
                    autoApplyToClipboard: true,
                    skipSensitiveText: true,
                    customServerURL: '',
                },
                hasSyncKey: true,
                keyMask: '••••1234',
                connectionState: 'connected',
                isHistoryPaused: false,
                encryptionAvailable: true,
            };
            const pushCalls: any[] = [];
            const listeners: Array<(s: any) => void> = [];
            let unsubscribed = false;
            let pushMode: 'ok' | 'sensitive' | 'error' = 'ok';
            (window as any).__quickSyncTest = {
                pushCalls,
                isUnsubscribed: () => unsubscribed,
                setPushMode: (m: 'ok' | 'sensitive' | 'error') => { pushMode = m; },
                emitSync: (patch: any) => {
                    const next = {
                        ...syncState,
                        ...patch,
                        settings: { ...syncState.settings, ...(patch.settings ?? {}) },
                    };
                    listeners.forEach(fn => fn(structuredClone(next)));
                },
            };
            const bridge: any = {
                getClipboardHistory: async () => structuredClone(historyState),
                onClipboardHistoryChanged: () => () => {},
                setClipboardHistoryEnabled: async () => {},
                editClipboardHistoryEntry: async () => {},
                deleteClipboardHistoryEntry: async () => {},
                copyClipboardQuickEntry: async () => {},
                dismissClipboardQuick: async () => {},
                showClipboardHistory: async () => {},
                getClipboardSyncState: async () => structuredClone(syncState),
                onClipboardSyncStateChanged: (cb: (s: any) => void) => {
                    listeners.push(cb);
                    return () => { unsubscribed = true; };
                },
                pushClipboardEntryToSync: async (req: any) => {
                    pushCalls.push(req);
                    if (pushMode === 'sensitive' && !req.confirmedSensitive) {
                        throw new Error("Error invoking remote method 'tcube:clipboard-sync-push-entry': Error: SENSITIVE_CONFIRM_REQUIRED:检测到可能包含密钥，确定发送？");
                    }
                    if (pushMode === 'error') {
                        throw new Error("Error invoking remote method 'tcube:clipboard-sync-push-entry': Error: 同步密钥认证失败（HTTP 403）");
                    }
                },
            };
            (window as any).__panel = new (window as any).__QuickPanel(document.querySelector('#quick'), bridge);
        });

        await page.getByRole('button', { name: '发送到同步设备', exact: true }).first().waitFor();
        assert.equal(await page.getByRole('button', { name: '发送到同步设备', exact: true }).count(), 2);

        // Normal push
        await page.getByRole('button', { name: '发送到同步设备', exact: true }).first().click();
        await page.waitForFunction(() => document.querySelector('#quick .quick-status')?.textContent === '已通过端到端加密发送到同步设备。');

        // Sensitive push -> inline confirmation -> handleEscape dismisses
        await page.evaluate(() => (window as any).__quickSyncTest.setPushMode('sensitive'));
        await page.getByRole('button', { name: '发送到同步设备', exact: true }).nth(1).click();
        await page.getByRole('button', { name: '确认加密同步', exact: true }).waitFor();
        assert.match(await page.locator('#quick').innerText(), /检测到可能包含密钥/);
        assert.equal(await page.evaluate(() => (window as any).__panel.handleEscape()), true);
        assert.equal(await page.getByRole('button', { name: '确认加密同步', exact: true }).count(), 0);

        // Sensitive push -> resetForShow clears pending confirmation
        await page.getByRole('button', { name: '发送到同步设备', exact: true }).nth(1).click();
        await page.getByRole('button', { name: '确认加密同步', exact: true }).waitFor();
        await page.evaluate(() => (window as any).__panel.resetForShow());
        assert.equal(await page.getByRole('button', { name: '确认加密同步', exact: true }).count(), 0);

        // Sensitive push -> confirm retry succeeds
        await page.getByRole('button', { name: '发送到同步设备', exact: true }).nth(1).click();
        await page.getByRole('button', { name: '确认加密同步', exact: true }).click();
        await page.waitForFunction(() => document.querySelector('#quick .quick-status')?.textContent === '已通过端到端加密发送到同步设备。');
        assert.deepEqual(await page.evaluate(() => (window as any).__quickSyncTest.pushCalls.slice(-2)), [
            { id: '22222222-2222-4222-8222-222222222222', confirmedSensitive: false },
            { id: '22222222-2222-4222-8222-222222222222', confirmedSensitive: true },
        ]);

        // Clean error display strips Electron IPC wrapper
        await page.evaluate(() => (window as any).__quickSyncTest.setPushMode('error'));
        await page.getByRole('button', { name: '发送到同步设备', exact: true }).first().click();
        await page.waitForFunction(() => document.querySelector('#quick .quick-status')?.textContent === '同步密钥认证失败（HTTP 403）');

        // Disabled / missing key hides buttons
        await page.evaluate(() => (window as any).__quickSyncTest.emitSync({ settings: { enabled: false } }));
        assert.equal(await page.getByRole('button', { name: '发送到同步设备', exact: true }).count(), 0);

        // dispose unsubscribes sync listener
        await page.evaluate(() => (window as any).__panel.dispose());
        assert.equal(await page.evaluate(() => (window as any).__quickSyncTest.isUnsubscribed()), true);
    } finally {
        await browser.close();
    }
});

test('closing the AI card discards pending input and reopening preserves host truncation', async t => {
    const { existsSync } = await import('node:fs');
    const { build } = await import('esbuild');
    const { chromium } = await import('playwright');
    const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    if (!existsSync(chrome)) return t.skip('Google Chrome not found');
    const bundle = await build({
        entryPoints: ['src/renderer/cube-ai.ts'], bundle: true, write: false, platform: 'browser',
    });
    const browser = await chromium.launch({ executablePath: chrome, headless: true });
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(3000);
        await page.setContent('<main id="app"></main>');
        await page.addScriptTag({ content: `
            window.sent = [];
            window.tcube = {
                onAIStateChanged(handler) { window.change = handler; },
                onCubeAIActionOpened(handler) { window.openCard = handler; },
                async dismissCubeAI() {},
                async runDirectAITextAction({ text }) { sent.push(text); return { output: 'result' }; }
            };
            window.demo = (isConfigured, sourceText, truncated) => openCard({
                target: {kind:'builtIn', actionId:'translate', name:'中英互译'},
                slotTitle:'中英互译', aiState:{isConfigured}, existingGroups:[], sourceText, truncated
            });
        ` });
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        await page.evaluate("demo(false, 'previous text', false)");
        await page.getByRole('button', { name: '关闭', exact: true }).click();
        await page.evaluate('change({isConfigured:true})');
        assert.equal(await page.evaluate('sent.length'), 0);
        await page.evaluate("demo(true, '长'.repeat(12000), true)");
        assert.deepEqual(await page.evaluate('sent.map(text => text.length)'), [12000]);
        assert.match(await page.locator('#app').innerText(), /已截取/);
    } finally {
        await browser.close();
    }
});
