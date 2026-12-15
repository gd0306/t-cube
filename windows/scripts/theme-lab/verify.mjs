import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const outputUrl = new URL('../../../.build/collectible-previews/windows/', import.meta.url);
const outputDir = fileURLToPath(outputUrl);
await mkdir(outputDir, { recursive: true });

const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const launchOptions = existsSync(macChrome)
    ? { executablePath: macChrome, headless: true }
    : { channel: process.env.TCUBE_BROWSER_CHANNEL || 'chrome', headless: true };

const THEME_IDS = ['quantumFrost', 'fusionCore', 'arcOverdrive', 'astralPrism', 'eventHorizon'];
const EXPECTED_GRADES = ['R', 'SR', 'SSR', 'UR', 'SP'];

const browser = await chromium.launch(launchOptions);
const errors = [];
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 840 } });
    page.setDefaultTimeout(10000);
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
    });
    page.on('request', (r) => {
        if (r.url().startsWith('http')) errors.push(r.url());
    });

    const cube = page.locator('#cube');
    const resources = () => cube.evaluate((c) => [c.dataset.meshes, c.dataset.textures]);
    const frame = () => cube.getAttribute('data-frame');
    const click = (id) => page.locator('#' + id).click();
    const capturePage = (name) => page.screenshot({ path: fileURLToPath(new URL(name + '.png', outputUrl)), fullPage: true });
    const captureCube = (name) => cube.screenshot({ path: fileURLToPath(new URL(name + '.png', outputUrl)), omitBackground: true });

    await page.goto(new URL('T-Cube-Materials.html', outputUrl).href);
    await page.locator('.tile[aria-pressed=true]').waitFor();
    assert.equal(await page.locator('.tile').count(), 5);
    assert.equal(await page.locator('#grade').textContent(), 'SP');
    assert.equal(await page.locator('#number').textContent(), '05');
    await capturePage('theme-lab-overview');

    // Hover shows launcher icons and activates pointer tracking; pointer leave hides and returns to 0 Hz.
    await cube.hover();
    assert.equal(await cube.getAttribute('data-icons'), 'true');
    await page.mouse.move(5, 5);
    assert.equal(await cube.getAttribute('data-icons'), 'false');
    for (let i = 0; i < 30 && (await cube.getAttribute('data-cadence')) !== '0'; i++) {
        await page.waitForTimeout(30);
    }
    assert.equal(await cube.getAttribute('data-cadence'), '0');

    const baseline = await resources();
    assert.ok(Number(baseline[0]) > 0 && Number(baseline[1]) >= 1);

    const distinct = new Set();
    for (let i = 1; i <= 5; i++) {
        const themeId = THEME_IDS[i - 1];
        await page.keyboard.press(String(i));
        assert.equal(await page.locator('#number').textContent(), '0' + i);
        assert.equal(await page.locator('#grade').textContent(), EXPECTED_GRADES[i - 1]);
        assert.equal(await cube.getAttribute('data-theme'), themeId);

        const env = Number(await cube.getAttribute('data-envelope'));
        assert.ok(env > 0.5 && env <= 0.92, `${themeId} envelope ${env} exceeded 0.92`);

        const still = await captureCube(`${themeId}-idle`);
        distinct.add(still.toString('base64'));

        // Hovered icon readability check.
        await click('icons');
        assert.equal(await cube.getAttribute('data-icons'), 'true');
        await captureCube(`${themeId}-hovered-icons`);
        await click('icons');
        assert.equal(await cube.getAttribute('data-icons'), 'false');

        // Small desktop size (164px) check.
        await click('small');
        assert.equal((await cube.boundingBox()).width, 164);
        await captureCube(`${themeId}-idle-164`);
        await click('small');

        // Awakening replay check.
        await click('play');
        await page.locator('#cube[data-active=true]').waitFor();
        await page.waitForTimeout(1150);
        const awakeShot = await captureCube(`${themeId}-awakening`);
        assert.notDeepEqual(awakeShot, still, `${themeId} awakening frame should differ from idle pose`);

        if (i < 5) {
            await click('play');
            await page.locator('#cube[data-active=false]').waitFor();
        } else {
            // Let SP eventHorizon finish its 3.4s awakening naturally and verify 0 Hz freeze.
            await page.locator('#cube[data-active=false]').waitFor({ timeout: 6000 });
            assert.equal(await cube.getAttribute('data-cadence'), '0');
            const last = await frame();
            await page.waitForTimeout(600);
            assert.equal(await frame(), last, 'Idle frame counter must stay frozen (0 new frames over 600 ms)');
        }
    }
    assert.equal(distinct.size, 5, 'All 5 collectible tiers must render distinct silhouettes/palettes');

    // Simulate document.hidden pause.
    await click('play');
    await page.locator('#cube[data-active=true]').waitFor();
    await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event('visibilitychange'));
    });
    assert.equal(await cube.getAttribute('data-active'), 'false');
    const paused = await frame();
    await page.waitForTimeout(200);
    assert.equal(await frame(), paused);
    await page.evaluate(() => {
        delete document.hidden;
        document.dispatchEvent(new Event('visibilitychange'));
    });

    // Drag rotation, Arrow rotation, and Reset.
    const box = await cube.boundingBox();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.72, box.y + box.height * 0.78, { steps: 4 });
    await page.mouse.up();
    await page.mouse.move(0, 0);
    const dragged = await cube.screenshot();
    await click('reset');
    assert.notDeepEqual(await cube.screenshot(), dragged);
    await page.keyboard.press('ArrowRight');
    await page.locator('#cube[data-active=false]').waitFor();
    await click('reset');

    // Light background mode.
    await click('light');
    await capturePage('theme-lab-light');
    await click('light');

    // Reduced motion immediately skips awakening and stays at 0 Hz.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('#motion[aria-pressed=true]').waitFor();
    await click('play');
    assert.equal(await cube.getAttribute('data-active'), 'false');
    assert.equal(await cube.getAttribute('data-cadence'), '0');

    // 80 theme switches must not allocate additional geometries or textures.
    for (let i = 0; i < 80; i++) {
        await page.keyboard.press(String((i % 5) + 1));
    }
    assert.deepEqual(await resources(), baseline);

    // Responsive viewports.
    for (const width of [1024, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }

    assert.deepEqual(errors, []);
    console.log('5-tier theme lab passed: 5 tiers, awakening, hover icons, 164px desktop size, reduced motion, 0 Hz freeze (600 ms), 80 switches zero leaks.');
} finally {
    await browser.close();
}
