import { createDeviceBadge, formatTextRow, iconButton } from './clipboard-row';
import { clipboardTextTools, type AITextToolSelection } from './clipboard-text-tools';
import { CLIPBOARD_TEXT_ACTIONS, processClipboardText, clipboardTextNotice, type ClipboardTextAction } from '../shared/clipboard-text-processing';
import type { DesktopBridge } from '../shared/contracts';
import { mergeHistoryText, normalizeSourceDeviceName, type ClipboardHistoryState, type ClipboardMergeRequest } from '../shared/clipboard-history';
import type { ClipboardSyncState } from '../shared/clipboard-sync';
import { CLIPBOARD_CATEGORIES, type AIAssistantState } from '../shared/ai-assistant';
import { extractSensitiveConfirmPrompt, formatSettingsError } from './state';

const SENSITIVE_PREFIX = 'SENSITIVE_CONFIRM_REQUIRED:';

interface AIProcessingState {
    id: string;
    source: string;
    selection: AITextToolSelection;
    loading: boolean;
    output: string;
    error: string;
    needsSensitiveConfirm: boolean;
    sensitivePrompt: string;
}

/** Separate DOM keeps ordinary snippet and template drafts intact when changing modes. */
export class ClipboardHistoryPanel {
    private state: ClipboardHistoryState = { isEnabled: false, entries: [], totalBytes: 0 };
    private aiState: AIAssistantState | null = null;
    private syncState: ClipboardSyncState | null = null;
    private selectedId: string | undefined;
    private selected = new Set<string>();
    private category: 'text' | 'images' = 'text';
    private selectedAICategory: string | null = null;
    private trimLines = false;
    private collapseBlankLines = false;
    private privacy = document.createElement('p');
    private archiveInfo = document.createElement('button');
    private list = document.createElement('div');
    private detail = document.createElement('section');
    private search = document.createElement('input');
    private categoryFilters = document.createElement('div');
    private toggle = document.createElement('button');
    private clear = document.createElement('button');
    private categorizeBtn = document.createElement('button');
    private count = document.createElement('span');
    private status = document.createElement('p');
    private processing: { id: string; action: ClipboardTextAction; source: string; text: string; editing: boolean } | undefined;
    private aiProcessing: AIProcessingState | undefined;
    private syncConfirm: { id: string; prompt: string } | undefined;
    private syncPushingId: string | undefined;
    private aiGen = 0;
    private aiVersion = 0;
    private syncGen = 0;
    private syncVersion = 0;
    private disposed = false;
    private busy = false;
    private editDraft: { id: string; text: string } | undefined;
    private enabledBefore = false;
    private version = 0;
    private previewVersion = 0;
    private imagePreview: { id: string; pending: Promise<string | null> } | undefined;
    private unsubscribe: () => void;
    private unsubscribeAI: () => void;
    private unsubscribeSync: () => void;

