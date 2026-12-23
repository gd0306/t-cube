import { AI_PROVIDER_PRESETS, modelEndpointLabel, type AIAssistantState, type BuiltInAITextActionId, type CubeAIActionOpenPayload } from '../shared/ai-assistant';
import type { SnippetField } from '../shared/productivity';
import { templateVariables } from '../core/snippet-template';

type Phase =
    | 'idle'
    | 'notConfigured'
    | 'missingCustomAction'
    | 'awaitingInput'
    | 'confirmingSensitive'
    | 'loading'
    | 'readyText'
    | 'readyTemplate'
    | 'failed';

const SENSITIVE_PREFIX = 'SENSITIVE_CONFIRM_REQUIRED:';
const MAX_SOURCE_CHARS = 12_000;

const app = document.getElementById('app') as HTMLElement;

let aiState: AIAssistantState | null = null;
let existingGroups: string[] = [];
let target: CubeAIActionOpenPayload['target'] = null;
let adHocInstruction: string | null = null;
let actionTitle = 'AI 快捷指令';
let phase: Phase = 'idle';
let sourceText = '';
let sourceTruncated = false;
let sourceExpanded = false;
let resultText = '';
let errorMessage = '';
let statusMessage = '';
let requestGeneration = 0;

let draftTitle = '';
let draftGroup = '';
let draftBody = '';
let draftIsTemplate = false;
let draftFields: SnippetField[] = [];

function accentForTarget(current: CubeAIActionOpenPayload['target']): { color: string; badge: string } {
    if (!current) return adHocInstruction ? { color: '#2563EB', badge: '语' } : { color: '#5B50C6', badge: 'AI' };
    if (current.kind === 'custom') return { color: '#DB2777', badge: '✦' };
    switch (current.actionId) {
        case 'translate': return { color: '#247AC2', badge: '译' };
        case 'polish': return { color: '#8B5CF6', badge: '润' };
        case 'summarize': return { color: '#0D9488', badge: '要' };
        case 'extractActions': return { color: '#EA580C', badge: '办' };
        case 'analyzeLog': return { color: '#087F8C', badge: '志' };
        case 'incidentBrief': return { color: '#BE641A', badge: '报' };
        case 'outline': return { color: '#5859B0', badge: '纲' };
        case 'captureTemplate': return { color: '#16A34A', badge: '模' };
    }
}

function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function normalizeSource(raw: string): void {
    if (raw.length > MAX_SOURCE_CHARS) {
        sourceText = raw.slice(0, MAX_SOURCE_CHARS);
        sourceTruncated = true;
    } else {
        sourceText = raw;
    }
}

function cleanError(error: unknown): string {
    const raw = error instanceof Error ? error.message : String(error);
    return raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '').trim();
}

function hasValidCustomAction(): boolean {
    if (!target || target.kind !== 'custom') return true;
    const id = target.customActionId.toLowerCase();
    return Boolean(aiState?.settings.customTextActions.some(a => a.id.toLowerCase() === id));
}

async function runAction(confirmedSensitive = false): Promise<void> {
    if (!target && !adHocInstruction) return;
    if (!aiState?.isConfigured) {
        phase = 'notConfigured';
        render();
        return;
    }
    if (!hasValidCustomAction()) {
        phase = 'missingCustomAction';
        render();
        return;
    }
    if (!sourceText.trim()) {
        sourceExpanded = true;
        phase = 'awaitingInput';
        render();
        return;
    }

    normalizeSource(sourceText);
    const generation = ++requestGeneration;
    phase = 'loading';
    errorMessage = '';
    statusMessage = '';
    render();

    try {
        if (target && target.kind === 'builtIn' && target.actionId === 'captureTemplate') {
            const draft = await window.tcube.generateStructuredSnippet({
                text: sourceText,
                confirmedSensitive,
            });
            if (generation !== requestGeneration) return;
            draftTitle = draft.title;
            draftGroup = draft.group;
            draftBody = draft.body;
            const vars = templateVariables(draft.body);
            draftIsTemplate = draft.isTemplate || vars.length > 0;
            draftFields = draft.fields.map(field => ({ ...field }));
            phase = 'readyTemplate';
            render();
            return;
        }

        const response = !target && adHocInstruction
            ? await window.tcube.runDirectAITextAction({
                text: sourceText,
                adHocInstruction,
                confirmedSensitive,
            })
            : target?.kind === 'builtIn'
                ? await window.tcube.runDirectAITextAction({
                    text: sourceText,
                    builtInAction: target.actionId as BuiltInAITextActionId,
                    confirmedSensitive,
                })
                : await window.tcube.runDirectAITextAction({
                    text: sourceText,
                    customActionId: target?.customActionId,
                    confirmedSensitive,
                });
        if (generation !== requestGeneration) return;
        resultText = response.output;
        phase = 'readyText';
        render();
    } catch (error) {
        if (generation !== requestGeneration) return;
        const msg = cleanError(error);
        if (msg.startsWith(SENSITIVE_PREFIX)) {
            phase = 'confirmingSensitive';
            render();
            return;
        }
        errorMessage = msg || '模型请求失败，请检查 AI 助手设置。';
        phase = 'failed';
        render();
    }
}

