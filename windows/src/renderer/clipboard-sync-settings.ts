import {
    CLIPBOARD_SYNC_LIMITS,
    DEFAULT_CLIPBOARD_SYNC_RELAY_URL,
    type ClipboardSyncConnectionState,
    type ClipboardSyncSettings,
    type ClipboardSyncState,
} from '../shared/clipboard-sync';
import { formatSettingsError, shouldDeferFormRender } from './state';

const HISTORY_PAUSED_NOTICE = '剪贴板记录已暂停，自动外发同步已随同暂停。';

const STATUS_LABELS: Record<ClipboardSyncConnectionState, string> = {
    disabled: '未启用',
    needsKey: '需配置密钥',
    connecting: '连接中',
    connected: '已连接',
    sleeping: '休眠中',
    error: '连接异常',
};

interface SyncDraft {
    enabled: boolean;
    deviceName: string;
    autoApplyToClipboard: boolean;
    skipSensitiveText: boolean;
    customServerURL: string;
}

function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    text?: string,
    className?: string,
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
}

function formatLastSyncedAt(timestamp?: number): string {
    if (timestamp === undefined || !Number.isFinite(timestamp)) return '上次收发：暂无';
    const date = new Date(timestamp);
    const now = new Date();
    const sameDay =
        date.getFullYear() === now.getFullYear() &&
        date.getMonth() === now.getMonth() &&
        date.getDate() === now.getDate();
    const formatter = new Intl.DateTimeFormat(
        'zh-CN',
        sameDay
            ? { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }
            : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false },
    );
    return `上次收发：${formatter.format(date)}`;
}

function distinctBannerErrors(current: ClipboardSyncState): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const raw of [current.settingsLoadError, current.secretLoadError, current.lastError]) {
        const text = raw?.trim();
        if (!text || seen.has(text)) continue;
        seen.add(text);
        result.push(text);
    }
    return result;
}