    constructor(private readonly root: HTMLElement, private readonly bridge: DesktopBridge, private readonly saveDraft: (text: string) => void) {
        root.className = 'clipboard-history';
        this.privacy.className = 'history-privacy';
        const controls = document.createElement('div'); controls.className = 'history-controls';
        this.toggle.type = this.clear.type = this.categorizeBtn.type = 'button';
        this.clear.textContent = '清空历史';
        this.categorizeBtn.textContent = '✦ AI 分类';
        this.categorizeBtn.title = '仅批量处理本机未分类记录，跳过带设备来源的记录和疑似敏感内容';
        this.toggle.onclick = () => { void this.run(() => bridge.setClipboardHistoryEnabled(!this.state.isEnabled)); };
        this.clear.onclick = () => {
            const msg = this.state.archiveEnabled
                ? '清空本次运行的全部剪贴板历史，并同时删除本地 7 天归档？'
                : '清空本次运行的全部剪贴板历史？';
            if (window.confirm(msg)) void this.run(() => bridge.clearClipboardHistory());
        };
        this.categorizeBtn.onclick = () => { void this.runCategorize(); };
        this.privacy.popover = 'auto';
        this.archiveInfo.type = 'button';
        this.archiveInfo.className = 'archive-info';
        this.archiveInfo.popoverTargetElement = this.privacy;

        const tabs = document.createElement('div'); tabs.className = 'history-tabs'; tabs.setAttribute('aria-label', '历史分类');
        for (const [label, category] of [['文字', 'text'], ['图片', 'images']] as const) {
            const button = this.button(label, () => {
                this.category = category;
                this.processing = undefined;
                this.syncConfirm = undefined;
                this.cancelAIProcessing();
                this.imagePreview = undefined;
                this.selected.clear();
                this.selectedId = undefined;
                this.search.value = '';
                this.render();
            });
            button.dataset.category = category; tabs.append(button);
        }

        this.categoryFilters.className = 'history-ai-filters';
        this.categoryFilters.setAttribute('aria-label', 'AI 分类筛选');

        const columns = document.createElement('div'); columns.className = 'history-columns';
        const aside = document.createElement('aside');
        this.search.type = 'search'; this.search.placeholder = '搜索剪贴板历史'; this.search.setAttribute('aria-label', '搜索剪贴板历史');
        this.search.oninput = () => { this.processing = undefined; this.syncConfirm = undefined; this.cancelAIProcessing(); this.selected.clear(); this.selectedId = undefined; this.render(); };
        this.list.className = 'history-list'; this.list.setAttribute('aria-label', '剪贴板历史列表');
        this.detail.className = 'history-detail'; this.detail.setAttribute('aria-label', '历史详情');
        aside.append(this.search, this.categoryFilters, this.list); columns.append(aside, this.detail);
        this.status.setAttribute('role', 'status'); this.status.className = 'history-status';
        controls.append(tabs, this.toggle, this.clear, this.categorizeBtn, this.count, this.archiveInfo);
        root.append(controls, this.privacy, columns, this.status);

        this.unsubscribe = bridge.onClipboardHistoryChanged(state => { this.version++; this.update(state); });
        this.unsubscribeAI = bridge.onAIStateChanged
            ? bridge.onAIStateChanged(ai => {
                if (this.disposed) return;
                this.aiVersion++;
                this.aiState = ai;
                if (!this.editDraft && !this.processing?.editing && !this.aiProcessing) this.render();
            })
            : () => {};
        this.unsubscribeSync = typeof bridge.onClipboardSyncStateChanged === 'function'
            ? bridge.onClipboardSyncStateChanged(sync => {
                if (this.disposed) return;
                this.syncVersion++;
                this.syncState = sync;
                if (!sync.settings.enabled || !sync.hasSyncKey) {
                    this.syncConfirm = undefined;
                }
                if (!this.editDraft && !this.processing?.editing && !this.aiProcessing) this.render();
            })
            : () => {};
        const version = this.version;
        void bridge.getClipboardHistory().then(state => { if (!this.disposed && this.version === version) this.update(state); }).catch(() => { if (!this.disposed) this.setStatus('暂时无法读取历史状态。', true); });
        if (bridge.getAIState) {
            const aiVer = this.aiVersion;
            void bridge.getAIState().then(ai => {
                if (this.disposed || aiVer !== this.aiVersion) return;
                this.aiState = ai;
                if (!this.editDraft && !this.processing?.editing && !this.aiProcessing) this.render();
            }).catch(() => {});
        }
        if (typeof bridge.getClipboardSyncState === 'function') {
            const syncVer = this.syncVersion;
            void bridge.getClipboardSyncState().then(sync => {
                if (this.disposed || syncVer !== this.syncVersion) return;
                this.syncState = sync;
                if (!this.editDraft && !this.processing?.editing && !this.aiProcessing) this.render();
            }).catch(() => {});
        }
        this.render();
    }

    dispose(): void {
        this.disposed = true;
        this.unsubscribe();
        this.unsubscribeAI();
        this.unsubscribeSync();
        this.cancelAIProcessing();
        this.syncGen++;
        this.syncConfirm = undefined;
        this.syncPushingId = undefined;
        this.previewVersion++;
        this.imagePreview = undefined;
        this.detail.replaceChildren();
    }

    private setStatus(text: string, isError = false): void {
        this.status.className = isError ? 'history-status error' : 'history-status';
        this.status.textContent = text;
    }

    private cancelAIProcessing(): void {
        this.aiGen++;
        this.aiProcessing = undefined;
    }