function requiresSourceReview(): boolean {
    return target?.kind === 'builtIn' && (target.actionId === 'analyzeLog' || target.actionId === 'incidentBrief');
}

function startFromClipboard(): void {
    if (!sourceText.trim() || requiresSourceReview()) {
        sourceExpanded = true;
        phase = 'awaitingInput';
        render();
        return;
    }
    sourceExpanded = false;
    void runAction(false);
}

async function rereadClipboardAndRun(): Promise<void> {
    statusMessage = '';
    const generation = ++requestGeneration;
    try {
        const clip = await window.tcube.readCubeAIClipboard();
        if (generation !== requestGeneration) return;
        sourceText = clip.text;
        sourceTruncated = clip.truncated;
        startFromClipboard();
    } catch (error) {
        if (generation !== requestGeneration) return;
        statusMessage = cleanError(error);
        render();
    }
}

async function copyOrPaste(paste: boolean): Promise<void> {
    if (!resultText) {
        statusMessage = '结果内容为空。';
        render();
        return;
    }
    try {
        const res = await window.tcube.useCubeAIText({ text: resultText, paste });
        if (res.status === 'copied-fallback') {
            statusMessage = res.message ?? '已复制到剪贴板，请手动 Ctrl+V 粘贴。';
            render();
            return;
        }
        await window.tcube.dismissCubeAI();
    } catch (error) {
        statusMessage = cleanError(error);
        render();
    }
}

function buildSanitizedDraft(): { ok: true; draft: { title: string; group: string; body: string; fields: SnippetField[]; isTemplate: boolean } } | { ok: false; error: string } {
    const title = draftTitle.trim();
    if (!title) return { ok: false, error: '请填写常用内容标题。' };
    const group = draftGroup.trim();
    const fields: SnippetField[] = [];
    for (const field of draftFields) {
        const label = field.label.trim();
        const value = field.value.trim();
        if (!label && !value) continue;
        if (!label && value) return { ok: false, error: '请为已填写内容的字段补充字段名称，或删除该行。' };
        fields.push({ id: field.id, label, value: field.value });
    }
    const hasContent = draftBody.trim().length > 0 || fields.some(f => f.value.trim().length > 0);
    if (!hasContent) return { ok: false, error: '请填写正文内容或至少一个结构化字段。' };
    return { ok: true, draft: { title, group, body: draftBody, fields, isTemplate: draftIsTemplate } };
}

async function saveTemplateDirect(): Promise<void> {
    const validated = buildSanitizedDraft();
    if (!validated.ok) {
        statusMessage = validated.error;
        render();
        return;
    }
    try {
        await window.tcube.saveCubeAITemplate(validated.draft);
    } catch (error) {
        statusMessage = cleanError(error);
        render();
    }
}

async function openDraftInFullLibrary(): Promise<void> {
    const cleanedFields = draftFields.filter(f => f.label.trim() || f.value.trim());
    try {
        await window.tcube.openCubeAIDraftInLibrary({
            title: draftTitle.trim() || '新建模板',
            group: draftGroup.trim(),
            body: draftBody,
            fields: cleanedFields,
            isTemplate: draftIsTemplate,
        });
    } catch (error) {
        statusMessage = cleanError(error);
        render();
    }
}

