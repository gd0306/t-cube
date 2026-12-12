import { clipboardTextTools, type AITextToolSelection } from './clipboard-text-tools';
import { CLIPBOARD_TEXT_ACTIONS, processClipboardText, clipboardTextNotice, type ClipboardTextAction } from '../shared/clipboard-text-processing';
import { normalizeSourceDeviceName, type ClipboardHistoryBridge, type ClipboardHistoryState } from '../shared/clipboard-history';
import type { ClipboardSyncBridge, ClipboardSyncState } from '../shared/clipboard-sync';
import { CLIPBOARD_CATEGORIES, type AIAssistantBridge, type AIAssistantState } from '../shared/ai-assistant';
import { extractSensitiveConfirmPrompt, formatSettingsError } from './state';

const SENSITIVE_PREFIX = 'SENSITIVE_CONFIRM_REQUIRED:';

export type QuickHistoryBridge = Pick<
    ClipboardHistoryBridge,
    | 'getClipboardHistory'
    | 'setClipboardHistoryEnabled'
    | 'onClipboardHistoryChanged'
    | 'editClipboardHistoryEntry'
    | 'deleteClipboardHistoryEntry'
    | 'copyClipboardQuickEntry'
    | 'dismissClipboardQuick'
    | 'showClipboardHistory'
> &
    Partial<
        Pick<
            ClipboardHistoryBridge,
            'togglePinClipboardEntry' | 'saveClipboardHistoryImage' | 'pasteClipboardQuickEntry'
        >
    > &
    Partial<
        Pick<
            AIAssistantBridge,
            | 'getAIState'
            | 'onAIStateChanged'
            | 'categorizeClipboardEntries'
            | 'runAITextAction'
            | 'openAISettings'
            | 'showLibraryWithAI'
            | 'useClipboardQuickText'
        >
    > &
    Partial<
        Pick<
            ClipboardSyncBridge,
            'getClipboardSyncState' | 'onClipboardSyncStateChanged' | 'pushClipboardEntryToSync'
        >
    >;

interface QuickAIProcessing {
    id: string;
    source: string;
    selection: AITextToolSelection;
    loading: boolean;
    output: string;
    error: string;
    needsSensitiveConfirm: boolean;
    sensitivePrompt: string;
}

/** Compact copy-first view; the recorder and all mutations remain in the main process. */
export class ClipboardQuickPanel {
    private state: ClipboardHistoryState = { isEnabled: false, entries: [], totalBytes: 0 };
    private aiState: AIAssistantState | null = null;
    private syncState: ClipboardSyncState | null = null;
    private selectedAICategory: string | null = null;
    private editing: { id: string; text: string } | undefined;
    private processing: { id: string; action: ClipboardTextAction; source: string; text: string; editing: boolean } | undefined;
    private aiProcessing: QuickAIProcessing | undefined;
    private syncConfirm: { id: string; text: string; prompt: string } | undefined;
    private syncPushingId: string | undefined;
    private aiGen = 0;
    private syncGen = 0;
    private categorizing = false;
    private categorizeGen = 0;
    private aiVersion = 0;
    private syncVersion = 0;
    private disposed = false;
    private busy = false;
    private query = '';
    private selectedIndex = 0;
    private visibleIds: string[] = [];
    private pendingPaste: string | undefined;
    private pendingAIPaste = false;
    private message = '';
    private version = 0;
    private unsubscribe: () => void;
    private unsubscribeAI: () => void;
    private unsubscribeSync: () => void;