    private update(state: ClipboardHistoryState): void {
        const notice = state.recordingNotice || state.imageNotice;
        if (notice) {
            this.setStatus(notice);
        } else if (this.state.recordingNotice || this.state.imageNotice) {
            this.setStatus('');
        }
        if (this.imagePreview && !state.images?.some(image => image.id === this.imagePreview!.id)) this.imagePreview = undefined;
        this.state = state;
        this.enabledBefore ||= state.isEnabled;
        if (this.syncConfirm && !state.entries.some(entry => entry.id === this.syncConfirm!.id)) {
            this.syncConfirm = undefined;
        }
        if (this.processing && state.entries.find(entry => entry.id === this.processing!.id)?.text !== this.processing.source) {
            this.processing = undefined; this.setStatus('原记录已修改或删除，请重新选择处理。');
        }
        if (this.aiProcessing && state.entries.find(entry => entry.id === this.aiProcessing!.id)?.text !== this.aiProcessing.source) {
            this.cancelAIProcessing(); this.setStatus('原记录已修改或删除，请重新选择 AI 处理。');
        }
        if (this.editDraft && state.entries.some(entry => entry.id === this.editDraft!.id)) return;
        if (this.editDraft) { this.editDraft = undefined; this.setStatus('编辑的记录已删除或过期。'); }
        this.render();
    }

    private async run(action: () => Promise<unknown>): Promise<void> {
        if (this.busy) return;
        const editor = this.detail.querySelector('textarea'), selection = editor ? [editor.selectionStart, editor.selectionEnd] as const : undefined;
        let failed = false;
        this.busy = true; this.setStatus(''); this.render();
        try { await action(); } catch (err) {
            failed = true;
            this.setStatus(formatSettingsError(err) || '操作未完成，请重试；历史条目可能已删除。', true);
        } finally {
            this.busy = false; this.render();
            if (failed && (this.editDraft || this.processing?.editing)) {
                const input = this.detail.querySelector('textarea');
                input?.focus();
                if (input && selection) input.setSelectionRange(...selection);
            }
        }
    }

    private async runCategorize(): Promise<void> {
        if (this.aiState && !this.aiState.isConfigured) {
            if (window.confirm('尚未配置大模型 API，是否前往「设置 → AI 助手」配置？')) {
                void this.bridge.openAISettings();
            }
            return;
        }
        await this.run(async () => {
            const summary = await this.bridge.categorizeClipboardEntries();
            if (summary.categorizedCount === 0 && summary.skippedSensitiveCount === 0) {
                this.setStatus('暂无可批量分类的本机记录。');
            } else {
                const skipText = summary.skippedSensitiveCount > 0 ? `，已跳过 ${summary.skippedSensitiveCount} 条疑似敏感内容` : '';
                this.setStatus(`已完成 ${summary.categorizedCount} 条 AI 分类${skipText}。`);
            }
        });
    }

    private async pushEntryToSync(id: string, confirmedSensitive: boolean): Promise<void> {
        if (this.disposed || this.busy || this.syncPushingId || typeof this.bridge.pushClipboardEntryToSync !== 'function') return;
        const gen = ++this.syncGen;
        this.syncConfirm = undefined;
        this.syncPushingId = id;
        this.setStatus('正在加密发送到同步设备…');
        this.render();
        try {
            await this.bridge.pushClipboardEntryToSync({ id, confirmedSensitive });
            if (this.disposed || gen !== this.syncGen) return;
            this.syncPushingId = undefined;
            this.setStatus('已通过端到端加密发送到同步设备。');
            this.render();
        } catch (err) {
            if (this.disposed || gen !== this.syncGen) return;
            this.syncPushingId = undefined;
            const sensitivePrompt = extractSensitiveConfirmPrompt(err);
            if (sensitivePrompt !== null) {
                this.syncConfirm = {
                    id,
                    prompt: sensitivePrompt || '检测到可能包含密钥、令牌或敏感凭证，确定通过端到端加密同步到其他设备吗？',
                };
                this.setStatus('');
                this.render();
                return;
            }
            this.setStatus(formatSettingsError(err) || '发送到同步设备失败，请重试。', true);
            this.render();
        }
    }