function buildSourceSection(): HTMLElement | null {
    if (!sourceText && !sourceExpanded) return null;
    const box = el('div', 'source-box');
    const head = el('div', 'source-head');
    const singleLine = sourceText.replace(/\r?\n/g, ' ').trim().slice(0, 100);
    const toggle = el('button', 'source-toggle', sourceExpanded ? '▾ 原文' : `▸ 原文：${singleLine}`);
    toggle.type = 'button';
    toggle.onclick = () => { sourceExpanded = !sourceExpanded; render(); };
    head.append(toggle, el('span', 'source-meta', `${sourceText.length} 字`));
    if (sourceTruncated) head.append(el('span', 'trunc-tag', '已截取'));
    box.append(head);

    if (sourceExpanded) {
        const ta = el('textarea', 'source-editor');
        ta.value = sourceText;
        ta.placeholder = '输入或粘贴原文…';
        ta.oninput = () => { sourceText = ta.value; sourceTruncated = false; };
        const actions = el('div', 'source-actions');
        const rereadBtn = el('button', 'btn small', '重读剪贴板');
        rereadBtn.type = 'button';
        rereadBtn.onclick = () => { void rereadClipboardAndRun(); };
        const rerunBtn = el('button', 'btn small primary', '用此原文重新生成');
        rerunBtn.type = 'button';
        rerunBtn.disabled = phase === 'loading';
        rerunBtn.onclick = () => {
            sourceExpanded = false;
            void runAction(false);
        };
        actions.append(rereadBtn, rerunBtn);
        box.append(ta, actions);
    }
    return box;
}

function updateModelLabel(model: HTMLElement): void {
    const settings = aiState?.settings;
    const active = settings?.profiles.find(profile => profile.id === settings.activeProfileID);
    model.hidden = !aiState?.activeProfileName;
    const isDefaultOllama = active?.preset === 'ollama'
        && active.name === AI_PROVIDER_PRESETS.find(preset => preset.id === 'ollama')?.displayName;
    const name = isDefaultOllama ? 'Ollama' : active?.name;
    model.textContent = active ? modelEndpointLabel(active) + ' · ' + name : aiState?.activeProfileName ?? '';
    model.title = active ? new URL(active.baseURL).host : '';
}

