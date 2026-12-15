import type { CollectibleBridge } from '../shared/collectibles';
import type { LifecycleBridge, LifecycleState } from '../shared/maintenance';
export function renderLifecycle(content: HTMLElement) {
    const bridge = window.tcube as unknown as LifecycleBridge & Partial<CollectibleBridge>;
    const root = document.createElement('section'), heading = document.createElement('h2'), status = document.createElement('p'), version = document.createElement('p');
    heading.textContent = '启动与更新'; root.append(heading, version);
    const login = document.createElement('input'), automatic = document.createElement('input'); login.type = automatic.type = 'checkbox';
    function row(text: string, input: HTMLInputElement) { const label = document.createElement('label'); label.className = 'row'; label.append(document.createTextNode(text), input); return label; }
    const automaticRow = row('自动检查已签名更新（默认关闭）', automatic);
    root.append(row('登录 Windows 时启动', login), automaticRow, status);
    const check = document.createElement('button'), install = document.createElement('button'), release = document.createElement('button');
    for (const button of [check, install, release]) button.type = 'button';
    check.textContent = '检查更新'; install.textContent = '重启并安装更新'; release.textContent = '打开发布页面'; root.append(check, install, release);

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
    copyIdBtn.textContent = '复制标识码';
    copyIdBtn.disabled = true;
    const syncGrantsBtn = document.createElement('button');
    syncGrantsBtn.type = 'button';
    syncGrantsBtn.textContent = '刷新下发权益';
    syncGrantsBtn.disabled = true;
    identityActions.append(copyIdBtn, syncGrantsBtn);
    identityRow.append(identityCode, identityActions);
    const identityHint = document.createElement('p');
    identityHint.className = 'device-identity-hint';
    identityHint.textContent = '基于本机硬件生成的唯一标识码，重装后保持不变，可用于定向领取下发的星穹抽卡机会等权益。';
    const identityStatus = document.createElement('p');
    identityStatus.className = 'device-identity-status';
    identityStatus.hidden = true;
    identitySection.append(identityTitle, identityRow, identityHint, identityStatus);
    root.append(identitySection);

    content.append(root);

    let currentDeviceId = '';
    let copyResetTimer: ReturnType<typeof setTimeout> | null = null;
    function setIdentityStatus(message: string, isError = false) {
        identityStatus.textContent = message;
        identityStatus.dataset.error = isError ? 'true' : 'false';
        identityStatus.hidden = !message;
    }
    copyIdBtn.onclick = () => {
        if (!currentDeviceId) return;
        void navigator.clipboard?.writeText(currentDeviceId).then(() => {
            copyIdBtn.textContent = '已复制';
            if (copyResetTimer !== null) clearTimeout(copyResetTimer);
            copyResetTimer = setTimeout(() => {
                copyIdBtn.textContent = '复制标识码';
                copyResetTimer = null;
            }, 2000);
        }).catch(() => {
            setIdentityStatus('复制失败，请手动选中标识码复制。', true);
        });
    };
    syncGrantsBtn.onclick = () => {
        if (!bridge.syncCollectibleGrants) return;
        syncGrantsBtn.disabled = true;
        syncGrantsBtn.textContent = '正在刷新…';
        setIdentityStatus('正在检查下发权益…', false);
        void bridge.syncCollectibleGrants().then(result => {
            if (result.snapshot.deviceId) {
                currentDeviceId = result.snapshot.deviceId;
                identityCode.textContent = currentDeviceId;
                copyIdBtn.disabled = false;
            }
            if (result.error) {
                setIdentityStatus(result.error, true);
            } else if (result.addedTickets > 0) {
                setIdentityStatus(`已到账 +${result.addedTickets} 次星穹抽卡机会`, false);
            } else {
                setIdentityStatus('当前暂无新的下发权益', false);
            }
        }).catch(error => {
            setIdentityStatus(error instanceof Error ? error.message : String(error), true);
        }).finally(() => {
            syncGrantsBtn.textContent = '刷新下发权益';
            syncGrantsBtn.disabled = !currentDeviceId || !bridge.syncCollectibleGrants;
        });
    };
    if (bridge.getCollectibles) {
        void bridge.getCollectibles().then(snap => {
            if (snap.deviceId) {
                currentDeviceId = snap.deviceId;
                identityCode.textContent = currentDeviceId;
                copyIdBtn.disabled = false;
                syncGrantsBtn.disabled = !bridge.syncCollectibleGrants || snap.readOnlyError !== null;
            } else {
                identityCode.textContent = '暂不可用';
            }
        }).catch(() => {
            identityCode.textContent = '读取失败';
        });
    } else {
        identitySection.hidden = true;
    }

    function show(state: LifecycleState) {
        const reminder = state.updateMode === 'reminder', supported = reminder ? state.checksSupported === true : state.updatesEnabled;
        login.checked = state.loginEnabled; login.disabled = !state.loginSupported;
        automatic.checked = state.automaticUpdates; automatic.disabled = !supported;
        automaticRow.firstChild!.textContent = reminder ? '自动检查新版本（仅提醒）' : '自动检查已签名更新（默认关闭）';
        check.disabled = !supported || state.isChecking === true;
        install.hidden = reminder; install.disabled = !state.updateReady;
        status.textContent = state.status;
        version.textContent = reminder
            ? `T-Cube ${state.version}${state.latestVersion ? ` · 最新版本 ${state.latestVersion}` : ''} · 发现新版本后仅提醒，请前往发布页手动下载。`
            : `T-Cube ${state.version} · 检查、下载与安装均在主进程执行；下载与安装会单独确认。`;
    }
    function run(action: () => Promise<LifecycleState>) { for (const input of [login, automatic, check, install]) input.disabled = true; void action().then(show).catch(async error => { show(await bridge.getLifecycleState()); status.textContent = error instanceof Error ? error.message : String(error); }); }
    login.onchange = () => run(() => bridge.setLoginEnabled(login.checked)); automatic.onchange = () => run(() => bridge.setAutomaticUpdates(automatic.checked));
    check.onclick = () => run(() => bridge.checkForUpdates()); install.onclick = () => run(() => bridge.installUpdate()); release.onclick = () => { void bridge.openReleasePage().catch(error => { status.textContent = String(error); }); };
    run(() => bridge.getLifecycleState());
}