    private beginAIProcessing(id: string, selection: AITextToolSelection, confirmedSensitive = false): void {
        const entry = this.state.entries.find(e => e.id === id);
        if (!entry) return;
        if (this.aiState && !this.aiState.isConfigured) {
            if (window.confirm('尚未配置大模型 API，是否前往「设置 → AI 助手」配置？')) {
                void this.bridge.openAISettings();
            }
            return;
        }
        this.processing = undefined;
        this.selected.clear();
        this.selectedId = id;
        const gen = ++this.aiGen;
        this.aiProcessing = {
            id,
            source: entry.text,
            selection,
            loading: true,
            output: '',
            error: '',
            needsSensitiveConfirm: false,
            sensitivePrompt: '',
        };
        this.setStatus('');
        this.render();

        void this.bridge.runAITextAction({
            id,
            ...(selection.kind === 'builtIn' ? { builtInAction: selection.id } : { customActionId: selection.id }),
            ...(confirmedSensitive ? { confirmedSensitive: true } : {}),
        }).then(res => {
            if (gen !== this.aiGen || !this.aiProcessing) return;
            this.aiProcessing.loading = false;
            this.aiProcessing.output = res.output;
            this.render();
        }).catch(err => {
            if (gen !== this.aiGen || !this.aiProcessing) return;
            const msg = err instanceof Error ? err.message : String(err);
            this.aiProcessing.loading = false;
            if (msg.includes(SENSITIVE_PREFIX)) {
                this.aiProcessing.needsSensitiveConfirm = true;
                this.aiProcessing.sensitivePrompt = msg.slice(msg.indexOf(SENSITIVE_PREFIX) + SENSITIVE_PREFIX.length);
            } else {
                this.aiProcessing.error = msg;
            }
            this.render();
        });
    }

    private button(text: string, action: () => void): HTMLButtonElement {
        const button = document.createElement('button'); button.type = 'button'; button.textContent = text;
        button.disabled = this.busy; button.onclick = () => { if (!this.busy) action(); }; return button;
    }

    private option(label: string, checked: boolean, change: (checked: boolean) => void): HTMLLabelElement {
        const wrapper = document.createElement('label'), input = document.createElement('input'); input.type = 'checkbox'; input.checked = checked; input.disabled = this.busy || Boolean(this.editDraft);
        input.onchange = () => { change(input.checked); this.render(); }; wrapper.append(input, document.createTextNode(label)); return wrapper;
    }

