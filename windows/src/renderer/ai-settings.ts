import {
    AI_PROTOCOL_LABELS,
    AI_PROVIDER_PRESETS,
    MAX_AI_CUSTOM_ACTIONS,
    makeDefaultAIProfile,
    sharesCredentialScope,
    modelEndpointLabel,
    type AIAssistantState,
    type AICustomTextAction,
    type AIProtocolKind,
    type AIProviderPresetId,
    type AIProviderProfile,
    type WeeklyDigestMode,
} from '../shared/ai-assistant';
import { FACES, type Face, type Snapshot } from '../shared/contracts';
import type { VoiceModelState } from '../shared/voice';
import { customAIActionURI } from '../shared/shortcut-targets';
import { cubeGroupsRenderKey, shouldDeferFormRender } from './state';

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

const WEEKDAY_OPTIONS: ReadonlyArray<[number, string]> = [
    [1, '周日'],
    [2, '周一'],
    [3, '周二'],
    [4, '周三'],
    [5, '周四'],
    [6, '周五'],
    [7, '周六'],
];

const DIGEST_MODE_OPTIONS: ReadonlyArray<[WeeklyDigestMode, string]> = [
    ['manual', '仅手动生成'],
    ['reminder', '到点提醒'],
    ['autoGenerate', '到点自动生成'],
];

