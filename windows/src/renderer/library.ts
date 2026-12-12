import { ClipboardHistoryPanel } from './clipboard-history';
import { WeeklyDigestPanel } from './weekly-digest';
import type {} from '../shared/contracts';
import type { CubeAITemplateDraftInput, SnippetGroupSuggestion } from '../shared/ai-assistant';
import { templateFields, renderTemplate, templateUsesClipboard } from '../core/snippet-template';
import type { SnippetLibrary, TextSnippet, SnippetField } from '../shared/productivity';
import { filteredSnippets, fullSnippetText, SNIPPET_LIMITS, validateSnippetText } from '../core/snippet-library';
const SENSITIVE_PREFIX = 'SENSITIVE_CONFIRM_REQUIRED:';
const bridge = window.tcube;
let mode: 'library' | 'history' | 'digest' = 'library';
function setMode(next: typeof mode) {
    document.querySelector<HTMLElement>('#library-transfer:popover-open')?.hidePopover();
    mode = next;
    document.querySelector<HTMLElement>('footer #status')!.hidden = next !== 'library';
    const title = document.querySelector<HTMLElement>('header h1');
    if (title) title.textContent = next === 'library' ? '常用内容' : next === 'history' ? '剪贴板历史' : '每周汇总';
    document.querySelector<HTMLElement>('#library-panel')!.hidden = next !== 'library';
    document.querySelector<HTMLElement>('#history-panel')!.hidden = next !== 'history';
    document.querySelector<HTMLElement>('#digest-panel')!.hidden = next !== 'digest';
    document.querySelector<HTMLElement>('#snippet-actions')!.hidden = next !== 'library';
    document.querySelector('#library-mode')!.setAttribute('aria-pressed', String(next === 'library'));
    document.querySelector('#history-mode')!.setAttribute('aria-pressed', String(next === 'history'));
    document.querySelector('#digest-mode')!.setAttribute('aria-pressed', String(next === 'digest'));
}
const historyPanel = new ClipboardHistoryPanel(document.querySelector<HTMLElement>('#history-panel')!, bridge, text => {
    if (newDraft(text)) setMode('library');
});
const digestPanel = new WeeklyDigestPanel(document.querySelector<HTMLElement>('#digest-panel')!, bridge, (title, body) => {
    if (newDraft(body, title)) setMode('library');
});
const transfer = document.querySelector<HTMLElement>('#library-transfer')!;
transfer.addEventListener('click', event => {
    if (event.target instanceof HTMLButtonElement) transfer.hidePopover();
});
document.querySelector<HTMLButtonElement>('#library-mode')!.onclick = () => setMode('library');
document.querySelector<HTMLButtonElement>('#history-mode')!.onclick = () => setMode('history');
document.querySelector<HTMLButtonElement>('#digest-mode')!.onclick = () => setMode('digest');
const list = document.querySelector<HTMLElement>('#list')!, detail = document.querySelector<HTMLElement>('#detail')!, error = document.querySelector<HTMLElement>('#error')!, status = document.querySelector<HTMLElement>('#status')!;
const search = document.querySelector<HTMLInputElement>('#search')!, favorites = document.querySelector<HTMLInputElement>('#favorites')!, group = document.querySelector<HTMLSelectElement>('#group')!;
let displayedItems: TextSnippet[] = [];
let capturePending: { text: string; autoFillAI: boolean } | undefined;
let draftPending: CubeAITemplateDraftInput | undefined;
let aiFillGen = 0;
let aiFillingDraftId: string | null = null;
let templateFill: { text: string; paste: boolean; values: Record<string, string>; snapshot: { now: Date; clipboard: string } } | undefined;
let library: SnippetLibrary = { version: 1, items: [] }, selectedId: string | undefined, draft: TextSnippet | undefined, busy = false, blocked = false, reloadPending = false;
function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node;
}
function button(text: string, action: () => void, className?: string) { const node = element('button', text, className); node.type = 'button'; node.onclick = () => { if (!busy) action(); }; return node; }
function actions(...nodes: HTMLElement[]) { const node = element('div', undefined, 'actions'); node.append(...nodes); return node; }
function setError(reason?: unknown) { error.hidden = !reason; error.textContent = reason instanceof Error ? reason.message : reason ? String(reason) : ''; }
const priorDisabled = new WeakMap<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement, boolean>();
function updateBusyControls() {
    // History and digest render independently while the snippet store is loading.
    document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement>(
        ':is(#library-panel, #snippet-actions, .library-modes) :is(input, textarea, select, button)',
    ).forEach(control => {
        if (busy) {
            if (!priorDisabled.has(control)) priorDisabled.set(control, control.disabled);
            control.disabled = true;
        } else if (priorDisabled.has(control)) {
            control.disabled = priorDisabled.get(control)!;
            priorDisabled.delete(control);
        }
    });
    detail.setAttribute('aria-busy', String(busy));
}
async function run(action: () => Promise<void>) { if (busy) return; busy = true; updateBusyControls(); setError(); try { await action(); } catch (reason) { setError(reason); } finally { busy = false; if (document.hidden && templateFill) { templateFill = undefined; render(); } updateBusyControls(); if (reloadPending) { reloadPending = false; void run(reloadLibrary); } else if (draftPending !== undefined) { const pending = draftPending; draftPending = undefined; handleIncomingDraft(pending); } else if (capturePending !== undefined) { const pending = capturePending; capturePending = undefined; handleCapture(pending.text, pending.autoFillAI); } } }
function visible() { return displayedItems; }
function update(next: SnippetLibrary) { library = next; renderGroups(); render(); }
function renderGroups() {
    const previous = group.value; group.replaceChildren(new Option('全部分组', ''));
    [...new Set(library.items.map(item => item.group).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN')).forEach(value => group.add(new Option(value, value)));
    if ([...group.options].some(option => option.value === previous)) group.value = previous;
}
function render() {
    const items = displayedItems = filteredSnippets(library, { query: search.value, group: group.value || undefined, favoritesOnly: favorites.checked });
    if (!items.some(item => item.id === selectedId)) selectedId = items[0]?.id;
    list.replaceChildren(); document.querySelector('#count')!.textContent = `${items.length} 条内容`;
    for (const item of items) {
        const row = button('', () => { if (!allowDiscard()) return; aiFillGen++; aiFillingDraftId = null; selectedId = item.id; draft = undefined; templateFill = undefined; render(); }, `item${item.id === selectedId && !draft ? ' active' : ''}`);
        row.setAttribute('aria-pressed', String(item.id === selectedId && !draft));
        row.append(element('strong', `${item.isFavorite ? '★ ' : ''}${item.title}`), element('span', `${item.group || '未分组'} · ${fullSnippetText(item).slice(0, 120).replace(/\n/g, ' ')}`)); list.append(row);
    }
    renderDetail();
    for (const id of ['#add', '#capture', '#ai-group-snippets', '#export-library', '#import-merge', '#import-replace']) {
        const control = document.querySelector<HTMLButtonElement>(id);
        if (!control) continue;
        control.disabled = blocked;
        if (busy) priorDisabled.set(control, blocked);
    }
    // Rendering can replace controls while an operation is pending. Preserve each
    // control's own disabled state so completion does not enable unavailable actions.
    updateBusyControls();
}
function allowDiscard() { return (!draft && !templateFill) || window.confirm(templateFill ? '模板尚未使用，放弃填写？' : '当前编辑尚未保存，放弃修改？'); }
function newDraft(text = '', titleOverride?: string) {
    if (blocked || !allowDiscard()) return false;
    validateSnippetText(text);
    aiFillGen++;
    aiFillingDraftId = null;
    templateFill = undefined;
    draft = { id: crypto.randomUUID(), title: titleOverride ?? (text.split(/\r?\n/).find(line => line.trim())?.slice(0, 40) ?? ''), group: group.value, body: text, fields: [], isFavorite: false };
    status.textContent = text ? '请检查收录文字，点击保存后才会加入内容库。' : '填写正文或字段，保存后即可快速使用。'; render(); return true;
}
async function runAIAutofillForDraft(targetDraft: TextSnippet, sourceText: string, confirmedSensitive = false): Promise<void> {
    if (!sourceText.trim()) {
        setError('请先填写正文内容，再使用 AI 智能填表。');
        return;
    }
    const gen = ++aiFillGen;
    const targetId = targetDraft.id;
    const aiState = await bridge.getAIState().catch(() => null);
    if (gen !== aiFillGen || !draft || draft.id !== targetId) return;
    if (aiState && !aiState.isConfigured) {
        if (window.confirm('尚未配置大模型 API，是否前往「设置 → AI 助手」配置？')) {
            void bridge.openAISettings().catch(() => {});
        }
        return;
    }
    aiFillingDraftId = targetId;
    setError();
    status.textContent = '正在调用 AI 智能整理标题、分组与字段…';
    renderDetail();
    try {
        const result = await bridge.generateStructuredSnippet({
            text: sourceText,
            ...(confirmedSensitive ? { confirmedSensitive: true } : {}),
        });
        if (gen !== aiFillGen || !draft || draft.id !== targetId) return;
        draft.title = result.title;
        draft.group = result.group;
        draft.body = result.body;
        draft.fields = result.fields;
        draft.isTemplate = result.isTemplate;
        status.textContent = 'AI 已填充建议内容，请检查后点击「保存内容」。';
    } catch (err) {
        if (gen !== aiFillGen || !draft || draft.id !== targetId) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes(SENSITIVE_PREFIX)) {
            const prompt = msg.slice(msg.indexOf(SENSITIVE_PREFIX) + SENSITIVE_PREFIX.length);
            if (window.confirm(prompt)) {
                aiFillingDraftId = null;
                await runAIAutofillForDraft(targetDraft, sourceText, true);
                return;
            }
            status.textContent = '已取消发送疑似敏感内容，可手动编辑保存。';
        } else {
            setError(msg);
        }
    } finally {
        if (gen === aiFillGen) {
            aiFillingDraftId = null;
            renderDetail();
        }
    }
}
function useText(text: string, paste: boolean) { void run(async () => { const result = await bridge.useSnippetText({ text, paste }); status.textContent = result.status; }); }
function prepareText(text: string, paste: boolean, isTemplate: boolean) {
    if (!isTemplate) { useText(text, paste); return; }
    const fields = templateFields(text);
    const usesClipboard = templateUsesClipboard(text);
    if (!fields.length && !usesClipboard) { useText(renderTemplate(text, {}), paste); return; }
    void run(async () => {
        const clipboard = usesClipboard ? await bridge.captureClipboard() : '';
        if (document.hidden) return;
        const values = Object.create(null) as Record<string, string>;
        for (const field of fields) {
            if (field.defaultValue !== undefined) values[field.name] = field.defaultValue;
        }
        templateFill = { text, paste, values, snapshot: { now: new Date(), clipboard } };
        renderDetail();
        updateBusyControls();
    }).then(() => {
        if (templateFill) (detail.querySelector<HTMLInputElement>('input') ?? detail.querySelector<HTMLButtonElement>('button[type="submit"]'))?.focus();
    });
}
function renderTemplateFill(fill: NonNullable<typeof templateFill>) {
    const { text, paste, values, snapshot } = fill, fields = templateFields(text);
    const form = element('form', undefined, 'editor');
    form.append(element('h2', '填写模板'));
    const preview = element('pre');
    const submit = button(paste ? '粘贴' : '复制', () => {}, 'primary'); submit.type = 'submit';
    function refresh() {
        preview.textContent = renderTemplate(text, values, snapshot);
        submit.disabled = fields.some(field => !field.optional && !values[field.name]?.trim());
    }
    for (const field of fields) {
        const label = element('label', field.optional ? `${field.name}（可选）` : field.name), input = element('input');
        input.setAttribute('aria-label', field.name); input.value = values[field.name] ?? '';
        if (field.defaultValue) input.placeholder = `默认：${field.defaultValue}`;
        input.oninput = () => { values[field.name] = input.value; refresh(); };
        label.append(input); form.append(label);
    }
    form.append(element('h3', '预览'), preview, actions(submit, button('取消', () => { templateFill = undefined; render(); })));
    form.onsubmit = event => {
        event.preventDefault();
        if (submit.disabled) return;
        void run(async () => {
            const result = renderTemplate(text, values, snapshot);
            validateSnippetText(result);
            const response = await bridge.useSnippetText({ text: result, paste });
            templateFill = undefined; render(); status.textContent = response.status;
        });
    };
    refresh(); detail.append(form);
}
function renderDetail() {
    detail.replaceChildren();
    if (templateFill) { renderTemplateFill(templateFill); return; }
    if (draft) { renderEditor(draft); return; }
    const snippet = visible().find(item => item.id === selectedId);
    if (!snippet) {
        const empty = element('div', undefined, 'empty'); empty.append(element('small', 'T-CUBE / 常用内容'), element('h2', library.items.length ? '换个关键词试试' : '让常用信息随手可用'), element('p', library.items.length ? '可按标题、分组、正文和字段搜索。' : '保存地址、开票信息或常用回复。拖入文字，检查后保存。'));
        if (!library.items.length && !blocked) empty.append(button('新建第一条内容', () => newDraft(), 'primary'));
        detail.append(empty); return;
    }
    const heading = element('div', undefined, 'detail-head'), title = element('div');
    title.append(element('div', snippet.group || '未分组', 'group-name'), element('h2', snippet.title));
    const favorite = button(snippet.isFavorite ? '★ 已收藏' : '☆ 收藏', () => void run(async () => update(await bridge.saveSnippet({ ...snippet, isFavorite: !snippet.isFavorite }))));
    const edit = button('编辑', () => { aiFillGen++; aiFillingDraftId = null; draft = structuredClone(snippet); render(); }); favorite.disabled = edit.disabled = blocked;
    heading.append(title, actions(favorite, edit));
    const content = element('div', undefined, 'snippet-content');
    detail.append(heading, content);
    if (snippet.body.trim()) content.append(element('h3', '正文'), element('pre', snippet.body));
    if (snippet.fields.length) content.append(element('h3', '独立字段'));
    for (const field of snippet.fields) {
        const row = element('div', undefined, 'field-row'), value = element('div', undefined, 'field-copy'); value.append(element('small', field.label || '未命名字段'), element('div', field.value || '（空）', 'field-value'));
        const copy = button('复制', () => prepareText(field.value, false, !!snippet.isTemplate)), paste = button('粘贴', () => prepareText(field.value, true, !!snippet.isTemplate));
        copy.setAttribute('aria-label', `复制字段：${field.label}`); paste.setAttribute('aria-label', `粘贴字段：${field.label}`); copy.disabled = paste.disabled = !field.value;
        row.append(value, actions(copy, paste)); content.append(row);
    }
    const footer = element('div', undefined, 'detail-footer'), movements = actions();
    for (const [offset, label] of [[-1, '↑ 前移'], [1, '↓ 后移']] as const) {
        const items = visible(), neighbor = items[items.findIndex(item => item.id === snippet.id) + offset];
        const move = button(label, () => void run(async () => update(await bridge.moveSnippet({ id: snippet.id, neighborId: neighbor.id })))); move.disabled = blocked || !neighbor || neighbor.isFavorite !== snippet.isFavorite; movements.append(move);
    }
    const remove = button('删除', () => {
        if (window.confirm(`删除「${snippet.title}」？此操作无法撤销。`)) void run(async () => { update(await bridge.deleteSnippet(snippet.id)); status.textContent = '已删除内容。'; });
    }, 'danger');
    remove.disabled = blocked;
    movements.append(remove);
    footer.append(movements, actions(
        button('复制全部', () => prepareText(fullSnippetText(snippet), false, !!snippet.isTemplate)),
        button('粘贴全部', () => prepareText(fullSnippetText(snippet), true, !!snippet.isTemplate), 'primary'),
    ));
    detail.append(footer);
}
function renderEditor(snippet: TextSnippet) {
    const isFilling = aiFillingDraftId === snippet.id;
    const form = element('form', undefined, 'editor');
    const head = element('div', undefined, 'detail-head');
    const titleWrap = element('div');
    titleWrap.append(element('small', library.items.some(item => item.id === snippet.id) ? '编辑内容' : '新建内容 / 保存前预览'), element('h2', '整理常用信息'));
    const aiBtn = button(isFilling ? '✦ AI 整理中…' : '✦ AI 智能填表', () => {
        const source = fullSnippetText(snippet).trim() || snippet.body;
        void runAIAutofillForDraft(snippet, source);
    });
    aiBtn.disabled = isFilling || busy;
    head.append(titleWrap, actions(aiBtn));
    form.append(head);
    function input(label: string, value: string, max: number, change: (value: string) => void, multiline = false) {
        const wrap = element('label', label), control = multiline ? element('textarea') : element('input'); control.value = value; control.maxLength = max; control.oninput = () => change(control.value); wrap.append(control); form.append(wrap);
    }
    input('标题', snippet.title, SNIPPET_LIMITS.title, value => { snippet.title = value; }); input('分组（可留空）', snippet.group, SNIPPET_LIMITS.group, value => { snippet.group = value; }); input('正文', snippet.body, SNIPPET_LIMITS.text, value => { snippet.body = value; }, true);
    const templateLabel = element('label', undefined, 'favorite-label'), templateCheck = element('input'); templateCheck.type = 'checkbox'; templateCheck.checked = !!snippet.isTemplate; templateCheck.onchange = () => { snippet.isTemplate = templateCheck.checked; }; templateLabel.append(templateCheck, document.createTextNode('作为模板使用（在正文或字段中填写 {{变量名}}）')); form.append(templateLabel);
    const favorite = element('label', undefined, 'favorite-label'), check = element('input'); check.type = 'checkbox'; check.checked = snippet.isFavorite; check.onchange = () => { snippet.isFavorite = check.checked; }; favorite.append(check, document.createTextNode('加入收藏')); form.append(favorite, element('h3', '独立字段'));
    const fields = element('div');
    function renderFields() {
        fields.replaceChildren();
        for (const field of snippet.fields) {
            const row = element('div', undefined, 'field-editor'), label = element('input'), value = element('textarea'); label.value = field.label; label.placeholder = '名称，如电话'; label.maxLength = SNIPPET_LIMITS.label; label.setAttribute('aria-label', '字段名称'); value.value = field.value; value.placeholder = '字段值'; value.maxLength = SNIPPET_LIMITS.text; value.setAttribute('aria-label', '字段值'); label.oninput = () => { field.label = label.value; }; value.oninput = () => { field.value = value.value; };
            row.append(label, value, button('移除', () => { snippet.fields = snippet.fields.filter(item => item.id !== field.id); renderFields(); })); fields.append(row);
        }
        addField.disabled = snippet.fields.length >= SNIPPET_LIMITS.fields;
    }
    const addField = button('＋ 添加字段', () => { snippet.fields.push({ id: crypto.randomUUID(), label: '', value: '' } satisfies SnippetField); renderFields(); });
    renderFields(); form.append(fields, addField);
    const save = button('保存内容', () => {}, 'primary'); save.type = 'submit';
    const bottom = actions(save, button('取消', () => { if (allowDiscard()) { aiFillGen++; aiFillingDraftId = null; draft = undefined; render(); } })); bottom.classList.add('editor-actions'); form.append(bottom);
    form.onsubmit = event => {
        event.preventDefault(); void run(async () => {
            aiFillGen++;
            aiFillingDraftId = null;
            const stamped: TextSnippet = { ...snippet, updatedAt: new Date().toISOString() };
            const next = await bridge.saveSnippet(stamped); draft = undefined; selectedId = snippet.id;
            search.value = ''; if (group.value !== snippet.group) group.value = ''; if (!snippet.isFavorite) favorites.checked = false;
            update(next); status.textContent = `已保存「${snippet.title.trim()}」。`;
        });
    };
    detail.append(form);
}
function openAIGroupModal() {
    if (blocked || busy) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'ai-group-modal';
    let onlyUngrouped = true;
    let loading = false;
    let modalGen = 0;
    let suggestions: Array<SnippetGroupSuggestion & { checked: boolean; editedGroup: string }> = [];
    let skippedSensitive = 0;
    let modalMessage = '点击「开始分析」让 AI 为常用内容建议分组。应用前可逐条勾选或修改分组名，绝不静默覆盖已有分组。';

    const renderModal = () => {
        dialog.replaceChildren();
        dialog.append(element('h2', '✦ AI 整理常用内容分组'));
        const scopeRow = element('div', undefined, 'ai-modal-controls');
        const scopeLabel = element('label');
        const scopeCheck = element('input');
        scopeCheck.type = 'checkbox';
        scopeCheck.checked = onlyUngrouped;
        scopeCheck.disabled = loading;
        scopeCheck.onchange = () => { onlyUngrouped = scopeCheck.checked; };
        scopeLabel.append(scopeCheck, document.createTextNode('仅整理未分组内容（保留已有分组）'));
        const analyzeBtn = element('button', loading ? '正在分析…' : '开始分析', 'primary');
        analyzeBtn.type = 'button';
        analyzeBtn.disabled = loading;
        analyzeBtn.onclick = () => {
            const gen = ++modalGen;
            loading = true;
            suggestions = [];
            skippedSensitive = 0;
            modalMessage = '正在调用大模型生成分组建议…';
            renderModal();
            void bridge.getAIState().then(async aiState => {
                if (gen !== modalGen) return;
                if (!aiState.isConfigured) {
                    dialog.close();
                    if (window.confirm('尚未配置大模型 API，是否前往「设置 → AI 助手」配置？')) void bridge.openAISettings().catch(() => {});
                    return;
                }
                const preview = await bridge.suggestSnippetGroups(onlyUngrouped);
                if (gen !== modalGen) return;
                skippedSensitive = preview.skippedSensitiveCount;
                suggestions = preview.suggestions.map(s => ({ ...s, checked: true, editedGroup: s.suggestedGroup }));
                modalMessage = suggestions.length
                    ? `共生成 ${suggestions.length} 条分组建议${skippedSensitive > 0 ? `（已自动跳过 ${skippedSensitive} 条疑似敏感内容）` : ''}。`
                    : (skippedSensitive > 0 ? `暂无可建议内容（已自动跳过 ${skippedSensitive} 条疑似敏感内容）。` : '当前范围内没有需要调整分组的内容。');
            }).catch(err => {
                if (gen !== modalGen) return;
                modalMessage = err instanceof Error ? err.message : String(err);
            }).finally(() => {
                if (gen !== modalGen) return;
                loading = false;
                renderModal();
            });
        };
        scopeRow.append(scopeLabel, analyzeBtn);
        dialog.append(scopeRow, element('p', modalMessage, 'ai-modal-msg'));

        if (suggestions.length) {
            const table = element('div', undefined, 'ai-modal-list');
            for (const item of suggestions) {
                const row = element('div', undefined, 'ai-modal-row');
                const chk = element('input');
                chk.type = 'checkbox';
                chk.checked = item.checked;
                chk.disabled = loading;
                chk.onchange = () => { item.checked = chk.checked; renderModal(); };
                const info = element('div', undefined, 'ai-modal-info');
                info.append(element('strong', item.title), element('small', `原分组：${item.currentGroup || '未分组'}`));
                const input = element('input');
                input.type = 'text';
                input.maxLength = SNIPPET_LIMITS.group;
                input.value = item.editedGroup;
                input.disabled = loading;
                input.setAttribute('aria-label', `${item.title} 的建议分组`);
                input.oninput = () => { item.editedGroup = input.value; };
                row.append(chk, info, input);
                table.append(row);
            }
            dialog.append(table);
        }

        const selectedCount = suggestions.filter(s => s.checked && s.editedGroup.trim()).length;
        const footer = element('div', undefined, 'actions ai-modal-footer');
        const applyBtn = element('button', `应用所选（${selectedCount} 条）`, 'primary');
        applyBtn.type = 'button';
        applyBtn.disabled = loading || selectedCount === 0;
        applyBtn.onclick = () => {
            const gen = ++modalGen;
            const updates: Record<string, string> = {};
            for (const s of suggestions) {
                if (s.checked && s.editedGroup.trim()) updates[s.id] = s.editedGroup.trim();
            }
            loading = true;
            renderModal();
            void bridge.applySnippetGroups(updates).then(async res => {
                if (gen !== modalGen) return;
                const next = await bridge.getLibrary();
                if (gen !== modalGen) return;
                update(next);
                status.textContent = `已更新 ${res.updated} 条常用内容的分组。`;
                dialog.close();
            }).catch(err => {
                if (gen !== modalGen) return;
                loading = false;
                modalMessage = err instanceof Error ? err.message : String(err);
                renderModal();
            });
        };
        const closeBtn = element('button', '关闭');
        closeBtn.type = 'button';
        closeBtn.disabled = loading;
        closeBtn.onclick = () => { modalGen++; dialog.close(); };
        footer.append(applyBtn, closeBtn);
        dialog.append(footer);
    };

    dialog.onclose = () => { modalGen++; dialog.remove(); };
    document.body.append(dialog);
    renderModal();
    dialog.showModal();
}
search.oninput = () => { if (!busy) render(); }; favorites.onchange = () => { if (!busy) render(); }; group.onchange = () => { if (!busy) render(); };
document.querySelector<HTMLButtonElement>('#add')!.onclick = () => { if (!busy) newDraft(); };
document.querySelector<HTMLButtonElement>('#capture')!.onclick = () => void run(async () => { const text = await bridge.captureClipboard(); if (!text.trim()) { status.textContent = '剪贴板中没有可保存的文字。'; return; } newDraft(text); });
document.querySelector<HTMLButtonElement>('#ai-group-snippets')?.addEventListener('click', () => openAIGroupModal());
document.querySelector<HTMLButtonElement>('#export-library')?.addEventListener('click', () => {
    void run(async () => { status.textContent = (await bridge.exportContentLibrary()).status; });
});
document.querySelector<HTMLButtonElement>('#import-merge')?.addEventListener('click', () => {
    if (!allowDiscard()) return;
    void run(async () => { const res = await bridge.importContentLibrary('merge'); update(res.library); status.textContent = res.status; });
});
document.querySelector<HTMLButtonElement>('#import-replace')?.addEventListener('click', () => {
    if (!allowDiscard() || !window.confirm('替换导入会用文件中的内容覆盖当前全部常用内容，是否继续？')) return;
    void run(async () => { const res = await bridge.importContentLibrary('replace'); update(res.library); status.textContent = res.status; });
});
document.addEventListener('dragover', event => { if (event.dataTransfer?.types.includes('text/plain')) { event.preventDefault(); document.body.classList.add('dragging'); } });
document.addEventListener('dragleave', event => { if (!event.relatedTarget) document.body.classList.remove('dragging'); });
document.addEventListener('drop', event => { event.preventDefault(); document.body.classList.remove('dragging'); if (busy) return; const text = event.dataTransfer?.getData('text/plain'); if (text?.trim()) { try { newDraft(text); } catch (reason) { setError(reason); } } });
document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        document.querySelectorAll<HTMLDialogElement>('dialog.ai-group-modal[open]').forEach(d => d.close());
        if (!busy && templateFill) { templateFill = undefined; render(); }
    }
});
window.addEventListener('beforeunload', event => { if (draft) { event.preventDefault(); event.returnValue = ''; } });
async function reloadLibrary() { aiFillGen++; aiFillingDraftId = null; const next = await bridge.getLibrary(); draft = undefined; templateFill = undefined; blocked = false; search.value = ''; group.value = ''; favorites.checked = false; update(next); status.textContent = '内容库已从导入或备份更新。'; }
function handleCapture(text: string, autoFillAI = false) {
    if (busy) { capturePending = { text, autoFillAI }; return; }
    if (draft) { setMode('library'); status.textContent = '请先保存或取消当前编辑，再收录新的文字。'; return; }
    try {
        if (newDraft(text)) {
            setMode('library');
            if (autoFillAI && draft) {
                void runAIAutofillForDraft(draft, text);
            }
        }
    } catch (reason) { setError(reason); }
}
function handleIncomingDraft(incoming: CubeAITemplateDraftInput) {
    if (busy) { draftPending = incoming; return; }
    if (blocked) return;
    if (draft) { setMode('library'); status.textContent = '请先保存或取消当前编辑，再载入新的 AI 模板草稿。'; return; }
    try {
        if (incoming.body) validateSnippetText(incoming.body);
        aiFillGen++;
        aiFillingDraftId = null;
        templateFill = undefined;
        draft = {
            id: crypto.randomUUID(),
            title: incoming.title,
            group: incoming.group,
            body: incoming.body,
            fields: incoming.fields.map(f => ({ ...f })),
            isFavorite: false,
            isTemplate: incoming.isTemplate,
        };
        setMode('library');
        status.textContent = '已载入 AI 整理草稿，检查后点击「保存内容」。';
        render();
    } catch (reason) { setError(reason); }
}
const unsubscribers = [
    bridge.onShowClipboardHistory(() => setMode('history')),
    bridge.onShowWeeklyDigest(() => setMode('digest')),
    bridge.onLibraryCapture(text => handleCapture(text, false)),
    bridge.onLibraryAICapture(text => handleCapture(text, true)),
    bridge.onLibraryDraft(incoming => handleIncomingDraft(incoming)),
    bridge.onLibraryChanged(() => { if (busy) reloadPending = true; else void run(reloadLibrary); }),
];
window.addEventListener('unload', () => { historyPanel.dispose(); digestPanel.dispose(); unsubscribers.forEach(unsubscribe => unsubscribe()); });
void run(async () => { try { update(await bridge.getLibrary()); } catch (reason) { blocked = true; render(); throw reason; } });