    private render(): void {
        const previewVersion = ++this.previewVersion;
        this.archiveInfo.textContent = this.state.archiveEnabled ? '本机归档 7 天 ⓘ' : '退出清空 ⓘ';
        this.privacy.textContent = this.state.archiveEnabled
            ? '已开启剪贴板本地 7 天归档：非敏感纯文本在本地最多保留 7 天 / 500 条，用于跨重启 AI 分类与每周汇总，绝不进入配置备份；图片仍仅保留在本次运行内存中。清空历史将同时清除本地归档。'
            : '每次启动自动记录新复制的文字和图片；暂停后停止读取。历史默认仅保存在本次运行的内存中，退出即清空，不进入备份（可在「设置 → AI 助手」中按需开启本地 7 天纯文本归档）。文字最多 100 条，图片最多 10 张。';
        this.toggle.textContent = this.state.isEnabled ? '暂停记录' : this.enabledBefore ? '恢复记录' : '启用记录';
        this.toggle.disabled = this.busy || Boolean(this.editDraft);
        this.clear.disabled = this.busy || Boolean(this.editDraft) || !(this.state.entries.length + (this.state.images?.length ?? 0));
        this.categorizeBtn.disabled = this.busy || Boolean(this.editDraft) || this.category === 'images' || !this.state.entries.length;
        this.search.disabled = this.category === 'images' || Boolean(this.editDraft);
        this.root.querySelectorAll<HTMLButtonElement>('[data-category]').forEach(button => {
            button.setAttribute('aria-pressed', String(button.dataset.category === this.category));
            button.disabled = this.busy || Boolean(this.editDraft);
        });

        // Category filter bar (auto-reset stale selected category when all matching items are gone)
        const presentCategories = new Set(this.state.entries.map(e => e.category).filter((c): c is string => Boolean(c)));
        if (this.selectedAICategory && !presentCategories.has(this.selectedAICategory)) {
            this.selectedAICategory = null;
        }
        this.categoryFilters.replaceChildren();
        if (this.category === 'text' && (presentCategories.size > 0 || this.selectedAICategory !== null)) {
            const allBtn = this.button('全部', () => { this.selectedAICategory = null; this.render(); });
            allBtn.className = `ai-chip${this.selectedAICategory === null ? ' active' : ''}`;
            this.categoryFilters.append(allBtn);
            for (const cat of CLIPBOARD_CATEGORIES) {
                if (!presentCategories.has(cat)) continue;
                const countInCat = this.state.entries.filter(e => e.category === cat).length;
                const chip = this.button(`${cat} (${countInCat})`, () => {
                    this.selectedAICategory = this.selectedAICategory === cat ? null : cat;
                    this.render();
                });
                chip.className = `ai-chip${this.selectedAICategory === cat ? ' active' : ''}`;
                this.categoryFilters.append(chip);
            }
        }

        const query = this.search.value.toLocaleLowerCase();
        const entries = this.state.entries.filter(entry => {
            if (this.selectedAICategory && entry.category !== this.selectedAICategory) return false;
            if (!query) return true;
            const sourceDevice = normalizeSourceDeviceName(entry.sourceDeviceName)?.toLocaleLowerCase() ?? '';
            return entry.text.toLocaleLowerCase().includes(query) || sourceDevice.includes(query);
        });
        const images = this.state.images ?? [];
        const visible = this.category === 'images' ? images : entries;
        for (const id of this.selected) if (!entries.some(entry => entry.id === id)) this.selected.delete(id);
        this.count.textContent = `${this.state.isEnabled ? '正在记录' : '已暂停'} · ${visible.length} ${this.category === 'images' ? '/ 10 张' : `/ ${this.state.entries.length} 条`}`;
        if (!visible.some(entry => entry.id === this.selectedId)) this.selectedId = visible[0]?.id;
        if (this.syncConfirm && this.syncConfirm.id !== this.selectedId) this.syncConfirm = undefined;
        this.list.replaceChildren(); this.detail.replaceChildren();

        const customAIActions = this.aiState?.settings.customTextActions ?? [];
        for (const entry of visible) {
            const wrapper = document.createElement('div'); wrapper.className = 'history-row';
            const image = 'thumbnail' in entry;
            if (!image) wrapper.append(this.option(`选择文字 ${entries.indexOf(entry) + 1}`, this.selected.has(entry.id), checked => { this.processing = undefined; this.syncConfirm = undefined; this.cancelAIProcessing(); if (checked) this.selected.add(entry.id); else this.selected.delete(entry.id); }));
            const pinMark = entry.pinned ? '★ ' : '';
            const row = this.button(image ? `${pinMark}${entry.width} × ${entry.height}` : `${pinMark}${entry.text.slice(0, 160).replace(/\s+/g, ' ')}`, () => { this.processing = undefined; this.syncConfirm = undefined; this.cancelAIProcessing(); this.selectedId = entry.id; this.render(); });
            if (image) { const thumbnail = document.createElement('img'); thumbnail.src = entry.thumbnail; thumbnail.alt = '历史图片缩略图'; row.prepend(thumbnail); }
            else formatTextRow(row, entry, 'history');
            row.disabled ||= Boolean(this.editDraft);
            row.className = `item${entry.id === this.selectedId ? ' active' : ''}`; row.setAttribute('aria-pressed', String(entry.id === this.selectedId)); wrapper.append(row);
            if (!image) {
                wrapper.append(clipboardTextTools(
                    this.busy || Boolean(this.editDraft),
                    action => this.beginProcessing(entry.id, action),
                    {
                        customActions: customAIActions,
                        chooseAI: selection => this.beginAIProcessing(entry.id, selection),
                    },
                ));
            }
            this.list.append(wrapper);
        }

        if (this.aiProcessing) { this.renderAIProcessing(); return; }
        if (this.processing) { this.renderProcessing(); return; }
        if (this.editDraft) { this.renderTextEditor(); return; }
        if (this.category === 'text' && this.selected.size) { this.renderMerge(entries); return; }

        const selected = visible.find(entry => entry.id === this.selectedId);
        if (!selected) {
            const empty = document.createElement('p');
            empty.textContent = query || this.selectedAICategory ? '没有匹配的历史文字。' : this.state.isEnabled ? '等待下一次复制。启用前的剪贴板不会加入历史。' : '点击启用后，才会记录新复制的文字和图片。';
            this.detail.append(empty);
            return;
        }
        const image = 'thumbnail' in selected, heading = document.createElement('h2');
        heading.textContent = image ? '历史图片' : '历史文字';
        const title = document.createElement('div');
        title.className = 'history-title';
        const titleMain = document.createElement('div');
        titleMain.className = 'history-title-main';
        titleMain.append(heading);
        if (!image) {
            const sourceDevice = normalizeSourceDeviceName(selected.sourceDeviceName);
            if (sourceDevice) titleMain.append(createDeviceBadge(sourceDevice, 'history'));
        }
        title.append(titleMain);
        const actions = document.createElement('div');
        actions.className = 'actions history-tools';
        const use = (paste: boolean) => { void this.run(async () => { const result = await this.bridge.useClipboardHistoryEntry({ id: selected.id, paste }); this.setStatus(result.status); }); };
        const copy = this.button('复制', () => use(false));
        copy.className = 'primary';
        copy.setAttribute('aria-label', image ? '复制历史图片' : '复制历史文字');
        const paste = this.button('粘贴', () => use(true));
        paste.setAttribute('aria-label', image ? '粘贴历史图片' : '粘贴历史文字');
        actions.append(copy, paste);
        if (this.bridge.togglePinClipboardEntry) actions.append(iconButton(this.button(selected.pinned ? '取消置顶' : '置顶', () => { void this.run(() => this.bridge.togglePinClipboardEntry(selected.id)); }), selected.pinned ? 'unpin' : 'pin'));
        if (image && this.bridge.saveClipboardHistoryImage) actions.append(this.button('另存为 PNG…', () => { void this.run(async () => { const res = await this.bridge.saveClipboardHistoryImage(selected.id); this.setStatus(res.status); }); }));
        if (!image) {
            const capture = this.button('存为常用', () => this.saveDraft(selected.text));
            capture.setAttribute('aria-label', '整理为常用内容');
            actions.append(
                iconButton(this.button('编辑历史文字', () => { this.editDraft = { id: selected.id, text: selected.text }; this.setStatus(''); this.render(); this.detail.querySelector('textarea')?.focus(); }), 'edit'),
                capture,
            );
            if (this.bridge.showLibraryWithAI) {
                actions.append(this.button('✦ AI 整理存库', () => {
                    if (this.aiState && !this.aiState.isConfigured) {
                        if (window.confirm('尚未配置大模型 API，是否前往「设置 → AI 助手」配置？')) void this.bridge.openAISettings().catch(() => {});
                        return;
                    }
                    void this.bridge.showLibraryWithAI(selected.text).catch(err => {
                        if (!this.disposed) this.setStatus(formatSettingsError(err) || 'AI 整理存库失败。', true);
                    });
                }));
            }
            if (this.syncState?.settings.enabled && this.syncState.hasSyncKey && typeof this.bridge.pushClipboardEntryToSync === 'function') {
                const pushingThis = this.syncPushingId === selected.id;
                const syncBtn = this.button(pushingThis ? '正在发送…' : '发送到同步设备', () => {
                    void this.pushEntryToSync(selected.id, false);
                });
                syncBtn.disabled = this.busy || Boolean(this.syncPushingId);
                actions.append(iconButton(syncBtn, 'send'));
            }
            const catSelect = document.createElement('select');
            catSelect.className = 'history-cat-select';
            catSelect.setAttribute('aria-label', '手动设置分类');
            const noneOpt = document.createElement('option'); noneOpt.value = ''; noneOpt.textContent = '分类：未分类';
            catSelect.append(noneOpt);
            for (const cat of CLIPBOARD_CATEGORIES) {
                const opt = document.createElement('option'); opt.value = cat; opt.textContent = `分类：${cat}`;
                catSelect.append(opt);
            }
            catSelect.value = selected.category ?? '';
            catSelect.disabled = this.busy;
            catSelect.onchange = () => {
                void this.run(() => this.bridge.setClipboardEntryCategory({ id: selected.id, category: catSelect.value || null }));
            };
            title.append(catSelect);
        }
        actions.append(iconButton(this.button('删除历史', () => { void this.run(() => this.bridge.deleteClipboardHistoryEntry(selected.id)); }), 'delete'));
        this.detail.append(title);
        if (!image && this.syncConfirm?.id === selected.id) {
            const confirmBar = document.createElement('div');
            confirmBar.className = 'history-sync-confirm';
            confirmBar.setAttribute('role', 'alertdialog');
            const promptText = document.createElement('span');
            promptText.textContent = this.syncConfirm.prompt;
            const confirmBtn = this.button('确认加密同步', () => {
                void this.pushEntryToSync(selected.id, true);
            });
            confirmBtn.className = 'primary';
            confirmBtn.disabled = this.busy || Boolean(this.syncPushingId);
            const cancelBtn = this.button('取消', () => {
                this.syncConfirm = undefined;
                this.setStatus('已取消发送疑似敏感内容。');
                this.render();
            });
            confirmBar.append(promptText, confirmBtn, cancelBtn);
            this.detail.append(confirmBar);
        }
        if (image) {
            const preview = document.createElement('img'); preview.className = 'history-image-preview'; preview.alt = '所选历史图片预览'; this.detail.append(preview);
            if (this.imagePreview?.id !== selected.id) this.imagePreview = { id: selected.id, pending: this.bridge.getClipboardHistoryImage(selected.id) };
            void this.imagePreview.pending.then(source => { if (this.previewVersion === previewVersion) { if (source) preview.src = source; else { this.imagePreview = undefined; preview.alt = '图片暂不可用，请重新选择'; } } }).catch(() => { if (this.previewVersion === previewVersion) preview.alt = '图片已删除或暂不可用'; });
        } else { const text = document.createElement('pre'); text.textContent = selected.text; this.detail.append(text); }
        this.detail.append(actions);
    }

