'use strict';

(() => {
    const $ = (selector, root = document) => root.querySelector(selector);
    const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

    const DRAFT_KEY = "tcube-feedback-draft-v1";
    const API_BASE = "/api/feedback";

    const i18n = {
        zh: {
            pageTitle: "意见与建议 — T-Cube",
            skip: "跳到主要内容",
            navProduct: "产品",
            navDesktop: "桌面",
            navFeatures: "功能",
            navDownload: "下载",
            navFeedback: "意见反馈",
            heroBadge: "✦ 意见与建议 · 直达开发者",
            heroTitle: "让下一个版本，更合你的手。",
            heroSubtitle: "遇到 Bug、想要新功能，或有更好的交互想法？随时写下来。你的每条反馈都会直接进入开发清单，也可为他人的建议点 +1 同求。",
            statTotal: "全部反馈",
            statFeature: "功能需求",
            statBug: "问题修复",
            formTitle: "提交你的想法",
            formSub: "无需注册登录，30 秒即可完成提交。",
            draftSaved: "草稿已自动保存",
            clearDraft: "清空",
            labelKind: "反馈类型",
            kindFeature: "功能需求",
            kindFeatureHint: "新特性或增强",
            kindBug: "问题反馈",
            kindBugHint: "Bug 或异常表现",
            kindUx: "体验优化",
            kindUxHint: "视觉、动效或效率",
            kindOther: "其他建议",
            kindOtherHint: "文档、交流或合作",
            labelPlatform: "适用平台",
            platAllSub: "全平台",
            detectedPrefix: "✦ 已自动识别当前平台：",
            labelTitle: "一句话概括",
            similarTitle: "发现相似反馈，可直接 +1 同求：",
            labelDesc: "详细说明",
            labelVersion: "软件版本（选填）",
            labelContact: "联系方式（选填）",
            contactPlaceholder: "邮箱 / 微信 / GitHub / QQ",
            privacyNote: "联系方式仅开发者后台可见，绝不会在下方列表公开展示。",
            submitBtn: "提交反馈",
            submittingBtn: "正在提交…",
            filterAll: "全部",
            sortRecent: "最新",
            sortTop: "最热",
            searchPlaceholder: "搜索已提交的问题或建议...",
            kindAllOpt: "全部类型",
            emptyTitle: "还没有符合条件的反馈",
            emptyDesc: "成为第一个在左侧提出想法的人，或切换筛选条件查看其他记录。",
            previousPage: "上一页",
            nextPage: "下一页",
            pageNumber: number => `第 ${number} 页`,
            listUnavailable: "暂时无法加载反馈，请重试。",
            retryList: "重试",
            backHome: "返回官网",
            statusLabels: {
                open: "待评估",
                planned: "已规划",
                in_progress: "开发中",
                done: "已完成"
            },
            kindLabels: {
                feature: "功能需求",
                bug: "问题反馈",
                ux: "体验优化",
                other: "其他建议"
            },
            titlePlaceholders: {
                feature: "例如：希望支持自定义每个面的快捷启动热键",
                bug: "例如：Windows 双屏缩放 150% 下展开面板位置略有偏移",
                ux: "例如：希望剪贴板快捷面板支持更大字号选项",
                other: "例如：希望补充自定义图标尺寸的最佳实践说明"
            },
            descPlaceholders: {
                feature: "描述你的使用场景、期望的交互方式，以及它能解决什么痛点…",
                bug: "描述发生了什么、复现步骤以及你的系统版本（可点上方一键插入模板）…",
                ux: "说说当前体验哪里不够顺手，以及你更喜欢的呈现方式…",
                other: "任何想对 T-Cube 说的话、文档建议或合作想法都可以写在这里…"
            },
            templates: {
                bug: {
                    label: "+ 插入复现模板",
                    text: "【系统版本】\n【复现步骤】\n1. \n2. \n【当前表现】\n【预期效果】\n"
                },
                feature: {
                    label: "+ 插入场景模板",
                    text: "【使用场景】\n【期望功能】\n【参考或补充】\n"
                },
                ux: {
                    label: "+ 插入优化模板",
                    text: "【当前不够顺手的地方】\n【期望改进方式】\n"
                },
                other: {
                    label: "+ 插入建议结构",
                    text: "【主题】\n【具体建议】\n"
                }
            },
            quickTags: {
                bug: ["多显示器", "剪贴板", "贴边吸附", "亮度/输入切换", "启动/热键", "白边/渲染"],
                feature: ["快捷键", "主题外观", "面板交互", "常用模板", "显示器控制", "一键启动"],
                ux: ["动效流畅度", "文字提示", "界面排版", "性能/内存", "设置体验"],
                other: ["文档说明", "安装升级", "开源协作"]
            },
            errors: {
                titleShort: "请至少输入 2 个字的标题概括。",
                descShort: "请至少填写 5 个字的详细说明，方便开发者快速定位。",
                rateLimited: "提交过于频繁，请稍后再试。",
                network: "网络连接异常，请稍后重试。",
                server: "提交失败，请检查输入后重试。"
            },
            successMsg: "感谢反馈！已收录进开发清单，感谢一起打磨 T-Cube。",
            successWithContact: "感谢反馈！已收录进开发清单，你的联系方式已私密保存。",
            themeLabels: { group: "外观主题", system: "跟随系统", light: "浅色模式", dark: "深色模式" },
            devReplyBadge: "开发者回复",
            justNow: "刚刚",
            minsAgo: n => `${n} 分钟前`,
            hoursAgo: n => `${n} 小时前`,
            daysAgo: n => `${n} 天前`
        },
        en: {
            pageTitle: "Feedback & Ideas — T-Cube",
            skip: "Skip to content",
            navProduct: "Product",
            navDesktop: "Desktop",
            navFeatures: "Features",
            navDownload: "Download",
            navFeedback: "Feedback",
            heroBadge: "✦ Feedback & Feature Requests",
            heroTitle: "Shape the next release of T-Cube.",
            heroSubtitle: "Spotted a bug, need a workflow shortcut, or have a polish idea? Drop it here. Every entry goes straight to the maintainer, and you can upvote community requests.",
            statTotal: "Total",
            statFeature: "Features",
            statBug: "Bugs",
            formTitle: "Share your feedback",
            formSub: "No sign-up needed — takes under 30 seconds.",
            draftSaved: "Draft auto-saved",
            clearDraft: "Clear",
            labelKind: "Category",
            kindFeature: "Feature",
            kindFeatureHint: "New capability or idea",
            kindBug: "Bug Report",
            kindBugHint: "Issue or glitch",
            kindUx: "UX Polish",
            kindUxHint: "Visuals, motion, speed",
            kindOther: "Other",
            kindOtherHint: "Docs, notes, questions",
            labelPlatform: "Platform",
            platAllSub: "Both OS",
            detectedPrefix: "✦ Auto-detected OS: ",
            labelTitle: "Summary",
            similarTitle: "Similar feedback already exists — upvote directly:",
            labelDesc: "Details",
            labelVersion: "App Version (optional)",
            labelContact: "Contact (optional)",
            contactPlaceholder: "Email / WeChat / GitHub / Discord",
            privacyNote: "Your contact info is strictly private to the maintainer and never shown publicly.",
            submitBtn: "Submit Feedback",
            submittingBtn: "Submitting…",
            filterAll: "All",
            sortRecent: "Newest",
            sortTop: "Most Voted",
            searchPlaceholder: "Search submitted bugs or ideas...",
            kindAllOpt: "All Categories",
            emptyTitle: "No feedback matches yet",
            emptyDesc: "Be the first to share an idea on the left, or clear your filters.",
            previousPage: "Previous",
            nextPage: "Next",
            pageNumber: number => `Page ${number}`,
            listUnavailable: "Feedback could not be loaded. Please try again.",
            retryList: "Retry",
            backHome: "Back to Home",
            statusLabels: {
                open: "Under Review",
                planned: "Planned",
                in_progress: "In Progress",
                done: "Shipped"
            },
            kindLabels: {
                feature: "Feature",
                bug: "Bug",
                ux: "UX Polish",
                other: "Other"
            },
            titlePlaceholders: {
                feature: "e.g., Support custom global hotkeys per cube face",
                bug: "e.g., Expanded face shifts slightly on 150% DPI secondary monitor",
                ux: "e.g., Add larger font option for quick clipboard history",
                other: "e.g., Document custom icon size tips in README"
            },
            descPlaceholders: {
                feature: "Describe your workflow, desired interaction, and what problem it solves…",
                bug: "Describe what happened, steps to reproduce, and OS version (or click template above)…",
                ux: "Tell us what feels rough and how you would love it to behave…",
                other: "Any thoughts, docs suggestions, or notes for T-Cube…"
            },
            templates: {
                bug: {
                    label: "+ Insert Bug Template",
                    text: "[OS Version]\n[Steps to Reproduce]\n1. \n2. \n[Actual Result]\n[Expected Result]\n"
                },
                feature: {
                    label: "+ Insert Idea Template",
                    text: "[Use Case]\n[Expected Behavior]\n[Notes / References]\n"
                },
                ux: {
                    label: "+ Insert UX Template",
                    text: "[Current Friction]\n[Suggested Improvement]\n"
                },
                other: {
                    label: "+ Insert Outline",
                    text: "[Topic]\n[Details]\n"
                }
            },
            quickTags: {
                bug: ["Multi-monitor", "Clipboard", "Edge Dock", "Display DDC/CI", "Hotkeys", "Rendering"],
                feature: ["Hotkeys", "Themes", "Expanded Face", "Templates", "Display Control", "Launch All"],
                ux: ["Animation", "Tooltips", "Layout", "CPU / RAM", "Settings"],
                other: ["Docs", "Installer", "Open Source"]
            },
            errors: {
                titleShort: "Please enter a summary of at least 2 characters.",
                descShort: "Please enter at least 5 characters of details.",
                rateLimited: "Too many submissions in a short time. Please wait a moment.",
                network: "Network error — please check your connection and try again.",
                server: "Could not submit right now. Please verify your input and retry."
            },
            successMsg: "Thank you! Your feedback has been saved to the board.",
            successWithContact: "Thank you! Your feedback is live and your contact was saved privately.",
            themeLabels: { group: "Theme mode", system: "System", light: "Light", dark: "Dark" },
            devReplyBadge: "Developer Reply",
            justNow: "Just now",
            minsAgo: n => `${n}m ago`,
            hoursAgo: n => `${n}h ago`,
            daysAgo: n => `${n}d ago`
        }
    };

    const state = {
        language: "zh",
        themeMode: "system",
        kind: "feature",
        platform: "ALL",
        detectedPlatform: null,
        filterPlatform: "any",
        filterKind: "all",
        filterSort: "recent",
        filterQuery: "",
        items: [],
        allLoadedItems: [],
        highlightId: null,
        submitting: false,
        searchTimer: null,
        listRequest: 0,
        listLoading: false,
        pageOffset: 0,
        hasMore: false,
        failedOffset: null
    };
    const PAGE_SIZE = 40;

    const colorSchemeMedia = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

    // --- Theme management (exact parity with app.js) ---
    function updateThemeIndicator() {
        const activeBtn = $('[data-theme-option][aria-checked="true"]');
        const indicator = $(".theme-switcher .theme-indicator");
        if (!activeBtn || !indicator) return;
        indicator.style.width = `${activeBtn.offsetWidth}px`;
        indicator.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
    }

    function updateThemeLabels() {
        const group = $("[data-theme-group]");
        const copy = i18n[state.language].themeLabels;
        if (group) group.setAttribute("aria-label", copy.group);
        $$("[data-theme-option]").forEach(btn => {
            const label = copy[btn.dataset.themeOption];
            if (label) {
                btn.title = label;
                btn.setAttribute("aria-label", label);
            }
        });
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
        const options = ["system", "light", "dark"];
        let initial = document.documentElement.dataset.themeMode || "system";
        try {
            const saved = localStorage.getItem("tcube-theme");
            if (saved === "light" || saved === "dark" || saved === "system") initial = saved;
        } catch (_) {}
        applyTheme(initial, false);

        $$("[data-theme-option]").forEach(btn => {
            btn.addEventListener("click", () => applyTheme(btn.dataset.themeOption, true));
            btn.addEventListener("keydown", event => {
                const idx = options.indexOf(btn.dataset.themeOption);
                let nextIdx;
                if (event.key === "ArrowRight") nextIdx = (idx + 1) % options.length;
                else if (event.key === "ArrowLeft") nextIdx = (idx + options.length - 1) % options.length;
                else if (event.key === "Home") nextIdx = 0;
                else if (event.key === "End") nextIdx = options.length - 1;
                if (nextIdx !== undefined) {
                    event.preventDefault();
                    const nextMode = options[nextIdx];
                    applyTheme(nextMode, true);
                    $(`[data-theme-option="${nextMode}"]`)?.focus();
                }
            });
        });

        if (colorSchemeMedia) {
            const onChange = () => {
                if (state.themeMode === "system") applyTheme("system", false);
            };
            if (typeof colorSchemeMedia.addEventListener === "function") {
                colorSchemeMedia.addEventListener("change", onChange);
            } else if (typeof colorSchemeMedia.addListener === "function") {
                colorSchemeMedia.addListener(onChange);
            }
        }
    }

    // --- OS Detection ---
    function detectUserPlatform() {
        const uaPlat = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || "";
        const ua = navigator.userAgent || "";
        const combined = `${uaPlat} ${ua}`.toLowerCase();
        if (combined.includes("mac") && !combined.includes("iphone") && !combined.includes("ipad")) {
            return "Mac";
        }
        if (combined.includes("win")) {
            return "Win";
        }
        return "ALL";
    }

    // --- Language ---
    function t() {
        return i18n[state.language];
    }

    function applyLanguage(nextLang, persist = true) {
        state.language = nextLang === "en" ? "en" : "zh";
        const copy = t();
        document.documentElement.lang = state.language === "zh" ? "zh-CN" : "en";
        document.title = copy.pageTitle;

        $$("[data-fb-i18n]").forEach(el => {
            const key = el.dataset.fbI18n;
            if (typeof copy[key] === "string") {
                el.textContent = copy[key];
            }
        });

        const langBtn = $("[data-language]");
        if (langBtn) {
            $("span", langBtn).textContent = state.language === "zh" ? "EN" : "中文";
            langBtn.setAttribute("aria-label", state.language === "zh" ? "Switch to English" : "切换到中文");
        }

        const contactInput = $("#fb-contact");
        if (contactInput) contactInput.placeholder = copy.contactPlaceholder;

        const searchInput = $("#fb-search");
        if (searchInput) searchInput.placeholder = copy.searchPlaceholder;

        updateDynamicCopy();
        updateThemeLabels();
        renderSmartChips();
        renderSimilarMatches();
        renderFeed();
        renderPagination();
        requestAnimationFrame(updateThemeIndicator);

        if (persist) {
            try { localStorage.setItem("tcube-language", state.language); } catch (_) {}
        }
    }

    function updateDynamicCopy() {
        const copy = t();
        const titleEl = $("#fb-title");
        const descEl = $("#fb-description");
        if (titleEl) titleEl.placeholder = copy.titlePlaceholders[state.kind] || copy.titlePlaceholders.feature;
        if (descEl) descEl.placeholder = copy.descPlaceholders[state.kind] || copy.descPlaceholders.feature;

        const pill = $("#platform-detect-pill");
        if (pill) {
            if (state.detectedPlatform && state.detectedPlatform !== "ALL" && state.platform === state.detectedPlatform) {
                pill.textContent = `${copy.detectedPrefix}${state.detectedPlatform}`;
                pill.hidden = false;
            } else {
                pill.hidden = true;
            }
        }

        const shortcut = $("#shortcut-hint");
        if (shortcut) {
            shortcut.textContent = state.detectedPlatform === "Mac" ? "⌘ + Enter" : "Ctrl + Enter";
        }
    }

    // --- Smart Chips & Templates ---
    function renderSmartChips() {
        const container = $("#smart-chips");
        if (!container) return;
        const copy = t();
        const tmpl = copy.templates[state.kind] || copy.templates.feature;
        const tags = copy.quickTags[state.kind] || [];

        container.replaceChildren();

        const tmplBtn = document.createElement("button");
        tmplBtn.type = "button";
        tmplBtn.className = "fb-chip fb-chip-template";
        tmplBtn.textContent = tmpl.label;
        tmplBtn.addEventListener("click", () => {
            const desc = $("#fb-description");
            if (!desc) return;
            const current = desc.value.trim();
            desc.value = current ? `${current}\n\n${tmpl.text}` : tmpl.text;
            desc.focus();
            updateCounters();
            saveDraft();
        });
        container.appendChild(tmplBtn);

        tags.forEach(tag => {
            const chip = document.createElement("button");
            chip.type = "button";
            chip.className = "fb-chip";
            chip.textContent = `# ${tag}`;
            chip.addEventListener("click", () => {
                const desc = $("#fb-description");
                if (!desc) return;
                const token = `[${tag}] `;
                if (!desc.value.includes(token)) {
                    desc.value = desc.value ? `${token}${desc.value}` : token;
                    updateCounters();
                    saveDraft();
                }
                desc.focus();
            });
            container.appendChild(chip);
        });
    }

    // --- Selectors ---
    function setKind(nextKind, shouldSave = true) {
        if (!["feature", "bug", "ux", "other"].includes(nextKind)) return;
        state.kind = nextKind;
        $$("#kind-group .fb-kind-btn").forEach(btn => {
            const selected = btn.dataset.kind === nextKind;
            btn.classList.toggle("is-selected", selected);
            btn.setAttribute("aria-checked", String(selected));
        });
        updateDynamicCopy();
        renderSmartChips();
        if (shouldSave) saveDraft();
    }

    function setPlatform(nextPlatform, shouldSave = true) {
        if (!["ALL", "Win", "Mac"].includes(nextPlatform)) return;
        state.platform = nextPlatform;
        $$("#platform-group .fb-seg-btn").forEach(btn => {
            const selected = btn.dataset.platform === nextPlatform;
            btn.classList.toggle("is-selected", selected);
            btn.setAttribute("aria-checked", String(selected));
        });
        updateDynamicCopy();
        if (shouldSave) saveDraft();
    }

    // --- Counters & Draft Auto-Save ---
    function updateCounters() {
        const titleEl = $("#fb-title");
        const descEl = $("#fb-description");
        const titleCounter = $("#title-counter");
        const descCounter = $("#desc-counter");
        if (titleEl && titleCounter) titleCounter.textContent = `${titleEl.value.length} / 120`;
        if (descEl && descCounter) descCounter.textContent = `${descEl.value.length} / 4000`;
    }

    function currentDraft() {
        return {
            kind: state.kind,
            platform: state.platform,
            title: $("#fb-title")?.value || "",
            description: $("#fb-description")?.value || "",
            contact: $("#fb-contact")?.value || "",
            app_version: $("#fb-version")?.value || ""
        };
    }

    function saveDraft() {
        const draft = currentDraft();
        const badge = $("#draft-status");

        if (![draft.title, draft.description, draft.contact].some(value => value.trim())) {
            try { localStorage.removeItem(DRAFT_KEY); } catch (_) {}
            if (badge) badge.hidden = true;
            return;
        }
        try {
            localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
            if (badge) badge.hidden = false;
        } catch (_) {}
    }

    function restoreDraft() {
        try {
            const raw = localStorage.getItem(DRAFT_KEY);
            if (!raw) return false;
            const draft = JSON.parse(raw);
            if (!draft || typeof draft !== "object") return false;
            if (draft.kind) setKind(draft.kind, false);
            if (draft.platform) setPlatform(draft.platform, false);
            if (typeof draft.title === "string") $("#fb-title").value = draft.title;
            if (typeof draft.description === "string") $("#fb-description").value = draft.description;
            if (typeof draft.contact === "string") $("#fb-contact").value = draft.contact;
            if (typeof draft.app_version === "string" && draft.app_version) {
                $("#fb-version").value = draft.app_version;
            }
            const hasText = Boolean((draft.title || "").trim() || (draft.description || "").trim() || (draft.contact || "").trim());
            const badge = $("#draft-status");
            if (badge) badge.hidden = !hasText;
            updateCounters();
            return hasText;
        } catch (_) {
            return false;
        }
    }

    function clearDraft() {
        try { localStorage.removeItem(DRAFT_KEY); } catch (_) {}
        $("#fb-title").value = "";
        $("#fb-description").value = "";
        $("#fb-contact").value = "";
        const badge = $("#draft-status");
        if (badge) badge.hidden = true;
        updateCounters();
        renderSimilarMatches();
    }

    // --- Smart Duplicate Hint ---
    function tokenize(text) {
        const clean = (text || "").toLowerCase().trim();
        if (!clean) return [];
        const parts = clean.split(/[\s,.;:!?/\\()[\]{}，。；：！？、\-_]+/).filter(s => s.length >= 2);
        const grams = new Set(parts);
        // Add 2-char CJK bi-grams for Chinese smart matching
        const cjk = clean.replace(/[^\u4e00-\u9fff]/g, "");
        for (let i = 0; i < cjk.length - 1; i++) {
            grams.add(cjk.slice(i, i + 2));
        }
        return Array.from(grams);
    }

    function renderSimilarMatches() {
        const box = $("#similar-box");
        const list = $("#similar-list");
        const query = ($("#fb-title")?.value || "").trim();
        if (!box || !list) return;

        if (query.length < 3 || !state.allLoadedItems.length) {
            box.hidden = true;
            return;
        }

        const qLower = query.toLowerCase();
        const qTokens = tokenize(query);
        const scored = [];

        for (const item of state.allLoadedItems) {
            const hay = `${item.title} ${item.description}`.toLowerCase();
            let score = 0;
            if (hay.includes(qLower)) score += 6;
            for (const tok of qTokens) {
                if (item.title.toLowerCase().includes(tok)) score += 2;
                else if (hay.includes(tok)) score += 1;
            }
            if (score >= 2) scored.push({ item, score });
        }

        scored.sort((a, b) => b.score - a.score || b.item.upvotes - a.item.upvotes);
        const top = scored.slice(0, 3);

        if (!top.length) {
            box.hidden = true;
            return;
        }

        list.replaceChildren();
        top.forEach(({ item }) => {
            const row = document.createElement("div");
            row.className = "fb-similar-item";

            const title = document.createElement("span");
            title.className = "fb-similar-title";
            title.textContent = `[${item.platform}] ${item.title}`;

            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = `fb-similar-vote${item.voted ? " is-voted" : ""}`;
            btn.textContent = `▲ ${item.upvotes}`;
            btn.addEventListener("click", () => toggleUpvote(item.id));

            row.append(title, btn);
            list.appendChild(row);
        });
        box.hidden = false;
    }

    // --- Relative Time ---
    function formatRelativeTime(iso) {
        if (!iso) return "";
        const date = new Date(iso);
        if (Number.isNaN(date.getTime())) return "";
        const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
        const copy = t();
        if (diffSec < 60) return copy.justNow;
        const mins = Math.floor(diffSec / 60);
        if (mins < 60) return copy.minsAgo(mins);
        const hours = Math.floor(mins / 60);
        if (hours < 24) return copy.hoursAgo(hours);
        const days = Math.floor(hours / 24);
        if (days < 14) return copy.daysAgo(days);
        return date.toISOString().slice(0, 10);
    }

    // --- Alert Helper ---
    function showAlert(kind, message) {
        const el = $("#form-alert");
        if (!el) return;
        el.className = `fb-alert ${kind === "success" ? "is-success" : "is-error"}`;
        el.textContent = message;
        el.hidden = false;
    }

    function hideAlert() {
        const el = $("#form-alert");
        if (el) el.hidden = true;
    }

    // --- API Calls ---
    async function loadLatestVersion() {
        const input = $("#fb-version");
        if (!input || input.value.trim()) return;
        try {
            const res = await fetch("release.json", { cache: "no-store" });
            if (!res.ok) return;
            const data = await res.json();
            const ver = (data.version || data.tag || "").trim();
            if (ver && !input.value.trim()) {
                input.value = ver.startsWith("v") ? ver : `v${ver}`;
            }
        } catch (_) {}
    }

    function updateStats(stats) {
        if (!stats) return;
        const set = (id, val) => {
            const el = $(id);
            if (el) el.textContent = String(val ?? 0);
        };
        set("#stat-total", stats.total);
        set("#stat-feature", stats.feature);
        set("#stat-bug", stats.bug);
        set("#stat-mac", stats.mac);
        set("#stat-win", stats.win);
        set("#stat-all", stats.all_platform);
    }

    function renderPagination() {
        $("#feedback-list").setAttribute("aria-busy", String(state.listLoading));
        $("#fb-pagination").hidden = state.pageOffset === 0 && !state.hasMore;
        $("#fb-prev-page").disabled = state.listLoading || state.pageOffset === 0;
        $("#fb-next-page").disabled = state.listLoading || !state.hasMore;
        $("#fb-page-number").textContent = t().pageNumber(state.pageOffset / PAGE_SIZE + 1);
        $("#fb-list-error").hidden = state.failedOffset === null;
    }

    async function fetchFeedback(offset = 0) {
        clearTimeout(state.searchTimer);
        const request = ++state.listRequest;
        state.listLoading = true;
        state.failedOffset = null;
        renderPagination();
        const params = new URLSearchParams();
        if (state.filterPlatform && state.filterPlatform !== "any") {
            params.set("platform", state.filterPlatform);
        }
        if (state.filterKind && state.filterKind !== "all") {
            params.set("kind", state.filterKind);
        }
        if (state.filterSort) {
            params.set("sort", state.filterSort);
        }
        if (state.filterQuery.trim()) {
            params.set("q", state.filterQuery.trim());
        }
        params.set("limit", String(PAGE_SIZE));
        params.set("offset", String(offset));

        try {
            const res = await fetch(`${API_BASE}?${params.toString()}`, {
                headers: { "Accept": "application/json" }
            });
            if (!res.ok) throw new Error("fetch_failed");
            const data = await res.json();
            if (request !== state.listRequest) return;
            state.items = Array.isArray(data.items) ? data.items : [];
            if (!state.items.length && offset > 0) return fetchFeedback(Math.max(0, offset - PAGE_SIZE));
            state.pageOffset = offset;
            state.hasMore = data.has_more === true;
            if (offset === 0 && state.filterPlatform === "any" && state.filterKind === "all" && !state.filterQuery.trim()) {
                state.allLoadedItems = state.items.slice();
            } else if (!state.allLoadedItems.length) {
                state.allLoadedItems = state.items.slice();
            }
            updateStats(data.stats);
            renderFeed();
            renderSimilarMatches();
        } catch (_) {
            if (request !== state.listRequest) return;
            state.failedOffset = offset;
            $("#feedback-list").querySelectorAll(".fb-skeleton-card").forEach(card => card.remove());
        } finally {
            if (request === state.listRequest) {
                state.listLoading = false;
                renderPagination();
            }
        }
    }

    function renderFeed() {
        const list = $("#feedback-list");
        const empty = $("#feedback-empty");
        if (!list || !empty) return;

        list.replaceChildren();

        if (!state.items.length) {
            empty.hidden = false;
            return;
        }
        empty.hidden = true;

        const copy = t();

        state.items.forEach(item => {
            const card = document.createElement("article");
            card.className = "fb-glass-card fb-item-card";
            card.dataset.itemId = String(item.id);
            if (state.highlightId === item.id) {
                card.classList.add("is-highlight");
            }

            // Upvote button
            const voteBtn = document.createElement("button");
            voteBtn.type = "button";
            voteBtn.className = `fb-upvote-btn${item.voted ? " is-voted" : ""}`;
            voteBtn.setAttribute("aria-pressed", String(Boolean(item.voted)));
            voteBtn.setAttribute("aria-label", state.language === "zh" ? `点赞同求（当前 ${item.upvotes}）` : `Upvote (${item.upvotes})`);
            voteBtn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg><span class="fb-upvote-count"></span>`;
            $(".fb-upvote-count", voteBtn).textContent = String(item.upvotes || 0);
            voteBtn.addEventListener("click", () => toggleUpvote(item.id));

            // Body
            const body = document.createElement("div");
            body.className = "fb-item-body";

            const meta = document.createElement("div");
            meta.className = "fb-item-meta";

            const kindTag = document.createElement("span");
            kindTag.className = `fb-tag fb-tag-${item.kind}`;
            kindTag.textContent = copy.kindLabels[item.kind] || item.kind;
            meta.appendChild(kindTag);

            const platTag = document.createElement("span");
            platTag.className = "fb-tag fb-tag-platform";
            platTag.textContent = item.platform;
            meta.appendChild(platTag);

            if (item.app_version) {
                const verTag = document.createElement("span");
                verTag.className = "fb-tag fb-tag-version";
                verTag.textContent = item.app_version;
                meta.appendChild(verTag);
            }

            const statusKey = item.status || "open";
            const statusTag = document.createElement("span");
            statusTag.className = `fb-tag fb-tag-status-${statusKey}`;
            statusTag.textContent = copy.statusLabels[statusKey] || statusKey;
            meta.appendChild(statusTag);

            const timeEl = document.createElement("time");
            timeEl.className = "fb-item-time";
            timeEl.dateTime = item.created_at || "";
            timeEl.textContent = formatRelativeTime(item.created_at);
            meta.appendChild(timeEl);

            const title = document.createElement("h3");
            title.className = "fb-item-title";
            title.textContent = item.title;

            const desc = document.createElement("p");
            desc.className = "fb-item-desc";
            desc.textContent = item.description;

            body.append(meta, title, desc);

            if (item.admin_reply) {
                const replyBox = document.createElement("div");
                replyBox.className = "fb-dev-reply";

                const replyHead = document.createElement("div");
                replyHead.className = "fb-dev-reply-head";

                const replyBrand = document.createElement("span");
                replyBrand.className = "fb-dev-reply-badge";
                const icon = document.createElement("img");
                icon.src = "assets/app-icon.png";
                icon.alt = "";
                icon.width = 16;
                icon.height = 16;
                const badgeText = document.createElement("span");
                badgeText.textContent = copy.devReplyBadge;
                replyBrand.append(icon, badgeText);
                replyHead.appendChild(replyBrand);

                if (item.admin_reply_at) {
                    const replyTime = document.createElement("time");
                    replyTime.className = "fb-dev-reply-time";
                    replyTime.dateTime = item.admin_reply_at;
                    replyTime.textContent = formatRelativeTime(item.admin_reply_at);
                    replyHead.appendChild(replyTime);
                }

                const replyText = document.createElement("p");
                replyText.className = "fb-dev-reply-text";
                replyText.textContent = item.admin_reply;

                replyBox.append(replyHead, replyText);
                body.appendChild(replyBox);
            }

            card.append(voteBtn, body);
            list.appendChild(card);
        });
    }

    async function toggleUpvote(itemId) {
        try {
            const res = await fetch(`${API_BASE}/${encodeURIComponent(itemId)}/upvote`, {
                method: "POST",
                headers: { "Accept": "application/json" }
            });
            if (!res.ok) return;
            const data = await res.json();
            const applyUpdate = list => {
                const target = list.find(x => x.id === itemId);
                if (target) {
                    target.upvotes = data.upvotes;
                    target.voted = Boolean(data.voted);
                }
            };
            applyUpdate(state.items);
            applyUpdate(state.allLoadedItems);
            renderFeed();
            renderSimilarMatches();
        } catch (_) {}
    }

    async function handleSubmit(event) {
        event.preventDefault();
        if (state.submitting) return;
        hideAlert();

        const copy = t();
        const draft = currentDraft();
        const title = draft.title.trim();
        const description = draft.description.trim();
        const contact = draft.contact.trim();
        const appVersion = draft.app_version.trim();
        const website = ($("#fb-website")?.value || "").trim();

        if (title.length < 2) {
            showAlert("error", copy.errors.titleShort);
            $("#fb-title")?.focus();
            return;
        }
        if (description.length < 5) {
            showAlert("error", copy.errors.descShort);
            $("#fb-description")?.focus();
            return;
        }

        const btn = $("#btn-submit");
        const label = $(".fb-submit-label", btn);
        state.submitting = true;
        btn.classList.add("is-loading");
        btn.disabled = true;
        if (label) label.textContent = copy.submittingBtn;

        try {
            const res = await fetch(API_BASE, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Accept": "application/json"
                },
                body: JSON.stringify({
                    kind: draft.kind,
                    platform: draft.platform,
                    title,
                    description,
                    app_version: appVersion,
                    contact,
                    website
                })
            });

            const payload = await res.json().catch(() => ({}));
            if (!res.ok) {
                if (res.status === 429) {
                    showAlert("error", copy.errors.rateLimited);
                } else if (payload.error === "title_too_short") {
                    showAlert("error", copy.errors.titleShort);
                } else if (payload.error === "description_too_short") {
                    showAlert("error", copy.errors.descShort);
                } else {
                    showAlert("error", copy.errors.server);
                }
                return;
            }

            const created = payload.item;
            if (JSON.stringify(currentDraft()) === JSON.stringify(draft)) clearDraft();
            showAlert("success", payload.contact_saved ? copy.successWithContact : copy.successMsg);

            if (created && created.id) {
                state.highlightId = created.id;
                state.allLoadedItems = [created, ...state.allLoadedItems.filter(x => x.id !== created.id)];
            }
            // Reset filters so the newly submitted item is immediately visible
            state.filterPlatform = "any";
            state.filterKind = "all";
            state.filterSort = "recent";
            state.filterQuery = "";
            syncFilterUI();
            await fetchFeedback();
        } catch (_) {
            showAlert("error", copy.errors.network);
        } finally {
            state.submitting = false;
            btn.classList.remove("is-loading");
            btn.disabled = false;
            if (label) label.textContent = t().submitBtn;
        }
    }

    function syncFilterUI() {
        $$("#filter-platform .fb-filter-pill").forEach(btn => {
            btn.classList.toggle("is-active", btn.dataset.filterPlatform === state.filterPlatform);
        });
        $$("#filter-sort .fb-sort-btn").forEach(btn => {
            btn.classList.toggle("is-active", btn.dataset.sort === state.filterSort);
        });
        const kindSel = $("#filter-kind");
        if (kindSel) kindSel.value = state.filterKind;
        const searchEl = $("#fb-search");
        if (searchEl) searchEl.value = state.filterQuery;
    }

    function initScrollHeader() {
        const header = $(".site-header");
        if (!header) return;
        const onScroll = () => {
            header.classList.toggle("is-scrolled", window.scrollY > 18);
            const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
            const ratio = Math.min(1, Math.max(0, window.scrollY / max));
            header.style.setProperty("--scroll-progress", ratio.toFixed(4));
        };
        window.addEventListener("scroll", onScroll, { passive: true });
        onScroll();
    }

    // --- Boot ---
    initTheme();
    initScrollHeader();

    state.detectedPlatform = detectUserPlatform();
    setPlatform(state.detectedPlatform, false);
    setKind("feature", false);

    let initialLang = "zh";
    try {
        const savedLang = localStorage.getItem("tcube-language");
        if (savedLang === "en" || savedLang === "zh") initialLang = savedLang;
        else if (navigator.language && !navigator.language.toLowerCase().startsWith("zh")) initialLang = "en";
    } catch (_) {}

    restoreDraft();
    applyLanguage(initialLang, false);
    loadLatestVersion();
    fetchFeedback();

    // Event bindings
    $("[data-language]")?.addEventListener("click", () => {
        applyLanguage(state.language === "zh" ? "en" : "zh", true);
    });

    $$("#kind-group .fb-kind-btn").forEach(btn => {
        btn.addEventListener("click", () => setKind(btn.dataset.kind, true));
    });

    $$("#platform-group .fb-seg-btn").forEach(btn => {
        btn.addEventListener("click", () => setPlatform(btn.dataset.platform, true));
    });

    $("#fb-title")?.addEventListener("input", () => {
        updateCounters();
        saveDraft();
        renderSimilarMatches();
    });

    $("#fb-description")?.addEventListener("input", () => {
        updateCounters();
        saveDraft();
    });

    $("#fb-contact")?.addEventListener("input", saveDraft);
    $("#fb-version")?.addEventListener("input", saveDraft);

    $("#btn-clear-draft")?.addEventListener("click", clearDraft);

    $("#feedback-form")?.addEventListener("submit", handleSubmit);
    $("#feedback-form")?.addEventListener("keydown", event => {
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.preventDefault();
            $("#feedback-form")?.requestSubmit();
        }
    });

    $$("#filter-platform .fb-filter-pill").forEach(btn => {
        btn.addEventListener("click", () => {
            state.filterPlatform = btn.dataset.filterPlatform || "any";
            syncFilterUI();
            fetchFeedback();
        });
    });

    $$("#filter-sort .fb-sort-btn").forEach(btn => {
        btn.addEventListener("click", () => {
            state.filterSort = btn.dataset.sort || "recent";
            syncFilterUI();
            fetchFeedback();
        });
    });

    $("#filter-kind")?.addEventListener("change", event => {
        state.filterKind = event.target.value || "all";
        fetchFeedback();
    });

    $("#fb-search")?.addEventListener("input", event => {
        state.filterQuery = event.target.value || "";
        clearTimeout(state.searchTimer);
        state.listRequest++;
        state.listLoading = true;
        renderPagination();
        state.searchTimer = setTimeout(fetchFeedback, 240);
    });
    $("#fb-prev-page").addEventListener("click", () => fetchFeedback(state.pageOffset - PAGE_SIZE));
    $("#fb-next-page").addEventListener("click", () => fetchFeedback(state.pageOffset + PAGE_SIZE));
    $("#fb-list-retry").addEventListener("click", () => fetchFeedback(state.failedOffset ?? 0));

    window.addEventListener("resize", updateThemeIndicator, { passive: true });
})();