function render(): void {
    app.replaceChildren();
    const accent = accentForTarget(target);

    // Header
    const header = el('header', 'header');
    const icon = el('span', 'badge-icon', accent.badge);
    icon.style.background = accent.color;
    const title = el('span', 'header-title', actionTitle);
    title.title = actionTitle;
    header.append(icon, title);
    const model = el('span', 'model-pill');
    updateModelLabel(model);
    header.append(model);
    header.append(el('span', 'spacer'));

    const regenBtn = el('button', 'icon-btn', '↻');
    regenBtn.type = 'button';
    regenBtn.title = '基于当前原文重新生成';
    regenBtn.setAttribute('aria-label', '重新生成');
    regenBtn.disabled = phase === 'awaitingInput' || phase === 'loading' || phase === 'notConfigured' || phase === 'missingCustomAction' || !sourceText.trim();
    regenBtn.onclick = () => { void runAction(false); };

    const closeBtn = el('button', 'icon-btn', '✕');
    closeBtn.type = 'button';
    closeBtn.title = '关闭（Esc）';
    closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.onclick = () => {
        resetCard();
        void window.tcube.dismissCubeAI();
    };
    header.append(regenBtn, closeBtn);
    app.append(header);

    // Body
    const body = el('section', 'body');
    if (phase === 'notConfigured') {
        const card = el('div', 'prompt-card');
        card.append(
            el('h2', undefined, '尚未配置 AI 助手'),
            el('p', undefined, '请先在「设置 → AI 助手」配置模型接口与 API Key（或本地 Ollama），配置后即可一键使用立方体 AI 动作。'),
        );
        const openBtn = el('button', 'btn primary', '打开 AI 助手设置');
        openBtn.type = 'button';
        openBtn.onclick = () => { resetCard(); void window.tcube.openAISettings(); };
        card.append(openBtn);
        body.append(card);
    } else if (phase === 'missingCustomAction') {
        const card = el('div', 'prompt-card');
        card.append(
            el('h2', undefined, '未找到对应的自定义指令'),
            el('p', undefined, '该槽位绑定的自定义 AI 指令可能已被删除，或尚未在本机配置。'),
        );
        const openBtn = el('button', 'btn primary', '前往 AI 助手配置');
        openBtn.type = 'button';
        openBtn.onclick = () => { resetCard(); void window.tcube.openAISettings(); };
        card.append(openBtn);
        body.append(card);
    } else if (phase === 'awaitingInput') {
        const topRow = el('div', 'source-actions');
        topRow.append(el('span', 'field-label', requiresSourceReview() ? '发送前请移除密钥等敏感信息' : '输入或粘贴需要处理的原文'));
        const rereadBtn = el('button', 'btn small', '重读剪贴板');
        rereadBtn.type = 'button';
        rereadBtn.onclick = () => { void rereadClipboardAndRun(); };
        topRow.append(rereadBtn);

        const ta = el('textarea', 'result-editor');
        ta.value = sourceText;
        ta.placeholder = '当前剪贴板无纯文本，可在此粘贴（Ctrl+V）或输入内容后点击运行…';
        ta.oninput = () => {
            sourceText = ta.value;
            sourceTruncated = false;
            const runBtn = document.getElementById('run-manual-btn') as HTMLButtonElement | null;
            if (runBtn) runBtn.disabled = !sourceText.trim();
        };
        body.append(topRow);
        if (sourceTruncated) body.append(el('span', 'trunc-tag', `已截取前 ${MAX_SOURCE_CHARS} 个字符`));
        body.append(ta);
        queueMicrotask(() => ta.focus());
    } else if (phase === 'confirmingSensitive') {
        const src = buildSourceSection();
        if (src) body.append(src);
        const banner = el('div', 'banner warn');
        banner.append(
            el('h3', undefined, '检测到疑似密钥、私钥或敏感凭证'),
            el('p', undefined, '为避免意外上传敏感信息，已暂停自动发送给大模型。确认无敏感内容后可点击「仍然运行」。'),
        );
        const actions = el('div', 'banner-actions');
        const confirmBtn = el('button', 'btn warn-primary small', '仍然运行');
        confirmBtn.type = 'button';
        confirmBtn.onclick = () => { void runAction(true); };
        const cancelBtn = el('button', 'btn small', '取消');
        cancelBtn.type = 'button';
        cancelBtn.onclick = () => { sourceExpanded = true; phase = 'awaitingInput'; render(); };
        actions.append(confirmBtn, cancelBtn);
        banner.append(actions);
        body.append(banner);
    } else if (phase === 'loading') {
        const src = buildSourceSection();
        if (src) body.append(src);
        const card = el('div', 'prompt-card');
        card.append(el('div', 'spinner'), el('p', undefined, `正在执行「${actionTitle}」…`));
        const cancelBtn = el('button', 'btn small', '取消');
        cancelBtn.type = 'button';
        cancelBtn.onclick = () => {
            requestGeneration++;
            void window.tcube.cancelCubeAIRequest();
            statusMessage = '已取消生成。';
            sourceExpanded = true;
            phase = 'awaitingInput';
            render();
        };
        card.append(cancelBtn);
        body.append(card);
    } else if (phase === 'failed') {
        const src = buildSourceSection();
        if (src) body.append(src);
        const banner = el('div', 'banner error');
        banner.append(el('h3', undefined, '执行失败'), el('p', undefined, errorMessage));
        const actions = el('div', 'banner-actions');
        const retryBtn = el('button', 'btn primary small', '重试');
        retryBtn.type = 'button';
        retryBtn.onclick = () => { void runAction(false); };
        const settingsBtn = el('button', 'btn small', 'AI 助手设置');
        settingsBtn.type = 'button';
        settingsBtn.onclick = () => { resetCard(); void window.tcube.openAISettings(); };
        actions.append(retryBtn, settingsBtn);
        banner.append(actions);
        body.append(banner);
    } else if (phase === 'readyText') {
        const src = buildSourceSection();
        if (src) body.append(src);
        const ta = el('textarea', 'result-editor');
        ta.value = resultText;
        ta.setAttribute('aria-label', 'AI 处理结果');
        ta.oninput = () => { resultText = ta.value; };
        body.append(ta);
        queueMicrotask(() => ta.focus());
    } else if (phase === 'readyTemplate') {
        const src = buildSourceSection();
        if (src) body.append(src);
        const form = el('div', 'form-grid');
        const topRow = el('div', 'form-row');

        const titleWrap = el('div', 'field-group');
        titleWrap.append(el('span', 'field-label', '标题'));
        const titleInput = el('input');
        titleInput.type = 'text';
        titleInput.value = draftTitle;
        titleInput.placeholder = '模板名称';
        titleInput.oninput = () => { draftTitle = titleInput.value; };
        titleWrap.append(titleInput);

        const groupWrap = el('div', 'field-group');
        groupWrap.append(el('span', 'field-label', '分组'));
        const groupInput = el('input');
        groupInput.type = 'text';
        groupInput.value = draftGroup;
        groupInput.placeholder = '可选分组';
        if (existingGroups.length) {
            const listId = 'cube-ai-group-list';
            groupInput.setAttribute('list', listId);
            const datalist = document.createElement('datalist');
            datalist.id = listId;
            for (const g of existingGroups) {
                const opt = document.createElement('option');
                opt.value = g;
                datalist.append(opt);
            }
            groupWrap.append(datalist);
        }
        groupInput.oninput = () => { draftGroup = groupInput.value; };
        groupWrap.append(groupInput);
        topRow.append(titleWrap, groupWrap);
        form.append(topRow);

        const toggleRow = el('div', 'template-toggle-row');
        const toggleLabel = document.createElement('label');
        const toggleCheck = document.createElement('input');
        toggleCheck.type = 'checkbox';
        toggleCheck.checked = draftIsTemplate;
        toggleCheck.onchange = () => { draftIsTemplate = toggleCheck.checked; };
        toggleLabel.append(toggleCheck, document.createTextNode('作为 {{变量}} 模板'));
        const varInfo = el('span', 'var-hint');
        const updateVarHint = () => {
            const vars = templateVariables(draftBody);
            const hasBuiltIn = /\{\{\s*(?:date|time|datetime|clipboard|日期|时间|日期时间|剪贴板)\s*\}\}/i.test(draftBody);
            varInfo.textContent = vars.length
                ? `变量：${vars.join(' · ')}`
                : hasBuiltIn ? '含内置日期/剪贴板变量' : '';
        };
        updateVarHint();
        toggleRow.append(toggleLabel, varInfo);
        form.append(toggleRow);

        const bodyWrap = el('div', 'field-group');
        bodyWrap.append(el('span', 'field-label', '正文'));
        const bodyTa = el('textarea', 'template-body-editor');
        bodyTa.value = draftBody;
        bodyTa.placeholder = '输入模板正文，支持 {{变量名}} 占位符…';
        bodyTa.oninput = () => { draftBody = bodyTa.value; updateVarHint(); };
        bodyWrap.append(bodyTa);
        form.append(bodyWrap);

        if (draftFields.length) {
            const kvList = el('div', 'kv-list');
            const kvHead = el('div', 'kv-head');
            kvHead.append(el('span', 'field-label', '结构化字段'));
            const addFieldBtn = el('button', 'btn small', '+ 添加字段');
            addFieldBtn.type = 'button';
            addFieldBtn.onclick = () => {
                draftFields.push({ id: crypto.randomUUID(), label: '', value: '' });
                render();
            };
            kvHead.append(addFieldBtn);
            kvList.append(kvHead);

            for (const field of draftFields) {
                const row = el('div', 'kv-row');
                const k = el('input');
                k.type = 'text';
                k.value = field.label;
                k.placeholder = '字段名';
                k.oninput = () => { field.label = k.value; };
                const v = el('input');
                v.type = 'text';
                v.value = field.value;
                v.placeholder = '内容';
                v.oninput = () => { field.value = v.value; };
                const del = el('button', 'icon-btn', '−');
                del.type = 'button';
                del.setAttribute('aria-label', '删除字段');
                del.onclick = () => {
                    draftFields = draftFields.filter(item => item.id !== field.id);
                    render();
                };
                row.append(k, v, del);
                kvList.append(row);
            }
            form.append(kvList);
        }
        body.append(form);
    }
    app.append(body);

    if (statusMessage) {
        app.append(el('div', 'status-bar', statusMessage));
    }

    // Footer
    if (phase === 'awaitingInput' || phase === 'readyText' || phase === 'readyTemplate') {
        const footer = el('footer', 'footer');
        if (phase === 'awaitingInput') {
            footer.append(el('span', 'footer-hint', '支持 Ctrl+V 粘贴 · Ctrl+Enter 运行'), el('span', 'spacer'));
            const runBtn = el('button', 'btn primary', `执行 ${actionTitle}`);
            runBtn.id = 'run-manual-btn';
            runBtn.title = runBtn.textContent ?? '';
            runBtn.type = 'button';
            runBtn.disabled = !sourceText.trim();
            runBtn.onclick = () => { sourceExpanded = false; void runAction(false); };
            footer.append(runBtn);
        } else if (phase === 'readyText') {
            const saveBtn = el('button', 'btn', '存为常用内容');
            saveBtn.type = 'button';
            saveBtn.onclick = () => {
                if (!resultText.trim()) return;
                void window.tcube.dismissCubeAI().then(() => window.tcube.showLibrary(resultText));
            };
            const copyBtn = el('button', 'btn', '复制');
            copyBtn.type = 'button';
            copyBtn.onclick = () => { void copyOrPaste(false); };
            const pasteBtn = el('button', 'btn primary', '粘贴 Ctrl+Enter');
            pasteBtn.type = 'button';
            pasteBtn.onclick = () => { void copyOrPaste(true); };
            footer.append(saveBtn, el('span', 'spacer'), copyBtn, pasteBtn);
        } else if (phase === 'readyTemplate') {
            const fullBtn = el('button', 'btn', '在完整库中编辑');
            fullBtn.type = 'button';
            fullBtn.onclick = () => { void openDraftInFullLibrary(); };
            const saveBtn = el('button', 'btn primary', '保存入库 Ctrl+Enter');
            saveBtn.type = 'button';
            saveBtn.onclick = () => { void saveTemplateDirect(); };
            footer.append(fullBtn, el('span', 'spacer'), saveBtn);
        }
        app.append(footer);
    }
}