    private renderAIProcessing(): void {
        const state = this.aiProcessing!;
        const heading = document.createElement('h2');
        heading.textContent = `✦ AI · ${state.selection.title}`;
        this.detail.append(heading);

        const hint = document.createElement('p');
        hint.textContent = 'AI 处理结果不会改动原始剪贴板记录，可直接复制、粘贴或保存为常用内容。';
        this.detail.append(hint);

        if (state.loading) {
            const loading = document.createElement('p');
            loading.textContent = '正在调用大模型处理中…';
            const actions = document.createElement('div'); actions.className = 'actions';
            actions.append(this.button('取消', () => { this.cancelAIProcessing(); this.render(); }));
            this.detail.append(loading, actions);
            return;
        }

        if (state.needsSensitiveConfirm) {
            const warn = document.createElement('p');
            warn.textContent = state.sensitivePrompt || '检测到可能包含敏感凭据，确定要发送到当前配置的 AI 模型吗？';
            const actions = document.createElement('div'); actions.className = 'actions';
            actions.append(
                this.button('确认仍要发送', () => this.beginAIProcessing(state.id, state.selection, true)),
                this.button('取消', () => { this.cancelAIProcessing(); this.render(); }),
            );
            this.detail.append(warn, actions);
            return;
        }

        if (state.error) {
            const err = document.createElement('p');
            err.textContent = state.error;
            const actions = document.createElement('div'); actions.className = 'actions';
            actions.append(
                this.button('重试', () => this.beginAIProcessing(state.id, state.selection)),
                this.button('前往 AI 设置', () => { void this.bridge.openAISettings(); }),
                this.button('返回', () => { this.cancelAIProcessing(); this.render(); }),
            );
            this.detail.append(err, actions);
            return;
        }

        const actions = document.createElement('div'); actions.className = 'actions';
        const useOutput = (paste: boolean) => {
            void this.run(async () => {
                const res = await this.bridge.useSnippetText({ text: state.output, paste });
                this.setStatus(res.status);
            });
        };
        actions.append(
            this.button('复制结果', () => useOutput(false)),
            this.button('粘贴结果', () => useOutput(true)),
            this.button('整理为常用内容', () => this.saveDraft(state.output)),
            this.button('重新生成', () => this.beginAIProcessing(state.id, state.selection)),
            this.button('返回', () => { this.cancelAIProcessing(); this.render(); }),
        );
        const editor = document.createElement('textarea');
        editor.className = 'history-editor';
        editor.value = state.output;
        editor.setAttribute('aria-label', 'AI 处理结果');
        editor.oninput = () => { state.output = editor.value; };
        this.detail.append(actions, editor);
    }