export function renderAISettings(content: HTMLElement, openLaunchers?: () => void): () => void {
    const root = el('section', undefined, 'ai-settings-root');
    const feedback = el('div', undefined, 'ai-feedback');
    const warnings = el('div', undefined, 'ai-warnings');
    const body = el('div', undefined, 'ai-sections');
    const sections = ['模型配置', '隐私与自动化', '快捷指令'];
    let section = 0;
    let showSetupShortcut = false;
    const tabs = el('div', undefined, 'ai-section-picker');
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', 'AI 设置分区');
    sections.forEach((label, index) => {
        const button = el('button', label);
        button.type = 'button';
        button.setAttribute('aria-pressed', String(index === section));
        button.onclick = () => {
            section = index;
            for (const child of tabs.children) child.setAttribute('aria-pressed', String(child === button));
            setFeedback('');
            renderBody();
        };
        tabs.append(button);
    });

    root.append(
        el('h2', 'AI 助手'),
        el('p', '选择本机或远端模型，管理快捷指令、剪贴板分类与每周汇总。'),
        tabs,
        warnings,
        feedback,
        body,
    );
    content.append(root);

    let state: AIAssistantState | null = null;
    let voiceModelState: VoiceModelState | null = null;
    let cubeSnapshot: Snapshot | null = null;
    let selectedId: string | null = null;
    let isNewDraft = false;
    let draft: AIProviderProfile | null = null;
    let draftAPIKey = '';
    let clearAPIKey = false;
    let revealDraftKey = false;
    let testGeneration = 0;
    let selectionEpoch = 0;
    let testing = false;
    let testResult: { ok: boolean; text: string } | null = null;
    let pendingDisableArchive = false;
    let editingActionId: string | null = null;
    let actionTitleDraft = '';
    let actionInstructionDraft = '';
    let renderedGroupsKey = '';
    let pendingBodyRender = false;
    let disposed = false;

    function isEditingForm(): boolean {
        const active = document.activeElement;
        return shouldDeferFormRender(Boolean(active && root.contains(active)), active?.tagName);
    }

    function scheduleBodyRender() {
        if (!state || disposed) return;
        if (isEditingForm()) {
            pendingBodyRender = true;
            return;
        }
        renderBody();
    }

    function setFeedback(text: string, kind: 'ok' | 'error' | '' = '') {
        feedback.textContent = text;
        feedback.className = kind ? `ai-feedback ${kind}` : 'ai-feedback';
    }

    function cancelInFlightTest() {
        testGeneration++;
        testing = false;
        testResult = null;
        body.querySelector('.ai-test-result')?.remove();
        const button = body.querySelector<HTMLButtonElement>('.ai-test-connection');
        if (button) { button.disabled = false; button.textContent = '测试连接'; }
    }

    function selectProfile(profile: AIProviderProfile, asNew = false) {
        selectionEpoch++;
        cancelInFlightTest();
        selectedId = profile.id;
        isNewDraft = asNew;
        draft = { ...profile };
        draftAPIKey = '';
        clearAPIKey = false;
        revealDraftKey = false;
        renderBody();
    }

    function syncSelectionFromState(next: AIAssistantState, deferIfEditing = false) {
        state = next;
        if (isNewDraft && draft) {
            renderWarnings();
            if (deferIfEditing) scheduleBodyRender();
            else renderBody();
            return;
        }
        const match = selectedId ? next.settings.profiles.find(p => p.id === selectedId) : undefined;
        const active = next.settings.activeProfileID
            ? next.settings.profiles.find(p => p.id === next.settings.activeProfileID)
            : next.settings.profiles[0];
        const chosen = match ?? active ?? null;
        if (chosen) {
            if (!draft || draft.id !== chosen.id) {
                selectedId = chosen.id;
                draft = { ...chosen };
                draftAPIKey = '';
                clearAPIKey = false;
                revealDraftKey = false;
            }
        } else {
            selectedId = null;
            draft = null;
        }
        renderWarnings();
        if (deferIfEditing) scheduleBodyRender();
        else renderBody();
    }

    function renderWarnings() {
        warnings.replaceChildren();
        if (!state) return;
        if (state.settingsLoadError) {
            warnings.append(el('div', `AI 设置读取异常（原文件已保留）：${state.settingsLoadError}`, 'ai-banner error'));
        }
        if (state.credentialsLoadError) {
            warnings.append(el('div', `本地凭据读取异常（原文件已保留）：${state.credentialsLoadError}`, 'ai-banner error'));
        }
        if (state.archiveLoadError) {
            warnings.append(el('div', `本地剪贴板归档读取异常（原文件已保留）：${state.archiveLoadError}`, 'ai-banner error'));
        }
        if (state.digestsLoadError) {
            warnings.append(el('div', `每周汇总存档读取异常（原文件已保留）：${state.digestsLoadError}`, 'ai-banner error'));
        }
        if (!state.encryptionAvailable) {
            warnings.append(el('div', '当前系统安全加密服务不可用，API Key 将以本机受限文件方式保存。', 'ai-banner warn'));
        }
    }

    function renderBody() {
        pendingBodyRender = false;
        body.replaceChildren();
        if (!state) {
            body.append(el('p', '正在加载 AI 配置…'));
            return;
        }
        if (section === 0) {
            if (showSetupShortcut && state.isConfigured && openLaunchers) {
                const line = el('div', undefined, 'ai-confirm-bar');
                const button = el('button', '前往立方体入口');
                button.onclick = openLaunchers;
                line.append(el('span', '选择一个面，再点「AI 工作面」选择预设。'), button);
                body.append(line);
            }
            body.append(buildProfilesCard(state));
        } else if (section === 1) {
            body.append(buildPrivacyCard(state), buildDigestScheduleCard(state));
        } else {
            body.append(buildCustomActionsCard(state));
        }
    }

    function buildProfilesCard(current: AIAssistantState): HTMLElement {
        const card = el('div', undefined, 'settings-group ai-card');
        const head = el('div', undefined, 'ai-card-head');
        const headText = el('div');
        headText.append(
            el('h3', '模型与 API 配置'),
            el('p', current.encryptionAvailable
                ? '密钥经 Windows DPAPI 加密保存，鉴权时发给所选接口，不随备份导出。'
                : '密钥保存在本机受限文件中，鉴权时发给所选接口，不随备份导出。', 'ai-sub'),
        );

        headText.append(el('p', '自动分类和自动周报也会向启用的接口发送内容。', 'ai-sub'));
        const addWrap = el('div', undefined, 'ai-add-preset');
        const presetSelect = el('select');
        presetSelect.setAttribute('aria-label', '选择要添加的模型供应商预设');
        const placeholderOpt = el('option', '+ 添加模型配置…');
        placeholderOpt.value = '';
        presetSelect.append(placeholderOpt);
        for (const preset of AI_PROVIDER_PRESETS) {
            const opt = el('option', preset.displayName);
            opt.value = preset.id;
            presetSelect.append(opt);
        }
        presetSelect.onchange = () => {
            const presetId = presetSelect.value as AIProviderPresetId | '';
            presetSelect.value = '';
            if (!presetId) return;
            setFeedback('');
            selectProfile(makeDefaultAIProfile(presetId), true);
        };
        if (!current.settings.profiles.length && !draft) {
            const local = el('button', '配置本机 Ollama');
            local.type = 'button';
            local.onclick = () => selectProfile(makeDefaultAIProfile('ollama'), true);
            const choices = el('div', undefined, 'ai-schedule-row');
            choices.append(local, presetSelect);
            card.append(headText, el('p', '选择第一个模型。使用远端服务时，处理内容会发给该服务。'), choices);
            return card;
        }
        addWrap.append(presetSelect);
        head.append(headText, addWrap);
        card.append(head);

        const layout = el('div', undefined, 'ai-profile-layout');
        const list = el('div', undefined, 'ai-profile-list');
        for (const profile of current.settings.profiles) {
            const isSelected = !isNewDraft && draft?.id === profile.id;
            const isActive = current.settings.activeProfileID === profile.id;
            const item = el('button', undefined, `ai-profile-item${isSelected ? ' selected' : ''}`);
            item.type = 'button';
            const titleRow = el('div', undefined, 'ai-profile-item-title');
            titleRow.append(el('strong', profile.name));
            if (isActive) titleRow.append(el('span', '当前使用', 'ai-pill accent'));
            const sub = el('div', `${profile.model} · ${current.keyMasks[profile.id] ? '已存密钥' : profile.requiresAPIKey ? '未填密钥' : '免密钥'}`, 'ai-profile-item-sub');
            item.append(titleRow, sub);
            item.onclick = () => {
                setFeedback('');
                selectProfile(profile, false);
            };
            list.append(item);
        }
        if (isNewDraft && draft) {
            const item = el('button', undefined, 'ai-profile-item selected draft');
            item.type = 'button';
            item.append(
                el('strong', draft.name || '新模型配置（未保存）'),
                el('div', '未保存草稿', 'ai-profile-item-sub'),
            );
            list.append(item);
        }

        const form = el('div', undefined, 'ai-profile-form');
        if (draft) {
            const d = draft;
            const saved = current.settings.profiles.find(p => p.id === d.id);
            function resetKeyDraft() {
                draftAPIKey = '';
                clearAPIKey = false;
                revealDraftKey = false;
                cancelInFlightTest();
            }
            const isActive = !isNewDraft && current.settings.activeProfileID === d.id;

            const grid = el('div', undefined, 'ai-form-grid');

            // Preset
            const presetField = el('label', undefined, 'ai-field');
            presetField.append(el('span', '供应商预设'));
            const presetInput = el('select');
            for (const p of AI_PROVIDER_PRESETS) {
                const opt = el('option', p.displayName);
                opt.value = p.id;
                presetInput.append(opt);
            }
            presetInput.value = d.preset;
            presetInput.onchange = () => {
                const spec = AI_PROVIDER_PRESETS.find(p => p.id === presetInput.value);
                if (!spec) return;
                d.preset = spec.id;
                d.protocolKind = spec.protocolKind;
                d.baseURL = spec.baseURL;
                d.model = spec.model;
                d.requiresAPIKey = spec.requiresAPIKey;
                if (isNewDraft) d.name = spec.displayName;
                resetKeyDraft();
                renderBody();
            };
            presetField.append(presetInput);

            // Name
            const nameField = el('label', undefined, 'ai-field');
            nameField.append(el('span', '配置名称'));
            const nameInput = el('input');
            nameInput.type = 'text';
            nameInput.value = d.name;
            nameInput.placeholder = '例如：Google Gemini';
            nameInput.oninput = () => { d.name = nameInput.value; cancelInFlightTest(); };
            nameField.append(nameInput);

            // Protocol
            const protoField = el('label', undefined, 'ai-field');
            protoField.append(el('span', '接口协议'));
            const protoSelect = el('select');
            for (const [key, label] of Object.entries(AI_PROTOCOL_LABELS)) {
                const opt = el('option', label);
                opt.value = key;
                protoSelect.append(opt);
            }
            protoSelect.value = d.protocolKind;
            protoSelect.onchange = () => {
                d.protocolKind = protoSelect.value as AIProtocolKind;
                resetKeyDraft();
                renderBody();
            };
            protoField.append(protoSelect);

            // Model
            const modelField = el('label', undefined, 'ai-field');
            modelField.append(el('span', '模型名称'));
            const modelInput = el('input');
            modelInput.type = 'text';
            modelInput.value = d.model;
            modelInput.placeholder = '例如：gemini-2.5-flash / gpt-4o-mini';
            modelInput.oninput = () => { d.model = modelInput.value; cancelInFlightTest(); };
            modelField.append(modelInput);

            grid.append(presetField, nameField, protoField, modelField);

            // Base URL (full width)
            const urlField = el('label', undefined, 'ai-field full');
            urlField.append(el('span', 'Base URL（仅支持 HTTPS 或本机 localhost HTTP）'));
            const urlInput = el('input');
            urlInput.type = 'text';
            urlInput.value = d.baseURL;
            urlInput.placeholder = 'https://api.openai.com/v1';
            urlInput.oninput = () => {
                d.baseURL = urlInput.value;
                resetKeyDraft();
                keyInput.value = '';
                keyInput.type = 'password';
                eyeBtn.textContent = '显示';
                refreshKeyStatus();
            };
            urlField.append(urlInput);
            grid.append(urlField);

            // API Key (write-only)
            const keyField = el('div', undefined, 'ai-field full');
            const keyHeader = el('div', undefined, 'ai-key-header');
            keyHeader.append(el('span', 'API Key（只写不回显）'));
            const keyStatus = el('div', undefined, 'ai-key-status');
            keyHeader.append(keyStatus);

            const keyRow = el('div', undefined, 'ai-key-input-row');
            const keyInput = el('input');
            keyInput.type = revealDraftKey ? 'text' : 'password';
            keyInput.autocomplete = 'off';
            keyInput.spellcheck = false;
            keyInput.value = draftAPIKey;
            function refreshKeyStatus() {
                keyStatus.replaceChildren();
                const same = sharesCredentialScope(saved, d);
                const savedMask = same ? current.keyMasks[d.id] : undefined;
                keyInput.placeholder = !d.requiresAPIKey ? '免密钥模式不会发送密钥'
                    : savedMask && !clearAPIKey ? '输入新密钥以覆盖，留空保持不变' : '填写 API Key';
                if (saved && !same) {
                    keyStatus.append(el('span', d.requiresAPIKey ? '接口已更改，请重新填写密钥' : '保存后移除原接口密钥', 'ai-mask warn'));
                }
                if (savedMask && !clearAPIKey) {
                    keyStatus.append(el('span', `已保存：${savedMask}`, 'ai-mask'));
                    const clearBtn = el('button', '清除密钥', 'quiet ai-link-btn');
                    clearBtn.type = 'button';
                    clearBtn.onclick = () => { clearAPIKey = true; draftAPIKey = ''; cancelInFlightTest(); renderBody(); };
                    keyStatus.append(clearBtn);
                } else if (savedMask && clearAPIKey) {
                    keyStatus.append(el('span', '保存后将清除已存密钥', 'ai-mask warn'));
                    const undoBtn = el('button', '撤销', 'quiet ai-link-btn');
                    undoBtn.type = 'button';
                    undoBtn.onclick = () => { clearAPIKey = false; cancelInFlightTest(); renderBody(); };
                    keyStatus.append(undoBtn);
                }
            }
            refreshKeyStatus();
            keyInput.oninput = () => {
                draftAPIKey = keyInput.value;
                if (draftAPIKey.trim() && clearAPIKey) { clearAPIKey = false; refreshKeyStatus(); }
                cancelInFlightTest();
            };
            const eyeBtn = el('button', revealDraftKey ? '隐藏' : '显示', 'ai-eye-btn');
            eyeBtn.type = 'button';
            eyeBtn.title = '仅切换当前输入草稿的可见性，不会回显已保存的旧密钥';
            eyeBtn.onclick = () => {
                revealDraftKey = !revealDraftKey;
                keyInput.type = revealDraftKey ? 'text' : 'password';
                eyeBtn.textContent = revealDraftKey ? '隐藏' : '显示';
            };
            keyInput.disabled = eyeBtn.disabled = !d.requiresAPIKey;
            keyRow.append(keyInput, eyeBtn);
            keyField.append(keyHeader, keyRow);
            grid.append(keyField);

            // Auth & Timeout row
            const optsRow = el('div', undefined, 'ai-inline-opts');
            const authLabel = el('label', undefined, 'ai-check-label');
            const authCheck = el('input');
            authCheck.type = 'checkbox';
            authCheck.checked = d.requiresAPIKey;
            authCheck.onchange = () => { d.requiresAPIKey = authCheck.checked; resetKeyDraft(); renderBody(); };
            authLabel.append(authCheck, el('span', '需要 API Key 鉴权'));

            const timeoutWrap = el('label', undefined, 'ai-timeout-label');
            timeoutWrap.append(el('span', '超时（秒）'));
            const timeoutInput = el('input');
            timeoutInput.type = 'number';
            timeoutInput.min = '15';
            timeoutInput.max = '180';
            timeoutInput.value = String(d.timeoutSeconds);
            timeoutInput.onchange = () => {
                const v = Math.round(Number(timeoutInput.value));
                d.timeoutSeconds = Number.isFinite(v) ? Math.max(15, Math.min(180, v)) : 45;
                timeoutInput.value = String(d.timeoutSeconds);
                cancelInFlightTest();
            };
            timeoutWrap.append(timeoutInput);
            optsRow.append(authLabel, timeoutWrap);

            form.append(grid, optsRow);

            if (testResult) {
                form.append(el('div', testResult.text, `ai-test-result ${testResult.ok ? 'ok' : 'error'}`));
            }

            // Action buttons
            const actions = el('div', undefined, 'ai-form-actions');
            const testBtn = el('button', testing ? '正在测试连接…' : '测试连接');
            testBtn.type = 'button';
            testBtn.className = 'ai-test-connection';
            testBtn.disabled = testing;
            testBtn.onclick = () => {
                const gen = ++testGeneration;
                testing = true;
                testResult = null;
                renderBody();
                void window.tcube.testAIConnection({
                    profile: { ...d },
                    ...(draftAPIKey.trim() ? { draftAPIKey: draftAPIKey.trim() } : {}),
                    ...(clearAPIKey ? { clearAPIKey: true } : {}),
                }).then(res => {
                    if (disposed || gen !== testGeneration) return;
                    testing = false;
                    testResult = res.ok
                        ? { ok: true, text: `连接成功（耗时 ${res.latencyMs} ms）。` }
                        : { ok: false, text: res.error };
                    renderBody();
                }).catch(err => {
                    if (disposed || gen !== testGeneration) return;
                    testing = false;
                    testResult = { ok: false, text: err instanceof Error ? err.message : String(err) };
                    renderBody();
                });
            };
            actions.append(testBtn);

            const spacer = el('div', undefined, 'ai-spacer');
            actions.append(spacer);

            if (isNewDraft) {
                const cancelBtn = el('button', '取消');
                cancelBtn.type = 'button';
                cancelBtn.onclick = () => {
                    selectionEpoch++;
                    cancelInFlightTest();
                    isNewDraft = false;
                    draft = null;
                    if (state) syncSelectionFromState(state);
                };
                actions.append(cancelBtn);
            } else {
                const deleteBtn = el('button', '删除', 'danger');
                deleteBtn.type = 'button';
                deleteBtn.onclick = () => {
                    if (!window.confirm(`确定删除模型配置「${d.name}」及其已保存的本地 API Key 吗？`)) return;
                    const epoch = selectionEpoch;
                    cancelInFlightTest();
                    setFeedback('');
                    void window.tcube.deleteAIProfile(d.id).then(next => {
                        if (disposed) return;
                        if (epoch === selectionEpoch) {
                            draft = null;
                            selectedId = null;
                        }
                        setFeedback(`已删除模型配置「${d.name}」。`, 'ok');
                        syncSelectionFromState(next);
                    }).catch(err => { if (!disposed) setFeedback(err instanceof Error ? err.message : String(err), 'error'); });
                };
                actions.append(deleteBtn);
            }

            const save = (activate: boolean) => {
                const epoch = selectionEpoch;
                const savedProfile = { ...d };
                const keyToSave = draftAPIKey.trim();
                const shouldClear = clearAPIKey;
                cancelInFlightTest();
                setFeedback('');
                void window.tcube.saveAIProfile({
                    profile: savedProfile, activate,
                    ...(keyToSave ? { newAPIKey: keyToSave } : {}),
                    ...(shouldClear ? { clearAPIKey: true } : {}),
                }).then(next => {
                    if (disposed) return;
                    if (epoch === selectionEpoch) {
                        isNewDraft = false;
                        showSetupShortcut = !current.isConfigured && next.isConfigured;
                        selectedId = savedProfile.id;
                        draft = null;
                        draftAPIKey = '';
                        clearAPIKey = false;
                        revealDraftKey = false;
                    }
                    setFeedback(`已保存「${savedProfile.name}」。当前使用「${next.activeProfileName ?? "未选择"}」。`, 'ok');
                    syncSelectionFromState(next);
                }).catch(err => { if (!disposed) setFeedback(err instanceof Error ? err.message : String(err), 'error'); });
            };
            if (!isActive && current.settings.profiles.length) {
                const onlySave = el('button', '仅保存');
                onlySave.type = 'button';
                onlySave.onclick = () => save(false);
                actions.append(onlySave);
            }
            const saveBtn = el('button', isActive ? '保存配置' : '保存并启用', 'primary');
            saveBtn.type = 'button';
            saveBtn.onclick = () => save(true);
            actions.append(saveBtn);
            form.append(actions);
        }

        layout.append(list, form);
        card.append(layout);
        return card;
    }

    function buildPrivacyCard(current: AIAssistantState): HTMLElement {
        const card = el('div', undefined, 'settings-group ai-card');
        card.append(el('h3', '隐私与自动化策略'));
        const active = current.settings.profiles.find(profile => profile.id === current.settings.activeProfileID);
        if (active) {
            card.append(el('strong', '当前使用 · ' + active.name + ' · ' + modelEndpointLabel(active) + ' ' + new URL(active.baseURL).host));
        }
        card.append(el('p', '处理内容和必要的鉴权信息会发给当前接口。开启自动分类或自动周报后，应用会在后台发送内容。批量分类与周报排除带设备来源的剪贴板记录，敏感检测仅覆盖部分格式。', 'ai-sub'));

        const voiceRow = el('div', undefined, 'row ai-policy-row');
        const voiceLeft = el('div', undefined, 'ai-policy-text');
        const voiceLabel = el('label', undefined, 'ai-check-label');
        const voiceCheck = el('input');
        voiceCheck.type = 'checkbox';
        voiceCheck.checked = current.settings.voiceControlEnabled;
        voiceCheck.onchange = () => {
            setFeedback('');
            void window.tcube.setVoiceControlEnabled(voiceCheck.checked)
                .then(next => { if (disposed) return; setFeedback(voiceCheck.checked ? '已开启长按立方体语音控制。' : '已关闭长按立方体语音控制。', 'ok'); syncSelectionFromState(next); })
                .catch(err => { if (disposed) return; voiceCheck.checked = !voiceCheck.checked; setFeedback(err instanceof Error ? err.message : String(err), 'error'); });
        };
        voiceLabel.append(voiceCheck, el('strong', '长按立方体左键语音指令（本地离线识别）'));
        voiceLeft.append(
            voiceLabel,
            el('p', '原地长按立方体左键约 0.4 秒唤起语音浮层，松开左键自由说话，说完直接按回车执行（Esc 取消）。语音转文字在本地离线完成；常用指令优先本地匹配，自由表达或剪贴板口述交由当前 AI 模型理解并沿用敏感确认。', 'ai-sub'),
        );
        voiceRow.append(voiceLeft);
        card.append(voiceRow);

        const autoSubmitRow = el('div', undefined, 'row ai-policy-row');
        const autoSubmitLeft = el('div', undefined, 'ai-policy-text');
        const autoSubmitLabel = el('label', undefined, 'ai-check-label');
        const autoSubmitCheck = el('input');
        autoSubmitCheck.type = 'checkbox';
        autoSubmitCheck.checked = current.settings.voiceAutoSubmitEnabled;
        autoSubmitCheck.disabled = !current.settings.voiceControlEnabled;
        autoSubmitCheck.onchange = () => {
            setFeedback('');
            void window.tcube.setVoiceAutoSubmitEnabled(autoSubmitCheck.checked)
                .then(next => { if (disposed) return; setFeedback(autoSubmitCheck.checked ? '已开启语音停顿自动执行。' : '已关闭语音停顿自动执行（说完按回车执行）。', 'ok'); syncSelectionFromState(next); })
                .catch(err => { if (disposed) return; autoSubmitCheck.checked = !autoSubmitCheck.checked; setFeedback(err instanceof Error ? err.message : String(err), 'error'); });
        };
        autoSubmitLabel.append(autoSubmitCheck, el('strong', '语音说完停顿自动执行'));
        autoSubmitLeft.append(
            autoSubmitLabel,
            el('p', '默认关闭（说完按回车确认，避免思考停顿被打断）。开启后检测到说完并安静约 2 秒会自动提交执行。', 'ai-sub'),
        );
        autoSubmitRow.append(autoSubmitLeft);
        card.append(autoSubmitRow);

        const modelRow = el('div', undefined, 'row ai-policy-row');
        const modelLeft = el('div', undefined, 'ai-policy-text');
        const vm = voiceModelState;
        const statusSummary = !vm
            ? '正在检测离线语音模型状态…'
            : !vm.runtimeAvailable
                ? '离线语音运行时未就绪，请重新安装 T-Cube。'
                : vm.status === 'installed'
                    ? `已就绪 · ${vm.displayName}（${(vm.installedSizeBytes / (1024 * 1024)).toFixed(1)} MB，本地离线运行）`
                    : vm.status === 'downloading'
                        ? `正在下载 ${((vm.downloadedBytes / Math.max(1, vm.totalBytes)) * 100).toFixed(0)}%（${(vm.downloadedBytes / (1024 * 1024)).toFixed(1)} / ${(vm.totalBytes / (1024 * 1024)).toFixed(0)} MB）…`
                        : vm.status === 'error'
                            ? vm.error || '语音模型下载失败，请重试或导入本地目录。'
                            : `尚未下载 · ${vm.displayName}（约 ${vm.estimatedSizeMB} MB，按需下载，不占安装包体积）`;
        modelLeft.append(
            el('strong', '离线语音识别模型'),
            el('p', statusSummary, 'ai-sub'),
        );
        const modelActions = el('div', undefined, 'row');
        if (!vm || vm.status === 'notInstalled' || vm.status === 'error') {
            const downloadBtn = el('button', '下载模型');
            downloadBtn.type = 'button';
            downloadBtn.disabled = Boolean(vm && !vm.runtimeAvailable);
            downloadBtn.onclick = () => {
                setFeedback('');
                void window.tcube.downloadVoiceModel()
                    .then(next => { if (disposed) return; voiceModelState = next; renderBody(); })
                    .catch(err => { if (!disposed) setFeedback(err instanceof Error ? err.message : String(err), 'error'); });
            };
            const importBtn = el('button', '导入本地目录');
            importBtn.type = 'button';
            importBtn.onclick = () => {
                setFeedback('');
                void window.tcube.importVoiceModelDirectory()
                    .then(next => { if (disposed) return; voiceModelState = next; if (next.status === 'installed') setFeedback('已导入离线语音模型。', 'ok'); renderBody(); })
                    .catch(err => { if (!disposed) setFeedback(err instanceof Error ? err.message : String(err), 'error'); });
            };
            modelActions.append(downloadBtn, importBtn);
        } else if (vm.status === 'downloading') {
            const cancelBtn = el('button', '取消下载');
            cancelBtn.type = 'button';
            cancelBtn.onclick = () => {
                void window.tcube.cancelVoiceModelDownload()
                    .then(next => { if (disposed) return; voiceModelState = next; renderBody(); })
                    .catch(() => {});
            };
            modelActions.append(cancelBtn);
        } else {
            const deleteBtn = el('button', '删除模型');
            deleteBtn.type = 'button';
            deleteBtn.onclick = () => {
                if (!window.confirm('确定删除本机已下载的离线语音模型以释放磁盘空间吗？之后可随时重新下载。')) return;
                void window.tcube.deleteVoiceModel()
                    .then(next => { if (disposed) return; voiceModelState = next; setFeedback('已删除本地离线语音模型。', 'ok'); renderBody(); })
                    .catch(err => { if (!disposed) setFeedback(err instanceof Error ? err.message : String(err), 'error'); });
            };
            modelActions.append(deleteBtn);
        }
        modelRow.append(modelLeft, modelActions);
        card.append(modelRow);

        const archiveRow = el('div', undefined, 'row ai-policy-row');
        const archiveLeft = el('div', undefined, 'ai-policy-text');
        const archiveLabel = el('label', undefined, 'ai-check-label');
        const archiveCheck = el('input');
        archiveCheck.type = 'checkbox';
        archiveCheck.checked = current.settings.clipboardArchiveEnabled;
        archiveCheck.onchange = () => {
            setFeedback('');
            if (archiveCheck.checked) {
                pendingDisableArchive = false;
                void window.tcube.setClipboardArchiveEnabled({ enabled: true, clearExistingArchive: false })
                    .then(next => { if (disposed) return; setFeedback('已开启剪贴板本地 7 天归档。', 'ok'); syncSelectionFromState(next); })
                    .catch(err => { if (disposed) return; archiveCheck.checked = false; setFeedback(err instanceof Error ? err.message : String(err), 'error'); });
            } else {
                // Ask user whether to keep or wipe existing archive file before disabling.
                archiveCheck.checked = true;
                pendingDisableArchive = true;
                renderBody();
            }
        };
        archiveLabel.append(archiveCheck, el('strong', '剪贴板本地 7 天归档'));
        archiveLeft.append(
            archiveLabel,
            el('p', '默认关闭（退出即清空）。开启后仅将非敏感纯文本保存在本机最多 7 天 / 500 条，用于跨重启 AI 分类与每周汇总，绝不随配置备份导出。', 'ai-sub'),
        );

        const clearArchiveBtn = el('button', '清空本地归档');
        clearArchiveBtn.type = 'button';
        clearArchiveBtn.onclick = () => {
            if (!window.confirm('确定清空本地 7 天剪贴板归档文件吗？此操作不可撤销（不影响常用内容库）。')) return;
            setFeedback('');
            void window.tcube.clearClipboardArchive()
                .then(next => { if (disposed) return; setFeedback('已清空本地 7 天剪贴板归档。', 'ok'); syncSelectionFromState(next); })
                .catch(err => { if (!disposed) setFeedback(err instanceof Error ? err.message : String(err), 'error'); });
        };
        archiveRow.append(archiveLeft, clearArchiveBtn);
        card.append(archiveRow);

        if (pendingDisableArchive) {
            const confirmBar = el('div', undefined, 'ai-confirm-bar');
            confirmBar.append(el('span', '关闭本地 7 天归档时，是否同时删除已保存的本地归档文件？'));
            const keepBtn = el('button', '仅关闭（保留文件）');
            keepBtn.type = 'button';
            keepBtn.onclick = () => {
                pendingDisableArchive = false;
                void window.tcube.setClipboardArchiveEnabled({ enabled: false, clearExistingArchive: false })
                    .then(next => { if (disposed) return; setFeedback('已关闭本地归档（原归档文件已保留且不会参与汇总）。', 'ok'); syncSelectionFromState(next); })
                    .catch(err => { if (!disposed) setFeedback(err instanceof Error ? err.message : String(err), 'error'); });
            };
            const wipeBtn = el('button', '关闭并清空归档', 'danger');
            wipeBtn.type = 'button';
            wipeBtn.onclick = () => {
                pendingDisableArchive = false;
                void window.tcube.setClipboardArchiveEnabled({ enabled: false, clearExistingArchive: true })
                    .then(next => { if (disposed) return; setFeedback('已关闭并清空本地 7 天归档。', 'ok'); syncSelectionFromState(next); })
                    .catch(err => { if (!disposed) setFeedback(err instanceof Error ? err.message : String(err), 'error'); });
            };
            const cancelBtn = el('button', '取消', 'quiet');
            cancelBtn.type = 'button';
            cancelBtn.onclick = () => { pendingDisableArchive = false; renderBody(); };
            confirmBar.append(keepBtn, wipeBtn, cancelBtn);
            card.append(confirmBar);
        }

        const autoRow = el('div', undefined, 'row ai-policy-row');
        const autoLeft = el('div', undefined, 'ai-policy-text');
        const autoLabel = el('label', undefined, 'ai-check-label');
        const autoCheck = el('input');
        autoCheck.type = 'checkbox';
        autoCheck.checked = current.settings.autoCategorizeEnabled;
        autoCheck.disabled = !current.settings.clipboardArchiveEnabled;
        autoCheck.onchange = () => {
            setFeedback('');
            void window.tcube.setAutoCategorizeEnabled(autoCheck.checked)
                .then(next => { if (disposed) return; setFeedback(autoCheck.checked ? '已开启低频批量自动分类。' : '已关闭自动分类。', 'ok'); syncSelectionFromState(next); })
                .catch(err => { if (disposed) return; autoCheck.checked = !autoCheck.checked; setFeedback(err instanceof Error ? err.message : String(err), 'error'); });
        };
        autoLabel.append(autoCheck, el('strong', '新剪贴板内容低频批量自动分类'));
        autoLeft.append(
            autoLabel,
            el('p', '需先开启本地 7 天归档。仅处理开启后新增的本机记录，累计 5 条或等待 10 分钟后分类。关闭后清空等待队列。', 'ai-sub'),
        );
        autoRow.append(autoLeft);
        card.append(autoRow);

        return card;
    }

    function buildDigestScheduleCard(current: AIAssistantState): HTMLElement {
        const card = el('div', undefined, 'settings-group ai-card');
        const head = el('div', undefined, 'ai-card-head');
        const headText = el('div');
        headText.append(
            el('h3', '每周汇总计划'),
            el('p', '定时提醒和自动生成至少需要 3 条有效内容，手动生成不受此限制。汇总记录最多保留 52 期。', 'ai-sub'),
        );
        const openDigestBtn = el('button', '打开每周汇总…');
        openDigestBtn.type = 'button';
        openDigestBtn.onclick = () => {
            void window.tcube.showWeeklyDigest().catch(err => {
                if (!disposed) setFeedback(err instanceof Error ? err.message : String(err), 'error');
            });
        };
        head.append(headText, openDigestBtn);
        card.append(head);

        const sched = current.settings.weeklyDigestSchedule;
        const row = el('div', undefined, 'ai-schedule-row');

        const modeSel = el('select');
        modeSel.setAttribute('aria-label', '每周汇总触发模式');
        for (const [val, label] of DIGEST_MODE_OPTIONS) {
            const opt = el('option', label);
            opt.value = val;
            modeSel.append(opt);
        }
        modeSel.value = sched.mode;

        const daySel = el('select');
        daySel.setAttribute('aria-label', '每周汇总星期');
        for (const [val, label] of WEEKDAY_OPTIONS) {
            const opt = el('option', label);
            opt.value = String(val);
            daySel.append(opt);
        }
        daySel.value = String(sched.weekday);
        daySel.disabled = sched.mode === 'manual';

        const hourSel = el('select');
        hourSel.setAttribute('aria-label', '每周汇总时间');
        for (let h = 0; h < 24; h++) {
            const opt = el('option', `${String(h).padStart(2, '0')}:00`);
            opt.value = String(h);
            hourSel.append(opt);
        }
        hourSel.value = String(sched.hour);
        hourSel.disabled = sched.mode === 'manual';

        const saveSchedule = () => {
            setFeedback('');
            void window.tcube.updateWeeklyDigestSchedule({
                mode: modeSel.value as WeeklyDigestMode,
                weekday: Number(daySel.value),
                hour: Number(hourSel.value),
            }).then(next => {
                if (disposed) return;
                setFeedback('已更新每周汇总计划。', 'ok');
                syncSelectionFromState(next);
            }).catch(err => { if (!disposed) setFeedback(err instanceof Error ? err.message : String(err), 'error'); });
        };

        modeSel.onchange = saveSchedule;
        daySel.onchange = saveSchedule;
        hourSel.onchange = saveSchedule;

        row.append(
            el('span', '模式'), modeSel,
            el('span', '时间'), daySel, hourSel,
        );
        card.append(row);
        return card;
    }

    function buildCustomActionsCard(current: AIAssistantState): HTMLElement {
        const card = el('div', undefined, 'settings-group ai-card');
        card.append(
            el('h3', `自定义 AI 快捷指令（${current.settings.customTextActions.length} / ${MAX_AI_CUSTOM_ACTIONS}）`),
            el('p', '除内置的「中英互译 / 提炼要点 / 润色改写 / 提取待办 / 整理成模板」外，可在此添加个人常用 AI 文本处理指令，并可一键固定到立方体任一空位。', 'ai-sub'),
        );

        const list = el('div', undefined, 'ai-actions-list');
        if (!current.settings.customTextActions.length) {
            list.append(el('p', '暂无自定义 AI 快捷指令。', 'ai-empty'));
        }
        for (const action of current.settings.customTextActions) {
            const row = el('div', undefined, 'row ai-action-row');
            const info = el('div', undefined, 'ai-action-info');
            info.append(el('strong', action.title), el('div', action.instruction, 'ai-sub'));

            const pinSelect = el('select', undefined, 'ai-pin-select');
            pinSelect.setAttribute('aria-label', `将「${action.title}」固定到立方体`);
            const placeholder = el('option', '固定到立方体…');
            placeholder.value = '';
            pinSelect.append(placeholder);
            const actionUri = customAIActionURI(action.id);
            const groups = cubeSnapshot?.state.configuration.groups;
            for (const f of FACES) {
                const group = groups?.[f];
                const count = group ? group.slots.filter(Boolean).length : 0;
                const alreadyPinned = Boolean(group?.slots.some(s => s?.kind === 'action' && s.path.toLowerCase() === actionUri.toLowerCase()));
                const opt = el('option', `${group?.name ?? f}（${count}/4${alreadyPinned ? ' · 已固定' : ''}）`);
                opt.value = f;
                opt.disabled = count >= 4 || alreadyPinned;
                pinSelect.append(opt);
            }
            pinSelect.onchange = () => {
                const targetFace = pinSelect.value as Face | '';
                pinSelect.value = '';
                if (!targetFace) return;
                setFeedback('');
                void window.tcube.pinAIAction({ face: targetFace, actionUri, name: action.title }).then(async () => {
                    if (disposed) return;
                    cubeSnapshot = await window.tcube.getSnapshot().catch(() => cubeSnapshot);
                    renderedGroupsKey = cubeGroupsRenderKey(cubeSnapshot?.state.configuration.groups);
                    const faceName = cubeSnapshot?.state.configuration.groups[targetFace]?.name ?? targetFace;
                    setFeedback(`已将「${action.title}」固定到「${faceName}」。`, 'ok');
                    renderBody();
                }).catch(err => {
                    if (!disposed) setFeedback(err instanceof Error ? err.message : String(err), 'error');
                });
            };

            const editBtn = el('button', '编辑');
            editBtn.type = 'button';
            editBtn.onclick = () => {
                editingActionId = action.id;
                actionTitleDraft = action.title;
                actionInstructionDraft = action.instruction;
                renderBody();
            };
            const delBtn = el('button', '删除', 'danger');
            delBtn.type = 'button';
            delBtn.onclick = () => {
                setFeedback('');
                void window.tcube.deleteAICustomAction(action.id).then(next => {
                    if (disposed) return;
                    if (editingActionId === action.id) {
                        editingActionId = null;
                        actionTitleDraft = '';
                        actionInstructionDraft = '';
                    }
                    setFeedback(`已删除快捷指令「${action.title}」。`, 'ok');
                    syncSelectionFromState(next);
                }).catch(err => { if (!disposed) setFeedback(err instanceof Error ? err.message : String(err), 'error'); });
            };
            row.append(info, pinSelect, editBtn, delBtn);
            list.append(row);
        }
        card.append(list);

        const canAdd = editingActionId !== null || current.settings.customTextActions.length < MAX_AI_CUSTOM_ACTIONS;
        if (canAdd) {
            const form = el('div', undefined, 'ai-custom-action-form');
            const titleInput = el('input');
            titleInput.type = 'text';
            titleInput.placeholder = '指令名称（例如：转为周报要点）';
            titleInput.value = actionTitleDraft;
            titleInput.oninput = () => { actionTitleDraft = titleInput.value; };

            const instrInput = el('textarea');
            instrInput.rows = 2;
            instrInput.placeholder = '输入发送给模型的指令（例如：将下面文本改写为简洁的中文周报进展要点，突出产出与下一步）';
            instrInput.value = actionInstructionDraft;
            instrInput.oninput = () => { actionInstructionDraft = instrInput.value; };

            const btnRow = el('div', undefined, 'ai-form-actions');
            const saveBtn = el('button', editingActionId ? '更新指令' : '添加指令', 'primary');
            saveBtn.type = 'button';
            saveBtn.onclick = () => {
                const payload: AICustomTextAction = {
                    id: editingActionId ?? crypto.randomUUID(),
                    title: actionTitleDraft,
                    instruction: actionInstructionDraft,
                };
                setFeedback('');
                void window.tcube.saveAICustomAction(payload).then(next => {
                    if (disposed) return;
                    editingActionId = null;
                    actionTitleDraft = '';
                    actionInstructionDraft = '';
                    setFeedback(`已保存快捷指令「${payload.title.trim()}」。`, 'ok');
                    syncSelectionFromState(next);
                }).catch(err => { if (!disposed) setFeedback(err instanceof Error ? err.message : String(err), 'error'); });
            };
            btnRow.append(saveBtn);
            if (editingActionId) {
                const cancelBtn = el('button', '取消编辑', 'quiet');
                cancelBtn.type = 'button';
                cancelBtn.onclick = () => {
                    editingActionId = null;
                    actionTitleDraft = '';
                    actionInstructionDraft = '';
                    renderBody();
                };
                btnRow.append(cancelBtn);
            }
            form.append(titleInput, instrInput, btnRow);
            card.append(form);
        }

        return card;
    }

    const onFocusOut = () => {
        setTimeout(() => {
            if (!disposed && pendingBodyRender && !isEditingForm()) {
                renderBody();
            }
        }, 0);
    };
    root.addEventListener('focusout', onFocusOut);

    const unsubscribe = window.tcube.onAIStateChanged(next => {
        if (disposed) return;
        syncSelectionFromState(next, true);
    });
    const unsubscribeVoiceModel = window.tcube.onVoiceModelStateChanged(next => {
        if (disposed) return;
        voiceModelState = next;
        if (section === 1) scheduleBodyRender();
    });
    const unsubscribeState = window.tcube.onState(nextState => {
        if (disposed) return;
        cubeSnapshot = cubeSnapshot ? { ...cubeSnapshot, state: nextState } : { state: nextState, icons: {} };
        const nextKey = cubeGroupsRenderKey(nextState.configuration.groups);
        if (nextKey === renderedGroupsKey) return;
        renderedGroupsKey = nextKey;
        scheduleBodyRender();
    });

    void window.tcube.getSnapshot().then(snap => {
        if (disposed) return;
        cubeSnapshot = snap;
        const nextKey = cubeGroupsRenderKey(snap.state.configuration.groups);
        if (nextKey === renderedGroupsKey) return;
        renderedGroupsKey = nextKey;
        scheduleBodyRender();
    }).catch(() => {});

    void window.tcube.getAIState().then(next => {
        if (disposed) return;
        syncSelectionFromState(next);
    }).catch(err => {
        if (disposed) return;
        setFeedback(err instanceof Error ? err.message : String(err), 'error');
    });

    void window.tcube.getVoiceModelState().then(next => {
        if (disposed) return;
        voiceModelState = next;
        if (section === 1) scheduleBodyRender();
    }).catch(() => {});

    return () => {
        disposed = true;
        root.removeEventListener('focusout', onFocusOut);
        cancelInFlightTest();
        unsubscribe();
        unsubscribeVoiceModel();
        unsubscribeState();
    };
}
