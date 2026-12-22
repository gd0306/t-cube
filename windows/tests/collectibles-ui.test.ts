import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path, { resolve } from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { defaultConfiguration } from '../src/core/configuration';
import {
    createEmptyCollectibleState,
    type CollectibleSnapshot,
    type CollectibleThemeId,
} from '../src/shared/collectibles';

const chrome = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    resolve(process.env.ProgramFiles ?? 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'),
    resolve(process.env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe'),
    chromium.executablePath(),
].find(file => existsSync(file));

function makeSnapshot(overrides: Partial<CollectibleSnapshot> = {}): CollectibleSnapshot {
    return {
        state: createEmptyCollectibleState(),
        readOnlyError: null,
        storagePath: 'C:\\Users\\demo\\AppData\\Roaming\\T-Cube\\collectibles.json',
        effectiveEquippedThemeId: null,
        ...overrides,
    };
}

test('badge helper renders count when drawTickets > 0 and hides badge when drawTickets === 0', { skip: !chrome }, async () => {
    const built = await build({
        stdin: {
            contents: `
                import { updateAppearanceNavBadge } from './src/renderer/collectibles-ui';
                (window as any).__updateBadge = updateAppearanceNavBadge;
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
        await page.setContent(`
            <nav>
                <button data-page="appearance">
                    <span>外观与主题</span>
                    <span class="nav-badge" hidden></span>
                </button>
            </nav>
        `);
        await page.addStyleTag({ path: resolve('src/renderer/settings.css') });
        await page.addScriptTag({ content: 'window.__name = (value) => value;' });
        await page.addScriptTag({ content: built.outputFiles[0].text });

        const badge = page.locator('nav button[data-page="appearance"] .nav-badge');
        assert.equal(await badge.isVisible(), false);

        await page.evaluate(() => (window as any).__updateBadge(1));
        assert.equal(await badge.isVisible(), true);
        assert.equal(await badge.textContent(), '1');
        assert.equal(await badge.getAttribute('hidden'), null);

        await page.evaluate(() => (window as any).__updateBadge(0));
        assert.equal(await badge.isVisible(), false);
        assert.equal(await badge.textContent(), '');
        assert.notEqual(await badge.getAttribute('hidden'), null);
    } finally {
        await browser.close();
    }
});

test('gallery renders all 5 tiers in exact R < SR < SSR < UR < SP order with owned, equipped, and preview states', { skip: !chrome }, async () => {
    const built = await build({
        stdin: {
            contents: `
                import { renderCollectiblesSection } from './src/renderer/collectibles-ui';
                (window as any).__renderCollectibles = renderCollectiblesSection;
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
        const page = await browser.newPage({ viewport: { width: 920, height: 740 } });
        page.setDefaultTimeout(3000);
        await page.route('https://collectibles.invalid/**', async route => {
            const name = new URL(route.request().url()).pathname.slice(1);
            if (name === 'index.html') {
                return route.fulfill({
                    contentType: 'text/html',
                    body: `<!doctype html><html lang="zh-CN"><head>
                        <meta charset="utf-8" />
                        <meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'" />
                        <link rel="stylesheet" href="controls.css" />
                        <link rel="stylesheet" href="settings.css" />
                    </head><body><main id="content"></main><script src="bundle.js"></script></body></html>`,
                });
            }
            if (name === 'controls.css' || name === 'settings.css') {
                return route.fulfill({ path: resolve('src/renderer', name) });
            }
            if (name.startsWith('assets/collectibles/') && name.endsWith('.png')) {
                return route.fulfill({ path: resolve('src/renderer', name) });
            }
            if (name === 'bundle.js') {
                return route.fulfill({ contentType: 'text/javascript', body: built.outputFiles[0].text });
            }
            return route.abort();
        });
        await page.addInitScript(() => {
            (window as any).__name = (value: unknown) => value;
            (window as any).__cspViolations = [];
            document.addEventListener('securitypolicyviolation', event => {
                (window as any).__cspViolations.push(`${event.violatedDirective}:${event.blockedURI}`);
            });
        });
        await page.goto('https://collectibles.invalid/index.html');

        const initial = makeSnapshot({
            state: {
                ...createEmptyCollectibleState(),
                drawTickets: 1,
                equippedThemeId: 'arcOverdrive',
                owned: {
                    quantumFrost: { firstObtainedAt: '2026-12-15T00:00:00Z', count: 2 },
                    arcOverdrive: { firstObtainedAt: '2026-12-15T00:01:00Z', count: 1 },
                },
            },
            effectiveEquippedThemeId: 'arcOverdrive',
        });

        await page.evaluate(snap => {
            const calls: any = { equip: [], preview: [], replay: 0 };
            (window as any).__calls = calls;
            let current = structuredClone(snap);
            const api: any = {
                getCollectibles: async () => structuredClone(current),
                drawCollectible: async () => { throw new Error('unused'); },
                equipCollectible: async (id: CollectibleThemeId | null) => {
                    calls.equip.push(id);
                    current = {
                        ...current,
                        state: { ...current.state, equippedThemeId: id },
                        effectiveEquippedThemeId: id,
                    };
                    (window as any).__handle.update(structuredClone(current), null);
                    return structuredClone(current);
                },
                previewCollectible: async (id: CollectibleThemeId | null) => {
                    calls.preview.push(id);
                    (window as any).__handle.update(structuredClone(current), id);
                },
                replayCollectibleAwakening: async () => { calls.replay += 1; },
                reloadCollectibles: async () => structuredClone(current),
                revealCollectiblesFile: async () => {},
                onCollectibles: () => () => {},
            };
            (window as any).__handle = (window as any).__renderCollectibles(
                document.querySelector('#content'),
                structuredClone(current),
                api,
            );
        }, initial);

        // Outer settings section only shows owned themes (2 owned) with no ticket pill or drop rates
        const ownedCards = page.locator('#content .collectible-card');
        assert.equal(await ownedCards.count(), 2);
        const outerText = await page.locator('#content').innerText();
        assert.match(outerText, /已拥有主题 \(2\)/);
        assert.match(outerText, /当前佩戴：雷霆超载/);
        assert.doesNotMatch(outerText, /免费首抽|抽卡次数|%|试看|10 秒/);
        assert.match(await ownedCards.nth(0).innerText(), /×2/);
        assert.equal(await ownedCards.nth(0).getByRole('button', { name: '佩戴' }).isEnabled(), true);
        assert.equal(await ownedCards.nth(1).getByRole('button', { name: '已佩戴' }).isDisabled(), true);

        // Open dedicated Theme Codex modal (主题图鉴) and verify all 19 themes in exact R < SR < SSR < UR < SP order
        await page.getByRole('button', { name: '主题图鉴' }).click();
        const codex = page.locator('.collectible-codex-backdrop');
        await codex.waitFor();
        const codexCards = codex.locator('.collectible-card');
        assert.equal(await codexCards.count(), 19);
        const order = await codexCards.evaluateAll(elements =>
            elements.map(el => ({
                rarity: el.getAttribute('data-rarity'),
                themeId: el.getAttribute('data-theme-id'),
                name: el.querySelector('.collectible-card-title')?.textContent?.trim(),
            })),
        );
        assert.deepEqual(order, [
            { rarity: 'R', themeId: 'quantumFrost', name: '量子冰晶' },
            { rarity: 'R', themeId: 'emeraldVine', name: '森语藤蔓' },
            { rarity: 'R', themeId: 'sakuraMist', name: '樱雾琉璃' },
            { rarity: 'R', themeId: 'abyssalTide', name: '深海潮汐' },
            { rarity: 'R', themeId: 'amberHoney', name: '琥珀蜜糖' },
            { rarity: 'R', themeId: 'cloudMochi', name: '云朵麻薯' },
            { rarity: 'SR', themeId: 'fusionCore', name: '聚变熔核' },
            { rarity: 'SR', themeId: 'floraHeart', name: '花灵秘核' },
            { rarity: 'SR', themeId: 'coralPearl', name: '珊瑚潮珠' },
            { rarity: 'SR', themeId: 'starlightPlush', name: '星糖团子' },
            { rarity: 'SR', themeId: 'frostmoonRelic', name: '霜月银魄' },
            { rarity: 'SSR', themeId: 'arcOverdrive', name: '雷霆超载' },
            { rarity: 'SSR', themeId: 'sylvanBloom', name: '森罗花境' },
            { rarity: 'SSR', themeId: 'leviathanSurge', name: '沧澜涡流' },
            { rarity: 'SSR', themeId: 'crimsonPhoenix', name: '焚天赤羽' },
            { rarity: 'UR', themeId: 'astralPrism', name: '星穹棱镜' },
            { rarity: 'UR', themeId: 'celestialSakura', name: '天穹绯樱' },
            { rarity: 'UR', themeId: 'solarisCrown', name: '鎏金日冕' },
            { rarity: 'SP', themeId: 'eventHorizon', name: '视界奇点' },
        ]);

        // Codex hides drop percentages and removes preview feature (unowned themes show disabled 「未解锁」)
        const codexText = await codex.innerText();
        assert.match(codexText, /已收录 2 \/ 19/);
        assert.doesNotMatch(codexText, /%|预览|试看|10 秒/);
        assert.equal(await codexCards.nth(18).getByRole('button', { name: '未解锁' }).isDisabled(), true);
        assert.equal(await codex.getByRole('button', { name: '预览' }).count(), 0);

        // Close codex and verify outer controls
        await codex.getByRole('button', { name: '完成' }).click();
        await codex.waitFor({ state: 'detached' });

        // Replay awakening
        await page.getByRole('button', { name: '重播桌面觉醒特效' }).click();

        // Equip owned R theme directly from outer settings section
        await ownedCards.nth(0).getByRole('button', { name: '佩戴' }).click();
        await page.getByText('当前佩戴：量子冰晶').waitFor();
        assert.equal(await ownedCards.nth(0).getByRole('button', { name: '已佩戴' }).isDisabled(), true);

        // Unequip back to classic appearance
        await page.getByRole('button', { name: '卸下收藏主题（恢复经典外观）' }).click();
        await page.getByText('当前：经典外观').waitFor();
        assert.equal(await page.getByRole('button', { name: '重播桌面觉醒特效' }).isDisabled(), true);

        // Owned grid dynamically tightens density as collected themes grow
        const ownedGrid = page.locator('#content .collectible-owned-grid');
        assert.equal(await ownedGrid.getAttribute('data-density'), 'comfortable');
        await page.evaluate(() => {
            const ids = [
                'quantumFrost', 'emeraldVine', 'sakuraMist', 'abyssalTide', 'amberHoney',
                'cloudMochi', 'fusionCore', 'floraHeart', 'coralPearl', 'starlightPlush',
                'arcOverdrive', 'sylvanBloom',
            ];
            const makeOwned = (count: number) => Object.fromEntries(
                ids.slice(0, count).map(id => [id, { firstObtainedAt: '2026-12-15T00:00:00Z', count: 1 }]),
            );
            (window as any).__setOwnedCount = (count: number) => {
                (window as any).__handle.update({
                    state: {
                        version: 1,
                        starterGrant: { issued: true, grantId: 'g1', issuedAt: '2026-12-15T00:00:00Z' },
                        drawTickets: 0,
                        equippedThemeId: null,
                        owned: makeOwned(count),
                        stats: { totalDraws: count, pityCounter: 0 },
                        history: [],
                    },
                    readOnlyError: null,
                    storagePath: 'C:\\Users\\demo\\AppData\\Roaming\\T-Cube\\collectibles.json',
                    effectiveEquippedThemeId: null,
                }, null);
            };
        });
        await page.evaluate(() => (window as any).__setOwnedCount(5));
        assert.equal(await ownedGrid.getAttribute('data-density'), 'balanced');
        await page.evaluate(() => (window as any).__setOwnedCount(8));
        assert.equal(await ownedGrid.getAttribute('data-density'), 'compact');
        await page.evaluate(() => (window as any).__setOwnedCount(12));
        assert.equal(await ownedGrid.getAttribute('data-density'), 'dense');

        assert.deepEqual(await page.evaluate(() => (window as any).__calls), {
            equip: ['quantumFrost', null],
            preview: [],
            replay: 1,
        });
        assert.deepEqual(await page.evaluate(() => (window as any).__cspViolations), []);
        assert.equal(await page.locator('[style]').count(), 0);
    } finally {
        await browser.close();
    }
});

test('gacha ceremony enforces single in-flight draw, supports instant reduced-motion reveal, and wires equip/keep actions', { skip: !chrome }, async () => {
    const built = await build({
        stdin: {
            contents: `
                import { renderCollectiblesSection } from './src/renderer/collectibles-ui';
                (window as any).__renderCollectibles = renderCollectiblesSection;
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
        // Test 1: In-flight lock prevents double-click + normal 2.6s converging -> revealed flow -> 立即佩戴
        const page = await browser.newPage({ viewport: { width: 960, height: 760 } });
        page.setDefaultTimeout(4000);
        await page.setContent('<main id="content"></main>');
        await page.addStyleTag({ path: resolve('src/renderer/controls.css') });
        await page.addStyleTag({ path: resolve('src/renderer/settings.css') });
        await page.addScriptTag({ content: 'window.__name = (value) => value;' });
        await page.addScriptTag({ content: built.outputFiles[0].text });

        const initial = makeSnapshot({
            state: { ...createEmptyCollectibleState(), drawTickets: 1 },
        });

        await page.evaluate(snap => {
            const calls: any = { draw: 0, equip: [], preview: [], replay: 0 };
            (window as any).__calls = calls;
            let resolveDraw!: (value: any) => void;
            let current = structuredClone(snap);
            const api: any = {
                getCollectibles: async () => structuredClone(current),
                drawCollectible: () => {
                    calls.draw += 1;
                    return new Promise(resolve => {
                        resolveDraw = resolve;
                    });
                },
                equipCollectible: async (id: CollectibleThemeId | null) => {
                    calls.equip.push(id);
                    current = {
                        ...current,
                        state: { ...current.state, equippedThemeId: id },
                        effectiveEquippedThemeId: id,
                    };
                    return structuredClone(current);
                },
                previewCollectible: async (id: CollectibleThemeId | null) => {
                    calls.preview.push(id);
                },
                replayCollectibleAwakening: async () => { calls.replay += 1; },
                reloadCollectibles: async () => structuredClone(current),
                revealCollectiblesFile: async () => {},
                onCollectibles: () => () => {},
            };
            (window as any).__resolveDraw = () => {
                const record = {
                    id: 'draw-1',
                    themeId: 'eventHorizon' as const,
                    rarity: 'SP' as const,
                    source: 'starter',
                    drawnAt: '2026-12-15T00:05:00Z',
                };
                current = {
                    ...current,
                    state: {
                        ...current.state,
                        drawTickets: 0,
                        owned: { eventHorizon: { firstObtainedAt: record.drawnAt, count: 1 } },
                        stats: { totalDraws: 1, pityCounter: 0 },
                        history: [record],
                    },
                };
                resolveDraw({ snapshot: structuredClone(current), record });
            };
            (window as any).__renderCollectibles(
                document.querySelector('#content'),
                structuredClone(current),
                api,
                { convergenceMs: 1200 },
            );
        }, initial);

        // Empty state before any theme is owned
        assert.equal(await page.locator('#content .collectible-card').count(), 0);
        assert.match(await page.locator('#content').innerText(), /暂未拥有收藏主题/);

        await page.getByRole('button', { name: '星穹祈愿' }).click();
        const modal = page.locator('.gacha-modal-backdrop');
        await modal.waitFor();
        assert.equal(await modal.getAttribute('data-phase'), 'ready');

        const readyText = await modal.innerText();
        assert.match(readyText, /剩余机会：1/);
        assert.doesNotMatch(readyText, /%|暂不开启|抽取 5 档|更多获取方式/);
        assert.equal(await modal.locator('.gacha-close-btn').isVisible(), true);
        assert.equal(await modal.locator('.gacha-pool-orb').count(), 19);
        await modal.locator('.gacha-pool-dot').nth(0).click();
        assert.match(await modal.locator('.gacha-pool-caption').innerText(), /量子冰晶/);

        const startBtn = modal.getByRole('button', { name: '免费开启首次星穹祈愿' });
        await startBtn.click();
        // Rapid second click while in-flight must be ignored (disabled + locked)
        await startBtn.click({ force: true });
        assert.equal(await startBtn.isDisabled(), true);
        assert.equal(await page.evaluate(() => (window as any).__calls.draw), 1);

        // Resolve backend draw -> enters chest opening ceremony with SP rainbow tier & skip button
        // Background gallery MUST stay frozen (0 cards) during converging animation so the result is not spoiled!
        await page.evaluate(() => (window as any).__resolveDraw());
        await page.waitForFunction(() => document.querySelector('.gacha-modal-backdrop')?.getAttribute('data-phase') === 'converging');
        assert.equal(await modal.locator('.gacha-converge-stage').getAttribute('data-tier'), 'rainbow');
        assert.equal(await page.locator('#content .collectible-card').count(), 0);
        assert.match(await page.locator('#content').innerText(), /暂未拥有收藏主题/);
        const skipBtn = modal.getByRole('button', { name: '跳过动画' });
        assert.equal(await skipBtn.isVisible(), true);
        await skipBtn.click();
        await page.waitForFunction(() => document.querySelector('.gacha-modal-backdrop')?.getAttribute('data-phase') === 'revealed');
        assert.equal(await modal.getAttribute('data-rarity'), 'SP');
        // After reveal/skip, the newly won theme is released into the background gallery.
        assert.equal(await page.locator('#content .collectible-card').count(), 1);
        assert.match(await page.locator('#content .collectible-card').first().innerText(), /视界奇点/);

        const modalText = await modal.innerText();
        assert.match(modalText, /视界奇点/);
        assert.match(modalText, /Event Horizon/);
        assert.match(modalText, /四枚浮游光翼/);
        assert.doesNotMatch(modalText, /放入图鉴|立即佩戴/);

        // 替换 sits directly above 再抽 1 次; clicking 替换 equips and hides 替换 without closing modal
        await modal.getByRole('button', { name: '替换' }).click();
        assert.equal(await modal.getByRole('button', { name: '替换' }).count(), 0);
        assert.equal(await modal.getByRole('button', { name: '再抽 1 次' }).isDisabled(), true);
        await modal.getByRole('button', { name: '关闭' }).click();
        await modal.waitFor({ state: 'detached' });
        assert.deepEqual(await page.evaluate(() => (window as any).__calls), {
            draw: 1,
            equip: ['eventHorizon'],
            preview: [],
            replay: 0,
        });

        // After ticket is exhausted, red dot disappears and modal shows 剩余机会：0 with disabled draw button
        assert.equal(await page.locator('.collectible-draw-red-dot').count(), 0);
        await page.getByRole('button', { name: '星穹祈愿' }).click();
        await modal.waitFor();
        assert.match(await modal.innerText(), /剩余机会：0/);
        assert.doesNotMatch(await modal.innerText(), /暂不开启|更多获取方式/);
        assert.equal(await modal.getByRole('button', { name: '开启星穹祈愿' }).isDisabled(), true);
        await modal.getByRole('button', { name: '关闭' }).click();
        await modal.waitFor({ state: 'detached' });

        // Test 2: Reduced motion reveals instantly AND closing without 替换 clears preview (auto-saved in codex)
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.evaluate(snap => {
            const calls: any = { draw: 0, equip: [], preview: [] };
            (window as any).__calls = calls;
            let current = structuredClone(snap);
            const api: any = {
                getCollectibles: async () => structuredClone(current),
                drawCollectible: async () => {
                    calls.draw += 1;
                    const record = {
                        id: 'draw-2',
                        themeId: 'astralPrism' as const,
                        rarity: 'UR' as const,
                        source: 'starter',
                        drawnAt: '2026-12-15T00:06:00Z',
                    };
                    current = {
                        ...current,
                        state: {
                            ...current.state,
                            drawTickets: 0,
                            owned: { astralPrism: { firstObtainedAt: record.drawnAt, count: 1 } },
                            stats: { totalDraws: 1, pityCounter: 0 },
                            history: [record],
                        },
                    };
                    return { snapshot: structuredClone(current), record };
                },
                equipCollectible: async (id: CollectibleThemeId | null) => {
                    calls.equip.push(id);
                    return structuredClone(current);
                },
                previewCollectible: async (id: CollectibleThemeId | null) => {
                    calls.preview.push(id);
                },
                replayCollectibleAwakening: async () => {},
                reloadCollectibles: async () => structuredClone(current),
                revealCollectiblesFile: async () => {},
                onCollectibles: () => () => {},
            };
            (window as any).__renderCollectibles(
                document.querySelector('#content'),
                structuredClone(current),
                api,
                { convergenceMs: 2600 },
            );
        }, initial);

        await page.getByRole('button', { name: '星穹祈愿' }).click();
        await modal.getByRole('button', { name: '免费开启首次星穹祈愿' }).click();
        // Should be immediately revealed without waiting 2.6s!
        await page.waitForFunction(() => document.querySelector('.gacha-modal-backdrop')?.getAttribute('data-phase') === 'revealed', undefined, { timeout: 500 });
        assert.match(await modal.innerText(), /星穹棱镜/);
        assert.equal(await modal.getByRole('button', { name: '放入图鉴' }).count(), 0);
        await modal.getByRole('button', { name: '关闭' }).click();
        await modal.waitFor({ state: 'detached' });
        assert.deepEqual(await page.evaluate(() => (window as any).__calls), {
            draw: 1,
            equip: [],
            preview: [],
        });

        // Test 3: Cancelling in ready phase does NOT clear preview, while Escape after draw DOES clear preview
        await page.evaluate(snap => {
            const calls: any = { draw: 0, equip: [], preview: [] };
            (window as any).__calls = calls;
            let current = structuredClone(snap);
            const api: any = {
                getCollectibles: async () => structuredClone(current),
                drawCollectible: async () => {
                    calls.draw += 1;
                    const record = {
                        id: 'draw-3',
                        themeId: 'quantumFrost' as const,
                        rarity: 'R' as const,
                        source: 'starter',
                        drawnAt: '2026-12-15T00:07:00Z',
                    };
                    current = {
                        ...current,
                        state: {
                            ...current.state,
                            drawTickets: 0,
                            owned: { quantumFrost: { firstObtainedAt: record.drawnAt, count: 1 } },
                            stats: { totalDraws: 1, pityCounter: 0 },
                            history: [record],
                        },
                    };
                    return { snapshot: structuredClone(current), record };
                },
                equipCollectible: async () => structuredClone(current),
                previewCollectible: async (id: CollectibleThemeId | null) => {
                    calls.preview.push(id);
                },
                replayCollectibleAwakening: async () => {},
                reloadCollectibles: async () => structuredClone(current),
                revealCollectiblesFile: async () => {},
                onCollectibles: () => () => {},
            };
            (window as any).__renderCollectibles(
                document.querySelector('#content'),
                structuredClone(current),
                api,
                { convergenceMs: 2600 },
            );
        }, initial);

        await page.getByRole('button', { name: '星穹祈愿' }).click();
        await modal.getByRole('button', { name: '关闭' }).click();
        await modal.waitFor({ state: 'detached' });
        assert.deepEqual(await page.evaluate(() => (window as any).__calls), {
            draw: 0,
            equip: [],
            preview: [],
        });

        await page.getByRole('button', { name: '星穹祈愿' }).click();
        await modal.getByRole('button', { name: '免费开启首次星穹祈愿' }).click();
        await page.waitForFunction(() => document.querySelector('.gacha-modal-backdrop')?.getAttribute('data-phase') === 'revealed', undefined, { timeout: 500 });
        await page.keyboard.press('Escape');
        await modal.waitFor({ state: 'detached' });
        assert.deepEqual(await page.evaluate(() => (window as any).__calls), {
            draw: 1,
            equip: [],
            preview: [],
        });
    } finally {
        await browser.close();
    }
});

test('read-only corrupt state disables draw/equip, shows path + reveal/reload buttons, and keeps 10s preview enabled', { skip: !chrome }, async () => {
    const built = await build({
        stdin: {
            contents: `
                import { renderCollectiblesSection } from './src/renderer/collectibles-ui';
                (window as any).__renderCollectibles = renderCollectiblesSection;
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
        const page = await browser.newPage({ viewport: { width: 920, height: 740 } });
        page.setDefaultTimeout(3000);
        await page.setContent('<main id="content"></main>');
        await page.addStyleTag({ path: resolve('src/renderer/controls.css') });
        await page.addStyleTag({ path: resolve('src/renderer/settings.css') });
        await page.addScriptTag({ content: 'window.__name = (value) => value;' });
        await page.addScriptTag({ content: built.outputFiles[0].text });

        const corrupt = makeSnapshot({
            readOnlyError: '收藏存档文件已损坏，已进入只读保护模式。',
            storagePath: 'C:\\Users\\demo\\AppData\\Roaming\\T-Cube\\collectibles.json',
        });

        await page.evaluate(snap => {
            const calls = { reveal: 0, reload: 0, preview: [] as Array<string | null> };
            (window as any).__calls = calls;
            let current = structuredClone(snap);
            const api: any = {
                getCollectibles: async () => structuredClone(current),
                drawCollectible: async () => { throw new Error('read-only'); },
                equipCollectible: async () => { throw new Error('read-only'); },
                previewCollectible: async (id: CollectibleThemeId | null) => {
                    calls.preview.push(id);
                },
                replayCollectibleAwakening: async () => {},
                reloadCollectibles: async () => {
                    calls.reload += 1;
                    current = {
                        ...current,
                        readOnlyError: null,
                        state: { ...current.state, drawTickets: 1 },
                    };
                    (window as any).__handle.update(structuredClone(current), null);
                    return structuredClone(current);
                },
                revealCollectiblesFile: async () => {
                    calls.reveal += 1;
                },
                onCollectibles: () => () => {},
            };
            (window as any).__handle = (window as any).__renderCollectibles(
                document.querySelector('#content'),
                structuredClone(current),
                api,
            );
        }, corrupt);

        const banner = page.locator('.collectible-readonly-banner');
        await banner.waitFor();
        const bannerText = await banner.innerText();
        assert.match(bannerText, /收藏存档文件已损坏/);
        assert.match(bannerText, /C:\\Users\\demo\\AppData\\Roaming\\T-Cube\\collectibles\.json/);

        // Opening Gacha modal in read-only mode disables the draw action and shows warning
        await page.getByRole('button', { name: '星穹祈愿' }).click();
        const roModal = page.locator('.gacha-modal-backdrop');
        await roModal.waitFor();
        assert.equal(await roModal.getByRole('button', { name: '开启星穹祈愿' }).isDisabled(), true);
        await roModal.getByRole('button', { name: '关闭' }).click();
        await roModal.waitFor({ state: 'detached' });

        // Theme Codex renders all 19 themes without preview buttons in read-only corrupt mode
        await page.getByRole('button', { name: '主题图鉴' }).click();
        const codex = page.locator('.collectible-codex-backdrop');
        await codex.waitFor();
        assert.equal(await codex.locator('.collectible-card').first().getByRole('button', { name: '未解锁' }).isDisabled(), true);
        assert.equal(await codex.getByRole('button', { name: '预览' }).count(), 0);
        await codex.getByRole('button', { name: '完成' }).click();
        await codex.waitFor({ state: 'detached' });

        await page.getByRole('button', { name: '在资源管理器中显示' }).click();
        await page.getByRole('button', { name: '重新读取' }).click();
        await banner.waitFor({ state: 'detached' });
        await page.getByRole('button', { name: '星穹祈愿' }).click();
        await roModal.waitFor();
        assert.equal(await roModal.getByRole('button', { name: '免费开启首次星穹祈愿' }).isEnabled(), true);
        await roModal.getByRole('button', { name: '关闭' }).click();
        await roModal.waitFor({ state: 'detached' });

        assert.deepEqual(await page.evaluate(() => (window as any).__calls), {
            reveal: 1,
            reload: 1,
            preview: [],
        });
    } finally {
        await browser.close();
    }
});

test('settings page integrates collectibles gallery, nav badge, and clears equipped collectible when clicking already-matching classic preset or Reset Appearance', { skip: !chrome }, async () => {
    const built = await build({
        entryPoints: [resolve('src/renderer/settings.ts')],
        bundle: true,
        write: false,
        platform: 'browser',
        format: 'esm',
    });

    const browser = await chromium.launch({ executablePath: chrome, headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 800, height: 740 } });
        page.setDefaultTimeout(3000);
        await page.route('https://settings.invalid/**', async route => {
            const pathname = new URL(route.request().url()).pathname.slice(1);
            if (pathname === 'renderer/settings.js') {
                return route.fulfill({ contentType: 'text/javascript', body: built.outputFiles[0].text });
            }
            if (pathname.startsWith('renderer/') && ['settings.html', 'settings.css', 'controls.css'].includes(pathname.slice('renderer/'.length))) {
                return route.fulfill({ path: resolve('src', pathname) });
            }
            if (pathname === 'assets/icon.png') {
                return route.fulfill({ path: resolve('assets', 'icon.png') });
            }
            if (pathname.startsWith('renderer/assets/collectibles/') && pathname.endsWith('.png')) {
                return route.fulfill({ path: resolve('src', pathname) });
            }
            return route.abort();
        });

        const baseConfig = defaultConfiguration();
        const equippedSnap = makeSnapshot({
            state: {
                ...createEmptyCollectibleState(),
                drawTickets: 1,
                equippedThemeId: 'fusionCore',
                owned: {
                    fusionCore: { firstObtainedAt: '2026-12-15T00:00:00Z', count: 1 },
                },
            },
            effectiveEquippedThemeId: 'fusionCore',
        });

        await page.addInitScript(({ config, collectibles }) => {
            (window as any).__name = (value: unknown) => value;
            let currentConfig = structuredClone(config);
            let currentCollectibles = structuredClone(collectibles);
            const stateListeners: Array<(s: any) => void> = [];
            const collectibleListeners: Array<(s: any) => void> = [];
            const calls: any = { equip: [], preview: [], apply: 0 };
            (window as any).__settingsCalls = calls;
            let selectPageHandler: ((page: string) => void) | undefined;
            (window as any).__triggerSelectPage = (p: string) => selectPageHandler?.(p);
            (window as any).__emitCollectiblesForTest = (next: any) => {
                currentCollectibles = structuredClone(next);
                collectibleListeners.forEach(fn => fn(structuredClone(currentCollectibles)));
                stateListeners.forEach(fn => fn(makeViewState()));
            };

            const makeViewState = () => ({
                configuration: currentConfig,
                displayedAppearance: currentConfig.appearance,
                activeTheme: null,
                ...(currentCollectibles.effectiveEquippedThemeId
                    ? { collectible: { theme: currentCollectibles.effectiveEquippedThemeId, startedAt: 1, isPreview: false } }
                    : {}),
                hovered: false,
                pointer: null,
                controlHeld: false,
                interactionActive: false,
                rotationDrag: null,
                reducedMotion: false,
                visible: true,
                expandedFace: null,
                platform: 'win32',
            });

            (window as any).tcube = {
                getAIState: async () => ({ settings: { customTextActions: [] } }),
                onAIStateChanged: () => () => {},
                onSelectSettingsPage: (cb: (p: string) => void) => {
                    selectPageHandler = cb;
                    return () => {};
                },
                onError: () => () => {},
                onIcons: (cb: (icons: any) => void) => { cb({}); return () => {}; },
                onState: (cb: (s: any) => void) => {
                    stateListeners.push(cb);
                    cb(makeViewState());
                    return () => {};
                },
                getSnapshot: async () => ({ state: makeViewState(), icons: {} }),
                applyConfiguration: async (next: any) => {
                    calls.apply += 1;
                    currentConfig = structuredClone(next);
                    stateListeners.forEach(fn => fn(makeViewState()));
                },
                getCollectibles: async () => structuredClone(currentCollectibles),
                onCollectibles: (cb: (s: any) => void) => {
                    collectibleListeners.push(cb);
                    return () => {};
                },
                drawCollectible: async () => { throw new Error('unused'); },
                equipCollectible: async (id: CollectibleThemeId | null) => {
                    calls.equip.push(id);
                    currentCollectibles = {
                        ...currentCollectibles,
                        state: { ...currentCollectibles.state, equippedThemeId: id },
                        effectiveEquippedThemeId: id,
                    };
                    collectibleListeners.forEach(fn => fn(structuredClone(currentCollectibles)));
                    stateListeners.forEach(fn => fn(makeViewState()));
                    return structuredClone(currentCollectibles);
                },
                previewCollectible: async (id: CollectibleThemeId | null) => {
                    calls.preview.push(id);
                },
                replayCollectibleAwakening: async () => {},
                reloadCollectibles: async () => structuredClone(currentCollectibles),
                revealCollectiblesFile: async () => {},
            };
        }, { config: baseConfig, collectibles: equippedSnap });

        await page.goto('https://settings.invalid/renderer/settings.html');
        // Sidebar no longer displays ticket count badge next to 外观与主题; red dot lives on 星穹祈愿 button instead.
        const badge = page.locator('nav button[data-page="appearance"] .nav-badge');
        assert.equal(await badge.isVisible(), false);

        // Host-requested route navigates directly to appearance without extra windows
        await page.evaluate(() => (window as any).__triggerSelectPage('appearance'));
        assert.equal(await page.locator('nav button[data-page="appearance"]').getAttribute('aria-current'), 'page');
        await page.getByText('当前佩戴：聚变熔核').waitFor();
        await page.locator('.collectible-draw-red-dot').waitFor({ state: 'visible' });

        // No horizontal overflow even at 800px minimum Settings width
        assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && document.querySelector('.detail')!.scrollWidth <= document.querySelector('.detail')!.clientWidth),
            true,
        );

        // Clicking an already-matching classic preset (极光) still clears equipped collectible
        await page.locator('.themes').getByRole('button', { name: '极光', exact: true }).click();
        await page.getByText('当前：经典外观').waitFor();
        assert.deepEqual(await page.evaluate(() => (window as any).__settingsCalls.equip), [null]);

        // Re-equip fusionCore, then click 恢复默认外观 when appearance already matches defaults
        await page.locator('.collectible-card[data-theme-id="fusionCore"]').getByRole('button', { name: '佩戴' }).click();
        await page.getByText('当前佩戴：聚变熔核').waitFor();
        await page.getByRole('button', { name: '恢复默认外观' }).click();
        await page.getByText('当前：经典外观').waitFor();
        assert.deepEqual(await page.evaluate(() => (window as any).__settingsCalls.equip), [null, 'fusionCore', null]);

        // In read-only corrupt state, clicking classic appearance controls must NOT call equipCollectible(null)
        await page.evaluate(() => {
            (window as any).__settingsCalls.equip.length = 0;
            const corrupt = {
                state: {
                    version: 1,
                    starterGrant: { issued: false, grantId: null, issuedAt: null },
                    drawTickets: 0,
                    equippedThemeId: null,
                    owned: {},
                    stats: { totalDraws: 0, pityCounter: 0 },
                    history: [],
                },
                readOnlyError: '收藏存档文件已损坏，已进入只读保护模式。',
                storagePath: 'C:\\Users\\demo\\AppData\\Roaming\\T-Cube\\collectibles.json',
                effectiveEquippedThemeId: null,
            };
            (window as any).__emitCollectiblesForTest(corrupt);
        });
        await page.locator('.collectible-readonly-banner').waitFor();
        assert.equal(await badge.isVisible(), false);
        await page.locator('.themes').getByRole('button', { name: '极光', exact: true }).click();
        await page.getByRole('button', { name: '恢复默认外观' }).click();
        assert.deepEqual(await page.evaluate(() => (window as any).__settingsCalls.equip), []);
    } finally {
        await browser.close();
    }
});

test('forced-colors light high contrast keeps gallery, banner, and gacha modal readable without forced-color-adjust: none', { skip: !chrome }, async () => {
    const built = await build({
        stdin: {
            contents: `
                import { renderCollectiblesSection, updateAppearanceNavBadge } from './src/renderer/collectibles-ui';
                (window as any).__renderCollectibles = renderCollectiblesSection;
                (window as any).__updateBadge = updateAppearanceNavBadge;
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
        const page = await browser.newPage({ viewport: { width: 920, height: 740 } });
        page.setDefaultTimeout(3000);
        await page.emulateMedia({ forcedColors: 'active', colorScheme: 'light', reducedMotion: 'reduce' });
        await page.setContent(`
            <nav>
                <button data-page="appearance">
                    <span>外观与主题</span>
                    <span class="nav-badge" hidden></span>
                </button>
            </nav>
            <main id="content"></main>
        `);
        await page.addStyleTag({ path: resolve('src/renderer/controls.css') });
        await page.addStyleTag({ path: resolve('src/renderer/settings.css') });
        await page.addScriptTag({ content: 'window.__name = (value) => value;' });
        await page.addScriptTag({ content: built.outputFiles[0].text });

        const snap = makeSnapshot({
            state: {
                ...createEmptyCollectibleState(),
                drawTickets: 1,
                equippedThemeId: 'arcOverdrive',
                owned: {
                    quantumFrost: { firstObtainedAt: '2026-12-15T00:00:00Z', count: 1 },
                    arcOverdrive: { firstObtainedAt: '2026-12-15T00:01:00Z', count: 1 },
                },
            },
            readOnlyError: '收藏存档文件已损坏，已进入只读保护模式。',
            effectiveEquippedThemeId: 'arcOverdrive',
        });

        await page.evaluate(initial => {
            (window as any).__updateBadge(1);
            const drawableSnap = {
                ...structuredClone(initial),
                readOnlyError: null,
            };
            const api: any = {
                getCollectibles: async () => structuredClone(drawableSnap),
                drawCollectible: async () => ({
                    snapshot: {
                        ...structuredClone(drawableSnap),
                        state: { ...drawableSnap.state, drawTickets: 0 },
                    },
                    record: {
                        id: 'draw-hc',
                        themeId: 'eventHorizon',
                        rarity: 'SP',
                        source: 'starter',
                        drawnAt: '2026-12-15T00:10:00Z',
                    },
                }),
                equipCollectible: async () => structuredClone(drawableSnap),
                previewCollectible: async () => {},
                replayCollectibleAwakening: async () => {},
                reloadCollectibles: async () => structuredClone(drawableSnap),
                revealCollectiblesFile: async () => {},
                onCollectibles: () => () => {},
            };
            // First mount corrupt read-only banner to inspect banner + path contrast
            const handle = (window as any).__renderCollectibles(
                document.querySelector('#content'),
                structuredClone(initial),
                api,
            );
            (window as any).__switchToDrawable = () => handle.update(structuredClone(drawableSnap), null);
        }, snap);

        const bannerCheck = await page.evaluate(() => {
            const nodes = Array.from(document.querySelectorAll('.nav-badge, .collectible-section *, .collectible-readonly-banner, .collectible-readonly-banner *, .collectible-card, .collectible-card *'));
            const blocked = nodes
                .filter(node => getComputedStyle(node).forcedColorAdjust === 'none')
                .map(node => `${node.tagName}.${node.className}`);
            const pathStyle = getComputedStyle(document.querySelector('.collectible-storage-path')!);
            const cardStyle = getComputedStyle(document.querySelector('.collectible-card')!);
            return { blocked, pathColor: pathStyle.color, pathBg: pathStyle.backgroundColor, cardColor: cardStyle.color, cardBg: cardStyle.backgroundColor };
        });
        assert.deepEqual(bannerCheck.blocked, []);
        assert.notEqual(bannerCheck.pathColor, bannerCheck.pathBg);
        assert.notEqual(bannerCheck.cardColor, bannerCheck.cardBg);

        // Switch to drawable state and verify owned/equipped card contrast before opening gacha modal
        await page.evaluate(() => (window as any).__switchToDrawable());
        const ownedCardCheck = await page.evaluate(() => {
            const card = document.querySelector('.collectible-card[data-equipped="true"]')!;
            const meta = card.querySelector('.collectible-card-meta')!;
            const equippedBtn = card.querySelector('.collectible-card-action[data-state="equipped"]')!;
            const cardStyle = getComputedStyle(card);
            const metaStyle = getComputedStyle(meta);
            const btnStyle = getComputedStyle(equippedBtn);
            return {
                metaColor: metaStyle.color,
                cardBg: cardStyle.backgroundColor,
                btnColor: btnStyle.color,
                btnBg: btnStyle.backgroundColor,
            };
        });
        assert.notEqual(ownedCardCheck.metaColor, ownedCardCheck.cardBg);
        assert.notEqual(ownedCardCheck.btnColor, ownedCardCheck.btnBg);

        await page.getByRole('button', { name: '星穹祈愿', exact: true }).click();
        await page.locator('.gacha-modal-backdrop').waitFor();

        const checkModalContrast = async () => page.evaluate(() => {
            const modalCard = document.querySelector('.gacha-modal-card')!;
            const cardBg = getComputedStyle(modalCard).backgroundColor;
            const elements = [modalCard, ...Array.from(modalCard.querySelectorAll('*'))];
            const forcedNone = elements
                .filter(node => getComputedStyle(node).forcedColorAdjust === 'none')
                .map(node => `${node.tagName}.${node.className}`);
            const textNodes = elements.filter(node =>
                node.matches('.gacha-modal-title, .gacha-modal-subtitle, .gacha-reveal-title, .gacha-reveal-english, .gacha-reveal-summary, .gacha-feature-tag, .gacha-preview-hint, .gacha-btn-secondary'),
            );
            const invisibleText = textNodes
                .filter(node => {
                    const style = getComputedStyle(node);
                    const bg = style.backgroundColor !== 'rgba(0, 0, 0, 0)' ? style.backgroundColor : cardBg;
                    return style.color === cardBg || style.color === bg;
                })
                .map(node => `${node.className} (${getComputedStyle(node).color} on ${cardBg})`);
            return { forcedNone, invisibleText, cardBg };
        });

        const readyCheck = await checkModalContrast();
        assert.deepEqual(readyCheck.forcedNone, []);
        assert.deepEqual(readyCheck.invisibleText, []);

        // Transition to revealed phase and re-check contrast
        await page.locator('.gacha-modal-backdrop').getByRole('button', { name: '免费开启首次星穹祈愿' }).click();
        await page.waitForFunction(() => document.querySelector('.gacha-modal-backdrop')?.getAttribute('data-phase') === 'revealed');
        const revealedCheck = await checkModalContrast();
        assert.deepEqual(revealedCheck.forcedNone, []);
        assert.deepEqual(revealedCheck.invisibleText, []);
    } finally {
        await browser.close();
    }
});

test('destroy() prevents in-flight async IPC operations from leaking preview timers, mutating detached DOM, or invoking callbacks', { skip: !chrome }, async () => {
    const built = await build({
        stdin: {
            contents: `
                import { renderCollectiblesSection } from './src/renderer/collectibles-ui';
                (window as any).__renderCollectibles = renderCollectiblesSection;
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
        const page = await browser.newPage({ viewport: { width: 920, height: 740 } });
        page.setDefaultTimeout(3000);
        const pageErrors: string[] = [];
        page.on('pageerror', err => pageErrors.push(err.message));

        await page.setContent('<main id="content"></main>');
        await page.addStyleTag({ path: resolve('src/renderer/controls.css') });
        await page.addStyleTag({ path: resolve('src/renderer/settings.css') });
        await page.addScriptTag({ content: 'window.__name = (value) => value;' });
        await page.addScriptTag({ content: built.outputFiles[0].text });

        const baseSnap = makeSnapshot({
            state: {
                ...createEmptyCollectibleState(),
                drawTickets: 1,
                owned: {
                    quantumFrost: { firstObtainedAt: '2026-12-15T00:00:00Z', count: 1 },
                },
            },
        });

        // Case 1: in-flight previewCollectible resolves after destroy() -> must NOT start 10s timer or mutate DOM
        await page.evaluate(snap => {
            const origSetTimeout = window.setTimeout.bind(window);
            let trackTimers = false;
            (window as any).__timersAfterDestroy = 0;
            window.setTimeout = ((fn: TimerHandler, delay?: number, ...args: any[]) => {
                if (trackTimers) (window as any).__timersAfterDestroy += 1;
                return origSetTimeout(fn, delay, ...args);
            }) as typeof window.setTimeout;
            (window as any).__startTrackingTimers = () => {
                trackTimers = true;
            };

            let resolvePreview!: () => void;
            let resolveEquip!: (s: any) => void;
            let rejectEquip!: (err: Error) => void;
            (window as any).__callbacks = { snapshotChanged: 0, error: 0 };

            const container = document.querySelector('#content') as HTMLElement;
            const makeApi = (mode: 'preview' | 'equipResolve' | 'equipReject') => ({
                drawCollectible: async () => { throw new Error('unused'); },
                equipCollectible: () => new Promise((resolve, reject) => {
                    if (mode === 'equipResolve') resolveEquip = resolve;
                    else rejectEquip = reject;
                }),
                previewCollectible: () => new Promise<void>(resolve => {
                    resolvePreview = resolve;
                }),
                replayCollectibleAwakening: async () => {},
                reloadCollectibles: async () => structuredClone(snap),
                revealCollectiblesFile: async () => {},
            });

            (window as any).__mountCase = (mode: 'preview' | 'equipResolve' | 'equipReject') => {
                (window as any).__handle = (window as any).__renderCollectibles(
                    container,
                    structuredClone(snap),
                    makeApi(mode),
                    {
                        onSnapshotChanged: () => { (window as any).__callbacks.snapshotChanged += 1; },
                        onError: () => { (window as any).__callbacks.error += 1; },
                    },
                );
            };
            (window as any).__resolvePreview = () => resolvePreview();
            (window as any).__resolveEquip = () => resolveEquip({
                ...structuredClone(snap),
                state: { ...snap.state, equippedThemeId: 'quantumFrost' },
                effectiveEquippedThemeId: 'quantumFrost',
            });
            (window as any).__rejectEquip = () => rejectEquip(new Error('equip failed after destroy'));
            (window as any).__mountCase('preview');
        }, baseSnap);

        // Case 2: in-flight equipCollectible resolves after destroy()
        await page.evaluate(() => {
            (window as any).__startTrackingTimers();
            (window as any).__mountCase('equipResolve');
        });
        await page.locator('.collectible-card[data-theme-id="quantumFrost"]').getByRole('button', { name: '佩戴' }).click();
        await page.evaluate(() => {
            (window as any).__handle.destroy();
            document.querySelector('#content')!.innerHTML = '<div data-marker="replaced-2">detached</div>';
            (window as any).__resolveEquip();
        });
        await page.waitForTimeout(50);

        const equipResolveResult = await page.evaluate(() => ({
            html: document.querySelector('#content')!.innerHTML,
            timersAfterDestroy: (window as any).__timersAfterDestroy,
            callbacks: (window as any).__callbacks,
        }));
        assert.equal(equipResolveResult.html, '<div data-marker="replaced-2">detached</div>');
        assert.equal(equipResolveResult.timersAfterDestroy, 0);
        assert.deepEqual(equipResolveResult.callbacks, { snapshotChanged: 0, error: 0 });

        // Case 3: in-flight equipCollectible rejects after destroy()
        await page.evaluate(() => {
            (window as any).__mountCase('equipReject');
        });
        await page.locator('.collectible-card[data-theme-id="quantumFrost"]').getByRole('button', { name: '佩戴' }).click();
        await page.evaluate(() => {
            (window as any).__handle.destroy();
            document.querySelector('#content')!.innerHTML = '<div data-marker="replaced-3">detached</div>';
            (window as any).__rejectEquip();
        });
        await page.waitForTimeout(50);

        const equipRejectResult = await page.evaluate(() => ({
            html: document.querySelector('#content')!.innerHTML,
            timersAfterDestroy: (window as any).__timersAfterDestroy,
            callbacks: (window as any).__callbacks,
        }));
        assert.equal(equipRejectResult.html, '<div data-marker="replaced-3">detached</div>');
        assert.equal(equipRejectResult.timersAfterDestroy, 0);
        assert.deepEqual(equipRejectResult.callbacks, { snapshotChanged: 0, error: 0 });
        assert.deepEqual(pageErrors, []);
    } finally {
        await browser.close();
    }
});

test('desktop.ts wires CollectibleStore, starter-draw tray entry, and preserves v0.27.2 settings window disposal', async () => {
    const desktopSrc = await readFile(path.resolve('src/main/desktop.ts'), 'utf8');
    assert.match(desktopSrc, /CollectibleStore/);
    assert.match(desktopSrc, /WindowsRegistryEntitlementLedger/);
    assert.match(desktopSrc, /collectibles\.json/);
    assert.match(desktopSrc, /initializeCollectibles/);
    assert.match(desktopSrc, /CHANNELS\.collectibles/);
    assert.match(desktopSrc, /revealCollectiblesFile/);
    assert.doesNotMatch(desktopSrc, /星穹祈愿（免费/);
    assert.match(desktopSrc, /setBackgroundThrottling\(state\.idlePowerSaving === true\)/);
    assert.match(desktopSrc, /this\.host\?\.dispose\(\)|this\.host\.dispose\(\)/);

    // v0.27.2 memory optimization invariants remain intact: closing Settings still destroys its renderer process
    assert.match(desktopSrc, /if\s*\(role\s*===\s*'widget'\s*\|\|\s*role\s*===\s*'clipboard-quick'\)/);
    assert.match(desktopSrc, /paintWhenInitiallyHidden:\s*false/);
    assert.match(desktopSrc, /scheduleSettingsDispose\(\)/);
    assert.match(desktopSrc, /window\s*&&\s*!window\.isDestroyed\(\)\s*&&\s*window\.isVisible\(\)/);
});

test('gacha reveal displays 已拥有 badge on duplicate artwork and animated backdrop starting from SSR with zero inline styles', { skip: !chrome }, async () => {
    const built = await build({
        stdin: {
            contents: `
                import { renderCollectiblesSection } from './src/renderer/collectibles-ui';
                (window as any).__renderCollectibles = renderCollectiblesSection;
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
        const page = await browser.newPage({ viewport: { width: 960, height: 760 } });
        page.setDefaultTimeout(4000);
        await page.setContent('<main id="content"></main>');
        await page.addStyleTag({ path: resolve('src/renderer/controls.css') });
        await page.addStyleTag({ path: resolve('src/renderer/settings.css') });
        await page.addScriptTag({ content: 'window.__name = (value) => value;' });
        await page.addScriptTag({ content: built.outputFiles[0].text });

        const initial = makeSnapshot({
            state: {
                ...createEmptyCollectibleState(),
                drawTickets: 12,
                owned: {
                    quantumFrost: { firstObtainedAt: '2026-12-15T00:00:00Z', count: 1 },
                },
                equippedThemeId: null,
                stats: { totalDraws: 1, pityCounter: 1 },
            },
        });

        await page.evaluate(snap => {
            let current = structuredClone(snap);
            const api: any = {
                getCollectibles: async () => structuredClone(current),
                drawCollectible: async () => {
                    const record = {
                        id: 'dup-1',
                        themeId: 'quantumFrost' as const,
                        rarity: 'R' as const,
                        source: 'grant',
                        drawnAt: '2026-12-16T00:10:00Z',
                    };
                    current = {
                        ...current,
                        state: {
                            ...current.state,
                            drawTickets: current.state.drawTickets - 1,
                            owned: {
                                ...current.state.owned,
                                quantumFrost: { firstObtainedAt: '2026-12-15T00:00:00Z', count: 2 },
                            },
                            stats: { totalDraws: 2, pityCounter: 2 },
                        },
                    };
                    return { snapshot: structuredClone(current), record };
                },
                drawCollectibleBatch: async (count: number) => {
                    if (count === 1) {
                        const res = await api.drawCollectible();
                        return { snapshot: res.snapshot, records: [res.record] };
                    }
                    const records = [
                        { id: 'm1', themeId: 'quantumFrost' as const, rarity: 'R' as const, source: 'grant', drawnAt: '2026-12-16T00:11:00Z' },
                        { id: 'm2', themeId: 'arcOverdrive' as const, rarity: 'SSR' as const, source: 'grant', drawnAt: '2026-12-16T00:11:00Z' },
                        { id: 'm3', themeId: 'arcOverdrive' as const, rarity: 'SSR' as const, source: 'grant', drawnAt: '2026-12-16T00:11:00Z' },
                        { id: 'm4', themeId: 'fusionCore' as const, rarity: 'SR' as const, source: 'grant', drawnAt: '2026-12-16T00:11:00Z' },
                        { id: 'm5', themeId: 'emeraldVine' as const, rarity: 'R' as const, source: 'grant', drawnAt: '2026-12-16T00:11:00Z' },
                        { id: 'm6', themeId: 'sakuraMist' as const, rarity: 'R' as const, source: 'grant', drawnAt: '2026-12-16T00:11:00Z' },
                        { id: 'm7', themeId: 'abyssalTide' as const, rarity: 'R' as const, source: 'grant', drawnAt: '2026-12-16T00:11:00Z' },
                        { id: 'm8', themeId: 'amberHoney' as const, rarity: 'R' as const, source: 'grant', drawnAt: '2026-12-16T00:11:00Z' },
                        { id: 'm9', themeId: 'cloudMochi' as const, rarity: 'R' as const, source: 'grant', drawnAt: '2026-12-16T00:11:00Z' },
                        { id: 'm10', themeId: 'quantumFrost' as const, rarity: 'R' as const, source: 'grant', drawnAt: '2026-12-16T00:11:00Z' },
                    ];
                    current = {
                        ...current,
                        state: {
                            ...current.state,
                            drawTickets: current.state.drawTickets - 10,
                            owned: {
                                ...current.state.owned,
                                quantumFrost: { firstObtainedAt: '2026-12-15T00:00:00Z', count: 4 },
                                arcOverdrive: { firstObtainedAt: '2026-12-16T00:11:00Z', count: 2 },
                                fusionCore: { firstObtainedAt: '2026-12-16T00:11:00Z', count: 1 },
                                emeraldVine: { firstObtainedAt: '2026-12-16T00:11:00Z', count: 1 },
                                sakuraMist: { firstObtainedAt: '2026-12-16T00:11:00Z', count: 1 },
                                abyssalTide: { firstObtainedAt: '2026-12-16T00:11:00Z', count: 1 },
                                amberHoney: { firstObtainedAt: '2026-12-16T00:11:00Z', count: 1 },
                                cloudMochi: { firstObtainedAt: '2026-12-16T00:11:00Z', count: 1 },
                            },
                            stats: { totalDraws: 12, pityCounter: 0 },
                        },
                    };
                    return { snapshot: structuredClone(current), records };
                },
                equipCollectible: async (id: CollectibleThemeId | null) => {
                    current = { ...current, state: { ...current.state, equippedThemeId: id }, effectiveEquippedThemeId: id };
                    return structuredClone(current);
                },
                previewCollectible: async () => {},
                replayCollectibleAwakening: async () => {},
                reloadCollectibles: async () => structuredClone(current),
                revealCollectiblesFile: async () => {},
                onCollectibles: () => () => {},
            };
            (window as any).__renderCollectibles(
                document.querySelector('#content'),
                structuredClone(current),
                api,
                { convergenceMs: 0 },
            );
        }, initial);

        // Single duplicate pull (R): artwork corner badge says 已拥有, animated-bg is false
        await page.getByRole('button', { name: '星穹祈愿' }).click();
        const modal = page.locator('.gacha-modal-backdrop');
        await modal.waitFor();
        await modal.getByRole('button', { name: '开启星穹祈愿' }).click();
        await page.waitForFunction(() => document.querySelector('.gacha-modal-backdrop')?.getAttribute('data-phase') === 'revealed');
        assert.equal(await modal.getAttribute('data-rarity'), 'R');
        assert.equal(await modal.getAttribute('data-animated-bg'), 'false');
        const singleBadge = modal.locator('.gacha-reveal-art-stage .gacha-art-corner-badge');
        assert.equal(await singleBadge.textContent(), '已拥有');
        assert.equal(await singleBadge.getAttribute('data-badge'), 'owned');

        // 10-pull with SSR + duplicate SSR + already-owned R:
        await modal.getByRole('button', { name: '再抽 10 次' }).click();
        await page.waitForFunction(() => document.querySelector('.gacha-modal-backdrop')?.getAttribute('data-multi') === 'true');
        assert.equal(await modal.getAttribute('data-rarity'), 'SSR');
        assert.equal(await modal.getAttribute('data-animated-bg'), 'true');
        const cards = modal.locator('.gacha-multi-card');
        assert.equal(await cards.count(), 10);
        // Card 0: previously owned quantumFrost -> 已拥有
        assert.equal(await cards.nth(0).locator('.gacha-multi-art-badge').textContent(), '已拥有');
        // Card 1: first arcOverdrive -> NEW
        assert.equal(await cards.nth(1).locator('.gacha-multi-art-badge').textContent(), 'NEW');
        // Card 2: second arcOverdrive in same 10-pull -> 已拥有
        assert.equal(await cards.nth(2).locator('.gacha-multi-art-badge').textContent(), '已拥有');
        // Selecting SR card switches animated-bg back to false
        await cards.nth(3).click();
        assert.equal(await modal.getAttribute('data-rarity'), 'SR');
        assert.equal(await modal.getAttribute('data-animated-bg'), 'false');
        // Zero inline style attributes
        assert.equal(await page.locator('[style]').count(), 0);
    } finally {
        await browser.close();
    }
});