    private beginProcessing(id: string, action: ClipboardTextAction): void {
        const entry = this.state.entries.find(entry => entry.id === id);
        if (!entry) return;
        this.cancelAIProcessing();
        this.processing = undefined;
        try {
            const text = processClipboardText(entry.text, action);
            this.processing = { id, action, source: entry.text, text, editing: false };
            this.selected.clear(); this.selectedId = id;
            this.setStatus(clipboardTextNotice(entry.text, action, text) ?? '已生成预览，原记录保持不变。');
        } catch (error) { this.setStatus((error as Error).message, true); }
        this.render();
    }

    private renderProcessing(): void {
        const draft = this.processing!, heading = document.createElement('h2');
        heading.textContent = CLIPBOARD_TEXT_ACTIONS[draft.action] + ' · 预览'; this.detail.append(heading);
        let valid = true;
        try { processClipboardText(draft.text, 'original'); }
        catch (error) { valid = false; this.setStatus((error as Error).message, true); }
        const actions = document.createElement('div'); actions.className = 'actions';
        const copy = this.button('复制处理结果', () => {
            void this.run(async () => {
                const result = await this.bridge.useClipboardHistoryText({ id: draft.id, action: draft.action, sourceText: draft.source, ...(draft.editing ? { editedText: draft.text } : {}), paste: false });
                this.setStatus(result.status);
            });
        });
        copy.disabled ||= !valid; copy.dataset.processingOutput = '';
        const edit = draft.editing ? this.button('保存到本条记录', () => {
            void this.run(async () => {
                await this.bridge.editClipboardHistoryEntry({ id: draft.id, text: draft.text, expectedText: draft.source });
                this.processing = undefined; this.setStatus('已修改本条记录；系统剪贴板保持原样。');
            });
        }) : this.button('编辑结果', () => { draft.editing = true; this.setStatus(''); this.render(); this.detail.querySelector('textarea')?.focus(); });
        if (draft.editing) { edit.disabled ||= !valid; edit.dataset.processingOutput = ''; }
        actions.append(copy, edit, this.button('取消处理', () => { this.processing = undefined; this.setStatus(''); this.render(); }));
        const hint = document.createElement('p'); hint.textContent = '复制不改动历史；保存仅修改本条记录，不写入剪贴板。URL 编码用于单个参数值，解码保留 +。最多 64 KiB。';
        this.detail.append(actions, hint);
        if (draft.editing) {
            const input = document.createElement('textarea'); input.className = 'history-editor'; input.value = draft.text; input.disabled = this.busy;
            input.setAttribute('aria-label', '编辑处理结果');
            input.oninput = () => {
                draft.text = input.value;
                let issue = '';
                try { processClipboardText(draft.text, 'original'); } catch (error) { issue = (error as Error).message; }
                this.detail.querySelectorAll<HTMLButtonElement>('[data-processing-output]').forEach(button => { button.disabled = this.busy || Boolean(issue); });
                this.setStatus(issue, Boolean(issue));
            };
            this.detail.append(input);
        } else {
            const preview = document.createElement('pre'); preview.textContent = draft.text;
            preview.setAttribute('aria-label', valid ? '处理结果预览' : '原文（处理失败）'); this.detail.append(preview);
        }
    }

