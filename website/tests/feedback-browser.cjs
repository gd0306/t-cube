const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("../../windows/node_modules/playwright");

const root = path.resolve(__dirname, "..");
const item = (id, title = "Fixture " + id) => ({
    id, title, kind: "feature", platform: "ALL", description: "Fixture feedback description",
    status: "open", upvotes: 1, created_at: "2026-01-01T00:00:00Z"
});
const latch = () => {
    let finish;
    const ready = new Promise(resolve => { finish = resolve; });
    return { ready, finish };
};

async function run() {
    const server = http.createServer(async (req, res) => {
        try {
            if (req.url.startsWith("/api/")) throw Error("Requests must be mocked");
            const file = path.resolve(root, "." + new URL(req.url, "http://localhost").pathname);
            if (!file.startsWith(root + path.sep)) throw Error("Wrong path");
            const contentType = { ".js": "text/javascript", ".html": "text/html", ".css": "text/css" };
            res.setHeader("Content-Type", contentType[path.extname(file)] || "application/octet-stream");
            res.end(await fs.readFile(file));
        } catch (_) {
            res.writeHead(404).end();
        }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const base = "http://127.0.0.1:" + server.address().port;
    let browser;
    try {
        browser = await chromium.launch({ channel: process.env.TCUBE_BROWSER_CHANNEL || "chrome" });
        const context = await browser.newContext({ locale: "zh-CN" });
        const postStarted = latch(), postComplete = latch(), previousSearch = latch(), allowPreviousSearch = latch();
        const replyStarted = latch(), replyComplete = latch();
        await context.route("**/api/feedback**", async route => {
            const request = route.request();
            const url = new URL(request.url());
            const offset = Number(url.searchParams.get("offset") || 0);
            const query = url.searchParams.get("q");
            const json = async value => route.fulfill({ json: value });
            if (url.pathname.endsWith("/admin/downloads")) return json({ as_of: 1700000000, items: [
                { app_version: "1.0.0", platform: "windows", total: 9, today: 5, hour: 3, recent: 2 },
                { app_version: "0.9.0", platform: "macos", total: 3, today: 2, hour: 1, recent: 0 }
            ] });
            if (url.pathname.endsWith("/manage/devices")) return json({ok: true, devices: [], total: 0});
            if (url.pathname.endsWith("/session")) return json({ authenticated: true });
            if (request.method() === "PATCH") {
                assert.equal(request.headers()["x-tcube-admin"], "1");
                if (request.postDataJSON().admin_reply !== undefined) {
                    replyStarted.finish();
                    await replyComplete.ready;
                    return json({ item: item(1) });
                }
                return json({ item: item(2) });
            }
            if (request.method() === "POST") {
                postStarted.finish();
                await postComplete.ready;
                return json({ item: item(3, "已发送") });
            }
            if (url.pathname.endsWith("/admin/items")) {
                const limit = Number(url.searchParams.get("limit") || 100);
                const stats = { total: 2, open: 2, planned: 0, in_progress: 0, done: 0, replied: 0, with_contact: 0, hidden: 0 };
                if (limit === 1) return json({ items: [item(1)], stats, has_more: true });
                return json({ items: offset ? [item(101)] : [item(1), item(2)], stats, has_more: offset === 0 });
            }
            if (query === "旧搜索") {
                previousSearch.finish();
                await allowPreviousSearch.ready;
                return json({ items: [item(4, "旧搜索结果")], has_more: false });
            }
            if (query === "新搜索") return json({ items: [item(5, "新搜索结果")], has_more: false });
            return json({ items: offset ? [item(41)] : [item(1)], has_more: offset === 0 });
        });

        const publicPage = await context.newPage();
        await publicPage.goto(base + "/feedback.html");
        await publicPage.locator("#feedback-list").getByText("Fixture 1", { exact: true }).waitFor();
        if (process.argv.includes("draft") || process.argv.length === 2) {
            await publicPage.locator("#fb-title").fill("本次标题");
            await publicPage.locator("#fb-description").fill("本次提交的反馈描述。");
            await publicPage.locator("#btn-submit").click();
            await postStarted.ready;
            await publicPage.locator("#fb-title").fill("下次标题");
            await publicPage.locator("#fb-description").fill("等待期间补写了文字。");
            postComplete.finish();
            await publicPage.locator("#btn-submit:not(:disabled)").waitFor();
            assert.equal(await publicPage.locator("#fb-title").inputValue(), "下次标题");
            await publicPage.reload();
            assert.equal(await publicPage.locator("#fb-description").inputValue(), "等待期间补写了文字。");
            console.log("提交期间的编辑和本地草稿保留");
        }
        if (process.argv.includes("search") || process.argv.length === 2) {
            await publicPage.locator("#fb-search").fill("旧搜索");
            await previousSearch.ready;
            await publicPage.locator("#fb-search").fill("新搜索");
            await publicPage.locator("#feedback-list").getByText("新搜索结果").waitFor();
            const oldFinished = publicPage.waitForResponse(response => new URL(response.url()).searchParams.get("q") === "旧搜索");
            allowPreviousSearch.finish();
            await (await oldFinished).finished();
            await publicPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            assert.equal(await publicPage.locator("#feedback-list").getByText("新搜索结果").count(), 1);
            assert.equal(await publicPage.locator("#feedback-list").getByText("旧搜索结果").count(), 0);
            console.log("滞后的旧查询响应被忽略");
        }
        if (process.argv.includes("reply") || process.argv.length === 2) {
            const adminPage = await context.newPage();
            await adminPage.goto(base + "/feedback-admin.html");
            await adminPage.locator("#dl-total").getByText("12", {exact: true}).waitFor({timeout: 5000});
            await adminPage.locator("#ops-open").getByText("2", {exact: true}).waitFor({timeout: 5000});
            await adminPage.locator("#dl-version").selectOption("1.0.0");
            assert.equal(await adminPage.locator("#dl-today").textContent(), "5");
            await adminPage.locator("#dl-platform").selectOption("macos");
            assert.equal(await adminPage.locator("#dl-total").textContent(), "0");
            await adminPage.locator("#dl-version").selectOption("");
            assert.equal(await adminPage.locator("#dl-total").textContent(), "3");
            console.log("下载统计和平台版本组合筛选通过");
            await adminPage.locator('.ops-rail a[href="#feedback"]').click();
            const replies = adminPage.locator(".adm-reply-textarea");
            await replies.first().fill("尚未保存的回复");
            const refreshed = adminPage.waitForResponse(response => response.url().includes("/admin/items?") && response.request().method() === "GET");
            await adminPage.locator(".adm-item").nth(1).locator("select").first().selectOption("planned");
            await refreshed;
            await adminPage.waitForLoadState("networkidle");
            assert.equal(await replies.first().inputValue(), "尚未保存的回复");
            if (process.argv.length === 2) {
                await adminPage.locator("#adm-next-page").click();
                await adminPage.getByText("Fixture 101", { exact: true }).waitFor();
                await adminPage.locator("#adm-prev-page").click();
                await adminPage.getByText("Fixture 1", { exact: true }).waitFor();
                assert.equal(await replies.first().inputValue(), "尚未保存的回复");

                await adminPage.locator(".adm-item").first().getByRole("button", { name: "保存回复" }).click();
                await replyStarted.ready;
                await replies.first().fill("等待保存期间继续补写");
                const replyRefresh = adminPage.waitForResponse(response => response.url().includes("/admin/items?") && response.request().method() === "GET");
                replyComplete.finish();
                await replyRefresh;
                await adminPage.waitForLoadState("networkidle");
                assert.equal(await replies.first().inputValue(), "等待保存期间继续补写");
            }
            console.log("管理员刷新列表与翻页保留各条草稿");
        }
        if (process.argv.length === 2) {
            await publicPage.locator("#fb-search").fill("");
            await publicPage.locator("#fb-next-page:not(:disabled)").click();
            await publicPage.locator("#feedback-list").getByText("Fixture 41", { exact: true }).waitFor();
            await publicPage.locator("#fb-prev-page").click();
            await publicPage.locator("#feedback-list").getByText("Fixture 1", { exact: true }).waitFor();
            console.log("公开列表可翻页和返回");
        }
    } finally {
        await browser?.close();
        await new Promise(resolve => server.close(resolve));
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
