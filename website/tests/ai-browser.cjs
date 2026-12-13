const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("../../windows/node_modules/playwright");

const root = path.resolve(__dirname, "..");
const base = "https://preview.invalid";
const copy = require("../copy.json");
const release = require("../release.json");

async function run() {
    const script = await fs.readFile(path.join(root, "app.js"), "utf8");
    assert.deepEqual(JSON.parse(script.match(/^const translations = (.*);$/m)[1]), copy);
    const browser = await chromium.launch({ channel: process.env.TCUBE_BROWSER_CHANNEL || "chrome" });
    try {
        const page = await browser.newPage({ reducedMotion: "reduce", locale: "zh-CN" });
        const errors = [];
        await page.addInitScript(() => {
            window.written = [];
            Object.defineProperty(navigator, "clipboard", {
                value: { writeText: async text => { window.written.push(text); } },
            });
        });
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", async route => {
            const url = new URL(route.request().url());
            const file = path.resolve(root, "." + url.pathname);
            if (url.origin !== base || !file.startsWith(root + path.sep)) return route.abort();
            return route.fulfill({ path: file });
        });
        await page.goto(base + "/index.html#ai-details");
        const details = page.locator("#ai-details");
        assert.ok(await details.evaluate(node => node.open));
        for (const lang of ["zh", "en"]) {
            if (lang === "en") await page.locator("[data-language]").click();
            for (const width of [1440, 1024, 768, 390, 320]) {
                await page.setViewportSize({ width, height: 860 });
                for (const colorScheme of ["light", "dark"]) {
                    await page.emulateMedia({ colorScheme });
                    await page.evaluate(() => document.fonts.ready);
                    assert.equal(await page.locator("#ai h3").innerText(), copy.aiTitle[lang]);
                    const example = page.locator(".ai-example");
                    await example.locator("summary").click();
                    const output = example.locator("textarea");
                    const original = [copy.aiFirst[lang], copy.aiSecond[lang]].join("\n");
                    assert.equal(await output.inputValue(), original);
                    const save = example.locator('[data-i18n="aiCopy"]');
                    await output.fill("  ");
                    assert.ok(await save.isDisabled());
                    await output.fill("Edited text");
                    await example.locator('[data-i18n="aiSummary"]').click();
                    assert.equal(await output.inputValue(), copy.aiSummaryResult[lang]);
                    await example.locator('[data-i18n="aiTasks"]').click();
                    assert.equal(await output.inputValue(), "Edited text");
                    assert.equal(await page.evaluate(() => window.written.length), 0);
                    await save.click();
                    assert.deepEqual(await page.evaluate(() => window.written.splice(0)), ["Edited text"]);
                    assert.equal(await example.locator('[role="status"]').innerText(), copy.aiCopied[lang]);
                    await example.locator('[data-i18n="aiReset"]').click();
                    assert.equal(await output.inputValue(), original);
                    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
                        'Page overflow at ' + width + ' / ' + lang);
                    if (process.env.TCUBE_SITE_SCREENSHOTS && [1440, 390].includes(width)) {
                        await page.locator("#ai").screenshot({ path: path.join(process.env.TCUBE_SITE_SCREENSHOTS,
                            'ai-' + width + '-' + lang + '-' + colorScheme + '.png') });
                    }
                    await example.locator("summary").click();
                }
            }
            await details.locator("summary").click();
            assert.equal(await details.evaluate(node => node.open), false);
            await page.locator('a[href="#ai-details"]').click();
            assert.ok(await details.evaluate(node => node.open));
            assert.equal(await page.evaluate(() => document.activeElement?.parentElement?.id), "ai-details");
        }
        const example = page.locator(".ai-example");
        await example.locator("summary").press("Enter");
        await example.locator("textarea").fill("Keep this draft");
        await page.locator("[data-language]").click();
        assert.equal(await example.locator("textarea").inputValue(), [copy.aiFirst.zh, copy.aiSecond.zh].join("\n"));
        await page.locator("[data-language]").click();
        assert.equal(await example.locator("textarea").inputValue(), "Keep this draft");
        await page.evaluate(() => {
            navigator.clipboard.writeText = async () => { throw new Error("Clipboard access denied"); };
        });
        await example.locator('[data-i18n="aiCopy"]').click();
        assert.equal(await example.locator('[role="status"]').innerText(), copy.aiCopyFailed.en);
        assert.equal(await example.locator("textarea").inputValue(), "Keep this draft");
        const official = `https://tcube.gd306.cn/downloads/v${release.version}/`;
        const html = await fs.readFile(path.join(root, "index.html"), "utf8");
        assert.equal(release.assets.length, 4);
        for (const asset of release.assets) {
            assert.equal(asset.url, official + asset.name);
            if (asset.name === "SOURCE_COMMIT.txt") continue;
            const count = asset.name === "SHA256SUMS.txt" ? 1 : 2;
            assert.equal(html.split('href="' + asset.url + '"').length - 1, count);
            const links = page.locator("a[data-download], a[data-checksums]");
            assert.equal(await links.evaluateAll((nodes, url) =>
                nodes.filter(node => node.href === url).length, asset.url), count);
        }
        // A stale host in even one asset must leave every static fallback intact.
        const changed = JSON.parse(JSON.stringify(release).replaceAll(release.version, "9.8.7"));
        const invalid = structuredClone(changed);
        invalid.assets[1].url = "https://github.com/gd0306/t-cube/releases/download/v9.8.7/" + invalid.assets[1].name;
        await page.route("**/release.json", route => route.fulfill({ json: invalid }));
        await page.reload();
        await page.waitForFunction(() => document.querySelector("[data-release-status]").textContent.length > 0);
        assert.equal(await page.locator("[data-version]").textContent(), "v" + release.version);
        assert.ok(await page.locator("a[data-download]").evaluateAll((nodes, prefix) =>
            nodes.every(node => node.href.startsWith(prefix)), official));
        await page.route("**/release.json", route => route.fulfill({ json: changed }));
        await page.reload();
        await page.waitForFunction(() => document.querySelector("[data-version]").textContent === "v9.8.7");
        assert.ok(await page.locator("a[data-download], a[data-checksums]").evaluateAll(nodes =>
            nodes.every(node => node.href.startsWith("https://tcube.gd306.cn/downloads/v9.8.7/"))));
        assert.equal(await page.locator("[data-release-page]").getAttribute("href"), changed.page);
        assert.deepEqual(errors, []);
        console.log("AI section, sample, deep links, downloads and layout passed in 20 configurations.");
    } finally {
        await browser.close();
    }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
