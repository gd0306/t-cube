import type { CollectibleBridge } from '../shared/collectibles';
import type { LifecycleBridge, LifecycleState } from '../shared/maintenance';
import type { ReleaseGuideBridge } from '../shared/release-guide';
export function renderLifecycle(content: HTMLElement) {
    const bridge = window.tcube as unknown as LifecycleBridge & Partial<CollectibleBridge> & Partial<ReleaseGuideBridge>;
    const root = document.createElement('section'), heading = document.createElement('h2'), status = document.createElement('p'), version = document.createElement('p');
    heading.textContent = '启动与更新'; root.append(heading, version);
    const login = document.createElement('input'), automatic = document.createElement('input'); login.type = automatic.type = 'checkbox';
    function row(text: string, input: HTMLInputElement) { const label = document.createElement('label'); label.className = 'row'; label.append(document.createTextNode(text), input); return label; }
    const automaticRow = row('自动检查已签名更新（默认关闭）', automatic);
    const progress = document.createElement('progress');
    progress.max = 100;
    progress.value = 0;
    progress.hidden = true;
    progress.style.width = '100%';
    progress.style.margin = '6px 0';
    root.append(row('登录 Windows 时启动', login), automaticRow, progress, status);
    const check = document.createElement('button'), install = document.createElement('button'), release = document.createElement('button'), guide = document.createElement('button');
    for (const button of [check, install, release, guide]) button.type = 'button';
    check.textContent = '检查更新'; install.textContent = '重启并安装更新'; release.textContent = '打开发布页面'; guide.textContent = '查看本版新功能';
    root.append(check, install, release, guide);

    const identitySection = document.createElement('div');
    identitySection.className = 'device-identity-card';
    const identityTitle = document.createElement('h3');
    identityTitle.className = 'device-identity-title';
    identityTitle.textContent = '设备标识';
    const identityRow = document.createElement('div');
    identityRow.className = 'device-identity-row';
    const identityCode = document.createElement('code');
    identityCode.className = 'device-identity-code';
    identityCode.textContent = '正在读取…';
    const identityActions = document.createElement('div');
    identityActions.className = 'device-identity-actions';
    const copyIdBtn = document.createElement('button');
    copyIdBtn.type = 'button';
    copyIdBtn.className = 'device-identity-copy-btn';
    copyIdBtn.textContent = '复制标识码';
    copyIdBtn.disabled = true;

    const copyFeedback = document.createElement('span');
    copyFeedback.className = 'device-identity-feedback';
    copyFeedback.setAttribute('role', 'status');
    copyFeedback.setAttribute('aria-live', 'polite');
    copyFeedback.hidden = true;

    const helpWrap = document.createElement('div');
    helpWrap.className = 'device-identity-help-wrap';
    const helpBtn = document.createElement('button');
    helpBtn.type = 'button';
    helpBtn.className = 'device-identity-help-btn';
    helpBtn.textContent = '?';
    helpBtn.title = '查看设备标识码说明';
    helpBtn.setAttribute('aria-label', '设备标识码功能说明');
    helpBtn.setAttribute('aria-expanded', 'false');

    const helpPopover = document.createElement('div');
    helpPopover.className = 'device-identity-popover';
    helpPopover.setAttribute('role', 'dialog');
    helpPopover.setAttribute('aria-label', '设备标识码说明');
    helpPopover.hidden = true;
    const helpHeading = document.createElement('strong');
    helpHeading.className = 'device-identity-popover-title';
    helpHeading.textContent = '设备标识码说明';
    const helpList = document.createElement('ul');
    helpList.className = 'device-identity-popover-list';
    for (const item of [
        '本机硬件唯一标识，重新下载或重装后保持不变',
        '定向领取星穹祈愿机会与活动权益',
        '支持后续限量主题发放、问题排查与专属功能体验',
        '仅通过单向哈希生成，不上传原始硬件信息',
    ]) {
        const li = document.createElement('li');
        li.textContent = item;
        helpList.append(li);
    }
    helpPopover.append(helpHeading, helpList);
    helpWrap.append(helpBtn, helpPopover);

    identityActions.append(copyFeedback, copyIdBtn, helpWrap);
    identityRow.append(identityCode, identityActions);
    identitySection.append(identityTitle, identityRow);
    root.append(identitySection);

    content.append(root);

    let currentDeviceId = '';
    let copyResetTimer: ReturnType<typeof setTimeout> | null = null;
    function setHelpOpen(open: boolean) {
        if (open) {
            const btnRect = helpBtn.getBoundingClientRect();
            const spaceBelow = window.innerHeight - btnRect.bottom;
            const spaceAbove = btnRect.top;
            helpPopover.dataset.placement = spaceBelow < 180 && spaceAbove > spaceBelow ? 'top' : 'bottom';
        }
        helpPopover.hidden = !open;
        helpBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    helpBtn.onclick = event => {
        event.stopPropagation();
        setHelpOpen(Boolean(helpPopover.hidden));
    };
    const onOutsideClick = (event: MouseEvent) => {
        if (!helpPopover.hidden && !helpWrap.contains(event.target as Node)) {
            setHelpOpen(false);
        }
    };
    const onEscapeKey = (event: KeyboardEvent) => {
        if (event.key === 'Escape' && !helpPopover.hidden) {
            setHelpOpen(false);
        }
    };
    document.addEventListener('click', onOutsideClick);
    document.addEventListener('keydown', onEscapeKey);

    function showCopyFeedback(kind: 'ok' | 'error', message: string, durationMs: number) {
        if (copyResetTimer !== null) clearTimeout(copyResetTimer);
        copyIdBtn.classList.toggle('copied', kind === 'ok');
        copyIdBtn.textContent = kind === 'ok' ? '✓ 已复制' : '复制标识码';
        copyFeedback.className = `device-identity-feedback ${kind}`;
        copyFeedback.textContent = message;
        copyFeedback.hidden = false;
        copyResetTimer = setTimeout(() => {
            copyIdBtn.classList.remove('copied');
            copyIdBtn.textContent = '复制标识码';
            copyFeedback.hidden = true;
            copyFeedback.textContent = '';
            copyFeedback.className = 'device-identity-feedback';
            copyResetTimer = null;
        }, durationMs);
    }

    async function copyDeviceIdText(text: string): Promise<void> {
        if (bridge.copyDeviceId) {
            await bridge.copyDeviceId();
            return;
        }
        if (navigator.clipboard?.writeText) {
            try {
                await navigator.clipboard.writeText(text);
                return;
            } catch {
                // Fall through to legacy selection copy when clipboard API is denied.
            }
        }
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        textarea.style.pointerEvents = 'none';
        document.body.append(textarea);
        try {
            textarea.select();
            const ok = typeof document.execCommand === 'function' && document.execCommand('copy');
            if (!ok) throw new Error('复制失败');
        } finally {
            textarea.remove();
        }
    }

    copyIdBtn.onclick = () => {
        if (!currentDeviceId) return;
        void copyDeviceIdText(currentDeviceId)
            .then(() => {
                showCopyFeedback('ok', '已复制到剪贴板', 2400);
            })
            .catch(() => {
                showCopyFeedback('error', '复制失败，请手动选中复制', 3500);
            });
    };
    if (bridge.getCollectibles) {
        void bridge.getCollectibles().then(snap => {
            if (snap.deviceId) {
                currentDeviceId = snap.deviceId;
                identityCode.textContent = currentDeviceId;
                copyIdBtn.disabled = false;
            } else {
                identityCode.textContent = '暂不可用';
            }
        }).catch(() => {
            identityCode.textContent = '读取失败';
        });
    } else {
        identitySection.hidden = true;
    }

    let pollTimer: ReturnType<typeof setInterval> | null = null;
    function syncPolling(active: boolean) {
        if (active && pollTimer === null) {
            pollTimer = setInterval(() => {
                void bridge.getLifecycleState().then(show).catch(() => undefined);
            }, 400);
        } else if (!active && pollTimer !== null) {
            clearInterval(pollTimer);
            pollTimer = null;
        }
    }

    function show(state: LifecycleState) {
        const reminder = state.updateMode === 'reminder', inApp = state.updateMode === 'in-app';
        const supported = reminder ? state.checksSupported === true : state.updatesEnabled;
        login.checked = state.loginEnabled; login.disabled = !state.loginSupported;
        automatic.checked = state.automaticUpdates; automatic.disabled = !supported;
        automaticRow.firstChild!.textContent = reminder
            ? '自动检查新版本（仅提醒）'
            : inApp
                ? '自动检查新版本（应用内更新）'
                : '自动检查已签名更新（默认关闭）';
        const downloading = state.isDownloading === true;
        check.disabled = !supported || state.isChecking === true || downloading;
        check.textContent = downloading
            ? `正在下载…${typeof state.downloadProgress === 'number' ? ` ${state.downloadProgress}%` : ''}`
            : inApp && state.canDownload && state.latestVersion
                ? `下载更新 v${state.latestVersion}`
                : '检查更新';
        progress.hidden = !downloading;
        if (downloading && typeof state.downloadProgress === 'number') {
            progress.value = state.downloadProgress;
        }
        install.hidden = reminder; install.disabled = !state.updateReady || downloading;
        if (inApp && state.updateReady && state.latestVersion) {
            install.textContent = `重启并安装 v${state.latestVersion}`;
        } else {
            install.textContent = '重启并安装更新';
        }
        release.textContent = inApp ? '官网下载页' : '打开发布页面';
        status.textContent = state.status;
        version.textContent = reminder
            ? `T-Cube ${state.version}${state.latestVersion ? ` · 最新版本 ${state.latestVersion}` : ''} · 发现新版本后仅提醒，请前往发布页手动下载。`
            : inApp
                ? `T-Cube ${state.version}${state.latestVersion ? ` · 最新版本 ${state.latestVersion}` : ''} · Ed25519 签名校验 + 高速镜像下载，完成后一键重启升级。`
                : `T-Cube ${state.version} · 检查、下载与安装均在主进程执行；下载与安装会单独确认。`;
        syncPolling(downloading || state.isChecking === true);
    }
    function run(action: () => Promise<LifecycleState>) { for (const input of [login, automatic, check, install]) input.disabled = true; void action().then(show).catch(async error => { show(await bridge.getLifecycleState()); status.textContent = error instanceof Error ? error.message : String(error); }); }
    login.onchange = () => run(() => bridge.setLoginEnabled(login.checked)); automatic.onchange = () => run(() => bridge.setAutomaticUpdates(automatic.checked));
    check.onclick = () => run(() => bridge.checkForUpdates()); install.onclick = () => run(() => bridge.installUpdate()); release.onclick = () => { void bridge.openReleasePage().catch(error => { status.textContent = String(error); }); };
    guide.onclick = () => {
        if (!bridge.showReleaseGuide) return;
        void bridge.showReleaseGuide().then(shown => {
            if (!shown) status.textContent = '当前版本暂无新功能向导。';
        }).catch(error => { status.textContent = String(error); });
    };
    run(() => bridge.getLifecycleState());

    return () => {
        syncPolling(false);
        document.removeEventListener('click', onOutsideClick);
        document.removeEventListener('keydown', onEscapeKey);
        if (copyResetTimer !== null) {
            clearTimeout(copyResetTimer);
            copyResetTimer = null;
        }
    };
}