/** Renders the Cross-Device Clipboard Sync settings panel and returns a cleanup callback. */
export function renderClipboardSyncSettings(content: HTMLElement): () => void {
    const root = el('section', undefined, 'sync-settings-root');
    const warnings = el('div', undefined, 'sync-warnings');
    const feedback = el('div', undefined, 'sync-feedback');
    feedback.setAttribute('role', 'status');
    const body = el('div', undefined, 'sync-sections');

    root.append(
        el('h2', '跨设备同步'),
        el('p', '在多台 macOS 与 Windows 设备间自动同步纯文本剪贴板，全程端到端加密。同步配置与密钥仅保存在本机，绝不随配置备份导出。'),
        warnings,
        feedback,
        body,
    );
    content.append(root);

    let state: ClipboardSyncState | null = null;
    let draft: SyncDraft | null = null;
    let draftSyncKey = '';
    let revealDraftKey = false;
    let advancedOpen = false;
    let confirmingClearKey = false;
    let testing = false;
    let saving = false;
    let clearing = false;
    let generating = false;
    let testGeneration = 0;
    let testResult: { ok: boolean; text: string } | null = null;
    let pendingBodyRender = false;
    let pointerActive = false;
    let disposed = false;

    function isEditingForm(): boolean {
        const active = document.activeElement;
        return shouldDeferFormRender(Boolean(active && root.contains(active)), active?.tagName);
    }

    function hasUnsavedChanges(current: ClipboardSyncState): boolean {
        if (!draft) return false;
        const s = current.settings;
        return (
            draft.enabled !== s.enabled ||
            draft.deviceName !== s.deviceName ||
            draft.autoApplyToClipboard !== s.autoApplyToClipboard ||
            draft.skipSensitiveText !== s.skipSensitiveText ||
            draft.customServerURL !== s.customServerURL ||
            draftSyncKey.trim().length > 0
        );
    }

    function applySettingsToDraft(settings: ClipboardSyncSettings) {
        draft = {
            enabled: settings.enabled,
            deviceName: settings.deviceName,
            autoApplyToClipboard: settings.autoApplyToClipboard,
            skipSensitiveText: settings.skipSensitiveText,
            customServerURL: settings.customServerURL,
        };
        if (settings.customServerURL.trim()) {
            advancedOpen = true;
        }
    }

    function setFeedback(text: string, kind: 'ok' | 'error' | '' = '') {
        feedback.textContent = text;
        feedback.className = kind ? `sync-feedback ${kind}` : 'sync-feedback';
    }

    function scheduleBodyRender() {
        if (!state || disposed) return;
        if (pointerActive || isEditingForm()) {
            pendingBodyRender = true;
            return;
        }
        renderBody();
    }

    function syncFromState(next: ClipboardSyncState, deferIfEditing = false) {
        const hadUnsaved = state ? hasUnsavedChanges(state) : false;
        state = next;
        if (!draft || !hadUnsaved) {
            applySettingsToDraft(next.settings);
        }
        if (!next.hasSyncKey) {
            confirmingClearKey = false;
        }
        renderWarnings();
        if (deferIfEditing) {
            scheduleBodyRender();
        } else {
            renderBody();
        }
    }

    function renderWarnings() {
        warnings.replaceChildren();
        if (!state) return;

        for (const msg of distinctBannerErrors(state)) {
            const label =
                msg === state.settingsLoadError
                    ? `同步配置读取异常（原文件已保留）：${msg}`
                    : msg === state.secretLoadError
                        ? `本地同步密钥读取异常（原文件已保留）：${msg}`
                        : msg;
            warnings.append(el('div', label, 'sync-banner error'));
        }
        if (!state.encryptionAvailable) {
            warnings.append(el('div', '当前系统安全加密服务不可用，同步密钥将以本机受限文件方式保存。', 'sync-banner warn'));
        }
        if (state.isHistoryPaused) {
            warnings.append(
                el(
                    'div',
                    `${HISTORY_PAUSED_NOTICE}建议保持剪贴板历史开启以查看多端来源记录；入站同步与手动单条发送仍可正常使用。`,
                    'sync-banner warn',
                ),
            );
        }
        if (state.statusHint && (!state.isHistoryPaused || state.statusHint !== HISTORY_PAUSED_NOTICE)) {
            warnings.append(el('div', state.statusHint, 'sync-banner info'));
        }
    }

    function validateDraftBeforeSave(): { settings: ClipboardSyncSettings; newSyncKey?: string } | string {
        if (!state || !draft) return '同步配置尚未加载完成。';
        const trimmedName = draft.deviceName.trim();
        const nameChars = Array.from(trimmedName).length;
        if (!trimmedName || nameChars > CLIPBOARD_SYNC_LIMITS.maxDeviceNameLength || /[\r\n\0]/.test(trimmedName)) {
            return `设备名称不能为空且长度不能超过 ${CLIPBOARD_SYNC_LIMITS.maxDeviceNameLength} 个字符。`;
        }
        const trimmedKey = draftSyncKey.trim();
        if (trimmedKey) {
            if (/[\r\n\v\f\u0085\u2028\u2029\0]/.test(trimmedKey)) {
                return '同步密钥无效：同步密钥不能包含换行或控制字符。';
            }
            const keyChars = Array.from(trimmedKey).length;
            const keyBytes = new TextEncoder().encode(trimmedKey).length;
            if (
                keyChars < CLIPBOARD_SYNC_LIMITS.minKeyLength ||
                keyChars > CLIPBOARD_SYNC_LIMITS.maxKeyLength ||
                keyBytes < CLIPBOARD_SYNC_LIMITS.minKeyLength ||
                keyBytes > CLIPBOARD_SYNC_LIMITS.maxKeyLength
            ) {
                return `同步密钥无效：同步密钥长度需在 ${CLIPBOARD_SYNC_LIMITS.minKeyLength}～${CLIPBOARD_SYNC_LIMITS.maxKeyLength} 个字符之间。`;
            }
        }
        const settings: ClipboardSyncSettings = {
            version: 1,
            enabled: draft.enabled,
            deviceId: state.settings.deviceId,
            deviceName: trimmedName,
            autoApplyToClipboard: draft.autoApplyToClipboard,
            skipSensitiveText: draft.skipSensitiveText,
            customServerURL: draft.customServerURL.trim(),
        };
        return trimmedKey ? { settings, newSyncKey: trimmedKey } : { settings };
    }

    function effectiveDraftRelayURL(): string {
        const trimmed = draft?.customServerURL.trim() ?? '';
        return trimmed || DEFAULT_CLIPBOARD_SYNC_RELAY_URL;
    }

    function buildStatusCard(current: ClipboardSyncState): HTMLElement {
        const card = el('div', undefined, 'settings-group sync-card sync-status-card');
        const row = el('div', undefined, 'sync-status-row');
        const info = el('div', undefined, 'sync-status-info');

        const titleLine = el('div', undefined, 'sync-status-title');
        const dot = el('span', undefined, `sync-status-dot ${current.connectionState}`);
        dot.setAttribute('aria-hidden', 'true');
        const statusLabel = el('strong', STATUS_LABELS[current.connectionState], 'sync-status-label');
        titleLine.append(dot, statusLabel);

        const sub = el('div', formatLastSyncedAt(current.lastSyncedAt), 'sync-status-sub');
        info.append(titleLine, sub);

        const testBtn = el('button', testing ? '测试中…' : '测试连接');
        testBtn.type = 'button';
        testBtn.dataset.syncFocus = 'test-conn';
        testBtn.disabled = testing;
        testBtn.onclick = () => {
            const gen = ++testGeneration;
            testing = true;
            testResult = null;
            renderBody();
            void window.tcube
                .testClipboardSyncConnection(draft?.customServerURL ?? '')
                .then(res => {
                    if (disposed || gen !== testGeneration) return;
                    testing = false;
                    testResult = res.ok
                        ? { ok: true, text: `中继连接正常 · 响应耗时 ${res.latencyMs} ms` }
                        : { ok: false, text: res.error };
                    scheduleBodyRender();
                })
                .catch(err => {
                    if (disposed || gen !== testGeneration) return;
                    testing = false;
                    testResult = { ok: false, text: formatSettingsError(err) || '测试连接失败。' };
                    scheduleBodyRender();
                });
        };

        row.append(info, testBtn);
        card.append(row);

        if (testResult) {
            card.append(el('div', testResult.text, `sync-test-result ${testResult.ok ? 'ok' : 'error'}`));
        }
        return card;
    }

    function buildConfigurationCard(current: ClipboardSyncState): HTMLElement {
        const d = draft!;
        const card = el('div', undefined, 'settings-group sync-card');

        const unsavedNote = el('span', '', 'sync-unsaved-note');
        function refreshUnsavedNote() {
            const dirty = hasUnsavedChanges(current);
            unsavedNote.textContent = dirty ? '有未保存的更改' : '修改同步配置或新密钥后，请点击「保存配置」应用。';
            unsavedNote.className = dirty ? 'sync-unsaved-note dirty' : 'sync-unsaved-note';
        }
        refreshUnsavedNote();

        // Master toggle
        const enabledRow = el('div', undefined, 'row sync-toggle-row');
        const enabledText = el('div', undefined, 'sync-toggle-text');
        const enabledLabel = el('label', undefined, 'sync-check-label');
        const enabledCheck = el('input');
        enabledCheck.type = 'checkbox';
        enabledCheck.checked = d.enabled;
        enabledCheck.onchange = () => {
            d.enabled = enabledCheck.checked;
            refreshUnsavedNote();
        };
        enabledLabel.append(enabledCheck, el('strong', '启用跨设备剪贴板同步（纯文本 · 端到端加密）'));
        enabledText.append(
            enabledLabel,
            el('p', '默认关闭。开启后自动同步新复制的纯文本（≤ 64 KiB），不同步图片、文件或密码管理器隐私内容。', 'sync-sub'),
        );
        enabledRow.append(enabledText);
        card.append(enabledRow);

        // Device name
        const deviceSection = el('div', undefined, 'sync-field-block');
        const deviceHead = el('div', undefined, 'sync-field-head');
        const deviceTitle = el('label', `本机设备名称（1–${CLIPBOARD_SYNC_LIMITS.maxDeviceNameLength} 个字符）`);
        deviceTitle.htmlFor = 'sync-device-name';
        const deviceCounter = el('span', '', 'sync-char-count');
        function refreshDeviceCounter() {
            const len = Array.from(d.deviceName.trim()).length;
            deviceCounter.textContent = `${len} / ${CLIPBOARD_SYNC_LIMITS.maxDeviceNameLength}`;
            const valid = len >= 1 && len <= CLIPBOARD_SYNC_LIMITS.maxDeviceNameLength;
            deviceCounter.className = valid ? 'sync-char-count' : 'sync-char-count warn';
        }
        refreshDeviceCounter();
        deviceHead.append(deviceTitle, deviceCounter);

        const deviceInput = el('input', undefined, 'sync-device-input');
        deviceInput.id = 'sync-device-name';
        deviceInput.type = 'text';
        deviceInput.value = d.deviceName;
        deviceInput.placeholder = '例如：Windows 办公本';
        deviceInput.oninput = () => {
            d.deviceName = deviceInput.value;
            refreshDeviceCounter();
            refreshUnsavedNote();
        };
        deviceSection.append(
            deviceHead,
            deviceInput,
            el('p', '用于在其他设备的剪贴板历史中标识来源设备；内部另以独立 UUID 区分本机，重名也不会回环。', 'sync-sub'),
        );
        card.append(deviceSection);

        // Write-only sync key section
        const keySection = el('div', undefined, 'sync-field-block');
        const keyHead = el('div', undefined, 'sync-field-head');
        keyHead.append(
            el('span', `同步密钥（${CLIPBOARD_SYNC_LIMITS.minKeyLength}–${CLIPBOARD_SYNC_LIMITS.maxKeyLength} 位 · 只写不回显）`, 'sync-field-label'),
        );

        const keyStatus = el('div', undefined, 'sync-key-status');
        if (current.hasSyncKey) {
            keyStatus.append(el('span', `已配置：${current.keyMask ?? '••••'}`, 'sync-mask'));
            const clearBtn = el('button', '清除密钥', 'quiet sync-link-btn danger');
            clearBtn.type = 'button';
            clearBtn.dataset.syncFocus = 'clear-key';
            clearBtn.disabled = clearing || saving;
            clearBtn.onclick = () => {
                confirmingClearKey = true;
                setFeedback('');
                renderBody();
            };
            keyStatus.append(clearBtn);
        } else {
            keyStatus.append(el('span', '未配置同步密钥', 'sync-mask warn'));
        }
        keyHead.append(keyStatus);

        const keyInputRow = el('div', undefined, 'sync-key-input-row');
        const keyInput = el('input', undefined, 'sync-key-input');
        keyInput.type = revealDraftKey ? 'text' : 'password';
        keyInput.autocomplete = 'off';
        keyInput.spellcheck = false;
        keyInput.value = draftSyncKey;
        keyInput.setAttribute('aria-label', '同步密钥');
        keyInput.placeholder = current.hasSyncKey
            ? '输入新密钥以覆盖，留空保持已存密钥'
            : `输入或粘贴 ${CLIPBOARD_SYNC_LIMITS.minKeyLength}～${CLIPBOARD_SYNC_LIMITS.maxKeyLength} 位同步密钥`;

        const eyeBtn = el('button', revealDraftKey ? '隐藏' : '显示', 'sync-eye-btn');
        eyeBtn.type = 'button';
        eyeBtn.dataset.syncFocus = 'toggle-key-visibility';
        eyeBtn.setAttribute('aria-pressed', String(revealDraftKey));
        eyeBtn.title = '仅切换当前输入草稿的可见性，不会回显已保存的旧密钥';
        eyeBtn.onclick = () => {
            revealDraftKey = !revealDraftKey;
            keyInput.type = revealDraftKey ? 'text' : 'password';
            eyeBtn.textContent = revealDraftKey ? '隐藏' : '显示';
            eyeBtn.setAttribute('aria-pressed', String(revealDraftKey));
        };

        const genBtn = el('button', generating ? '生成中…' : '生成新密钥');
        genBtn.type = 'button';
        genBtn.dataset.syncFocus = 'generate-key';
        genBtn.disabled = generating || saving;

        const copyBtn = el('button', '复制密钥');
        copyBtn.type = 'button';
        copyBtn.dataset.syncFocus = 'copy-key';
        copyBtn.title = '复制新密钥到系统剪贴板（自动跳过剪贴板历史与跨设备同步）';
        copyBtn.hidden = !draftSyncKey.trim();

        keyInput.oninput = () => {
            draftSyncKey = keyInput.value;
            copyBtn.hidden = !draftSyncKey.trim();
            refreshUnsavedNote();
        };

        genBtn.onclick = () => {
            generating = true;
            setFeedback('');
            genBtn.disabled = true;
            void window.tcube
                .generateClipboardSyncKey()
                .then(generated => {
                    if (disposed) return;
                    generating = false;
                    draftSyncKey = generated;
                    revealDraftKey = true;
                    setFeedback('已生成新同步密钥；请复制并在另一台设备输入，然后点击「保存配置」。', 'ok');
                    renderBody();
                })
                .catch(err => {
                    if (disposed) return;
                    generating = false;
                    setFeedback(formatSettingsError(err) || '生成同步密钥失败。', 'error');
                    renderBody();
                });
        };

        copyBtn.onclick = () => {
            const key = draftSyncKey.trim();
            if (!key) return;
            setFeedback('');
            void window.tcube
                .copyClipboardSyncDraftKey(key)
                .then(() => {
                    if (!disposed) setFeedback('已复制同步密钥（已跳过剪贴板历史，不会同步到其他设备）。', 'ok');
                })
                .catch(err => {
                    if (!disposed) setFeedback(formatSettingsError(err) || '复制同步密钥失败，请手动选中复制。', 'error');
                });
        };

        keyInputRow.append(keyInput, eyeBtn, genBtn, copyBtn);
        keySection.append(keyHead, keyInputRow);

        if (confirmingClearKey && current.hasSyncKey) {
            const confirmBar = el('div', undefined, 'sync-confirm-bar');
            confirmBar.setAttribute('role', 'alertdialog');
            confirmBar.append(el('span', '清除后本机将立即停止跨设备同步；如需重新加入，请再次生成或粘贴同步密钥。'));
            const confirmBtn = el('button', clearing ? '清除中…' : '确认清除', 'danger');
            confirmBtn.type = 'button';
            confirmBtn.dataset.syncFocus = 'confirm-clear-key';
            confirmBtn.disabled = clearing;
            confirmBtn.onclick = () => {
                clearing = true;
                setFeedback('');
                renderBody();
                void window.tcube
                    .clearClipboardSyncSecret()
                    .then(next => {
                        if (disposed) return;
                        clearing = false;
                        confirmingClearKey = false;
                        setFeedback('已清除本地同步密钥。', 'ok');
                        syncFromState(next, false);
                    })
                    .catch(err => {
                        if (disposed) return;
                        clearing = false;
                        setFeedback(formatSettingsError(err) || '清除本地同步密钥失败。', 'error');
                        renderBody();
                    });
            };
            const cancelBtn = el('button', '取消', 'quiet');
            cancelBtn.type = 'button';
            cancelBtn.dataset.syncFocus = 'cancel-clear-key';
            cancelBtn.disabled = clearing;
            cancelBtn.onclick = () => {
                confirmingClearKey = false;
                renderBody();
            };
            confirmBar.append(confirmBtn, cancelBtn);
            keySection.append(confirmBar);
        }

        keySection.append(el('p', '同一组电脑填写相同的同步密钥即可配对。保存后输入框会自动清空，本地仅显示末尾掩码。', 'sync-sub'));
        card.append(keySection);

        // Behavior toggles
        const autoApplyRow = el('div', undefined, 'row sync-toggle-row');
        const autoApplyText = el('div', undefined, 'sync-toggle-text');
        const autoApplyLabel = el('label', undefined, 'sync-check-label');
        const autoApplyCheck = el('input');
        autoApplyCheck.type = 'checkbox';
        autoApplyCheck.checked = d.autoApplyToClipboard;
        autoApplyCheck.onchange = () => {
            d.autoApplyToClipboard = autoApplyCheck.checked;
            refreshUnsavedNote();
        };
        autoApplyLabel.append(autoApplyCheck, el('strong', '收到其他设备内容时自动写入本机剪贴板（可直接粘贴）'));
        autoApplyText.append(
            autoApplyLabel,
            el('p', '关闭后仅写入剪贴板历史列表并标记来源设备，不覆盖当前系统剪贴板。', 'sync-sub'),
        );
        autoApplyRow.append(autoApplyText);
        card.append(autoApplyRow);

        const skipSensitiveRow = el('div', undefined, 'row sync-toggle-row');
        const skipSensitiveText = el('div', undefined, 'sync-toggle-text');
        const skipSensitiveLabel = el('label', undefined, 'sync-check-label');
        const skipSensitiveCheck = el('input');
        skipSensitiveCheck.type = 'checkbox';
        skipSensitiveCheck.checked = d.skipSensitiveText;
        skipSensitiveCheck.onchange = () => {
            d.skipSensitiveText = skipSensitiveCheck.checked;
            refreshUnsavedNote();
        };
        skipSensitiveLabel.append(skipSensitiveCheck, el('strong', '自动跳过疑似密钥、Token 或私钥等敏感文本（推荐）'));
        skipSensitiveText.append(
            skipSensitiveLabel,
            el('p', '自动同步时跳过疑似 API Key、GitHub/AWS Token、JWT 或 PEM 私钥；需要时仍可在剪贴板历史中手动单独发送。', 'sync-sub'),
        );
        skipSensitiveRow.append(skipSensitiveText);
        card.append(skipSensitiveRow);

        // Collapsible Advanced Settings
        const advanced = el('details', undefined, 'sync-advanced');
        advanced.open = advancedOpen || Boolean(d.customServerURL.trim());
        advanced.ontoggle = () => {
            advancedOpen = advanced.open;
        };
        const summary = el('summary', '高级设置');
        summary.dataset.syncFocus = 'advanced-summary';
        advanced.append(summary);

        const advancedBody = el('div', undefined, 'sync-advanced-body');
        const urlLabel = el('label', '自定义中继服务器地址', 'sync-field-label');
        urlLabel.htmlFor = 'sync-relay-url';
        const urlInput = el('input', undefined, 'sync-url-input');
        urlInput.id = 'sync-relay-url';
        urlInput.type = 'text';
        urlInput.value = d.customServerURL;
        urlInput.placeholder = DEFAULT_CLIPBOARD_SYNC_RELAY_URL;
        urlInput.spellcheck = false;

        const urlActions = el('div', undefined, 'sync-url-actions');
        const effectiveNote = el('span', `当前地址：${effectiveDraftRelayURL()}`, 'sync-sub sync-effective-url');
        const restoreBtn = el('button', '恢复默认地址');
        restoreBtn.type = 'button';
        restoreBtn.dataset.syncFocus = 'restore-default-url';
        restoreBtn.disabled = !d.customServerURL.trim();

        urlInput.oninput = () => {
            d.customServerURL = urlInput.value;
            restoreBtn.disabled = !d.customServerURL.trim();
            effectiveNote.textContent = `当前地址：${effectiveDraftRelayURL()}`;
            refreshUnsavedNote();
        };
        restoreBtn.onclick = () => {
            testGeneration++;
            testing = false;
            testResult = null;
            d.customServerURL = '';
            urlInput.value = '';
            restoreBtn.disabled = true;
            effectiveNote.textContent = `当前地址：${effectiveDraftRelayURL()}`;
            body.querySelector('.sync-test-result')?.remove();
            const testConnBtn = body.querySelector<HTMLButtonElement>('[data-sync-focus="test-conn"]');
            if (testConnBtn) {
                testConnBtn.disabled = false;
                testConnBtn.textContent = '测试连接';
            }
            setFeedback('');
            refreshUnsavedNote();
            scheduleBodyRender();
        };

        urlActions.append(effectiveNote, restoreBtn);
        advancedBody.append(
            urlLabel,
            urlInput,
            urlActions,
            el(
                'p',
                `留空则使用官方默认中继（${DEFAULT_CLIPBOARD_SYNC_RELAY_URL}）。自定义自建中继须使用 HTTPS（本机调试允许 http://127.0.0.1 或 http://localhost）。`,
                'sync-sub',
            ),
        );
        advanced.append(advancedBody);
        card.append(advanced);

        // Save bar
        const saveBar = el('div', undefined, 'sync-save-bar');
        const saveBtn = el('button', saving ? '保存中…' : '保存配置', 'primary');
        saveBtn.type = 'button';
        saveBtn.dataset.syncFocus = 'save-settings';
        saveBtn.disabled = saving || clearing;
        saveBtn.onclick = () => {
            const validated = validateDraftBeforeSave();
            if (typeof validated === 'string') {
                setFeedback(validated, 'error');
                return;
            }
            saving = true;
            setFeedback('');
            renderBody();
            void window.tcube
                .saveClipboardSyncSettings({
                    settings: validated.settings,
                    ...(validated.newSyncKey ? { newSyncKey: validated.newSyncKey } : {}),
                })
                .then(next => {
                    if (disposed) return;
                    saving = false;
                    draftSyncKey = '';
                    revealDraftKey = false;
                    confirmingClearKey = false;
                    testGeneration++;
                    testing = false;
                    testResult = null;
                    applySettingsToDraft(next.settings);
                    state = next;
                    if (next.settings.enabled && !next.hasSyncKey) {
                        setFeedback('配置已保存；请先生成或粘贴同步密钥后再启用同步。', 'ok');
                    } else if (next.settings.enabled) {
                        setFeedback('跨设备同步配置已保存。', 'ok');
                    } else {
                        setFeedback('跨设备同步配置已保存（当前未启用）。', 'ok');
                    }
                    renderWarnings();
                    renderBody();
                })
                .catch(err => {
                    if (disposed) return;
                    saving = false;
                    setFeedback(formatSettingsError(err) || '保存跨设备同步配置失败，请重试。', 'error');
                    renderBody();
                });
        };
        saveBar.append(unsavedNote, saveBtn);
        card.append(saveBar);

        return card;
    }

    function buildPrivacyNoticeCard(): HTMLElement {
        const card = el('div', undefined, 'settings-group sync-card sync-privacy-card');
        card.append(el('h3', '隐私与端到端加密说明'));
        const list = el('ul', undefined, 'sync-privacy-list');
        const items = [
            '默认关闭：首次使用前不会发起任何网络连接，所有功能保持纯本地运行。',
            '端到端加密：纯文本与设备名在离开本机前由客户端采用 AES-256-GCM 加密，加密密钥由同步密钥在本地通过 HKDF-SHA256 派生，绝不上传中继。',
            '中继不落盘：盲中继仅在内存中暂存密文最多 30 分钟（每房间最多 20 条），不写入磁盘或数据库，不记录消息内容或密钥日志。',
            '备份隔离：同步配置与本机同步密钥均独立存储（受系统安全加密或受限文件保护），绝不随「配置与备份」导出。',
        ];
        for (const text of items) {
            list.append(el('li', text));
        }
        card.append(list);
        return card;
    }

    function renderBody() {
        pendingBodyRender = false;
        const activeEl =
            document.activeElement instanceof HTMLElement && body.contains(document.activeElement)
                ? document.activeElement
                : null;
        const restoreFocusKey = activeEl?.dataset.syncFocus;

        body.replaceChildren();
        if (!state || !draft) {
            body.append(el('p', '正在加载跨设备同步配置…'));
            return;
        }
        body.append(buildStatusCard(state), buildConfigurationCard(state), buildPrivacyNoticeCard());

        if (restoreFocusKey) {
            const target = body.querySelector<HTMLElement>(`[data-sync-focus="${restoreFocusKey}"]`);
            target?.focus({ preventScroll: true });
        }
    }

    function flushDeferredRender() {
        if (!disposed && pendingBodyRender && !pointerActive && !isEditingForm()) {
            renderBody();
        }
    }

    const onPointerDown = () => {
        pointerActive = true;
    };
    const finishPointer = () => {
        if (!pointerActive) return;
        setTimeout(() => {
            pointerActive = false;
            flushDeferredRender();
        }, 0);
    };
    const onFocusOut = () => {
        setTimeout(flushDeferredRender, 0);
    };

    root.addEventListener('pointerdown', onPointerDown, true);
    root.addEventListener('focusout', onFocusOut);
    window.addEventListener('pointerup', finishPointer, true);
    window.addEventListener('pointercancel', finishPointer, true);
    window.addEventListener('blur', finishPointer);

    const unsubscribe = window.tcube.onClipboardSyncStateChanged(next => {
        if (disposed) return;
        syncFromState(next, true);
    });

    renderBody();
    void window.tcube
        .getClipboardSyncState()
        .then(next => {
            if (disposed) return;
            syncFromState(next, false);
        })
        .catch(err => {
            if (disposed) return;
            setFeedback(formatSettingsError(err) || '无法读取跨设备同步配置。', 'error');
            body.replaceChildren(buildPrivacyNoticeCard());
        });

    return () => {
        disposed = true;
        testGeneration++;
        root.removeEventListener('pointerdown', onPointerDown, true);
        root.removeEventListener('focusout', onFocusOut);
        window.removeEventListener('pointerup', finishPointer, true);
        window.removeEventListener('pointercancel', finishPointer, true);
        window.removeEventListener('blur', finishPointer);
        unsubscribe();
    };
}
