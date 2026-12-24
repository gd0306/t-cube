'use strict';

const mascotConsole = (() => {
    const $ = id => document.getElementById(id);
    const API_BASE = '/api/feedback/admin/manage/';
    const DEFAULT_MIN_VERSION = '0.31.3-mascot.1';

    const REQUIRED_POSES = [
        { key: 'cradle_up', label: '双手托举', short: '托举' },
        { key: 'hold_idle', label: '默认待机', short: '待机' },
        { key: 'hold_happy', label: '摸摸头 / 开心', short: '开心' },
        { key: 'head_balance', label: '头顶平衡', short: '头顶平衡' },
        { key: 'peek_edge', label: '悬停偷看', short: '偷看' },
        { key: 'sleepy', label: '打瞌睡', short: '打瞌睡' }
    ];

    const OPTIONAL_POSES = [
        { key: 'stand_idle', label: '放松待机', short: '放松待机' },
        { key: 'stand_blink', label: '自然眨眼', short: '眨眼' },
        { key: 'run_right', label: '小碎步奔跑', short: '奔跑' },
        { key: 'dance_a', label: '舞蹈动作 A', short: '舞蹈 A' },
        { key: 'dance_b', label: '舞蹈动作 B', short: '舞蹈 B' }
    ];

    const ALL_POSES = [...REQUIRED_POSES, ...OPTIONAL_POSES];
    const POSE_LABELS = Object.fromEntries(ALL_POSES.map(p => [p.key, p.label]));

    const DEFAULT_LAYOUT = {
        mascotWidthRatio: 0.78,
        offsetX: 0,
        offsetY: 0,
        anchors: {
            cradle_up: { cubeOffsetX: 0, cubeOffsetY: -0.44, mascotOffsetX: 0, mascotOffsetY: 0.42 },
            hold_idle: { cubeOffsetX: 0, cubeOffsetY: -0.46, mascotOffsetX: 0, mascotOffsetY: 0.42 },
            hold_happy: { cubeOffsetX: 0, cubeOffsetY: -0.50, mascotOffsetX: 0, mascotOffsetY: 0.40 },
            head_balance: { cubeOffsetX: 0, cubeOffsetY: -0.46, mascotOffsetX: 0, mascotOffsetY: 0.42 },
            peek_edge: { cubeOffsetX: 0, cubeOffsetY: -0.18, mascotOffsetX: 0, mascotOffsetY: 0.48 },
            sleepy: { cubeOffsetX: 0, cubeOffsetY: -0.40, mascotOffsetX: 0, mascotOffsetY: 0.44 },
            stand_idle: { cubeOffsetX: 0, cubeOffsetY: -0.46, mascotOffsetX: 0, mascotOffsetY: 0.42 },
            stand_blink: { cubeOffsetX: 0, cubeOffsetY: -0.46, mascotOffsetX: 0, mascotOffsetY: 0.42 },
            run_right: { cubeOffsetX: 0, cubeOffsetY: -0.42, mascotOffsetX: 0, mascotOffsetY: 0.44 },
            dance_a: { cubeOffsetX: 0, cubeOffsetY: -0.48, mascotOffsetX: 0, mascotOffsetY: 0.42 },
            dance_b: { cubeOffsetX: 0, cubeOffsetY: -0.48, mascotOffsetX: 0, mascotOffsetY: 0.42 }
        }
    };

    const DATA_URL_RE = /^data:image\/(png|webp|jpeg|gif);base64,[A-Za-z0-9+/=\s]+$/i;
    const PACK_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;
    const SCALE_MIN = 0.65;
    const SCALE_MAX = 1.45;
    const OFFSET_MIN = -48;
    const OFFSET_MAX = 48;

    const state = {
        generation: 0,
        packRevision: 0,
        detailRevision: 0,
        deviceRevision: 0,
        activeView: false,
        packs: [],
        assignments: [],
        devices: [],
        selectedPackId: null,
        selectedPack: null,
        draftScale: 1.0,
        draftLayout: cloneLayout(DEFAULT_LAYOUT),
        layoutDirty: false,
        activeAction: 'stand_idle',
        activePose: 'stand_idle',
        stageBg: 'dark',
        autoDemoTimer: null,
        autoDemoStep: 0,
        sleepyTimer: null,
        tossResetTimer: null,
        blinkTimer: null,
        blinkResetTimer: null,
        danceTimer: null,
        danceSpinTimer: null,
        danceBeat: 0,
        chaseTimers: [],
        pokeIndex: 0,
        noticeTimer: null,
        manualFiles: new Map(),
        busyDevices: new Set()
    };

    function cloneLayout(layout) {
        const src = layout && typeof layout === 'object' ? layout : {};
        const srcAnchors = src.anchors && typeof src.anchors === 'object' ? src.anchors : {};
        const anchors = {};
        for (const pose of ALL_POSES) {
            const def = DEFAULT_LAYOUT.anchors[pose.key];
            const raw = srcAnchors[pose.key] && typeof srcAnchors[pose.key] === 'object' ? srcAnchors[pose.key] : {};
            anchors[pose.key] = {
                cubeOffsetX: finiteOr(raw.cubeOffsetX, def.cubeOffsetX),
                cubeOffsetY: finiteOr(raw.cubeOffsetY, def.cubeOffsetY),
                mascotOffsetX: finiteOr(raw.mascotOffsetX, def.mascotOffsetX),
                mascotOffsetY: finiteOr(raw.mascotOffsetY, def.mascotOffsetY)
            };
        }
        const out = {
            mascotWidthRatio: clamp(finiteOr(src.mascotWidthRatio, DEFAULT_LAYOUT.mascotWidthRatio), 0.4, 1.2),
            offsetX: Math.round(clamp(finiteOr(src.offsetX ?? src.offset_x, 0), OFFSET_MIN, OFFSET_MAX)),
            offsetY: Math.round(clamp(finiteOr(src.offsetY ?? src.offset_y, 0), OFFSET_MIN, OFFSET_MAX)),
            anchors
        };
        if (Number.isFinite(Number(src.overlapRatio ?? src.overlap_ratio))) {
            out.overlapRatio = clamp(Number(src.overlapRatio ?? src.overlap_ratio), 0, 0.4);
        }
        return out;
    }

    function finiteOr(value, fallback) {
        const n = Number(value);
        return Number.isFinite(n) ? n : fallback;
    }

    function clamp(n, min, max) {
        return Math.min(max, Math.max(min, n));
    }

    function safeImageUrl(url) {
        return typeof url === 'string' && DATA_URL_RE.test(url.trim()) ? url.trim() : '';
    }

    function node(tag, text = '', cls = '') {
        const el = document.createElement(tag);
        if (cls) el.className = cls;
        if (text !== undefined && text !== null && text !== '') el.textContent = String(text);
        return el;
    }

    function formatStamp(value) {
        if (!value) return '暂无记录';
        const d = new Date(value);
        if (Number.isNaN(d.getTime())) return String(value);
        return d.toLocaleString('zh-CN', { hour12: false });
    }

    function formatSizeKb(bytes) {
        const n = Number(bytes);
        if (!Number.isFinite(n) || n <= 0) return '—';
        if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(2) + ' MB';
        return Math.max(1, Math.round(n / 1024)) + ' KB';
    }

    function formatSignedPx(value) {
        const n = Math.round(Number(value) || 0);
        return (n > 0 ? `+${n}` : `${n}`) + ' px';
    }

    function notify(message, durationMs = 4500) {
        const el = $('notice');
        if (!el) return;
        clearTimeout(state.noticeTimer);
        el.textContent = message;
        el.hidden = false;
        state.noticeTimer = setTimeout(() => { el.hidden = true; }, durationMs);
    }

    function parseVersion(ver) {
        if (typeof ver !== 'string') return null;
        const cleaned = ver.trim().replace(/^v/i, '');
        const m = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/);
        if (!m) return null;
        const pre = m[4] || '';
        const mascotMatch = pre.match(/mascot(?:\.(\d+))?/i);
        return {
            major: Number(m[1]),
            minor: Number(m[2]),
            patch: Number(m[3]),
            hasMascotTag: Boolean(mascotMatch),
            mascotNum: mascotMatch ? Number(mascotMatch[1] || 0) : -1
        };
    }

    function compareVersionAtLeast(actualStr, minStr) {
        const a = parseVersion(actualStr);
        const b = parseVersion(minStr || DEFAULT_MIN_VERSION);
        if (!a || !b) return false;
        if (a.major !== b.major) return a.major > b.major;
        if (a.minor !== b.minor) return a.minor > b.minor;
        if (a.patch !== b.patch) return a.patch > b.patch;
        return a.mascotNum >= b.mascotNum;
    }

    function isWindowsDevice(device) {
        const id = String(device?.deviceId || '');
        const plat = String(device?.platform || '').toLowerCase();
        return id.startsWith('TC-W-') || plat === 'windows' || plat === 'win';
    }

    function isDeviceEligible(device, minClientVersion) {
        if (!isWindowsDevice(device)) return false;
        const targetMin = minClientVersion || DEFAULT_MIN_VERSION;
        if (typeof device.mascotEligible === 'boolean') {
            if (!device.mascotEligible) return false;
            if (device.appVersion && minClientVersion) {
                const parsed = parseVersion(device.appVersion);
                if (parsed) return parsed.hasMascotTag && compareVersionAtLeast(device.appVersion, targetMin);
            }
            return true;
        }
        const parsed = parseVersion(device.appVersion);
        if (!parsed || !parsed.hasMascotTag) return false;
        return compareVersionAtLeast(device.appVersion, targetMin);
    }

    function activeMinClientVersion() {
        return state.selectedPack?.minClientVersion ||
            state.packs.find(p => p.packId === state.selectedPackId)?.minClientVersion ||
            DEFAULT_MIN_VERSION;
    }

    async function request(path, body) {
        const current = state.generation;
        const headers = { 'X-TCube-Admin': '1' };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(API_BASE + path, {
            method: body !== undefined ? 'POST' : 'GET',
            credentials: 'same-origin',
            headers,
            body: body !== undefined ? JSON.stringify(body) : undefined,
            redirect: 'error',
            signal: AbortSignal.timeout(25000),
            cache: 'no-store'
        });
        const data = await response.json().catch(() => ({}));
        if (current !== state.generation) throw new Error('会话已变更');
        if (response.status === 401) {
            document.dispatchEvent(new CustomEvent('admin-expired'));
            throw new Error('登录已过期');
        }
        if (!response.ok || data.ok === false) {
            const errors = {
                invalid_pack: '素材包格式不正确，请检查字段与姿态图片',
                invalid_pack_id: 'packId 格式无效（仅允许 2–48 位小写字母、数字、下划线和短横线）',
                pack_not_found: '未找到该玩偶素材包',
                mascot_pack_not_found: '未找到该玩偶素材包',
                missing_poses: '缺少必填的 6 张基础姿态图片',
                unexpected_poses: '包含未识别的姿态键名，请检查素材包格式',
                invalid_asset: '姿态图片必须为有效的 PNG 或 WebP base64 数据',
                invalid_asset_magic: '姿态图片内容与声明的 PNG/WebP 格式不符',
                asset_too_large: '单张姿态图片超过 350 KiB 上限，请适当压缩后重试',
                invalid_device_id: '设备标识码无效',
                device_not_eligible: '该设备尚未升级至支持桌面玩偶的 Windows 版本',
                client_version_too_old: '该设备尚未升级至支持桌面玩偶的 Windows 版本',
                unsupported_platform: '桌面玩偶仅支持 Windows 设备',
                payload_too_large: '素材包体积超过 3.5 MB 上限，请压缩 PNG/WebP 图片后重试',
                body_too_large: '素材包体积超过 3.5 MB 上限，请压缩 PNG/WebP 图片后重试',
                pack_too_large: '素材包体积超过 3.5 MB 上限，请压缩 PNG/WebP 图片后重试',
                admin_not_configured: '服务器尚未配置管理员令牌'
            };
            throw new Error(data.message || errors[data.error] || `请求失败 (${response.status})`);
        }
        return data;
    }

    // --- Manual Pose Form Setup (6 required + 5 optional extended) ---
    function appendPosePickers(grid, poses) {
        if (!grid || grid.childElementCount > 0) return;
        for (const pose of poses) {
            const card = node('label', '', 'mascot-pose-picker');
            card.dataset.poseKey = pose.key;

            const thumb = node('div', '', 'mascot-pose-thumb');
            const placeholder = node('span', pose.short, 'mascot-pose-placeholder');
            thumb.appendChild(placeholder);

            const info = node('div', '', 'mascot-pose-info');
            info.append(
                node('strong', pose.label),
                node('code', pose.key),
                node('small', '未选择 PNG/WebP', 'mascot-pose-file-name')
            );

            const input = document.createElement('input');
            input.type = 'file';
            input.accept = 'image/png,image/webp';
            input.hidden = true;
            input.dataset.poseInput = pose.key;
            input.addEventListener('change', () => handleManualPoseFile(pose.key, input.files?.[0], card));

            card.append(thumb, info, input);
            grid.appendChild(card);
        }
    }

    function buildManualPosePickers() {
        appendPosePickers($('mascot-pose-upload-grid'), REQUIRED_POSES);
        appendPosePickers($('mascot-optional-pose-upload-grid'), OPTIONAL_POSES);
    }

    function readFileAsDataUrl(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(new Error('读取图片失败'));
            reader.readAsDataURL(file);
        });
    }

    async function handleManualPoseFile(poseKey, file, card) {
        if (!file) return;
        const okType = file.type === 'image/png' || file.type === 'image/webp' || /\.(png|webp)$/i.test(file.name);
        if (!okType) {
            notify('仅支持 PNG 或 WebP 格式的透明底图片');
            return;
        }
        try {
            const dataUrl = await readFileAsDataUrl(file);
            if (!safeImageUrl(dataUrl)) {
                notify('图片编码无效，请重新选择');
                return;
            }
            state.manualFiles.set(poseKey, dataUrl);
            const thumb = card.querySelector('.mascot-pose-thumb');
            thumb.replaceChildren();
            const img = document.createElement('img');
            img.src = dataUrl;
            img.alt = POSE_LABELS[poseKey] || poseKey;
            thumb.appendChild(img);
            const nameEl = card.querySelector('.mascot-pose-file-name');
            if (nameEl) nameEl.textContent = `${file.name} (${formatSizeKb(file.size)})`;
            card.classList.add('is-loaded');
        } catch (err) {
            notify(err.message || '读取图片失败');
        }
    }

    function resetManualForm() {
        const form = $('mascot-manual-form');
        if (!form) return;
        form.reset();
        state.manualFiles.clear();
        for (const gridId of ['mascot-pose-upload-grid', 'mascot-optional-pose-upload-grid']) {
            const grid = $(gridId);
            if (!grid) continue;
            for (const card of grid.querySelectorAll('.mascot-pose-picker')) {
                const key = card.dataset.poseKey;
                const pose = ALL_POSES.find(p => p.key === key);
                card.classList.remove('is-loaded');
                const thumb = card.querySelector('.mascot-pose-thumb');
                if (thumb) {
                    thumb.replaceChildren(node('span', pose ? pose.short : key, 'mascot-pose-placeholder'));
                }
                const nameEl = card.querySelector('.mascot-pose-file-name');
                if (nameEl) nameEl.textContent = '未选择 PNG/WebP';
            }
        }
        const optionalGroup = $('mascot-optional-poses');
        if (optionalGroup) optionalGroup.open = false;
        const status = $('mascot-form-status');
        if (status) status.textContent = '';
    }

    function setManualFormOpen(open) {
        const form = $('mascot-manual-form');
        const btn = $('mascot-toggle-manual-btn');
        if (!form || !btn) return;
        form.hidden = !open;
        btn.setAttribute('aria-expanded', String(open));
        btn.textContent = open ? '收起创建表单' : '手动分图创建';
    }

    async function uploadPackPayload(payload, triggerBtn) {
        if (triggerBtn) triggerBtn.disabled = true;
        try {
            const res = await request('mascots', payload);
            const createdId = res.pack?.packId || payload.packId;
            notify(`素材包「${payload.name}」已上传`);
            await loadPacks(createdId);
            await loadDevices();
            return true;
        } catch (err) {
            notify(err.message || '上传素材包失败');
            return false;
        } finally {
            if (triggerBtn) triggerBtn.disabled = false;
        }
    }

    async function handleBundleFile(file) {
        if (!file) return;
        try {
            const text = await file.text();
            const parsed = JSON.parse(text);
            if (!parsed || typeof parsed !== 'object') {
                throw new Error('JSON 根结构无效');
            }
            const packId = String(parsed.packId || '').trim();
            const name = String(parsed.name || '').trim();
            if (!PACK_ID_RE.test(packId)) {
                throw new Error('packId 缺失或格式不正确（需为 2–48 位小写字母、数字、下划线或短横线）');
            }
            if (!name) {
                throw new Error('素材包缺少 name 字段');
            }
            const rawAssets = parsed.assets && typeof parsed.assets === 'object' ? parsed.assets : {};
            const assets = {};
            const missing = [];
            for (const pose of REQUIRED_POSES) {
                const url = safeImageUrl(rawAssets[pose.key]);
                if (!url) missing.push(pose.key);
                else assets[pose.key] = url;
            }
            if (missing.length) {
                throw new Error(`素材包缺少有效的必填姿态图片：${missing.join(', ')}`);
            }
            for (const pose of OPTIONAL_POSES) {
                if (rawAssets[pose.key] === undefined || rawAssets[pose.key] === null || rawAssets[pose.key] === '') {
                    continue;
                }
                const url = safeImageUrl(rawAssets[pose.key]);
                if (!url) {
                    throw new Error(`可选扩展姿态「${pose.key}」不是有效的 PNG/WebP 图片数据`);
                }
                assets[pose.key] = url;
            }
            const payload = {
                schemaVersion: 1,
                packId,
                name,
                description: String(parsed.description || '').trim(),
                author: String(parsed.author || 'T-Cube Lab').trim(),
                version: String(parsed.version || '1.0.0').trim(),
                minClientVersion: String(parsed.minClientVersion || DEFAULT_MIN_VERSION).trim(),
                defaultScale: clamp(finiteOr(parsed.defaultScale, 1.0), SCALE_MIN, SCALE_MAX),
                layout: cloneLayout(parsed.layout),
                assets
            };
            await uploadPackPayload(payload, $('mascot-upload-bundle-btn'));
        } catch (err) {
            notify(err.message || '解析 .mascot.json 失败');
        }
    }

    async function handleManualSubmit(event) {
        event.preventDefault();
        const status = $('mascot-form-status');
        const packId = $('mascot-f-packid').value.trim();
        const name = $('mascot-f-name').value.trim();
        const version = $('mascot-f-version').value.trim() || '1.0.0';
        const minClientVersion = $('mascot-f-minver').value.trim() || DEFAULT_MIN_VERSION;
        const author = $('mascot-f-author').value.trim() || 'T-Cube Lab';
        const description = $('mascot-f-desc').value.trim();

        if (!PACK_ID_RE.test(packId)) {
            status.textContent = 'packId 需为 2–48 位小写字母、数字、下划线或短横线';
            return;
        }
        if (!name) {
            status.textContent = '请填写显示名称';
            return;
        }
        const assets = {};
        const missing = [];
        for (const pose of REQUIRED_POSES) {
            const url = state.manualFiles.get(pose.key);
            if (!url) missing.push(pose.label);
            else assets[pose.key] = url;
        }
        if (missing.length) {
            status.textContent = `请先选择全部 6 张必填姿态图，缺少：${missing.join('、')}`;
            return;
        }
        for (const pose of OPTIONAL_POSES) {
            const url = state.manualFiles.get(pose.key);
            if (url) assets[pose.key] = url;
        }

        status.textContent = '正在上传素材包…';
        const ok = await uploadPackPayload({
            schemaVersion: 1,
            packId,
            name,
            description,
            author,
            version,
            minClientVersion,
            defaultScale: 1.0,
            layout: cloneLayout(DEFAULT_LAYOUT),
            assets
        }, $('mascot-manual-submit'));

        if (ok) {
            resetManualForm();
            setManualFormOpen(false);
        } else {
            status.textContent = '上传失败，请检查提示信息后重试';
        }
    }

    // --- Part A: Pack Library Rendering ---
    function renderPackList() {
        const list = $('mascot-pack-list');
        if (!list) return;
        list.replaceChildren();

        if (!state.packs.length) {
            list.appendChild(node('p', '暂无已上传的玩偶素材包。可点击上方按钮上传 .mascot.json 或手动导入姿态分图。', 'mascot-empty'));
            return;
        }

        for (const pack of state.packs) {
            const card = node('article', '', 'mascot-pack-card' + (pack.packId === state.selectedPackId ? ' is-selected' : ''));
            card.tabIndex = 0;
            card.setAttribute('role', 'button');
            card.setAttribute('aria-pressed', String(pack.packId === state.selectedPackId));
            card.dataset.packId = pack.packId;

            const thumbWrap = node('div', '', 'mascot-pack-thumb');
            const previewUrl = safeImageUrl(pack.previewDataUrl);
            if (previewUrl) {
                const img = document.createElement('img');
                img.src = previewUrl;
                img.alt = pack.name || pack.packId;
                thumbWrap.appendChild(img);
            } else {
                thumbWrap.appendChild(node('span', '玩偶', 'mascot-pack-thumb-fallback'));
            }

            const body = node('div', '', 'mascot-pack-body');
            const head = node('div', '', 'mascot-pack-head');
            head.append(
                node('strong', pack.name || pack.packId),
                node('span', `v${pack.version || '1.0.0'}`, 'mascot-chip')
            );

            const idRow = node('div', '', 'mascot-pack-meta');
            idRow.append(
                node('code', pack.packId),
                node('span', formatSizeKb(pack.bytesSize))
            );

            const badges = node('div', '', 'mascot-pack-badges');
            badges.append(
                node('span', `已下发 ${Number(pack.assignedCount || 0)} 台`, 'mascot-badge-pill' + (pack.assignedCount ? ' is-accent' : '')),
                node('span', `需 ≥ ${pack.minClientVersion || DEFAULT_MIN_VERSION}`, 'mascot-badge-pill')
            );

            body.append(head, idRow, badges);

            const actions = node('div', '', 'mascot-pack-actions');
            const delBtn = node('button', '删除', 'mascot-btn is-danger is-small');
            delBtn.type = 'button';
            delBtn.addEventListener('click', e => {
                e.stopPropagation();
                deletePack(pack);
            });
            actions.appendChild(delBtn);

            card.append(thumbWrap, body, actions);
            card.addEventListener('click', () => selectPack(pack.packId));
            card.addEventListener('keydown', e => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    selectPack(pack.packId);
                }
            });
            list.appendChild(card);
        }
    }

    async function deletePack(pack) {
        const assignedNote = pack.assignedCount ? `（当前已下发至 ${pack.assignedCount} 台设备，删除将同步解除关联）` : '';
        if (!window.confirm(`确定要删除玩偶素材包「${pack.name || pack.packId}」(${pack.packId}) 吗？${assignedNote}`)) {
            return;
        }
        try {
            await request(`mascots/${encodeURIComponent(pack.packId)}/delete`, {});
            notify(`已删除素材包「${pack.name || pack.packId}」`);
            if (state.selectedPackId === pack.packId) {
                state.selectedPackId = null;
                state.selectedPack = null;
            }
            await loadPacks();
            await loadDevices();
        } catch (err) {
            notify(err.message || '删除素材包失败');
        }
    }

    async function loadPacks(preferredId, { preserveAction = false } = {}) {
        const rev = ++state.packRevision;
        const list = $('mascot-pack-list');
        if (list && !state.packs.length) {
            list.replaceChildren(node('p', '正在读取玩偶素材库…', 'mascot-empty'));
        }
        try {
            const data = await request('mascots');
            if (rev !== state.packRevision) return;
            state.packs = Array.isArray(data.packs) ? data.packs : [];
            state.assignments = Array.isArray(data.assignments) ? data.assignments : [];

            const targetId = preferredId && state.packs.some(p => p.packId === preferredId)
                ? preferredId
                : (state.selectedPackId && state.packs.some(p => p.packId === state.selectedPackId)
                    ? state.selectedPackId
                    : state.packs[0]?.packId || null);

            renderPackList();
            renderAssignments();

            if (targetId) {
                await selectPack(targetId, true, { preserveAction });
            } else {
                state.selectedPackId = null;
                state.selectedPack = null;
                renderStageEmpty();
                renderDevices();
            }
        } catch (err) {
            if (rev !== state.packRevision) return;
            if (list) list.replaceChildren(node('p', err.message || '加载素材库失败', 'mascot-empty'));
            notify(err.message || '加载玩偶素材库失败');
        }
    }

    async function selectPack(packId, forceFetch = false, { preserveAction = false } = {}) {
        if (!packId) return;
        if (!forceFetch && state.selectedPackId === packId && state.selectedPack?.packId === packId) return;
        const rev = ++state.detailRevision;
        state.selectedPackId = packId;
        renderPackList();
        renderDevices();

        const meta = state.packs.find(p => p.packId === packId);
        $('mascot-stage-title').textContent = meta ? `预览：${meta.name}` : '实时互动预览舞台';
        $('mascot-stage-meta').textContent = '正在加载姿态高清素材…';

        try {
            const data = await request(`mascots/${encodeURIComponent(packId)}`);
            if (rev !== state.detailRevision) return;
            const pack = data.pack || data;
            state.selectedPack = pack;
            state.draftScale = clamp(finiteOr(pack.defaultScale, 1.0), SCALE_MIN, SCALE_MAX);
            state.draftLayout = cloneLayout(pack.layout);
            state.layoutDirty = false;
            updateDispatchContext();
            renderStageReady();
            setStageAction(preserveAction ? state.activeAction : 'stand_idle', { stopDemo: !preserveAction });
            renderDevices();
        } catch (err) {
            if (rev !== state.detailRevision) return;
            $('mascot-stage-meta').textContent = err.message || '加载素材详情失败';
            notify(err.message || '加载玩偶详情失败');
        }
    }

    // --- Part B: Interactive Live Preview Stage ---
    function stopActionLoops() {
        clearInterval(state.sleepyTimer);
        state.sleepyTimer = null;
        clearTimeout(state.tossResetTimer);
        state.tossResetTimer = null;
        clearTimeout(state.blinkTimer);
        state.blinkTimer = null;
        clearTimeout(state.blinkResetTimer);
        state.blinkResetTimer = null;
        clearInterval(state.danceTimer);
        state.danceTimer = null;
        clearTimeout(state.danceSpinTimer);
        state.danceSpinTimer = null;
        for (const t of state.chaseTimers) {
            clearTimeout(t);
            clearInterval(t);
        }
        state.chaseTimers = [];
        $('mascot-sprite-flip')?.classList.remove('is-flipped');
        $('mascot-stage-rig')?.classList.remove(
            'is-standing', 'is-blinking', 'is-dancing', 'is-dance-spin',
            'is-chasing', 'is-chase-right', 'is-chase-catch-right', 'is-chase-left', 'is-chase-catch-left',
            'is-tossing', 'is-balancing', 'is-happy', 'is-sleepy', 'is-peeking', 'is-cradle', 'is-poked'
        );
    }

    function renderStageEmpty() {
        stopAutoDemo();
        stopActionLoops();
        $('mascot-stage-title').textContent = '实时互动预览舞台';
        $('mascot-stage-meta').textContent = '请从左侧选择一个玩偶素材包以预览互动效果';
        $('mascot-stage-empty').hidden = false;
        $('mascot-stage-rig').hidden = true;
        $('mascot-stage-pose-badge').textContent = '未选择';
        syncLayoutSliders();
        updateDispatchContext();
    }

    function renderStageReady() {
        const pack = state.selectedPack;
        if (!pack) return renderStageEmpty();
        $('mascot-stage-title').textContent = pack.name || pack.packId;
        const poseCount = pack.assets && typeof pack.assets === 'object' ? Object.keys(pack.assets).length : 0;
        const parts = [pack.packId, `v${pack.version || '1.0.0'}`];
        if (poseCount) parts.push(`${poseCount} 姿态`);
        if (pack.sha256) parts.push(`#${String(pack.sha256).slice(0, 8)}`);
        if (pack.description) parts.push(pack.description);
        $('mascot-stage-meta').textContent = parts.join(' · ');
        $('mascot-stage-empty').hidden = true;
        $('mascot-stage-rig').hidden = false;
        syncLayoutSliders();
    }

    function getAssetForPose(poseKey) {
        const assets = state.selectedPack?.assets || {};
        if (poseKey === 'stand_idle') {
            return safeImageUrl(assets.stand_idle) ||
                safeImageUrl(assets.hold_idle) ||
                safeImageUrl(assets.cradle_up) ||
                safeImageUrl(state.selectedPack?.previewDataUrl);
        }
        if (poseKey === 'stand_blink') {
            return safeImageUrl(assets.stand_blink) || getAssetForPose('stand_idle');
        }
        if (poseKey === 'run_right') {
            return safeImageUrl(assets.run_right) ||
                safeImageUrl(assets.cradle_up) ||
                safeImageUrl(assets.hold_idle) ||
                safeImageUrl(state.selectedPack?.previewDataUrl);
        }
        if (poseKey === 'dance_a') {
            return safeImageUrl(assets.dance_a) ||
                safeImageUrl(assets.dance_b) ||
                safeImageUrl(assets.hold_happy) ||
                safeImageUrl(assets.cradle_up) ||
                safeImageUrl(state.selectedPack?.previewDataUrl);
        }
        if (poseKey === 'dance_b') {
            return safeImageUrl(assets.dance_b) ||
                safeImageUrl(assets.dance_a) ||
                safeImageUrl(assets.cradle_up) ||
                safeImageUrl(assets.hold_happy) ||
                safeImageUrl(state.selectedPack?.previewDataUrl);
        }
        return safeImageUrl(assets[poseKey]) ||
            safeImageUrl(assets.cradle_up) ||
            safeImageUrl(assets.hold_idle) ||
            safeImageUrl(state.selectedPack?.previewDataUrl);
    }

    function setSpritePose(poseKey) {
        const img = $('mascot-sprite-img');
        if (!img || !state.selectedPack) return;
        const src = getAssetForPose(poseKey);
        if (src && img.src !== src) {
            img.src = src;
        }
        img.alt = `${state.selectedPack.name || '玩偶'} · ${POSE_LABELS[poseKey] || poseKey}`;
    }

    function applyStageGeometry() {
        const rig = $('mascot-stage-rig');
        const cubeWrap = $('mascot-cube-wrap');
        const spriteBtn = $('mascot-sprite-btn');
        const img = $('mascot-sprite-img');
        if (!rig || !cubeWrap || !spriteBtn || !img || !state.selectedPack) return;

        const poseKey = state.activePose;
        const anchor = state.draftLayout.anchors[poseKey] || DEFAULT_LAYOUT.anchors.stand_idle;
        const offsetX = Math.round(clamp(finiteOr(state.draftLayout.offsetX, 0), OFFSET_MIN, OFFSET_MAX));
        const offsetY = Math.round(clamp(finiteOr(state.draftLayout.offsetY, 0), OFFSET_MIN, OFFSET_MAX));
        const unitPct = 37.2;

        const cubeX = 50 + anchor.cubeOffsetX * unitPct;
        const cubeY = 50 + anchor.cubeOffsetY * unitPct;
        const mascotX = 50 + anchor.mascotOffsetX * unitPct;
        const mascotY = 50 + anchor.mascotOffsetY * unitPct;

        cubeWrap.style.left = `${cubeX.toFixed(2)}%`;
        cubeWrap.style.top = `${cubeY.toFixed(2)}%`;

        const mascotShiftY = Math.round(offsetY * 0.58);
        spriteBtn.style.left = `calc(${mascotX.toFixed(2)}% + ${offsetX}px)`;
        spriteBtn.style.top = `calc(${mascotY.toFixed(2)}% + ${mascotShiftY}px)`;

        const widthRatio = state.draftLayout.mascotWidthRatio || DEFAULT_LAYOUT.mascotWidthRatio;
        const mascotPx = Math.round(184 * widthRatio);
        rig.style.setProperty('--mascot-base-size', `${mascotPx}px`);
        rig.style.setProperty('--mascot-scale', state.draftScale.toFixed(2));

        setSpritePose(poseKey);
    }

    function syncLayoutSliders() {
        const scaleSlider = $('mascot-scale-slider');
        const offsetYSlider = $('mascot-offsety-slider');
        const offsetXSlider = $('mascot-offsetx-slider');
        const saveBtn = $('mascot-save-layout');
        const resetBtn = $('mascot-reset-layout');
        const hasPack = Boolean(state.selectedPack);

        scaleSlider.disabled = !hasPack;
        offsetYSlider.disabled = !hasPack;
        offsetXSlider.disabled = !hasPack;
        saveBtn.disabled = !hasPack || !state.layoutDirty;
        resetBtn.disabled = !hasPack || !state.layoutDirty;

        const poseKey = state.activePose || 'stand_idle';
        const offsetY = Math.round(clamp(finiteOr(state.draftLayout.offsetY, 0), OFFSET_MIN, OFFSET_MAX));
        const offsetX = Math.round(clamp(finiteOr(state.draftLayout.offsetX, 0), OFFSET_MIN, OFFSET_MAX));

        scaleSlider.value = state.draftScale.toFixed(2);
        $('mascot-scale-val').textContent = `${state.draftScale.toFixed(2)}×`;

        offsetYSlider.value = String(offsetY);
        $('mascot-offsety-val').textContent = formatSignedPx(offsetY);
        $('mascot-offsety-pose').textContent = poseKey;

        offsetXSlider.value = String(offsetX);
        $('mascot-offsetx-val').textContent = formatSignedPx(offsetX);

        $('mascot-layout-hint').textContent = state.layoutDirty
            ? '有未保存的布局调整，点击「保存布局」写入服务端并同步 Windows 端'
            : '拖动滑块可实时校准缩放与偏移位置';
    }

    function spawnParticles(kind, count = 6, opts = {}) {
        const layer = $('mascot-particles');
        if (!layer) return;
        const sets = {
            heart: ['♥', '♥', '♡'],
            sparkle: ['✦', '✨', '★', '✧'],
            zzz: ['Z', 'z', 'Zz'],
            note: ['♪', '♫', '✦'],
            dust: ['💨']
        };
        const glyphs = sets[kind] || sets.sparkle;
        for (let i = 0; i < count; i++) {
            const el = node('span', glyphs[i % glyphs.length], `mascot-particle is-${kind}`);
            let x;
            let y;
            let drift;
            if (kind === 'zzz') {
                x = 56 + Math.random() * 18;
                y = 44 + Math.random() * 14;
                drift = ((Math.random() - 0.5) * 44).toFixed(1) + 'px';
            } else if (kind === 'dust') {
                const baseX = typeof opts.xPct === 'number' ? opts.xPct : 50;
                const dir = opts.dir === 'right' ? 1 : -1;
                x = baseX + (Math.random() - 0.5) * 8;
                y = 74 + Math.random() * 10;
                drift = (dir * (26 + Math.random() * 24)).toFixed(1) + 'px';
            } else if (kind === 'note') {
                x = 20 + Math.random() * 60;
                y = 30 + Math.random() * 34;
                drift = ((Math.random() - 0.5) * 54).toFixed(1) + 'px';
            } else {
                const cx = typeof opts.xPct === 'number' ? opts.xPct : 50;
                x = clamp(cx + (Math.random() - 0.5) * 34, 14, 86);
                y = 24 + Math.random() * 38;
                drift = ((Math.random() - 0.5) * 44).toFixed(1) + 'px';
            }
            const delay = (i * 85) + 'ms';
            el.style.left = `${x.toFixed(1)}%`;
            el.style.top = `${y.toFixed(1)}%`;
            el.style.setProperty('--drift-x', drift);
            el.style.animationDelay = delay;
            layer.appendChild(el);
            setTimeout(() => el.remove(), 1750 + i * 90);
        }
    }

    function startSleepyBubbles() {
        spawnParticles('zzz', 2);
        state.sleepyTimer = setInterval(() => {
            if (!state.activeView || state.activeAction !== 'sleepy') {
                clearInterval(state.sleepyTimer);
                state.sleepyTimer = null;
                return;
            }
            spawnParticles('zzz', 2);
        }, 1450);
    }

    function startBlinkLoop() {
        const hasBlinkAsset = Boolean(safeImageUrl(state.selectedPack?.assets?.stand_blink));
        const scheduleNext = () => {
            const delay = 2500 + Math.random() * 2000; // 2.5s - 4.5s natural blink interval
            state.blinkTimer = setTimeout(() => {
                if (!state.activeView || state.activeAction !== 'stand_idle' || !state.selectedPack) return;
                const rig = $('mascot-stage-rig');
                const doSingleBlink = (afterBlink) => {
                    if (hasBlinkAsset) {
                        setSpritePose('stand_blink');
                    } else if (rig) {
                        rig.classList.remove('is-blinking');
                        void rig.offsetWidth;
                        rig.classList.add('is-blinking');
                    }
                    state.blinkResetTimer = setTimeout(() => {
                        if (!state.activeView || state.activeAction !== 'stand_idle') return;
                        setSpritePose('stand_idle');
                        rig?.classList.remove('is-blinking');
                        afterBlink();
                    }, 155);
                };
                const doubleBlink = Math.random() < 0.2;
                doSingleBlink(() => {
                    if (doubleBlink) {
                        state.blinkTimer = setTimeout(() => {
                            if (!state.activeView || state.activeAction !== 'stand_idle') return;
                            doSingleBlink(scheduleNext);
                        }, 130);
                    } else {
                        scheduleNext();
                    }
                });
            }, delay);
        };
        scheduleNext();
    }

    function startDanceLoop() {
        const rig = $('mascot-stage-rig');
        state.danceBeat = 0;
        setSpritePose('dance_a');
        spawnParticles('note', 3);

        state.danceTimer = setInterval(() => {
            if (!state.activeView || state.activeAction !== 'dance' || !state.selectedPack) {
                clearInterval(state.danceTimer);
                state.danceTimer = null;
                return;
            }
            state.danceBeat++;
            const pose = state.danceBeat % 2 === 0 ? 'dance_a' : 'dance_b';
            setSpritePose(pose);

            if (state.danceBeat % 2 === 1) {
                spawnParticles('note', 2);
            }
            if (state.danceBeat % 4 === 0 && rig) {
                rig.classList.remove('is-dance-spin');
                void rig.offsetWidth;
                rig.classList.add('is-dance-spin');
                spawnParticles('sparkle', 3);
                clearTimeout(state.danceSpinTimer);
                state.danceSpinTimer = setTimeout(() => {
                    rig.classList.remove('is-dance-spin');
                }, 560);
            }
        }, 420);
    }

    function startChaseLoop() {
        const rig = $('mascot-stage-rig');
        const flipEl = $('mascot-sprite-flip');
        if (!rig) return;

        const clearChaseClasses = () => {
            rig.classList.remove('is-chase-right', 'is-chase-catch-right', 'is-chase-left', 'is-chase-catch-left');
        };

        const runCycle = () => {
            if (!state.activeView || state.activeAction !== 'chase' || !state.selectedPack) return;

            // Phase 1: Cube slides right, mascot scampers right with dust puffs
            clearChaseClasses();
            flipEl?.classList.remove('is-flipped');
            setSpritePose('run_right');
            rig.classList.add('is-chase-right');
            spawnParticles('dust', 2, { xPct: 42, dir: 'left' });
            state.chaseTimers.push(setTimeout(() => {
                if (state.activeAction === 'chase') spawnParticles('dust', 2, { xPct: 56, dir: 'left' });
            }, 340));

            // Phase 2: Happy catch on the right
            state.chaseTimers.push(setTimeout(() => {
                if (!state.activeView || state.activeAction !== 'chase') return;
                clearChaseClasses();
                setSpritePose('hold_happy');
                rig.classList.add('is-chase-catch-right');
                spawnParticles('heart', 3, { xPct: 72 });
                spawnParticles('sparkle', 2, { xPct: 72 });
            }, 1050));

            // Phase 3: Cube darts left, mascot flips left and scampers after it
            state.chaseTimers.push(setTimeout(() => {
                if (!state.activeView || state.activeAction !== 'chase') return;
                clearChaseClasses();
                flipEl?.classList.add('is-flipped');
                setSpritePose('run_right');
                rig.classList.add('is-chase-left');
                spawnParticles('dust', 2, { xPct: 60, dir: 'right' });
                state.chaseTimers.push(setTimeout(() => {
                    if (state.activeAction === 'chase') spawnParticles('dust', 2, { xPct: 44, dir: 'right' });
                }, 340));
            }, 1850));

            // Phase 4: Happy catch on the left
            state.chaseTimers.push(setTimeout(() => {
                if (!state.activeView || state.activeAction !== 'chase') return;
                clearChaseClasses();
                flipEl?.classList.remove('is-flipped');
                setSpritePose('hold_happy');
                rig.classList.add('is-chase-catch-left');
                spawnParticles('heart', 3, { xPct: 28 });
                spawnParticles('sparkle', 2, { xPct: 28 });
            }, 2900));

            // Loop next cycle
            state.chaseTimers.push(setTimeout(runCycle, 3950));
        };

        rig.classList.add('is-chasing');
        runCycle();
    }

    function triggerTossAnimation() {
        const rig = $('mascot-stage-rig');
        if (!rig) return;
        clearTimeout(state.tossResetTimer);
        rig.classList.remove('is-tossing');
        void rig.offsetWidth;
        rig.classList.add('is-tossing');
        spawnParticles('sparkle', 7);
        state.tossResetTimer = setTimeout(() => {
            rig.classList.remove('is-tossing');
        }, 1250);
    }

    function setStageAction(action, { stopDemo = true, badgeOverride = '' } = {}) {
        if (stopDemo) stopAutoDemo();
        stopActionLoops();
        $('mascot-particles')?.replaceChildren();

        const stage = $('mascot-stage');
        const rig = $('mascot-stage-rig');

        state.activeAction = action;
        const poseMap = {
            stand_idle: 'stand_idle',
            dance: 'dance_a',
            chase: 'run_right',
            cradle_up: 'cradle_up',
            hold_idle: 'hold_idle',
            peek_edge: 'peek_edge',
            toss: 'hold_happy',
            head_balance: 'head_balance',
            hold_happy: 'hold_happy',
            sleepy: 'sleepy'
        };
        const hasBlink = Boolean(safeImageUrl(state.selectedPack?.assets?.stand_blink));
        const badgeMap = {
            stand_idle: hasBlink ? '放松待机 · 自然眨眼' : '放松待机',
            dance: '💃 可爱舞蹈',
            chase: '🏃 小碎步追击',
            cradle_up: '双手托举',
            hold_idle: '默认待机',
            peek_edge: '悬停偷看',
            toss: '抛接杂技',
            head_balance: '头顶平衡',
            hold_happy: '摸摸头 · 开心 ♥',
            sleepy: '打瞌睡 · Zzz'
        };

        state.activePose = poseMap[action] || 'stand_idle';
        if (stage) stage.dataset.pose = action;
        $('mascot-stage-pose-badge').textContent = badgeOverride || badgeMap[action] || state.activePose;

        for (const btn of document.querySelectorAll('#mascot-action-bar [data-mascot-action]')) {
            btn.classList.toggle('is-active', btn.dataset.mascotAction === action);
        }

        applyStageGeometry();
        syncLayoutSliders();

        if (!state.selectedPack || !rig) return;

        if (action === 'stand_idle') {
            rig.classList.add('is-standing');
            startBlinkLoop();
        } else if (action === 'dance') {
            rig.classList.add('is-dancing');
            startDanceLoop();
        } else if (action === 'chase') {
            startChaseLoop();
        } else if (action === 'toss') {
            triggerTossAnimation();
        } else if (action === 'head_balance') {
            rig.classList.add('is-balancing');
            spawnParticles('sparkle', 3);
        } else if (action === 'hold_happy') {
            rig.classList.add('is-happy');
            spawnParticles('heart', 6);
        } else if (action === 'sleepy') {
            rig.classList.add('is-sleepy');
            startSleepyBubbles();
        } else if (action === 'peek_edge') {
            rig.classList.add('is-peeking');
        } else {
            rig.classList.add('is-cradle');
        }
    }

    function stopAutoDemo() {
        clearInterval(state.autoDemoTimer);
        state.autoDemoTimer = null;
        const checkbox = $('mascot-auto-demo');
        if (checkbox && checkbox.checked) checkbox.checked = false;
    }

    function startAutoDemo() {
        clearInterval(state.autoDemoTimer);
        if (!state.selectedPack) {
            stopAutoDemo();
            return;
        }
        const sequence = ['stand_idle', 'dance', 'chase', 'toss', 'head_balance', 'hold_happy'];
        state.autoDemoStep = 0;
        const runStep = () => {
            if (!state.activeView || !state.selectedPack) {
                stopAutoDemo();
                return;
            }
            const next = sequence[state.autoDemoStep % sequence.length];
            state.autoDemoStep++;
            setStageAction(next, { stopDemo: false });
        };
        runStep();
        state.autoDemoTimer = setInterval(runStep, 4200);
    }

    function handlePokeMascot() {
        if (!state.selectedPack) return;
        const pokeActions = [
            { action: 'hold_happy', label: '戳一戳 · 摸摸头冒爱心 ♥' },
            { action: 'dance', label: '戳一戳 · 💃 开心跳舞 ♫' },
            { action: 'toss', label: '戳一戳 · 抛接杂技 ✦' },
            { action: 'chase', label: '戳一戳 · 🏃 小碎步追击！' },
            { action: 'head_balance', label: '戳一戳 · 头顶平衡！' }
        ];
        const chosen = pokeActions[state.pokeIndex % pokeActions.length];
        state.pokeIndex++;
        setStageAction(chosen.action, { stopDemo: true, badgeOverride: chosen.label });
        const rig = $('mascot-stage-rig');
        if (rig) {
            rig.classList.remove('is-poked');
            void rig.offsetWidth;
            rig.classList.add('is-poked');
        }
    }

    function applyOffsetYToAnchors(offsetY) {
        for (const pose of ALL_POSES) {
            const def = DEFAULT_LAYOUT.anchors[pose.key];
            if (!state.draftLayout.anchors[pose.key]) {
                state.draftLayout.anchors[pose.key] = { ...def };
            }
            // Negative offsetY => closer / more overlap (cubeOffsetY moves closer to 0)
            // Positive offsetY => further apart (cubeOffsetY moves more negative)
            const nextCubeOffsetY = clamp(def.cubeOffsetY - (offsetY / OFFSET_MAX) * 0.16, -0.80, 0.00);
            state.draftLayout.anchors[pose.key].cubeOffsetY = Number(nextCubeOffsetY.toFixed(3));
        }
    }

    async function saveLayout() {
        if (!state.selectedPack) return;
        const btn = $('mascot-save-layout');
        btn.disabled = true;
        try {
            const payload = {
                defaultScale: Number(state.draftScale.toFixed(2)),
                layout: cloneLayout(state.draftLayout)
            };
            const res = await request(`mascots/${encodeURIComponent(state.selectedPack.packId)}/layout`, payload);
            const updated = res.pack || {};
            state.selectedPack = {
                ...state.selectedPack,
                ...updated,
                defaultScale: updated.defaultScale ?? payload.defaultScale,
                layout: cloneLayout(updated.layout || payload.layout)
            };
            const metaIdx = state.packs.findIndex(p => p.packId === state.selectedPack.packId);
            if (metaIdx >= 0) {
                state.packs[metaIdx] = { ...state.packs[metaIdx], ...updated };
            }
            state.draftScale = clamp(finiteOr(state.selectedPack.defaultScale, 1.0), SCALE_MIN, SCALE_MAX);
            state.draftLayout = cloneLayout(state.selectedPack.layout);
            state.layoutDirty = false;
            renderPackList();
            renderStageReady();
            applyStageGeometry();
            syncLayoutSliders();
            notify(
                '布局已保存（校验和已刷新），Windows 端将在 1 分钟内自动生效，或在「设置 → 外观」点击「检查下发玩偶」立即刷新',
                6500
            );
        } catch (err) {
            notify(err.message || '保存布局失败');
            btn.disabled = false;
        }
    }

    function resetLayout() {
        if (!state.selectedPack) return;
        state.draftScale = clamp(finiteOr(state.selectedPack.defaultScale, 1.0), SCALE_MIN, SCALE_MAX);
        state.draftLayout = cloneLayout(state.selectedPack.layout);
        state.layoutDirty = false;
        applyStageGeometry();
        syncLayoutSliders();
    }

    // --- Part C: Windows Device Filtering & Targeted Dispatch ---
    function updateDispatchContext() {
        const el = $('mascot-dispatch-context');
        if (!el) return;
        const pack = state.selectedPack || state.packs.find(p => p.packId === state.selectedPackId);
        if (!pack) {
            el.textContent = '请先从上方素材库选择一个玩偶素材包，即可定向下发至已升级玩偶版的 Windows 设备';
            return;
        }
        el.textContent = `当前选中素材：「${pack.name}」(${pack.packId}) · 要求 Windows 客户端 ≥ ${pack.minClientVersion || DEFAULT_MIN_VERSION}`;
    }

    function assignmentMapByDevice() {
        const map = new Map();
        for (const item of state.assignments) {
            if (item && item.deviceId) map.set(item.deviceId, item);
        }
        return map;
    }

    function renderDevices() {
        const list = $('mascot-device-list');
        const summary = $('mascot-device-summary');
        if (!list) return;
        list.replaceChildren();

        const eligibleOnly = Boolean($('mascot-eligible-only')?.checked);
        const minVer = activeMinClientVersion();
        const assignMap = assignmentMapByDevice();

        const windowsDevices = state.devices.filter(isWindowsDevice);
        const enriched = windowsDevices.map(d => {
            const assign = assignMap.get(d.deviceId);
            const assignedPackId = d.assignedMascotPackId ?? assign?.packId ?? null;
            const assignedPackName = d.assignedMascotName ?? assign?.packName ??
                (assignedPackId ? (state.packs.find(p => p.packId === assignedPackId)?.name || assignedPackId) : null);
            return {
                ...d,
                eligible: isDeviceEligible(d, minVer),
                assignedPackId,
                assignedPackName
            };
        });

        const eligibleCount = enriched.filter(d => d.eligible).length;
        const hiddenCount = enriched.length - eligibleCount;
        const visible = eligibleOnly ? enriched.filter(d => d.eligible) : enriched;

        if (summary) {
            summary.textContent = eligibleOnly
                ? `符合条件 ${eligibleCount} 台` + (hiddenCount > 0 ? `（已隐藏 ${hiddenCount} 台未升级设备）` : '')
                : `共 ${enriched.length} 台 Windows 设备（其中 ${eligibleCount} 台已升级玩偶版）`;
        }

        if (!visible.length) {
            const msg = eligibleOnly && hiddenCount > 0
                ? `当前没有已升级至 ${minVer}+ 的 Windows 设备（另有 ${hiddenCount} 台旧版本设备已隐藏，可取消勾选上方筛选查看）。`
                : '没有匹配的 Windows 设备。';
            list.appendChild(node('p', msg, 'mascot-empty'));
            return;
        }

        const selectedId = state.selectedPackId;

        for (const device of visible) {
            const row = node('div', '', 'mascot-device-row' + (device.eligible ? '' : ' is-ineligible'));

            const main = node('div', '', 'mascot-device-main');
            const topLine = node('div', '', 'mascot-device-top');
            topLine.append(
                node('code', device.deviceId, 'mascot-device-code'),
                node('span', device.appVersion ? `v${device.appVersion.replace(/^v/i, '')}` : '版本未知',
                    'mascot-ver-pill' + (device.eligible ? ' is-eligible' : ' is-old'))
            );
            if (device.assignedPackId) {
                topLine.appendChild(node('span', `当前玩偶：${device.assignedPackName || device.assignedPackId}`, 'mascot-assigned-pill'));
            }
            if (!device.eligible) {
                topLine.appendChild(node('span', `需先升级至 ${minVer}+`, 'mascot-upgrade-pill'));
            }

            const subLine = node('small', `最近活跃：${formatStamp(device.lastSeenAt)}`, 'mascot-device-sub');
            main.append(topLine, subLine);

            const actions = node('div', '', 'mascot-device-actions');
            const isBusy = state.busyDevices.has(device.deviceId);

            if (!device.eligible) {
                const disabledBtn = node('button', '下发此玩偶', 'mascot-btn is-small');
                disabledBtn.type = 'button';
                disabledBtn.disabled = true;
                disabledBtn.title = `设备需先升级至 ${minVer}+`;
                actions.appendChild(disabledBtn);
            } else if (selectedId && device.assignedPackId === selectedId) {
                actions.appendChild(node('span', '当前已下发', 'mascot-status-pill is-active'));
                const revokeBtn = node('button', isBusy ? '处理中…' : '撤回', 'mascot-btn is-danger is-small');
                revokeBtn.type = 'button';
                revokeBtn.disabled = isBusy;
                revokeBtn.addEventListener('click', () => assignMascot(device.deviceId, null));
                actions.appendChild(revokeBtn);
            } else {
                const dispatchBtn = node('button', isBusy ? '处理中…' : '下发此玩偶', 'mascot-btn is-primary is-small');
                dispatchBtn.type = 'button';
                dispatchBtn.disabled = isBusy || !selectedId;
                if (!selectedId) dispatchBtn.title = '请先在上方选择一个玩偶素材包';
                dispatchBtn.addEventListener('click', () => assignMascot(device.deviceId, selectedId));
                actions.appendChild(dispatchBtn);

                if (device.assignedPackId) {
                    const revokeBtn = node('button', '撤回', 'mascot-btn is-danger is-small');
                    revokeBtn.type = 'button';
                    revokeBtn.disabled = isBusy;
                    revokeBtn.addEventListener('click', () => assignMascot(device.deviceId, null));
                    actions.appendChild(revokeBtn);
                }
            }

            row.append(main, actions);
            list.appendChild(row);
        }
    }

    function renderAssignments() {
        const list = $('mascot-assignments-list');
        const countEl = $('mascot-assignments-count');
        if (!list) return;
        list.replaceChildren();

        const items = state.assignments || [];
        if (countEl) countEl.textContent = String(items.length);

        if (!items.length) {
            list.appendChild(node('p', '暂无已下发记录', 'mascot-empty'));
            return;
        }

        for (const item of items) {
            const row = node('div', '', 'mascot-assignment-row');
            const info = node('div', '', 'mascot-assignment-info');

            const line1 = node('div', '', 'mascot-device-top');
            line1.append(
                node('code', item.deviceId, 'mascot-device-code'),
                node('span', item.packName || item.packId || '未知玩偶', 'mascot-assigned-pill')
            );
            if (item.appVersion) {
                line1.appendChild(node('span', `v${String(item.appVersion).replace(/^v/i, '')}`,
                    'mascot-ver-pill' + (item.eligible === false ? ' is-old' : ' is-eligible')));
            }
            if (item.eligible === false) {
                line1.appendChild(node('span', '客户端版本不满足', 'mascot-upgrade-pill'));
            }

            const metaParts = [`下发于 ${formatStamp(item.assignedAt)}`];
            if (item.lastSeenAt) metaParts.push(`最近活跃 ${formatStamp(item.lastSeenAt)}`);
            if (item.note) metaParts.push(`备注：${item.note}`);
            const line2 = node('small', metaParts.join(' · '), 'mascot-device-sub');
            info.append(line1, line2);

            const isBusy = state.busyDevices.has(item.deviceId);
            const revokeBtn = node('button', isBusy ? '处理中…' : '撤回', 'mascot-btn is-danger is-small');
            revokeBtn.type = 'button';
            revokeBtn.disabled = isBusy;
            revokeBtn.addEventListener('click', () => assignMascot(item.deviceId, null));

            row.append(info, revokeBtn);
            list.appendChild(row);
        }
    }

    async function loadDevices() {
        const rev = ++state.deviceRevision;
        const list = $('mascot-device-list');
        if (list && !state.devices.length) {
            list.replaceChildren(node('p', '正在读取 Windows 设备列表…', 'mascot-empty'));
        }
        const rawQuery = ($('mascot-device-query')?.value || '').trim().toUpperCase();
        const query = rawQuery || 'TC-W';
        const params = new URLSearchParams({ q: query, limit: '100' });
        try {
            const data = await request('devices?' + params.toString());
            if (rev !== state.deviceRevision) return;
            state.devices = Array.isArray(data.devices) ? data.devices : [];
            renderDevices();
        } catch (err) {
            if (rev !== state.deviceRevision) return;
            if (list) list.replaceChildren(node('p', err.message || '读取设备列表失败', 'mascot-empty'));
            notify(err.message || '读取 Windows 设备列表失败');
        }
    }

    async function assignMascot(deviceId, packId) {
        if (!deviceId || state.busyDevices.has(deviceId)) return;
        state.busyDevices.add(deviceId);
        renderDevices();
        renderAssignments();
        try {
            await request('mascots/assign', { deviceId, packId });
            if (packId) {
                const packName = state.packs.find(p => p.packId === packId)?.name || packId;
                notify(`已向 ${deviceId} 下发玩偶「${packName}」`);
            } else {
                notify(`已撤回 ${deviceId} 的桌面玩偶下发`);
            }
            await Promise.all([loadPacks(state.selectedPackId, { preserveAction: true }), loadDevices()]);
        } catch (err) {
            notify(err.message || (packId ? '下发玩偶失败' : '撤回下发失败'));
        } finally {
            state.busyDevices.delete(deviceId);
            renderDevices();
            renderAssignments();
        }
    }

    // --- Event Wiring ---
    function bindEvents() {
        buildManualPosePickers();

        $('mascot-refresh')?.addEventListener('click', () => {
            loadPacks(state.selectedPackId, { preserveAction: true });
            loadDevices();
        });

        $('mascot-upload-bundle-btn')?.addEventListener('click', () => {
            const input = $('mascot-bundle-input');
            if (!input) return;
            input.value = '';
            input.click();
        });

        $('mascot-bundle-input')?.addEventListener('change', event => {
            const file = event.target.files?.[0];
            if (file) handleBundleFile(file);
        });

        const dropzone = $('mascot-dropzone');
        if (dropzone) {
            dropzone.addEventListener('dragover', e => {
                e.preventDefault();
                dropzone.classList.add('is-dragover');
            });
            dropzone.addEventListener('dragleave', () => {
                dropzone.classList.remove('is-dragover');
            });
            dropzone.addEventListener('drop', e => {
                e.preventDefault();
                dropzone.classList.remove('is-dragover');
                const file = e.dataTransfer?.files?.[0];
                if (file) handleBundleFile(file);
            });
        }

        $('mascot-toggle-manual-btn')?.addEventListener('click', () => {
            const form = $('mascot-manual-form');
            if (form) setManualFormOpen(form.hidden);
        });

        $('mascot-manual-cancel')?.addEventListener('click', () => {
            resetManualForm();
            setManualFormOpen(false);
        });

        $('mascot-manual-form')?.addEventListener('submit', handleManualSubmit);

        for (const btn of document.querySelectorAll('[data-stage-bg]')) {
            btn.addEventListener('click', () => {
                state.stageBg = btn.dataset.stageBg === 'light' ? 'light' : 'dark';
                const stage = $('mascot-stage');
                if (stage) stage.dataset.bg = state.stageBg;
                for (const b of document.querySelectorAll('[data-stage-bg]')) {
                    b.classList.toggle('is-active', b.dataset.stageBg === state.stageBg);
                }
            });
        }

        for (const btn of document.querySelectorAll('#mascot-action-bar [data-mascot-action]')) {
            btn.addEventListener('click', () => {
                setStageAction(btn.dataset.mascotAction, { stopDemo: true });
            });
        }

        $('mascot-auto-demo')?.addEventListener('change', event => {
            if (event.target.checked) startAutoDemo();
            else stopAutoDemo();
        });

        $('mascot-sprite-btn')?.addEventListener('click', handlePokeMascot);

        $('mascot-scale-slider')?.addEventListener('input', event => {
            state.draftScale = clamp(Number(event.target.value), SCALE_MIN, SCALE_MAX);
            state.layoutDirty = true;
            applyStageGeometry();
            syncLayoutSliders();
        });

        $('mascot-offsety-slider')?.addEventListener('input', event => {
            const val = Math.round(clamp(Number(event.target.value), OFFSET_MIN, OFFSET_MAX));
            state.draftLayout.offsetY = val;
            applyOffsetYToAnchors(val);
            state.layoutDirty = true;
            applyStageGeometry();
            syncLayoutSliders();
        });

        $('mascot-offsetx-slider')?.addEventListener('input', event => {
            const val = Math.round(clamp(Number(event.target.value), OFFSET_MIN, OFFSET_MAX));
            state.draftLayout.offsetX = val;
            state.layoutDirty = true;
            applyStageGeometry();
            syncLayoutSliders();
        });

        $('mascot-save-layout')?.addEventListener('click', saveLayout);
        $('mascot-reset-layout')?.addEventListener('click', resetLayout);

        $('mascot-device-search-form')?.addEventListener('submit', event => {
            event.preventDefault();
            loadDevices();
        });

        $('mascot-eligible-only')?.addEventListener('change', renderDevices);
        $('mascot-devices-refresh')?.addEventListener('click', loadDevices);
    }

    bindEvents();

    function show(view) {
        if (view && view !== 'mascots') {
            state.activeView = false;
            stopAutoDemo();
            stopActionLoops();
            return;
        }
        state.activeView = true;
        loadPacks(state.selectedPackId);
        loadDevices();
    }

    function hide() {
        state.activeView = false;
        stopAutoDemo();
        stopActionLoops();
    }

    function clear() {
        state.generation++;
        state.packRevision++;
        state.detailRevision++;
        state.deviceRevision++;
        state.activeView = false;
        stopAutoDemo();
        stopActionLoops();
        state.packs = [];
        state.assignments = [];
        state.devices = [];
        state.selectedPackId = null;
        state.selectedPack = null;
        state.layoutDirty = false;
        state.busyDevices.clear();
        resetManualForm();
        setManualFormOpen(false);
        const queryInput = $('mascot-device-query');
        if (queryInput) queryInput.value = '';
        const eligibleCheck = $('mascot-eligible-only');
        if (eligibleCheck) eligibleCheck.checked = true;
        for (const id of ['mascot-pack-list', 'mascot-device-list', 'mascot-assignments-list']) {
            $(id)?.replaceChildren();
        }
        renderStageEmpty();
    }

    return { show, hide, clear };
})();
