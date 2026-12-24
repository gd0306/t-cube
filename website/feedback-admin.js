'use strict';

(() => {
    const $ = (selector, root = document) => root.querySelector(selector);
    const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

    const ADMIN_API = "/api/feedback/admin";

    const QUICK_REPLIES = [
        "感谢反馈！已记录并纳入后续版本评估。",
        "收到，该问题已定位，将在下一个版本修复。",
        "好想法！已加入开发计划，完成后会同步更新状态。",
        "已在新版本中支持，欢迎更新体验！"
    ];

    const STATUS_OPTIONS = [
        { value: "open", label: "待评估" },
        { value: "planned", label: "已规划" },
        { value: "in_progress", label: "开发中" },
        { value: "done", label: "已完成" }
    ];

    const KIND_OPTIONS = [
        { value: "feature", label: "功能需求" },
        { value: "bug", label: "问题反馈" },
        { value: "ux", label: "体验优化" },
        { value: "other", label: "其他建议" }
    ];

    const PLATFORM_OPTIONS = ["ALL", "Win", "Mac"];

    const state = {
        themeMode: "system",
        platform: "any",
        status: "all",
        kind: "all",
        visibility: "all",
        hasContact: false,
        sort: "recent",
        query: "",
        items: [],
        searchTimer: null,
        toastTimer: null,
        listRequest: 0,
        listLoading: false,
        pageOffset: 0,
        filterKey: "",
        hasMore: false,
        replyDrafts: new Map(),
        pendingReplies: new Set()
    };
    const PAGE_SIZE = 100;

    const colorSchemeMedia = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

    // --- Theme ---
    function updateThemeIndicator() {
        const activeBtn = $('[data-theme-option][aria-checked="true"]');
        const indicator = $(".theme-switcher .theme-indicator");
        if (!activeBtn || !indicator) return;
        indicator.style.width = `${activeBtn.offsetWidth}px`;
        indicator.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
    }

    function applyTheme(nextMode, persist = true) {
        state.themeMode = (nextMode === "light" || nextMode === "dark" || nextMode === "system") ? nextMode : "system";
        const prefersDark = colorSchemeMedia ? colorSchemeMedia.matches : true;
        const resolved = state.themeMode === "system" ? (prefersDark ? "dark" : "light") : state.themeMode;
        const root = document.documentElement;
        root.dataset.themeMode = state.themeMode;
        root.dataset.theme = resolved;
        root.style.colorScheme = resolved;
        $$("[data-theme-option]").forEach(btn => {
            const selected = btn.dataset.themeOption === state.themeMode;
            btn.setAttribute("aria-checked", String(selected));
            btn.tabIndex = selected ? 0 : -1;
        });
        requestAnimationFrame(updateThemeIndicator);
        if (persist) {
            try { localStorage.setItem("tcube-theme", state.themeMode); } catch (_) {}
        }
    }

    function initTheme() {
        let initial = document.documentElement.dataset.themeMode || "system";
        try {
            const saved = localStorage.getItem("tcube-theme");
            if (saved === "light" || saved === "dark" || saved === "system") initial = saved;
        } catch (_) {}
        applyTheme(initial, false);
        $$("[data-theme-option]").forEach(btn => {
            btn.addEventListener("click", () => applyTheme(btn.dataset.themeOption, true));
        });
    }

    // --- UI Helpers ---
    function showToast(msg) {
        const toast = $("#adm-toast");
        if (!toast) return;
        toast.textContent = msg;
        toast.hidden = false;
        clearTimeout(state.toastTimer);
        state.toastTimer = setTimeout(() => { toast.hidden = true; }, 2800);
    }

    function showAlert(el, kind, message) {
        if (!el) return;
        el.className = `fb-alert ${kind === "success" ? "is-success" : "is-error"}`;
        el.textContent = message;
        el.hidden = false;
    }

    function formatDateTime(iso) {
        if (!iso) return "";
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return iso;
        const pad = n => String(n).padStart(2, "0");
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    function navigate() {
        if ($("#admin-app").hidden) return;
        const links = $$(".ops-rail nav a");
        const current = links.find(a => a.hash === location.hash) || links[0];
        const view = current.hash.slice(1);
        for (const link of links) {
            if (link === current) link.setAttribute("aria-current", "page");
            else link.removeAttribute("aria-current");
        }
        $("#ops-heading").textContent = current.textContent;
        for (const panel of $$("[data-panel]")) {
            panel.hidden = !panel.dataset.panel.split(" ").includes(view);
        }
        $(".dl-panel details").open = view === "downloads";
        deviceConsole.show(view);
        if (view === "mascots") mascotConsole.show();
        else mascotConsole.hide();
        $("#notice").hidden = true;
        if (view === "overview" || view === "downloads") loadDownloads();
        if (view === "overview") loadOverviewFeedbackStats();
        if (view === "feedback") loadItems(state.pageOffset);
        window.scrollTo(0, 0);
    }
    window.addEventListener("hashchange", navigate);
    document.addEventListener("admin-expired", () => setAuthenticatedView(false));
    window.addEventListener("pageshow", e => { if (e.persisted) location.reload(); });
    try { sessionStorage.removeItem("tcube.manage.session"); } catch {}

    let dlTrend = [], dlTime = 0;
    function drawTrend(matches) {
        const chart = $("#dl-chart");
        chart.replaceChildren();
        if (!dlTime) return;
        const counts = Array(7).fill(0);
        for (const point of dlTrend.filter(matches)) counts[point.day_index] += point.clicks;
        const max = Math.max(1, ...counts);
        const date = new Intl.DateTimeFormat("zh-CN", {timeZone:"Asia/Shanghai", month:"numeric", day:"numeric"});
        counts.forEach((count, i) => {
            const column = document.createElement("div");
            const bar = document.createElement("i");
            const label = document.createElement("small");
            column.textContent = count.toLocaleString();
            bar.style.height = (count * 100 / max + 2) + "px";
            label.textContent = i === 6 ? "今天" : date.format((dlTime - (6-i)*86400)*1000);
            column.append(bar, label);
            chart.append(column);
        });
    }

    const dlKeys = ["recent", "hour", "today", "total"];
    let dlData = [];
    let dlTimer, dlRequest;

    function renderDownloads() {
        const matches = row =>
            (!$("#dl-platform").value || row.platform === $("#dl-platform").value) &&
            (!$("#dl-version").value || row.app_version === $("#dl-version").value);
        const rows = dlData.filter(matches);
        drawTrend(matches);
        for (const key of dlKeys) {
            $("#dl-" + key).textContent = rows.reduce((sum, row) => sum + row[key], 0).toLocaleString();
        }
        const body = $("#dl-rows");
        body.replaceChildren();
        for (const row of rows) {
            const tr = body.insertRow();
            tr.insertCell().textContent = "v" + row.app_version;
            tr.insertCell().textContent = row.platform === "windows" ? "Windows" : "macOS";
            for (const key of dlKeys) tr.insertCell().textContent = row[key].toLocaleString();
        }
        if (!rows.length) {
            const cell = body.insertRow().insertCell();
            cell.colSpan = 6;
            cell.textContent = "暂无下载点击";
        }
    }

    async function loadDownloads() {
        if (document.hidden || $("#admin-app").hidden || $(".dl-panel").hidden || dlRequest) return;
        const request = new AbortController();
        dlRequest = request;
        const timeout = setTimeout(() => request.abort(), 10000);
        try {
            const res = await fetch(ADMIN_API + "/downloads", { signal: request.signal, cache: "no-store" });
            if (dlRequest !== request) return;
            if (res.status === 401) return setAuthenticatedView(false);
            if (!res.ok) throw new Error();
            const data = await res.json();
            if (dlRequest !== request) return;
            dlData = data.items;
            dlTime = data.as_of;
            dlTrend = data.trend || [];
            const version = $("#dl-version");
            const previous = version.value;
            const versions = [...new Set(dlData.map(row => row.app_version))];
            if (versions.join(",") !== Array.from(version.options).slice(1).map(o => o.value).join(",")) {
                version.replaceChildren(new Option("全部版本", ""), ...versions.map(v => new Option("v" + v, v)));
                if (versions.includes(previous)) version.value = previous;
            }
            renderDownloads();
            const time = new Date(data.as_of * 1000).toLocaleTimeString("zh-CN", {timeZone: "Asia/Shanghai"});
            $("#dl-state").textContent = `北京时间 ${time} 更新 · 每 15 秒刷新 · 仅统计官网按钮点击，不代表下载完成`;
        } catch {
            if (dlRequest === request) $("#dl-state").textContent = "刷新失败，当前数据可能已过期。请稍后重试。";
        } finally {
            clearTimeout(timeout);
            if (dlRequest === request) dlRequest = null;
        }
    }

    $("#dl-refresh").addEventListener("click", loadDownloads);
    $("#dl-platform").addEventListener("change", renderDownloads);
    $("#dl-version").addEventListener("change", renderDownloads);
    document.addEventListener("visibilitychange", loadDownloads);

    function setAuthenticatedView(authed) {
        clearInterval(dlTimer);
        $("#auth-gate").hidden = authed;
        $("#admin-app").hidden = !authed;
        if (authed) {
            navigate();
            dlTimer = setInterval(loadDownloads, 15000);
            requestAnimationFrame(updateThemeIndicator);
        } else {
            deviceConsole.clear();
            mascotConsole.clear();
            $("#password-dialog").close();
            $("#password-form").reset();
            dlTrend = [];
            dlTime = 0;
            $("#dl-chart").replaceChildren();
            dlRequest?.abort();
            dlRequest = null;
            dlData = [];
            $("#dl-platform").value = "";
            $("#dl-version").replaceChildren(new Option("全部版本", ""));
            $("#dl-rows").replaceChildren();
            $("#dl-state").textContent = "";
            for (const key of dlKeys) $("#dl-" + key).textContent = "—";
            clearTimeout(state.searchTimer);
            state.listRequest++;
            state.listLoading = false;
            state.pageOffset = 0;
            state.filterKey = "";
            state.hasMore = false;
            state.items = [];
            state.replyDrafts.clear();
            state.pendingReplies.clear();
            renderItems();
            renderPagination();
            $("#login-password")?.focus();
        }
    }

    // --- API ---
    async function checkSession() {
        try {
            const res = await fetch(`${ADMIN_API}/session`, { credentials: "same-origin" });
            const data = await res.json();
            setAuthenticatedView(Boolean(data && data.authenticated));
        } catch (_) {
            setAuthenticatedView(false);
        }
    }

    async function handleLogin(event) {
        event.preventDefault();
        const alertEl = $("#login-alert");
        alertEl.hidden = true;
        const pwd = $("#login-password").value;
        if (!pwd) {
            showAlert(alertEl, "error", "请输入管理员密码。");
            return;
        }

        const btn = $("#btn-login");
        btn.classList.add("is-loading");
        btn.disabled = true;
        try {
            const res = await fetch(`${ADMIN_API}/login`, {
                method: "POST",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json", "X-TCube-Admin": "1" },
                body: JSON.stringify({ password: pwd })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                if (res.status === 429) {
                    showAlert(alertEl, "error", `尝试次数过多，请 ${data.retry_after || 60} 秒后再试。`);
                } else {
                    showAlert(alertEl, "error", "密码不正确，请重试。");
                }
                return;
            }
            $("#login-password").value = "";
            setAuthenticatedView(true);
        } catch (_) {
            showAlert(alertEl, "error", "网络异常，请稍后再试。");
        } finally {
            btn.classList.remove("is-loading");
            btn.disabled = false;
        }
    }

    async function handleLogout() {
        try {
            await fetch(`${ADMIN_API}/logout`, {
                method: "POST",
                credentials: "same-origin",
                headers: { "X-TCube-Admin": "1" }
            });
        } catch (_) {}
        setAuthenticatedView(false);
    }

    async function loadOverviewFeedbackStats() {
        if ($("#admin-app").hidden) return;
        const request = ++state.listRequest;
        try {
            const res = await fetch(`${ADMIN_API}/items?limit=1&offset=0`, { credentials: "same-origin", cache: "no-store" });
            if (request !== state.listRequest) return;
            if (res.status === 401) {
                setAuthenticatedView(false);
                return;
            }
            if (!res.ok) return;
            const data = await res.json();
            if (request !== state.listRequest) return;
            updateKpis(data.stats);
        } catch (_) {}
    }

    function updateKpis(stats) {
        if (!stats) return;
        const set = (id, v) => { const el = $(id); if (el) el.textContent = String(v ?? 0); };
        set("#kpi-total", stats.total);
        set("#kpi-open", stats.open);
        set("#ops-open", stats.open);
        set("#kpi-planned", stats.planned);
        set("#kpi-progress", stats.in_progress);
        set("#kpi-done", stats.done);
        set("#kpi-replied", stats.replied);
        set("#kpi-contact", stats.with_contact);
        set("#kpi-hidden", stats.hidden);
    }

    function renderPagination() {
        $("#adm-list").setAttribute("aria-busy", String(state.listLoading));
        $("#adm-pagination").hidden = state.pageOffset === 0 && !state.hasMore;
        $("#adm-prev-page").disabled = state.listLoading || state.pageOffset === 0;
        $("#adm-next-page").disabled = state.listLoading || !state.hasMore;
        $("#adm-page-number").textContent = `第 ${state.pageOffset / PAGE_SIZE + 1} 页`;
    }

    async function loadItems(offset = 0) {
        if ($("#admin-app").hidden) return;
        clearTimeout(state.searchTimer);
        const request = ++state.listRequest;
        state.listLoading = true;
        renderPagination();
        const params = new URLSearchParams();
        if (state.platform !== "any") params.set("platform", state.platform);
        if (state.status !== "all") params.set("status", state.status);
        if (state.kind !== "all") params.set("kind", state.kind);
        if (state.visibility !== "all") params.set("visibility", state.visibility);
        if (state.hasContact) params.set("has_contact", "1");
        params.set("sort", state.sort);
        if (state.query.trim()) params.set("q", state.query.trim());
        const filterKey = params.toString();
        if (state.filterKey !== filterKey) offset = 0;
        params.set("limit", String(PAGE_SIZE));
        params.set("offset", String(offset));

        try {
            const res = await fetch(`${ADMIN_API}/items?${params.toString()}`, { credentials: "same-origin" });
            if (request !== state.listRequest) return;
            if (res.status === 401) {
                setAuthenticatedView(false);
                return;
            }
            if (!res.ok) throw new Error("load_failed");
            const data = await res.json();
            if (request !== state.listRequest) return;
            const items = Array.isArray(data.items) ? data.items : [];
            if (!items.length && offset > 0) return loadItems(Math.max(0, offset - PAGE_SIZE));
            state.items = items;
            state.pageOffset = offset;
            state.filterKey = filterKey;
            state.hasMore = data.has_more === true;
            updateKpis(data.stats);
            renderItems();
        } catch (_) {
            if (request === state.listRequest) showToast("加载反馈列表失败");
        } finally {
            if (request === state.listRequest) {
                state.listLoading = false;
                renderPagination();
            }
        }
    }

    async function updateItem(itemId, patch, successMsg) {
        const patchingReply = Object.prototype.hasOwnProperty.call(patch, "admin_reply");
        if (patchingReply && state.pendingReplies.has(itemId)) return false;
        const submittedDraft = state.replyDrafts.get(itemId);
        if (patchingReply) state.pendingReplies.add(itemId);
        try {
            const res = await fetch(`${ADMIN_API}/items/${encodeURIComponent(itemId)}`, {
                method: "PATCH",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json", "X-TCube-Admin": "1" },
                body: JSON.stringify(patch)
            });
            if (res.status === 401) {
                setAuthenticatedView(false);
                return false;
            }
            if (!res.ok) throw new Error("update_failed");
            if (patchingReply && state.replyDrafts.get(itemId) === submittedDraft) {
                state.replyDrafts.delete(itemId);
            }
            if (successMsg) showToast(successMsg);
            await loadItems(state.pageOffset);
            return true;
        } catch (_) {
            showToast("保存失败，请重试");
            return false;
        } finally {
            if (patchingReply) state.pendingReplies.delete(itemId);
        }
    }

    async function deleteItem(itemId) {
        try {
            const res = await fetch(`${ADMIN_API}/items/${encodeURIComponent(itemId)}`, {
                method: "DELETE",
                credentials: "same-origin",
                headers: { "X-TCube-Admin": "1" }
            });
            if (res.status === 401) {
                setAuthenticatedView(false);
                return;
            }
            if (!res.ok) throw new Error("delete_failed");
            state.replyDrafts.delete(itemId);
            showToast(`已永久删除反馈 #${itemId}`);
            await loadItems(state.pageOffset);
        } catch (_) {
            showToast("删除失败，请重试");
        }
    }

    function buildSelect(options, current, onChange) {
        const sel = document.createElement("select");
        sel.className = "adm-inline-select";
        options.forEach(opt => {
            const o = document.createElement("option");
            o.value = typeof opt === "string" ? opt : opt.value;
            o.textContent = typeof opt === "string" ? opt : opt.label;
            if (o.value === current) o.selected = true;
            sel.appendChild(o);
        });
        sel.addEventListener("change", () => onChange(sel.value));
        return sel;
    }

    function renderItems() {
        const list = $("#adm-list");
        const empty = $("#adm-empty");
        const focusedReply = list.contains(document.activeElement) && document.activeElement.matches(".adm-reply-textarea")
            ? document.activeElement : null;
        list.replaceChildren();

        if (!state.items.length) {
            empty.hidden = false;
            return;
        }
        empty.hidden = true;

        state.items.forEach(item => {
            const card = document.createElement("article");
            card.className = `fb-glass-card adm-item${item.is_hidden ? " is-hidden-item" : ""}`;

            // Top row
            const top = document.createElement("div");
            top.className = "adm-item-top";

            const badges = document.createElement("div");
            badges.className = "adm-item-badges";

            const idTag = document.createElement("span");
            idTag.className = "adm-id-tag";
            idTag.textContent = `#${item.id}`;
            badges.appendChild(idTag);

            badges.appendChild(buildSelect(STATUS_OPTIONS, item.status, val => {
                updateItem(item.id, { status: val }, `反馈 #${item.id} 状态已更新`);
            }));
            badges.appendChild(buildSelect(PLATFORM_OPTIONS, item.platform, val => {
                updateItem(item.id, { platform: val }, `反馈 #${item.id} 平台已改为 ${val}`);
            }));
            badges.appendChild(buildSelect(KIND_OPTIONS, item.kind, val => {
                updateItem(item.id, { kind: val }, `反馈 #${item.id} 类型已更新`);
            }));

            if (item.app_version) {
                const ver = document.createElement("span");
                ver.className = "fb-tag fb-tag-version";
                ver.textContent = item.app_version;
                badges.appendChild(ver);
            }

            const votes = document.createElement("span");
            votes.className = "fb-tag fb-tag-platform";
            votes.textContent = `▲ ${item.upvotes}`;
            badges.appendChild(votes);

            if (item.is_hidden) {
                const hiddenTag = document.createElement("span");
                hiddenTag.className = "adm-hidden-pill";
                hiddenTag.textContent = "已隐藏（公开页不可见）";
                badges.appendChild(hiddenTag);
            }

            const actions = document.createElement("div");
            actions.className = "adm-item-actions";

            const toggleHideBtn = document.createElement("button");
            toggleHideBtn.type = "button";
            toggleHideBtn.className = "adm-mini-btn";
            toggleHideBtn.textContent = item.is_hidden ? "恢复公开" : "隐藏";
            toggleHideBtn.addEventListener("click", () => {
                updateItem(
                    item.id,
                    { is_hidden: !item.is_hidden },
                    item.is_hidden ? `反馈 #${item.id} 已恢复公开` : `反馈 #${item.id} 已隐藏`
                );
            });

            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "adm-mini-btn is-danger";
            delBtn.textContent = "删除";
            delBtn.addEventListener("click", () => {
                if (window.confirm(`确定要彻底删除反馈 #${item.id}「${item.title}」吗？此操作不可恢复。`)) {
                    deleteItem(item.id);
                }
            });

            actions.append(toggleHideBtn, delBtn);
            top.append(badges, actions);
            card.appendChild(top);

            // Title & Description
            const title = document.createElement("h3");
            title.className = "fb-item-title";
            title.textContent = item.title;

            const desc = document.createElement("p");
            desc.className = "fb-item-desc";
            desc.textContent = item.description;

            card.append(title, desc);

            // Private Contact
            if (item.contact) {
                const contactBar = document.createElement("div");
                contactBar.className = "adm-contact-bar";

                const cLabel = document.createElement("span");
                cLabel.className = "adm-contact-label";
                cLabel.textContent = "🔒 私密联系方式：";

                const cVal = document.createElement("span");
                cVal.className = "adm-contact-val";
                cVal.textContent = item.contact;

                const copyBtn = document.createElement("button");
                copyBtn.type = "button";
                copyBtn.className = "adm-mini-btn";
                copyBtn.textContent = "复制";
                copyBtn.addEventListener("click", async () => {
                    try {
                        await navigator.clipboard.writeText(item.contact);
                        copyBtn.textContent = "已复制 ✓";
                        setTimeout(() => { copyBtn.textContent = "复制"; }, 1600);
                    } catch (_) {
                        showToast("复制失败，请手动选中复制");
                    }
                });

                contactBar.append(cLabel, cVal, copyBtn);
                card.appendChild(contactBar);
            }

            // Developer Reply Editor
            const replyBox = document.createElement("div");
            replyBox.className = "adm-reply-box";

            const replyHead = document.createElement("div");
            replyHead.className = "adm-reply-head";

            const replyTitle = document.createElement("strong");
            replyTitle.textContent = item.admin_reply
                ? `开发者公开回复（更新于 ${formatDateTime(item.admin_reply_at)}）`
                : "开发者公开回复（保存后将展示在公开建议墙）";

            const quickWrap = document.createElement("div");
            quickWrap.className = "adm-quick-replies";

            const replyInput = document.createElement("textarea");
            replyInput.className = "fb-textarea adm-reply-textarea";
            replyInput.maxLength = 2000;
            replyInput.placeholder = "输入官方回复内容，保存后用户将在公开页看到…";
            replyInput.dataset.itemId = String(item.id);
            replyInput.value = state.replyDrafts.get(item.id) ?? (item.admin_reply || "");
            replyInput.addEventListener("input", () => state.replyDrafts.set(item.id, replyInput.value));

            QUICK_REPLIES.forEach((tpl, idx) => {
                const chip = document.createElement("button");
                chip.type = "button";
                chip.className = "fb-chip";
                chip.textContent = `快捷回复 ${idx + 1}`;
                chip.title = tpl;
                chip.addEventListener("click", () => {
                    replyInput.value = tpl;
                    state.replyDrafts.set(item.id, tpl);
                    replyInput.focus();
                });
                quickWrap.appendChild(chip);
            });

            replyHead.append(replyTitle, quickWrap);

            const replyFoot = document.createElement("div");
            replyFoot.className = "adm-reply-foot";

            const metaFoot = document.createElement("div");
            metaFoot.className = "adm-meta-foot";
            metaFoot.textContent = `提交时间：${formatDateTime(item.created_at)}`;

            const replyBtns = document.createElement("div");
            replyBtns.className = "adm-item-actions";

            if (item.admin_reply) {
                const clearBtn = document.createElement("button");
                clearBtn.type = "button";
                clearBtn.className = "adm-mini-btn";
                clearBtn.textContent = "清空回复";
                clearBtn.addEventListener("click", () => {
                    updateItem(item.id, { admin_reply: "" }, `已清空反馈 #${item.id} 的回复`);
                });
                replyBtns.appendChild(clearBtn);
            }

            const saveReplyBtn = document.createElement("button");
            saveReplyBtn.type = "button";
            saveReplyBtn.className = "adm-mini-btn is-primary";
            saveReplyBtn.textContent = "保存回复";
            saveReplyBtn.addEventListener("click", () => {
                updateItem(
                    item.id,
                    { admin_reply: replyInput.value.trim() },
                    `反馈 #${item.id} 的开发者回复已保存`
                );
            });
            replyBtns.appendChild(saveReplyBtn);

            replyFoot.append(metaFoot, replyBtns);
            replyBox.append(replyHead, replyInput, replyFoot);
            card.appendChild(replyBox);

            list.appendChild(card);
            if (focusedReply?.dataset.itemId === replyInput.dataset.itemId) {
                replyInput.focus({ preventScroll: true });
                replyInput.setSelectionRange(focusedReply.selectionStart, focusedReply.selectionEnd);
            }
        });
    }

    // --- Password Modal ---
    async function handleChangePassword(event) {
        event.preventDefault();
        const alertEl = $("#pwd-alert");
        alertEl.hidden = true;

        const currentPassword = $("#pwd-current").value;
        const newPassword = $("#pwd-new").value;
        const confirmPassword = $("#pwd-confirm").value;

        if (!currentPassword) {
            showAlert(alertEl, "error", "请输入当前密码。");
            return;
        }
        if (newPassword.length < 8) {
            showAlert(alertEl, "error", "新密码长度至少为 8 位。");
            return;
        }
        if (newPassword !== confirmPassword) {
            showAlert(alertEl, "error", "两次输入的新密码不一致。");
            return;
        }

        const btn = $("#btn-save-password");
        btn.disabled = true;
        try {
            const res = await fetch(`${ADMIN_API}/password`, {
                method: "POST",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json", "X-TCube-Admin": "1" },
                body: JSON.stringify({
                    current_password: currentPassword,
                    new_password: newPassword
                })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                if (data.error === "current_password_incorrect") {
                    showAlert(alertEl, "error", "当前密码不正确。");
                } else if (data.error === "password_length_invalid") {
                    showAlert(alertEl, "error", "新密码长度需在 8 到 128 位之间。");
                } else {
                    showAlert(alertEl, "error", "修改密码失败，请稍后重试。");
                }
                return;
            }
            $("#password-form").reset();
            $("#password-dialog").close();
            showToast("密码已修改，其他设备登录态已自动失效");
        } catch (_) {
            showAlert(alertEl, "error", "网络异常，请重试。");
        } finally {
            btn.disabled = false;
        }
    }

    // --- Sync Filters ---
    function syncKpiActive() {
        $$("[data-kpi-status]").forEach(btn => {
            btn.classList.toggle("is-active", btn.dataset.kpiStatus === state.status);
        });
        $("#adm-filter-status").value = state.status;
    }

    // --- Boot ---
    initTheme();

    $$("[data-toggle-pass]").forEach(btn => {
        btn.addEventListener("click", () => {
            const input = $(`#${btn.dataset.togglePass}`);
            if (!input) return;
            const show = input.type === "password";
            input.type = show ? "text" : "password";
            btn.textContent = show ? "隐藏" : "显示";
        });
    });

    $("#login-form")?.addEventListener("submit", handleLogin);
    $("#btn-logout")?.addEventListener("click", handleLogout);
    $("#btn-refresh")?.addEventListener("click", () => {
        loadItems(state.pageOffset);
        showToast("已刷新");
    });

    $$("[data-kpi-status]").forEach(btn => {
        btn.addEventListener("click", () => {
            state.status = btn.dataset.kpiStatus || "all";
            syncKpiActive();
            loadItems();
        });
    });

    $$("#adm-filter-platform .fb-filter-pill").forEach(btn => {
        btn.addEventListener("click", () => {
            state.platform = btn.dataset.platform || "any";
            $$("#adm-filter-platform .fb-filter-pill").forEach(b => {
                b.classList.toggle("is-active", b.dataset.platform === state.platform);
            });
            loadItems();
        });
    });

    $$("#adm-filter-sort .fb-sort-btn").forEach(btn => {
        btn.addEventListener("click", () => {
            state.sort = btn.dataset.sort || "recent";
            $$("#adm-filter-sort .fb-sort-btn").forEach(b => {
                b.classList.toggle("is-active", b.dataset.sort === state.sort);
            });
            loadItems();
        });
    });

    $("#adm-has-contact")?.addEventListener("change", event => {
        state.hasContact = Boolean(event.target.checked);
        loadItems();
    });

    $("#adm-filter-status")?.addEventListener("change", event => {
        state.status = event.target.value || "all";
        syncKpiActive();
        loadItems();
    });

    $("#adm-filter-kind")?.addEventListener("change", event => {
        state.kind = event.target.value || "all";
        loadItems();
    });

    $("#adm-filter-visibility")?.addEventListener("change", event => {
        state.visibility = event.target.value || "all";
        loadItems();
    });

    $("#adm-search")?.addEventListener("input", event => {
        state.query = event.target.value || "";
        clearTimeout(state.searchTimer);
        state.listRequest++;
        state.listLoading = true;
        renderPagination();
        state.searchTimer = setTimeout(loadItems, 240);
    });
    $("#adm-prev-page").addEventListener("click", () => loadItems(state.pageOffset - PAGE_SIZE));
    $("#adm-next-page").addEventListener("click", () => loadItems(state.pageOffset + PAGE_SIZE));

    const pwdDialog = $("#password-dialog");
    $("#btn-open-password")?.addEventListener("click", () => {
        $("#pwd-alert").hidden = true;
        $("#password-form").reset();
        pwdDialog.showModal();
        $("#pwd-current")?.focus();
    });
    $("#btn-close-password")?.addEventListener("click", () => pwdDialog.close());
    $("#btn-cancel-password")?.addEventListener("click", () => pwdDialog.close());
    $("#password-form")?.addEventListener("submit", handleChangePassword);

    window.addEventListener("resize", updateThemeIndicator, { passive: true });

    checkSession();
})();
