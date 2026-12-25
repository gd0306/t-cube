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

    const EXTRA_ASSET_KEYS = ['dribble', 'dance', 'chase_run'];

    const ALLOWED_ANIMATION_KEYS = [
        'stand_idle',
        'chase_run',
        'dribble',
        'dance',
        'toss',
        'head_balance',
        'poke_giggle',
        'sleepy',
        'peek_edge'
    ];
    const ALLOWED_ANIMATION_SET = new Set(ALLOWED_ANIMATION_KEYS);

    const ALL_POSES = [...REQUIRED_POSES, ...OPTIONAL_POSES];
    const POSE_LABELS = {
        ...Object.fromEntries(ALL_POSES.map(p => [p.key, p.label])),
        dribble: '拍篮球',
        dance: '开心跳舞',
        chase_run: '侧身追击',
        toss: '抛接球',
        poke_giggle: '摸摸头'
    };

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
            dance_b: { cubeOffsetX: 0, cubeOffsetY: -0.48, mascotOffsetX: 0, mascotOffsetY: 0.42 },
            dribble: { cubeOffsetX: 0, cubeOffsetY: -0.36, mascotOffsetX: 0, mascotOffsetY: 0.42 },
            chase_run: { cubeOffsetX: 0, cubeOffsetY: -0.42, mascotOffsetX: 0, mascotOffsetY: 0.44 },
            dance: { cubeOffsetX: 0, cubeOffsetY: -0.42, mascotOffsetX: 0, mascotOffsetY: 0.42 },
            toss: { cubeOffsetX: 0, cubeOffsetY: -0.44, mascotOffsetX: 0, mascotOffsetY: 0.42 },
            poke_giggle: { cubeOffsetX: 0, cubeOffsetY: -0.44, mascotOffsetX: 0, mascotOffsetY: 0.42 }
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
        preloadedImages: [],
        animRafId: null,
        animClipKey: null,
        animFrameIndex: 0,
        autoDemoTimer: null,
        autoDemoStep: 0,
        sleepyTimer: null,
        heartTimer: null,
        tossResetTimer: null,
        tossReplayTimer: null,
        dribbleFallbackTimer: null,
        dribbleCrossoverTimer: null,
        dribbleSide: 1,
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
        const anchorKeys = new Set([...Object.keys(DEFAULT_LAYOUT.anchors), ...Object.keys(srcAnchors)]);
        for (const key of anchorKeys) {
            const def = DEFAULT_LAYOUT.anchors[key] || DEFAULT_LAYOUT.anchors.stand_idle;
            const raw = srcAnchors[key] && typeof srcAnchors[key] === 'object' ? srcAnchors[key] : {};
            anchors[key] = {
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
                invalid_animations: '多帧动画数据格式无效（fps 需为 1–24，每组 1–24 帧）',
                invalid_asset: '姿态或动画帧图片必须为有效的 PNG / WebP / JPEG base64 数据',
                invalid_asset_magic: '姿态或动画帧图片内容与声明的图像格式不符',
                asset_too_large: '单张图片超过 350 KiB 上限，请适当压缩后重试',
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
            const optionalAssetKeys = [...OPTIONAL_POSES.map(p => p.key), ...EXTRA_ASSET_KEYS];
            for (const poseKey of optionalAssetKeys) {
                if (rawAssets[poseKey] === undefined || rawAssets[poseKey] === null || rawAssets[poseKey] === '') {
                    continue;
                }
                const url = safeImageUrl(rawAssets[poseKey]);
                if (!url) {
                    throw new Error(`可选扩展姿态「${poseKey}」不是有效的 PNG/WebP/JPEG 图片数据`);
                }
                assets[poseKey] = url;
            }
            let animations;
            if (parsed.animations !== undefined && parsed.animations !== null) {
                if (typeof parsed.animations !== 'object' || Array.isArray(parsed.animations)) {
                    throw new Error('animations 字段必须是 JSON 对象');
                }
                const cleanedAnims = {};
                for (const [animKey, clip] of Object.entries(parsed.animations)) {
                    if (!ALLOWED_ANIMATION_SET.has(animKey)) {
                        throw new Error(`未识别的多帧动画键名：${animKey}`);
                    }
                    if (!clip || typeof clip !== 'object' || Array.isArray(clip)) {
                        throw new Error(`动画「${animKey}」格式无效`);
                    }
                    const fps = Number(clip.fps);
                    if (!Number.isFinite(fps) || fps < 1 || fps > 24) {
                        throw new Error(`动画「${animKey}」的 fps 必须在 1–24 之间`);
                    }
                    if (typeof clip.loop !== 'boolean') {
                        throw new Error(`动画「${animKey}」的 loop 必须为布尔值`);
                    }
                    if (!Array.isArray(clip.frames) || clip.frames.length < 1 || clip.frames.length > 24) {
                        throw new Error(`动画「${animKey}」的 frames 需包含 1–24 帧`);
                    }
                    const cleanedFrames = clip.frames.map((frame, idx) => {
                        const url = safeImageUrl(frame);
                        if (!url) throw new Error(`动画「${animKey}」第 ${idx + 1} 帧图片数据无效`);
                        return url;
                    });
                    cleanedAnims[animKey] = {
                        fps: Number.isInteger(fps) ? fps : fps,
                        loop: clip.loop,
                        frames: cleanedFrames
                    };
                }
                if (Object.keys(cleanedAnims).length > 0) {
                    animations = cleanedAnims;
                }
            }
            const layoutPayload = (parsed.layout && typeof parsed.layout === 'object' && !Array.isArray(parsed.layout))
                ? parsed.layout
                : cloneLayout(DEFAULT_LAYOUT);
            const payload = {
                schemaVersion: 1,
                packId,
                name,
                description: String(parsed.description || '').trim(),
                author: String(parsed.author || 'T-Cube Lab').trim(),
                version: String(parsed.version || '1.0.0').trim(),
                minClientVersion: String(parsed.minClientVersion || DEFAULT_MIN_VERSION).trim(),
                defaultScale: clamp(finiteOr(parsed.defaultScale, 1.0), 0.5, 1.8),
                layout: layoutPayload,
                assets
            };
            if (animations) {
                payload.animations = animations;
            }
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
            const animCount = Number(pack.animationCount || 0);
            const totalFrames = Number(pack.totalFrames || 0);
            if (animCount > 0) {
                const animBadge = node('span', `多帧动画 · ${animCount} 组`, 'mascot-badge-pill is-anim');
                if (totalFrames > 0) animBadge.title = `共 ${totalFrames} 帧 2D 序列动画`;
                badges.append(animBadge);
            }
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
        renderAssignments();

        const meta = state.packs.find(p => p.packId === packId);
        $('mascot-stage-title').textContent = meta ? `预览：${meta.name}` : '实时互动预览舞台';
        $('mascot-stage-meta').textContent = '正在加载姿态高清素材…';

        try {
            const data = await request(`mascots/${encodeURIComponent(packId)}`);
            if (rev !== state.detailRevision) return;
            const pack = data.pack || data;
            state.selectedPack = pack;
            preloadPackFrames(pack);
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

    // --- Part B: Interactive Live Preview Stage (Multi-Frame 2D Sprite Playback + Legacy Fallback) ---
    function preloadPackFrames(pack) {
        state.preloadedImages = [];
        if (!pack || typeof pack !== 'object') return;
        const urls = new Set();
        if (pack.assets && typeof pack.assets === 'object') {
            for (const url of Object.values(pack.assets)) {
                const safe = safeImageUrl(url);
                if (safe) urls.add(safe);
            }
        }
        if (pack.animations && typeof pack.animations === 'object') {
            for (const clip of Object.values(pack.animations)) {
                if (clip && Array.isArray(clip.frames)) {
                    for (const frame of clip.frames) {
                        const safe = safeImageUrl(frame);
                        if (safe) urls.add(safe);
                    }
                }
            }
        }
        for (const src of urls) {
            const img = new Image();
            img.decoding = 'async';
            img.src = src;
            state.preloadedImages.push(img);
        }
    }

    function getPackAnimationStats(pack) {
        if (!pack) return { animCount: 0, totalFrames: 0 };
        if (pack.animations && typeof pack.animations === 'object') {
            const entries = Object.values(pack.animations).filter(
                clip => clip && Array.isArray(clip.frames) && clip.frames.length > 0
            );
            const totalFrames = entries.reduce((sum, clip) => sum + clip.frames.length, 0);
            return { animCount: entries.length, totalFrames };
        }
        return {
            animCount: Number(pack.animationCount || 0),
            totalFrames: Number(pack.totalFrames || 0)
        };
    }

    function getPackAnimation(clipKey) {
        const anims = state.selectedPack?.animations;
        if (!anims || typeof anims !== 'object') return null;
        const clip = anims[clipKey];
        if (!clip || typeof clip !== 'object' || !Array.isArray(clip.frames) || clip.frames.length === 0) {
            return null;
        }
        const frames = clip.frames.map(safeImageUrl).filter(Boolean);
        if (!frames.length) return null;
        return {
            fps: clamp(finiteOr(clip.fps, 6), 1, 24),
            loop: clip.loop !== false,
            frames
        };
    }

    function stopSpriteAnimation() {
        if (state.animRafId !== null) {
            cancelAnimationFrame(state.animRafId);
            state.animRafId = null;
        }
        state.animClipKey = null;
        state.animFrameIndex = 0;
    }

    function startSpriteAnimation(clipKey, { onFrame } = {}) {
        stopSpriteAnimation();
        const clip = getPackAnimation(clipKey);
        const img = $('mascot-sprite-img');
        if (!clip || !img || !state.selectedPack) return false;

        const expectedPackId = state.selectedPack.packId;
        const frameDurationMs = 1000 / clip.fps;
        state.animClipKey = clipKey;
        state.animFrameIndex = 0;
        let tickCount = 0;

        img.src = clip.frames[0];
        img.alt = `${state.selectedPack.name || '玩偶'} · ${POSE_LABELS[clipKey] || clipKey}`;
        if (onFrame) onFrame(0, clip.frames.length, tickCount);

        if (clip.frames.length === 1) {
            return true;
        }

        let lastTime = performance.now();
        let accumulator = 0;

        const step = (now) => {
            if (
                !state.activeView ||
                !state.selectedPack ||
                state.selectedPack.packId !== expectedPackId ||
                state.animClipKey !== clipKey
            ) {
                state.animRafId = null;
                return;
            }
            const delta = Math.min(250, Math.max(0, now - lastTime));
            lastTime = now;
            accumulator += delta;

            let advanced = false;
            while (accumulator >= frameDurationMs) {
                accumulator -= frameDurationMs;
                if (state.animFrameIndex + 1 < clip.frames.length) {
                    state.animFrameIndex++;
                    tickCount++;
                    advanced = true;
                } else if (clip.loop) {
                    state.animFrameIndex = 0;
                    tickCount++;
                    advanced = true;
                } else {
                    state.animRafId = null;
                    return;
                }
            }

            if (advanced) {
                const nextSrc = clip.frames[state.animFrameIndex];
                if (nextSrc && img.src !== nextSrc) {
                    img.src = nextSrc;
                }
                if (onFrame) onFrame(state.animFrameIndex, clip.frames.length, tickCount);
            }
            state.animRafId = requestAnimationFrame(step);
        };

        state.animRafId = requestAnimationFrame(step);
        return true;
    }

    function resetDribbleCubeVars(rig) {
        if (!rig) return;
        rig.style.removeProperty('--dribble-cube-x');
        rig.style.removeProperty('--dribble-cube-y');
        rig.style.removeProperty('--dribble-cube-sx');
        rig.style.removeProperty('--dribble-cube-sy');
        rig.style.removeProperty('--dribble-cube-rot');
    }

    function stopActionLoops() {
        stopSpriteAnimation();
        clearInterval(state.sleepyTimer);
        state.sleepyTimer = null;
        clearInterval(state.heartTimer);
        state.heartTimer = null;
        clearTimeout(state.tossResetTimer);
        state.tossResetTimer = null;
        clearTimeout(state.tossReplayTimer);
        state.tossReplayTimer = null;
        clearInterval(state.dribbleFallbackTimer);
        state.dribbleFallbackTimer = null;
        clearTimeout(state.dribbleCrossoverTimer);
        state.dribbleCrossoverTimer = null;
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
        const rig = $('mascot-stage-rig');
        resetDribbleCubeVars(rig);
        $('mascot-sprite-flip')?.classList.remove('is-flipped');
        rig?.classList.remove(
            'is-multiframe',
            'is-standing', 'is-blinking', 'is-dancing', 'is-dance-spin',
            'is-dribbling', 'is-dribble-crossover',
            'is-chasing', 'is-chase-right', 'is-chase-catch-right', 'is-chase-left', 'is-chase-catch-left',
            'is-tossing', 'is-balancing', 'is-happy', 'is-sleepy', 'is-peeking', 'is-cradle', 'is-poked'
        );
    }

    function renderStageEmpty() {
        stopAutoDemo();
        stopActionLoops();
        state.preloadedImages = [];
        $('mascot-stage-title').textContent = '实时互动预览舞台';
        const animBadge = $('mascot-stage-anim-badge');
        if (animBadge) {
            animBadge.hidden = true;
            animBadge.textContent = '';
        }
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
        const { animCount, totalFrames } = getPackAnimationStats(pack);
        const animBadge = $('mascot-stage-anim-badge');
        if (animBadge) {
            if (animCount > 0) {
                animBadge.textContent = `多帧动画 · ${animCount} 组动作`;
                animBadge.title = totalFrames > 0 ? `共 ${totalFrames} 帧 2D 序列动画` : '';
                animBadge.hidden = false;
            } else {
                animBadge.hidden = true;
                animBadge.textContent = '';
            }
        }
        const poseCount = pack.assets && typeof pack.assets === 'object' ? Object.keys(pack.assets).length : 0;
        const parts = [pack.packId, `v${pack.version || '1.0.0'}`];
        if (animCount > 0) {
            parts.push(`${animCount} 组动画 (${totalFrames} 帧)`);
        } else if (poseCount) {
            parts.push(`${poseCount} 姿态`);
        }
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
        if (poseKey === 'dribble') {
            return safeImageUrl(assets.dribble) ||
                safeImageUrl(assets.hold_happy) ||
                safeImageUrl(assets.cradle_up) ||
                getAssetForPose('stand_idle');
        }
        if (poseKey === 'chase_run' || poseKey === 'run_right') {
            return safeImageUrl(assets.chase_run) ||
                safeImageUrl(assets.run_right) ||
                safeImageUrl(assets.cradle_up) ||
                safeImageUrl(assets.hold_idle) ||
                safeImageUrl(state.selectedPack?.previewDataUrl);
        }
        if (poseKey === 'dance' || poseKey === 'dance_a') {
            return safeImageUrl(assets.dance) ||
                safeImageUrl(assets.dance_a) ||
                safeImageUrl(assets.dance_b) ||
                safeImageUrl(assets.hold_happy) ||
                safeImageUrl(assets.cradle_up) ||
                safeImageUrl(state.selectedPack?.previewDataUrl);
        }
        if (poseKey === 'dance_b') {
            return safeImageUrl(assets.dance_b) ||
                safeImageUrl(assets.dance) ||
                safeImageUrl(assets.dance_a) ||
                safeImageUrl(assets.cradle_up) ||
                safeImageUrl(assets.hold_happy) ||
                safeImageUrl(state.selectedPack?.previewDataUrl);
        }
        if (poseKey === 'toss') {
            return safeImageUrl(assets.cradle_up) ||
                safeImageUrl(assets.hold_happy) ||
                getAssetForPose('stand_idle');
        }
        if (poseKey === 'poke_giggle') {
            return safeImageUrl(assets.hold_happy) ||
                safeImageUrl(assets.cradle_up) ||
                getAssetForPose('stand_idle');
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
        const anchor = state.draftLayout.anchors[poseKey] || DEFAULT_LAYOUT.anchors[poseKey] || DEFAULT_LAYOUT.anchors.stand_idle;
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

        if (!state.animClipKey) {
            setSpritePose(poseKey);
        }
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
        spawnParticles('note', 3);

        const playedMulti = startSpriteAnimation('dance', {
            onFrame: (frameIdx, _total, tickCount) => {
                if (tickCount > 0 && tickCount % 4 === 0) {
                    spawnParticles('note', 2);
                }
                if (tickCount > 0 && tickCount % 8 === 0) {
                    spawnParticles('sparkle', 3);
                }
            }
        });
        if (playedMulti) {
            rig?.classList.add('is-multiframe');
            return;
        }

        setSpritePose('dance_a');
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

    function startDribbleLoop() {
        const rig = $('mascot-stage-rig');
        const flipEl = $('mascot-sprite-flip');
        if (!rig) return;

        state.dribbleSide = 1; // +1 = right hand, -1 = left hand (mirrored)
        flipEl?.classList.remove('is-flipped');
        rig.classList.add('is-dribbling');

        const bouncePhases = [
            { y: 66, sx: 1.00, sy: 1.00, rot: 0 },   // hand high catching rebound
            { y: 92, sx: 0.94, sy: 1.07, rot: 18 },  // pushing cube downward
            { y: 118, sx: 1.15, sy: 0.85, rot: 36 }, // floor impact squash!
            { y: 84, sx: 0.96, sy: 1.05, rot: 14 }   // rebounding up to hand
        ];

        const applyDribbleFrame = (frameIdx, tickCount) => {
            // Crossover every 16 frames (4 full bounces per hand -> ~1.67s at 9.6 fps)
            if (tickCount > 0 && tickCount % 16 === 0) {
                state.dribbleSide = -state.dribbleSide;
                flipEl?.classList.toggle('is-flipped', state.dribbleSide < 0);
                rig.classList.add('is-dribble-crossover');
                spawnParticles('sparkle', 2, { xPct: state.dribbleSide > 0 ? 64 : 36 });
                clearTimeout(state.dribbleCrossoverTimer);
                state.dribbleCrossoverTimer = setTimeout(() => {
                    rig.classList.remove('is-dribble-crossover');
                }, 240);
            }
            const phase = bouncePhases[frameIdx % bouncePhases.length];
            const side = state.dribbleSide;
            rig.style.setProperty('--dribble-cube-x', `${side * 56}px`);
            rig.style.setProperty('--dribble-cube-y', `${phase.y}px`);
            rig.style.setProperty('--dribble-cube-sx', String(phase.sx));
            rig.style.setProperty('--dribble-cube-sy', String(phase.sy));
            rig.style.setProperty('--dribble-cube-rot', `${side * phase.rot}deg`);

            if (frameIdx % bouncePhases.length === 2 && tickCount % 4 === 2) {
                spawnParticles('dust', 1, {
                    xPct: side > 0 ? 66 : 34,
                    dir: side > 0 ? 'right' : 'left'
                });
            }
        };

        const playedMulti = startSpriteAnimation('dribble', {
            onFrame: (frameIdx, _total, tickCount) => applyDribbleFrame(frameIdx, tickCount)
        });
        if (playedMulti) {
            rig.classList.add('is-multiframe');
            return;
        }

        // Legacy single-frame fallback
        setSpritePose('dribble');
        let fallbackTick = 0;
        applyDribbleFrame(0, 0);
        state.dribbleFallbackTimer = setInterval(() => {
            if (!state.activeView || state.activeAction !== 'dribble' || !state.selectedPack) {
                clearInterval(state.dribbleFallbackTimer);
                state.dribbleFallbackTimer = null;
                return;
            }
            fallbackTick++;
            applyDribbleFrame(fallbackTick % 4, fallbackTick);
        }, Math.round(1000 / 9.6));
    }

    function startChaseLoop() {
        const rig = $('mascot-stage-rig');
        const flipEl = $('mascot-sprite-flip');
        if (!rig) return;

        const hasMultiRun = Boolean(getPackAnimation('chase_run'));
        if (hasMultiRun) rig.classList.add('is-multiframe');

        const clearChaseClasses = () => {
            rig.classList.remove('is-chase-right', 'is-chase-catch-right', 'is-chase-left', 'is-chase-catch-left');
        };

        const playRunSprite = () => {
            if (!startSpriteAnimation('chase_run')) {
                setSpritePose('run_right');
            }
        };

        const playCatchSprite = () => {
            if (!startSpriteAnimation('poke_giggle')) {
                setSpritePose('hold_happy');
            }
        };

        const runCycle = () => {
            if (!state.activeView || state.activeAction !== 'chase_run' || !state.selectedPack) return;

            // Phase 1: Cube slides right, mascot sprints right with side-profile run cycle
            clearChaseClasses();
            flipEl?.classList.remove('is-flipped');
            playRunSprite();
            rig.classList.add('is-chase-right');
            spawnParticles('dust', 2, { xPct: 42, dir: 'left' });
            state.chaseTimers.push(setTimeout(() => {
                if (state.activeAction === 'chase_run') spawnParticles('dust', 2, { xPct: 56, dir: 'left' });
            }, 340));

            // Phase 2: Happy catch on the right
            state.chaseTimers.push(setTimeout(() => {
                if (!state.activeView || state.activeAction !== 'chase_run') return;
                clearChaseClasses();
                playCatchSprite();
                rig.classList.add('is-chase-catch-right');
                spawnParticles('heart', 3, { xPct: 72 });
                spawnParticles('sparkle', 2, { xPct: 72 });
            }, 1050));

            // Phase 3: Cube darts left, mascot mirrors horizontally (scaleX(-1)) and sprints left
            state.chaseTimers.push(setTimeout(() => {
                if (!state.activeView || state.activeAction !== 'chase_run') return;
                clearChaseClasses();
                flipEl?.classList.add('is-flipped');
                playRunSprite();
                rig.classList.add('is-chase-left');
                spawnParticles('dust', 2, { xPct: 60, dir: 'right' });
                state.chaseTimers.push(setTimeout(() => {
                    if (state.activeAction === 'chase_run') spawnParticles('dust', 2, { xPct: 44, dir: 'right' });
                }, 340));
            }, 1850));

            // Phase 4: Happy catch on the left
            state.chaseTimers.push(setTimeout(() => {
                if (!state.activeView || state.activeAction !== 'chase_run') return;
                clearChaseClasses();
                flipEl?.classList.remove('is-flipped');
                playCatchSprite();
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
        clearTimeout(state.tossReplayTimer);

        const playedMulti = startSpriteAnimation('toss');
        if (playedMulti) rig.classList.add('is-multiframe');
        else setSpritePose('toss');

        rig.classList.remove('is-tossing');
        void rig.offsetWidth;
        rig.classList.add('is-tossing');
        spawnParticles('sparkle', 7);

        state.tossResetTimer = setTimeout(() => {
            rig.classList.remove('is-tossing');
        }, 1250);

        state.tossReplayTimer = setTimeout(() => {
            if (state.activeView && state.activeAction === 'toss' && state.selectedPack) {
                triggerTossAnimation();
            }
        }, 2400);
    }

    function startHeartLoop() {
        spawnParticles('heart', 6);
        state.heartTimer = setInterval(() => {
            if (!state.activeView || state.activeAction !== 'poke_giggle') {
                clearInterval(state.heartTimer);
                state.heartTimer = null;
                return;
            }
            spawnParticles('heart', 3);
        }, 1450);
    }

    function normalizeActionKey(rawAction) {
        if (rawAction === 'chase') return 'chase_run';
        if (rawAction === 'hold_happy') return 'poke_giggle';
        return rawAction || 'stand_idle';
    }

    function setStageAction(rawAction, { stopDemo = true, badgeOverride = '' } = {}) {
        if (stopDemo) stopAutoDemo();
        stopActionLoops();
        $('mascot-particles')?.replaceChildren();

        const action = normalizeActionKey(rawAction);
        const stage = $('mascot-stage');
        const rig = $('mascot-stage-rig');

        state.activeAction = action;
        const poseMap = {
            stand_idle: 'stand_idle',
            dribble: 'dribble',
            chase_run: 'chase_run',
            dance: 'dance',
            toss: 'toss',
            head_balance: 'head_balance',
            poke_giggle: 'poke_giggle',
            sleepy: 'sleepy',
            peek_edge: 'peek_edge',
            cradle_up: 'cradle_up',
            hold_idle: 'hold_idle'
        };
        const clip = getPackAnimation(action);
        const clipTag = clip ? ` · ${clip.frames.length}帧 ${clip.fps}fps` : '';
        const hasBlink = Boolean(safeImageUrl(state.selectedPack?.assets?.stand_blink));
        const badgeMap = {
            stand_idle: clip ? `😌 放松眨眼${clipTag}` : (hasBlink ? '😌 放松待机 · 自然眨眼' : '😌 放松待机'),
            dribble: `🏀 拍篮球 · 换手运球${clipTag}`,
            chase_run: `🏃 侧身追击${clipTag}`,
            dance: `💃 开心跳舞${clipTag}`,
            toss: `🤹 抛接球${clipTag}`,
            head_balance: `🍊 顶头平衡${clipTag}`,
            poke_giggle: `💕 摸摸头 · 开心 ♥${clipTag}`,
            sleepy: `💤 打瞌睡 · Zzz${clipTag}`,
            peek_edge: `👀 贴边探头${clipTag}`,
            cradle_up: '双手托举',
            hold_idle: '默认待机'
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
            if (startSpriteAnimation('stand_idle')) {
                rig.classList.add('is-multiframe');
            } else {
                startBlinkLoop();
            }
        } else if (action === 'dribble') {
            startDribbleLoop();
        } else if (action === 'chase_run') {
            startChaseLoop();
        } else if (action === 'dance') {
            rig.classList.add('is-dancing');
            startDanceLoop();
        } else if (action === 'toss') {
            triggerTossAnimation();
        } else if (action === 'head_balance') {
            rig.classList.add('is-balancing');
            if (startSpriteAnimation('head_balance')) {
                rig.classList.add('is-multiframe');
            }
            spawnParticles('sparkle', 3);
        } else if (action === 'poke_giggle') {
            rig.classList.add('is-happy');
            if (startSpriteAnimation('poke_giggle')) {
                rig.classList.add('is-multiframe');
            }
            startHeartLoop();
        } else if (action === 'sleepy') {
            rig.classList.add('is-sleepy');
            if (startSpriteAnimation('sleepy')) {
                rig.classList.add('is-multiframe');
            }
            startSleepyBubbles();
        } else if (action === 'peek_edge') {
            rig.classList.add('is-peeking');
            if (startSpriteAnimation('peek_edge')) {
                rig.classList.add('is-multiframe');
            }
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
        const sequence = ['stand_idle', 'dribble', 'chase_run', 'dance', 'toss', 'head_balance', 'poke_giggle'];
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
        state.autoDemoTimer = setInterval(runStep, 4400);
    }

    function handlePokeMascot() {
        if (!state.selectedPack) return;
        const pokeActions = [
            { action: 'poke_giggle', label: '戳一戳 · 💕 摸摸头冒爱心 ♥' },
            { action: 'dribble', label: '戳一戳 · 🏀 换手拍篮球！' },
            { action: 'dance', label: '戳一戳 · 💃 开心跳舞 ♫' },
            { action: 'toss', label: '戳一戳 · 🤹 抛接杂技 ✦' },
            { action: 'chase_run', label: '戳一戳 · 🏃 侧身追击！' },
            { action: 'head_balance', label: '戳一戳 · 🍊 顶头平衡！' }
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
        const anchorKeys = new Set([...Object.keys(DEFAULT_LAYOUT.anchors), ...Object.keys(state.draftLayout.anchors || {})]);
        for (const key of anchorKeys) {
            const def = DEFAULT_LAYOUT.anchors[key] || DEFAULT_LAYOUT.anchors.stand_idle;
            if (!state.draftLayout.anchors[key]) {
                state.draftLayout.anchors[key] = { ...def };
            }
            // Negative offsetY => closer / more overlap (cubeOffsetY moves closer to 0)
            // Positive offsetY => further apart (cubeOffsetY moves more negative)
            const nextCubeOffsetY = clamp(def.cubeOffsetY - (offsetY / OFFSET_MAX) * 0.16, -0.80, 0.00);
            state.draftLayout.anchors[key].cubeOffsetY = Number(nextCubeOffsetY.toFixed(3));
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
            el.textContent = '请先从上方素材库选择一个玩偶素材包，即可追加下发至已升级玩偶版的 Windows 设备（支持同设备多玩偶共存）';
            return;
        }
        el.textContent = `当前选中素材：「${pack.name}」(${pack.packId}) · 要求 Windows 客户端 ≥ ${pack.minClientVersion || DEFAULT_MIN_VERSION} · 追加下发将保留该设备已有玩偶`;
    }

    function assignmentsByDevice() {
        const map = new Map();
        for (const item of state.assignments) {
            if (!item || !item.deviceId || !item.packId) continue;
            const list = map.get(item.deviceId) || [];
            list.push({
                packId: item.packId,
                packName: item.packName || state.packs.find(p => p.packId === item.packId)?.name || item.packId,
                assignedAt: item.assignedAt || ''
            });
            map.set(item.deviceId, list);
        }
        return map;
    }

    function resolveDeviceAssignedMascots(device, assignMap) {
        if (Array.isArray(device.assignedMascots)) {
            return device.assignedMascots
                .filter(item => item && item.packId)
                .map(item => ({
                    packId: item.packId,
                    packName: item.packName || state.packs.find(p => p.packId === item.packId)?.name || item.packId,
                    assignedAt: item.assignedAt || ''
                }));
        }
        const fromAssignments = assignMap.get(device.deviceId);
        if (fromAssignments && fromAssignments.length) return fromAssignments;
        if (device.assignedMascotPackId) {
            return [{
                packId: device.assignedMascotPackId,
                packName: device.assignedMascotName || state.packs.find(p => p.packId === device.assignedMascotPackId)?.name || device.assignedMascotPackId,
                assignedAt: ''
            }];
        }
        return [];
    }

    function renderDevices() {
        const list = $('mascot-device-list');
        const summary = $('mascot-device-summary');
        if (!list) return;
        list.replaceChildren();

        const eligibleOnly = Boolean($('mascot-eligible-only')?.checked);
        const minVer = activeMinClientVersion();
        const assignMap = assignmentsByDevice();

        const windowsDevices = state.devices.filter(isWindowsDevice);
        const enriched = windowsDevices.map(d => {
            const assignedMascots = resolveDeviceAssignedMascots(d, assignMap);
            return {
                ...d,
                eligible: isDeviceEligible(d, minVer),
                assignedMascots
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
            if (!device.eligible) {
                topLine.appendChild(node('span', `需先升级至 ${minVer}+`, 'mascot-upgrade-pill'));
            }

            main.appendChild(topLine);

            if (device.assignedMascots.length > 0) {
                const chipsWrap = node('div', '', 'mascot-owned-chips');
                chipsWrap.appendChild(node('span', `已拥有 (${device.assignedMascots.length})：`, 'mascot-owned-label'));
                for (const owned of device.assignedMascots) {
                    const isCurrent = Boolean(selectedId && owned.packId === selectedId);
                    const chip = node(
                        'span',
                        owned.packName || owned.packId,
                        'mascot-owned-chip' + (isCurrent ? ' is-current' : '')
                    );
                    chip.title = owned.assignedAt
                        ? `${owned.packId} · 下发于 ${formatStamp(owned.assignedAt)}`
                        : owned.packId;
                    chipsWrap.appendChild(chip);
                }
                main.appendChild(chipsWrap);
            }

            const subLine = node('small', `最近活跃：${formatStamp(device.lastSeenAt)}`, 'mascot-device-sub');
            main.appendChild(subLine);

            const actions = node('div', '', 'mascot-device-actions');
            const isBusy = state.busyDevices.has(device.deviceId);
            const hasSelected = Boolean(selectedId && device.assignedMascots.some(m => m.packId === selectedId));

            if (!device.eligible) {
                const disabledBtn = node('button', '追加下发', 'mascot-btn is-small');
                disabledBtn.type = 'button';
                disabledBtn.disabled = true;
                disabledBtn.title = `设备需先升级至 ${minVer}+`;
                actions.appendChild(disabledBtn);
            } else if (hasSelected) {
                actions.appendChild(node('span', '已下发此玩偶', 'mascot-status-pill is-active'));
                const revokeBtn = node('button', isBusy ? '处理中…' : '撤回此玩偶', 'mascot-btn is-danger is-small');
                revokeBtn.type = 'button';
                revokeBtn.disabled = isBusy;
                revokeBtn.addEventListener('click', () => revokeMascot(device.deviceId, selectedId));
                actions.appendChild(revokeBtn);
            } else {
                const dispatchBtn = node('button', isBusy ? '处理中…' : '追加下发', 'mascot-btn is-primary is-small');
                dispatchBtn.type = 'button';
                dispatchBtn.disabled = isBusy || !selectedId;
                if (!selectedId) dispatchBtn.title = '请先在上方选择一个玩偶素材包';
                dispatchBtn.addEventListener('click', () => assignMascot(device.deviceId, selectedId));
                actions.appendChild(dispatchBtn);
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
                node(
                    'span',
                    item.packName || item.packId || '未知玩偶',
                    'mascot-assigned-pill' + (state.selectedPackId && item.packId === state.selectedPackId ? ' is-current' : '')
                )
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
            revokeBtn.addEventListener('click', () => revokeMascot(item.deviceId, item.packId));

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
        if (!deviceId || !packId || state.busyDevices.has(deviceId)) return;
        state.busyDevices.add(deviceId);
        renderDevices();
        renderAssignments();
        try {
            await request('mascots/assign', { deviceId, packId });
            const packName = state.packs.find(p => p.packId === packId)?.name || packId;
            notify(`已向 ${deviceId} 追加下发玩偶「${packName}」（原有玩偶保持不变）`);
            await Promise.all([loadPacks(state.selectedPackId, { preserveAction: true }), loadDevices()]);
        } catch (err) {
            notify(err.message || '下发玩偶失败');
        } finally {
            state.busyDevices.delete(deviceId);
            renderDevices();
            renderAssignments();
        }
    }

    async function revokeMascot(deviceId, revokePackId) {
        if (!deviceId || state.busyDevices.has(deviceId)) return;
        state.busyDevices.add(deviceId);
        renderDevices();
        renderAssignments();
        try {
            const payload = revokePackId
                ? { deviceId, packId: null, revokePackId }
                : { deviceId, packId: null };
            await request('mascots/assign', payload);
            if (revokePackId) {
                const packName = state.packs.find(p => p.packId === revokePackId)?.name || revokePackId;
                notify(`已从 ${deviceId} 撤回玩偶「${packName}」（其他玩偶不受影响）`);
            } else {
                notify(`已撤回 ${deviceId} 的桌面玩偶下发`);
            }
            await Promise.all([loadPacks(state.selectedPackId, { preserveAction: true }), loadDevices()]);
        } catch (err) {
            notify(err.message || '撤回下发失败');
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
