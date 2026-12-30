import type { LifecycleBridge, LifecycleState } from '../shared/maintenance';
import type { ReleaseGuideBridge } from '../shared/release-guide';
export function renderLifecycle(content: HTMLElement, mountExtra?: (root: HTMLElement) => () => void) {
    const bridge = window.tcube as unknown as LifecycleBridge & Partial<ReleaseGuideBridge>;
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

    const disposeExtra = mountExtra?.(root);
    content.append(root);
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
    return () => { syncPolling(false); disposeExtra?.(); };
}