    private renderTextEditor(): void {
        const draft = this.editDraft!, heading = document.createElement('h2'); heading.textContent = '编辑历史文字';
        const input = document.createElement('textarea'); input.className = 'history-editor'; input.value = draft.text; input.disabled = this.busy; input.setAttribute('aria-label', '编辑历史文字'); input.oninput = () => { draft.text = input.value; };
        const hint = document.createElement('p'); hint.textContent = '保存仅修改本次运行的历史，不会写入系统剪贴板；每条最多 64 KiB，合计最多 2 MiB。';
        const actions = document.createElement('div'); actions.className = 'actions';
        actions.append(this.button('保存历史文字', () => { void this.run(async () => { await this.bridge.editClipboardHistoryEntry(draft); this.editDraft = undefined; this.setStatus('已保存历史文字。'); }); }), this.button('取消编辑', () => { this.editDraft = undefined; this.setStatus(''); this.render(); }));
        this.detail.append(heading, input, hint, actions);
    }

    private renderMerge(entries: ClipboardHistoryState['entries']): void {
        const request: ClipboardMergeRequest = { ids: entries.filter(entry => this.selected.has(entry.id)).map(entry => entry.id), trimLines: this.trimLines, collapseBlankLines: this.collapseBlankLines };
        const heading = document.createElement('h2'); heading.textContent = `合并预览 · ${request.ids.length} 条（按列表顺序）`;
        const options = document.createElement('div'); options.className = 'history-cleanup';
        options.append(this.option('去除每行首尾空白', this.trimLines, value => { this.trimLines = value; }), this.option('合并连续空行', this.collapseBlankLines, value => { this.collapseBlankLines = value; }));
        const preview = document.createElement('pre');
        this.detail.append(heading, options);
        try { preview.textContent = mergeHistoryText(entries.filter(entry => this.selected.has(entry.id)).map(entry => entry.text), request); }
        catch (error) { preview.textContent = String((error as Error).message); this.detail.append(preview); return; }
        const title = document.createElement('div');
        title.className = 'history-title';
        title.append(heading);
        const actions = document.createElement('div');
        actions.className = 'actions history-tools';
        const use = (paste: boolean) => { void this.run(async () => { const result = await this.bridge.useClipboardHistoryMerge({ ...request, paste }); this.setStatus(result.status); }); };
        actions.append(this.button('复制合并文字', () => use(false)), this.button('粘贴合并文字', () => use(true)), this.button('整理为常用内容', () => { void this.run(async () => this.saveDraft(await this.bridge.previewClipboardHistoryMerge(request))); }), this.button('取消多选', () => { this.selected.clear(); this.render(); }));
        this.detail.append(actions, preview);
    }
}