document.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
        event.preventDefault();
        resetCard();
        void window.tcube.dismissCubeAI();
        return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        if (phase === 'awaitingInput' && sourceText.trim()) {
            event.preventDefault();
            sourceExpanded = false;
            void runAction(false);
        } else if (phase === 'readyText') {
            event.preventDefault();
            void copyOrPaste(true);
        } else if (phase === 'readyTemplate') {
            event.preventDefault();
            void saveTemplateDirect();
        }
    }
});

function resetCard(): void {
    requestGeneration++;
    target = null;
    aiState = null;
    phase = 'idle';
    sourceText = resultText = draftTitle = draftGroup = draftBody = '';
    sourceExpanded = sourceTruncated = draftIsTemplate = false;
    draftFields = [];
    existingGroups = [];
    app.replaceChildren();
}

window.tcube.onAIStateChanged(nextState => {
    if (!target) return;
    aiState = nextState;
    const model = app.querySelector<HTMLElement>('.model-pill');
    if (model) updateModelLabel(model);
    if (phase === 'notConfigured' && nextState.isConfigured) {
        phase = 'awaitingInput';
        sourceExpanded = true;
        render();
    }
});

window.tcube.onCubeAIActionOpened(payload => {
    requestGeneration++;
    target = payload.target;
    adHocInstruction = payload.adHocInstruction?.trim() || null;
    actionTitle = payload.slotTitle || payload.target?.name || '语音指令';
    aiState = payload.aiState;
    existingGroups = payload.existingGroups;
    sourceText = payload.sourceText;
    sourceTruncated = payload.truncated;
    resultText = '';
    errorMessage = '';
    statusMessage = '';
    draftTitle = '';
    draftGroup = '';
    draftBody = '';
    draftIsTemplate = false;
    draftFields = [];

    if (!aiState.isConfigured) {
        sourceText = '';
        sourceTruncated = false;
        sourceExpanded = false;
        phase = 'notConfigured';
        render();
        return;
    }
    if (!hasValidCustomAction()) {
        sourceExpanded = false;
        phase = 'missingCustomAction';
        render();
        return;
    }
    startFromClipboard();
});

render();