    private readonly onKeyDown = (event: KeyboardEvent) => {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key !== 'Control' && event.key !== 'Enter') {
            this.pendingPaste = undefined;
            this.pendingAIPaste = false;
        }
        if (this.aiProcessing && !this.aiProcessing.loading && !this.aiProcessing.error && !this.aiProcessing.needsSensitiveConfirm) {
            if (event.key === 'Enter' && event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && !event.repeat) {
                event.preventDefault();
                this.pendingAIPaste = true;
            }
            return;
        }
        if (this.busy || this.editing || this.processing || this.aiProcessing || this.syncConfirm || !this.visibleIds.length) return;
        const active = document.activeElement;
        if (active && ['SELECT', 'TEXTAREA'].includes(active.tagName)) return;
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            this.selectedIndex = (this.selectedIndex + 1) % this.visibleIds.length;
            this.syncSelection();
        } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            this.selectedIndex = (this.selectedIndex - 1 + this.visibleIds.length) % this.visibleIds.length;
            this.syncSelection();
        } else if (event.key === 'Enter' && !event.altKey && !event.metaKey && !event.shiftKey
            && (!active || active === document.body || active.classList.contains('quick-search'))) {
            event.preventDefault();
            const id = this.visibleIds[this.selectedIndex];
            if (!id || event.repeat) return;
            if (event.ctrlKey) this.pendingPaste = id;
            else void this.run(() => this.bridge.copyClipboardQuickEntry(id));
        }
    };

    private readonly onKeyUp = (event: KeyboardEvent) => {
        // Native paste rejects held modifiers. Keep the destination unchanged
        // until Ctrl is released rather than sending Ctrl+V while it is held.
        if (event.key !== 'Control' || event.ctrlKey) return;
        if (this.pendingAIPaste) {
            this.pendingAIPaste = false;
            const out = this.aiProcessing?.output;
            if (out && this.bridge.useClipboardQuickText) {
                void this.run(async () => {
                    this.message = (await this.bridge.useClipboardQuickText!({ text: out, paste: true })).status;
                });
            }
            return;
        }
        const id = this.pendingPaste;
        this.pendingPaste = undefined;
        if (!id || this.editing || this.processing || this.aiProcessing || this.syncConfirm || !this.visibleIds.includes(id) || !this.bridge.pasteClipboardQuickEntry) return;
        void this.run(async () => { this.message = (await this.bridge.pasteClipboardQuickEntry!(id)).status; });
    };

    private readonly onBlur = () => { this.pendingPaste = undefined; this.pendingAIPaste = false; };

    constructor(private readonly root: HTMLElement, private readonly bridge: QuickHistoryBridge) {
        root.className = 'quick-panel';
        document.addEventListener('keydown', this.onKeyDown);
        document.addEventListener('keyup', this.onKeyUp);
        window.addEventListener('blur', this.onBlur);
        this.unsubscribe = bridge.onClipboardHistoryChanged(state => { this.version++; this.update(state); });
        this.unsubscribeAI = bridge.onAIStateChanged
            ? bridge.onAIStateChanged(ai => {
                if (this.disposed) return;
                this.aiVersion++;
                this.aiState = ai;
                if (!this.editing && !this.processing?.editing && !this.aiProcessing) this.render();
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
                if (!this.editing && !this.processing?.editing && !this.aiProcessing) this.render();
            })
            : () => {};
        const version = this.version;
        void bridge.getClipboardHistory().then(state => { if (!this.disposed && version === this.version) this.update(state); }).catch(() => { if (!this.disposed) { this.message = '暂时无法读取历史，请关闭后重试。'; this.render(); } });
        if (bridge.getAIState) {
            const aiVer = this.aiVersion;
            void bridge.getAIState().then(ai => {
                if (this.disposed || aiVer !== this.aiVersion) return;
                this.aiState = ai;
                if (!this.editing && !this.processing?.editing && !this.aiProcessing) this.render();
            }).catch(() => {});
        }
        if (typeof bridge.getClipboardSyncState === 'function') {
            const syncVer = this.syncVersion;
            void bridge.getClipboardSyncState().then(sync => {
                if (this.disposed || syncVer !== this.syncVersion) return;
                this.syncState = sync;
                if (!this.editing && !this.processing?.editing && !this.aiProcessing) this.render();
            }).catch(() => {});
        }
        this.render();
    }

    dispose(): void {
        this.disposed = true;
        document.removeEventListener('keydown', this.onKeyDown);
        document.removeEventListener('keyup', this.onKeyUp);
        window.removeEventListener('blur', this.onBlur);
        this.aiGen++;
        this.syncGen++;
        this.syncConfirm = undefined;
        this.syncPushingId = undefined;
        this.categorizeGen++;
        this.unsubscribe();
        this.unsubscribeAI();
        this.unsubscribeSync();
        this.root.replaceChildren();
    }

    private cancelAIProcessing(): void {
        this.aiGen++;
        this.aiProcessing = undefined;
        this.pendingAIPaste = false;
    }

    private syncSelection(): void {
        const rows = this.root.querySelectorAll<HTMLElement>('.quick-row');
        rows.forEach((row, index) => {
            const selected = index === this.selectedIndex;
            row.classList.toggle('is-selected', selected);
            if (selected) row.scrollIntoView({ block: 'nearest' });
        });
    }

    private update(state: ClipboardHistoryState): void {
        this.state = state;
        if (this.processing && state.entries.find(entry => entry.id === this.processing!.id)?.text !== this.processing.source) {
            this.processing = undefined; this.message = '原记录已修改或删除，请重新选择处理。';
        }
        if (this.aiProcessing && state.entries.find(entry => entry.id === this.aiProcessing!.id)?.text !== this.aiProcessing.source) {
            this.cancelAIProcessing(); this.message = '原记录已修改或删除，请重新选择 AI 处理。';
        }
        if (this.syncConfirm && state.entries.find(entry => entry.id === this.syncConfirm!.id)?.text !== this.syncConfirm.text) {
            this.syncConfirm = undefined; this.message = '原记录已修改或删除，请重新选择发送。';
        }
        if (this.editing && state.entries.some(entry => entry.id === this.editing!.id)) return;
        if (this.editing) { this.editing = undefined; this.message = '编辑的记录已删除或过期。'; }
        this.render();
    }

    private button(label: string, action: () => void): HTMLButtonElement {
        const button = document.createElement('button'); button.type = 'button'; button.textContent = label; button.disabled = this.busy;
        button.onclick = () => { if (!this.busy) action(); }; return button;
    }

    private async run(action: () => Promise<unknown>): Promise<void> {
        const editor = this.root.querySelector('textarea'), selection = editor ? [editor.selectionStart, editor.selectionEnd] as const : undefined;
        let failed = false;
        if (this.busy) return; this.busy = true; this.message = ''; this.render();
        try { await action(); } catch (err) {
            failed = true;
            this.message = this.editing
                ? '操作未完成：文字不能为空或包含空字符，每条最多 64 KiB、合计最多 2 MiB；记录也可能已删除。'
                : (err instanceof Error && err.message ? err.message : '操作未完成，请重试；记录可能已删除或剪贴板暂不可用。');
        } finally {
            this.busy = false; this.render();
            if (failed && (this.editing || this.processing?.editing)) {
                const input = this.root.querySelector('textarea');
                input?.focus();
                if (input && selection) input.setSelectionRange(...selection);
            }
        }
    }

    private beginAIProcessing(id: string, selection: AITextToolSelection, confirmedSensitive = false): void {
        const entry = this.state.entries.find(e => e.id === id);
        if (!entry || !this.bridge.runAITextAction) return;
        if (this.aiState && !this.aiState.isConfigured) {
            this.processing = undefined;
            this.aiProcessing = {
                id,
                source: entry.text,
                selection,
                loading: false,
                output: '',
                error: '尚未配置大模型 API，请前往「设置 → AI 助手」配置后再使用。',
                needsSensitiveConfirm: false,
                sensitivePrompt: '',
            };
            this.render();
            return;
        }
        this.processing = undefined;
        this.syncConfirm = undefined;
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
        this.message = '';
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

    private render(): void {
        const active = document.activeElement;
        const activeSearch =
            active instanceof HTMLInputElement &&
            active.classList.contains('quick-search') &&
            this.root.contains(active)
                ? ([active.selectionStart ?? active.value.length, active.selectionEnd ?? active.value.length] as const)
                : null;
        this.root.replaceChildren();
        const header = document.createElement('header'), heading = document.createElement('h1'); heading.textContent = '剪贴板历史';
        const close = this.button('关闭', () => { void this.bridge.dismissClipboardQuick(); }); header.append(heading, close); this.root.append(header);
        const note = document.createElement('p'); note.className = 'quick-note';
        const archiveTag = this.state.archiveEnabled ? ' · 7天归档已开' : '';
        note.textContent = this.state.isEnabled
            ? `单击复制 · Ctrl+Enter 粘贴${archiveTag}`
            : `记录已暂停 · Ctrl+Enter 粘贴${archiveTag}`;
        this.root.append(note);
        if (this.aiProcessing) { this.renderAIProcessing(); return; }
        if (this.processing) { this.renderProcessing(); return; }
        if (this.editing) { this.renderEditor(); return; }
        if (this.syncConfirm) { this.renderSyncConfirm(); return; }

        const search = document.createElement('input');
        search.type = 'search'; search.className = 'quick-search'; search.placeholder = '搜索历史内容';
        search.value = this.query; search.setAttribute('aria-label', '搜索历史内容');
        search.oninput = () => {
            const pos = search.selectionStart ?? search.value.length;
            this.query = search.value;
            this.render();
            const next = this.root.querySelector<HTMLInputElement>('.quick-search');
            next?.focus();
            next?.setSelectionRange(pos, pos);
        };
        this.root.append(search);
        if (activeSearch) {
            search.focus();
            search.setSelectionRange(...activeSearch);
        }

        // Category filter chips (auto-reset when matching entries disappear)
        const presentCategories = new Set(this.state.entries.map(e => e.category).filter((c): c is string => Boolean(c)));
        if (this.selectedAICategory && !presentCategories.has(this.selectedAICategory)) {
            this.selectedAICategory = null;
        }
        if (presentCategories.size > 0 || this.selectedAICategory !== null) {
            const chips = document.createElement('div');
            chips.className = 'quick-ai-filters';
            const allBtn = this.button('全部', () => { this.selectedAICategory = null; this.render(); });
            allBtn.className = `quick-chip${this.selectedAICategory === null ? ' active' : ''}`;
            chips.append(allBtn);
            for (const cat of CLIPBOARD_CATEGORIES) {
                if (!presentCategories.has(cat)) continue;
                const chip = this.button(cat, () => {
                    this.selectedAICategory = this.selectedAICategory === cat ? null : cat;
                    this.render();
                });
                chip.className = `quick-chip${this.selectedAICategory === cat ? ' active' : ''}`;
                chips.append(chip);
            }
            this.root.append(chips);
        }

        const list = document.createElement('div'); list.className = 'quick-list'; list.setAttribute('aria-label', '历史快捷列表');
        const q = this.query.trim().toLowerCase();
        const entries = [...this.state.entries, ...(this.selectedAICategory ? [] : (this.state.images ?? []))]
            .filter(entry => {
                if (this.selectedAICategory && !('thumbnail' in entry) && entry.category !== this.selectedAICategory) return false;
                if (!q) return true;
                if ('thumbnail' in entry) {
                    return `图片 ${entry.width} × ${entry.height}`.toLowerCase().includes(q);
                }
                const sourceDevice = normalizeSourceDeviceName(entry.sourceDeviceName)?.toLowerCase() ?? '';
                return entry.text.toLowerCase().includes(q) || sourceDevice.includes(q);
            })
            .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.copiedAt - a.copiedAt);
        this.visibleIds = entries.map(entry => entry.id);
        if (this.selectedIndex >= entries.length) this.selectedIndex = Math.max(0, entries.length - 1);

        const customAIActions = this.aiState?.settings.customTextActions ?? [];
        const aiToolsOptions = this.bridge.runAITextAction
            ? {
                customActions: customAIActions,
                chooseAI: (selection: AITextToolSelection) => {
                    const currentId = this.visibleIds[this.selectedIndex];
                    if (currentId) this.beginAIProcessing(currentId, selection);
                },
            }
            : undefined;

        entries.forEach((entry, index) => {
            const image = 'thumbnail' in entry, row = document.createElement('div');
            row.className = `quick-row${entry.pinned ? ' is-pinned' : ''}${index === this.selectedIndex ? ' is-selected' : ''}`;
            row.onpointerenter = () => { this.selectedIndex = index; this.syncSelection(); };
            const label = image ? `${entry.width} × ${entry.height}` : entry.text.slice(0, 180).replace(/\s+/g, ' ');
            const copy = this.button(label, () => { void this.run(() => this.bridge.copyClipboardQuickEntry(entry.id)); });
            copy.className = 'quick-copy'; copy.setAttribute('aria-label', `${image ? '复制图片' : '复制文字'}：${label}`);
            if (image) { const thumb = document.createElement('img'); thumb.src = entry.thumbnail; thumb.alt = '历史图片'; thumb.className = 'quick-thumbnail'; copy.prepend(thumb); }
            else {
                const sourceDevice = normalizeSourceDeviceName(entry.sourceDeviceName);
                if (sourceDevice) {
                    const deviceBadge = document.createElement('span');
                    deviceBadge.className = 'quick-device-badge';
                    deviceBadge.textContent = sourceDevice;
                    deviceBadge.title = `来自设备：${sourceDevice}`;
                    copy.prepend(deviceBadge);
                }
                if (entry.category) {
                    const badge = document.createElement('span');
                    badge.className = 'quick-cat-badge';
                    badge.textContent = entry.category;
                    copy.prepend(badge);
                }
            }
            row.append(copy);
            const actions = document.createElement('div'); actions.className = 'quick-actions';
            if (this.bridge.togglePinClipboardEntry) actions.append(this.button(entry.pinned ? '取消置顶' : '置顶', () => { void this.run(() => this.bridge.togglePinClipboardEntry!(entry.id)); }));
            if (!image) {
                actions.append(
                    clipboardTextTools(
                        this.busy,
                        action => this.beginProcessing(entry.id, action),
                        aiToolsOptions ? { customActions: customAIActions, chooseAI: selection => this.beginAIProcessing(entry.id, selection) } : undefined,
                    ),
                    this.button('编辑文字', () => { this.editing = { id: entry.id, text: entry.text }; this.render(); this.root.querySelector('textarea')?.focus(); }),
                );
                if (this.bridge.showLibraryWithAI) {
                    actions.append(this.button('✦ 存库', () => {
                        void this.bridge.showLibraryWithAI!(entry.text).catch(err => {
                            if (!this.disposed) { this.message = err instanceof Error ? err.message : String(err); this.render(); }
                        });
                    }));
                }
                if (this.syncState?.settings.enabled && this.syncState.hasSyncKey && typeof this.bridge.pushClipboardEntryToSync === 'function') {
                    const pushingThis = this.syncPushingId === entry.id;
                    const syncBtn = this.button(pushingThis ? '正在发送…' : '发送到同步设备', () => {
                        void this.pushEntryToSync(entry.id, false);
                    });
                    syncBtn.disabled = this.busy || Boolean(this.syncPushingId);
                    actions.append(syncBtn);
                }
            } else if (this.bridge.saveClipboardHistoryImage) {
                actions.append(this.button('另存为 PNG…', () => { void this.run(async () => { const res = await this.bridge.saveClipboardHistoryImage!(entry.id); this.message = res.status; }); }));
            }
            actions.append(this.button(image ? '删除图片' : '删除文字', () => { void this.run(() => this.bridge.deleteClipboardHistoryEntry(entry.id)); }));
            row.append(actions);
            list.append(row);
        });
        if (!entries.length) {
            const empty = document.createElement('p'); empty.className = 'quick-empty';
            empty.textContent = this.state.isEnabled
                ? (this.query || this.selectedAICategory ? '没有匹配的历史记录。' : '等待下一次复制。启用前的内容不会加入历史。')
                : '启用后才会记录新复制的文字和图片；默认退出应用即清空。';
            list.append(empty);
        }
        this.root.append(list);

        const footer = document.createElement('footer');
        footer.append(this.button(this.state.isEnabled ? '暂停记录' : '启用记录', () => {
            void this.run(() => this.bridge.setClipboardHistoryEnabled(!this.state.isEnabled));
        }));
        if (this.bridge.categorizeClipboardEntries && this.state.entries.length) {
            const catBtn = this.button(this.categorizing ? '✦ 分类中…' : '✦ AI 分类', () => {
                if (this.categorizing) return;
                if (this.aiState && !this.aiState.isConfigured) {
                    void this.bridge.openAISettings?.().catch(() => {});
                    return;
                }
                const gen = ++this.categorizeGen;
                this.categorizing = true;
                this.message = '正在调用 AI 分类…';
                this.render();
                void this.bridge.categorizeClipboardEntries!().then(summary => {
                    if (this.disposed || gen !== this.categorizeGen) return;
                    this.message = summary.categorizedCount > 0
                        ? `已分类 ${summary.categorizedCount} 条。`
                        : '暂无可批量分类的本机记录。';
                }).catch(err => {
                    if (this.disposed || gen !== this.categorizeGen) return;
                    this.message = err instanceof Error ? err.message : String(err);
                }).finally(() => {
                    if (this.disposed || gen !== this.categorizeGen) return;
                    this.categorizing = false;
                    this.render();
                });
            });
            catBtn.title = '仅批量处理本机未分类记录，跳过带设备来源的记录和疑似敏感内容';
            catBtn.disabled = this.busy || this.categorizing;
            footer.append(catBtn);
        }
        footer.append(this.button('完整历史管理', () => { void this.run(async () => { await this.bridge.showClipboardHistory(); await this.bridge.dismissClipboardQuick(); }); }));
        this.root.append(footer);
        this.renderStatus();
    }

    private renderAIProcessing(): void {
        const ai = this.aiProcessing!;
        const heading = document.createElement('h2');
        heading.textContent = `✦ AI · ${ai.selection.title}`;
        this.root.append(heading);

        if (ai.loading) {
            const loading = document.createElement('p');
            loading.className = 'quick-empty';
            loading.textContent = '正在调用大模型处理中…';
            this.root.append(loading);
            const footer = document.createElement('footer');
            footer.append(this.button('取消', () => { this.cancelAIProcessing(); this.render(); }));
            this.root.append(footer);
            this.renderStatus();
            return;
        }

        if (ai.needsSensitiveConfirm) {
            const warn = document.createElement('p');
            warn.className = 'quick-empty';
            warn.textContent = ai.sensitivePrompt || '检测到疑似敏感信息，确定要发送到当前配置的 AI 模型吗？';
            this.root.append(warn);
            const footer = document.createElement('footer');
            footer.append(
                this.button('确认发送', () => this.beginAIProcessing(ai.id, ai.selection, true)),
                this.button('取消', () => { this.cancelAIProcessing(); this.render(); }),
            );
            this.root.append(footer);
            this.renderStatus();
            return;
        }

        if (ai.error) {
            const err = document.createElement('p');
            err.className = 'quick-empty';
            err.textContent = ai.error;
            this.root.append(err);
            const footer = document.createElement('footer');
            footer.append(this.button('重试', () => this.beginAIProcessing(ai.id, ai.selection)));
            if (this.bridge.openAISettings) footer.append(this.button('AI 设置', () => { void this.bridge.openAISettings!(); }));
            footer.append(this.button('返回', () => { this.cancelAIProcessing(); this.render(); }));
            this.root.append(footer);
            this.renderStatus();
            return;
        }

        const preview = document.createElement('pre');
        preview.className = 'quick-processing-preview';
        preview.textContent = ai.output;
        this.root.append(preview);

        const hint = document.createElement('p');
        hint.className = 'quick-note';
        hint.textContent = '原历史记录保持不变 · Ctrl+Enter 粘贴结果';
        this.root.append(hint);

        const footer = document.createElement('footer');
        if (this.bridge.useClipboardQuickText) {
            footer.append(
                this.button('复制结果', () => {
                    void this.run(async () => {
                        await this.bridge.useClipboardQuickText!({ text: ai.output, paste: false });
                        this.cancelAIProcessing();
                    });
                }),
                this.button('粘贴结果', () => {
                    void this.run(async () => {
                        this.message = (await this.bridge.useClipboardQuickText!({ text: ai.output, paste: true })).status;
                    });
                }),
            );
        }
        footer.append(
            this.button('重试', () => this.beginAIProcessing(ai.id, ai.selection)),
            this.button('返回', () => { this.cancelAIProcessing(); this.render(); }),
        );
        this.root.append(footer);
        this.renderStatus();
    }

    private async pushEntryToSync(id: string, confirmedSensitive: boolean): Promise<void> {
        const entry = this.state.entries.find(e => e.id === id);
        if (!entry || this.disposed || this.busy || this.syncPushingId || typeof this.bridge.pushClipboardEntryToSync !== 'function') return;
        const gen = ++this.syncGen;
        this.syncConfirm = undefined;
        this.syncPushingId = id;
        this.message = '正在加密发送到同步设备…';
        this.render();
        try {
            await this.bridge.pushClipboardEntryToSync({ id, confirmedSensitive });
            if (this.disposed || gen !== this.syncGen) return;
            this.syncPushingId = undefined;
            this.message = '已通过端到端加密发送到同步设备。';
            this.render();
        } catch (err) {
            if (this.disposed || gen !== this.syncGen) return;
            this.syncPushingId = undefined;
            const sensitivePrompt = extractSensitiveConfirmPrompt(err);
            if (sensitivePrompt !== null) {
                this.syncConfirm = {
                    id,
                    text: entry.text,
                    prompt: sensitivePrompt || '检测到可能包含密钥、令牌或敏感凭证，确定通过端到端加密同步到其他设备吗？',
                };
                this.message = '';
                this.render();
                return;
            }
            this.message = formatSettingsError(err) || '发送到同步设备失败，请重试。';
            this.render();
        }
    }

    private renderSyncConfirm(): void {
        const confirm = this.syncConfirm!;
        const heading = document.createElement('h2');
        heading.textContent = '确认发送到同步设备';
        const warn = document.createElement('p');
        warn.className = 'quick-empty quick-sync-confirm-msg';
        warn.textContent = confirm.prompt;
        const preview = document.createElement('pre');
        preview.className = 'quick-processing-preview';
        preview.textContent = confirm.text.slice(0, 300);
        const footer = document.createElement('footer');
        const confirmBtn = this.button('确认加密同步', () => {
            void this.pushEntryToSync(confirm.id, true);
        });
        confirmBtn.className = 'primary';
        const cancelBtn = this.button('取消', () => {
            this.syncConfirm = undefined;
            this.message = '已取消发送疑似敏感内容。';
            this.render();
        });
        footer.append(confirmBtn, cancelBtn);
        this.root.append(heading, warn, preview, footer);
        this.renderStatus();
    }

    private beginProcessing(id: string, action: ClipboardTextAction): void {
        const entry = this.state.entries.find(entry => entry.id === id);
        if (!entry) return;
        this.cancelAIProcessing();
        this.syncConfirm = undefined;
        this.processing = undefined;
        try {
            const text = processClipboardText(entry.text, action);
            this.processing = { id, action, source: entry.text, text, editing: false };
            this.message = clipboardTextNotice(entry.text, action, text) ?? '';
        } catch (error) { this.message = (error as Error).message; }
        this.render();
    }

    resetForShow(): void {
        this.pendingPaste = undefined;
        this.cancelAIProcessing();
        this.syncGen++;
        this.syncConfirm = undefined;
        this.syncPushingId = undefined;
        this.categorizeGen++;
        this.categorizing = false;
        this.selectedAICategory = null;
        this.processing = undefined;
        this.editing = undefined;
        this.query = '';
        this.selectedIndex = 0;
        this.message = '';
        this.render();
    }

    handleEscape(): boolean {
        if (this.aiProcessing) { this.cancelAIProcessing(); this.message = ''; this.render(); return true; }
        if (this.processing) { this.processing = undefined; this.message = ''; this.render(); return true; }
        if (this.editing) { this.editing = undefined; this.message = ''; this.render(); return true; }
        if (this.syncConfirm) { this.syncConfirm = undefined; this.message = ''; this.render(); return true; }
        return false;
    }

    private renderProcessing(): void {
        const draft = this.processing!, heading = document.createElement('h2');
        heading.textContent = CLIPBOARD_TEXT_ACTIONS[draft.action] + ' · 预览'; this.root.append(heading);
        let valid = true;
        try { processClipboardText(draft.text, 'original'); }
        catch (error) { valid = false; this.message = (error as Error).message; }
        if (draft.editing) {
            const input = document.createElement('textarea'); input.value = draft.text; input.disabled = this.busy;
            input.setAttribute('aria-label', '编辑处理结果');
            input.oninput = () => {
                draft.text = input.value;
                let issue = '';
                try { processClipboardText(draft.text, 'original'); } catch (error) { issue = (error as Error).message; }
                this.root.querySelectorAll<HTMLButtonElement>('[data-processing-output]').forEach(button => { button.disabled = this.busy || Boolean(issue); });
                this.root.querySelector<HTMLElement>('[role="status"]')!.textContent = issue;
            };
            this.root.append(input);
        } else {
            const preview = document.createElement('pre'); preview.className = 'quick-processing-preview'; preview.textContent = draft.text;
            preview.setAttribute('aria-label', valid ? '处理结果预览' : '原文（处理失败）'); this.root.append(preview);
        }
        const hint = document.createElement('p'); hint.className = 'quick-note';
        hint.textContent = '复制不改动历史；保存仅修改本条记录，不写入剪贴板。最多 64 KiB。'; this.root.append(hint);
        const actions = document.createElement('footer');
        const copy = this.button('复制处理结果', () => {
            void this.run(async () => {
                await this.bridge.copyClipboardQuickEntry(draft.id, draft.action, { sourceText: draft.source, ...(draft.editing ? { text: draft.text } : {}) });
                this.processing = undefined;
            });
        });
        copy.disabled ||= !valid; copy.dataset.processingOutput = '';
        const edit = draft.editing ? this.button('保存到本条记录', () => {
            void this.run(async () => {
                await this.bridge.editClipboardHistoryEntry({ id: draft.id, text: draft.text, expectedText: draft.source });
                this.processing = undefined; this.message = '已修改本条记录；系统剪贴板保持原样。';
            });
        }) : this.button('编辑结果', () => { draft.editing = true; this.message = ''; this.render(); this.root.querySelector('textarea')?.focus(); });
        if (draft.editing) { edit.disabled ||= !valid; edit.dataset.processingOutput = ''; }
        actions.append(copy, edit, this.button('取消处理', () => { this.processing = undefined; this.message = ''; this.render(); }));
        this.root.append(actions); this.renderStatus();
    }

    private renderEditor(): void {
        const draft = this.editing!, label = document.createElement('label'); label.textContent = '编辑历史文字';
        const textarea = document.createElement('textarea'); textarea.value = draft.text; textarea.setAttribute('aria-label', '编辑历史文字'); textarea.disabled = this.busy;
        textarea.oninput = () => { draft.text = textarea.value; }; label.append(textarea); this.root.append(label);
        const hint = document.createElement('p'); hint.className = 'quick-note'; hint.textContent = '保存只修改历史，不会写入系统剪贴板。最多 64 KiB。'; this.root.append(hint);
        const actions = document.createElement('footer'); actions.append(this.button('保存', () => { void this.run(async () => { await this.bridge.editClipboardHistoryEntry(draft); this.editing = undefined; }); }), this.button('取消', () => { this.editing = undefined; this.message = ''; this.render(); }));
        this.root.append(actions); this.renderStatus();
    }

    private renderStatus(): void { const status = document.createElement('p'); status.className = 'quick-status'; status.setAttribute('role', 'status'); status.textContent = this.message || this.state.recordingNotice || this.state.imageNotice || ''; this.root.append(status); }
}
