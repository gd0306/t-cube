import type { DesktopBridge } from '../shared/contracts';
import type { AIAssistantState, DigestPreview, WeeklyDigestRecord } from '../shared/ai-assistant';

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

function formatDateYMD(ms: number): string {
    const d = new Date(ms);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function formatDateTime(ms: number): string {
    const d = new Date(ms);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function appendInlineFormatted(parent: HTMLElement, text: string): void {
    // Safe DOM-only parser for **bold** and `code` (zero innerHTML).
    const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
        if (match.index > last) parent.append(document.createTextNode(text.slice(last, match.index)));
        const token = match[0];
        if (token.startsWith('**') && token.endsWith('**')) {
            parent.append(el('strong', token.slice(2, -2)));
        } else if (token.startsWith('`') && token.endsWith('`')) {
            parent.append(el('code', token.slice(1, -1)));
        }
        last = match.index + token.length;
    }
    if (last < text.length) parent.append(document.createTextNode(text.slice(last)));
}

function renderSafeMarkdown(container: HTMLElement, markdown: string): void {
    container.replaceChildren();
    const lines = markdown.replace(/\r\n/g, '\n').split('\n');
    let listEl: HTMLUListElement | null = null;
    const flushList = () => { listEl = null; };

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) {
            flushList();
            continue;
        }
        if (line.startsWith('### ')) {
            flushList();
            const h = el('h4', undefined, 'digest-md-h3');
            appendInlineFormatted(h, line.slice(4));
            container.append(h);
        } else if (line.startsWith('## ')) {
            flushList();
            const h = el('h3', undefined, 'digest-md-h2');
            appendInlineFormatted(h, line.slice(3));
            container.append(h);
        } else if (line.startsWith('# ')) {
            flushList();
            const h = el('h2', undefined, 'digest-md-h1');
            appendInlineFormatted(h, line.slice(2));
            container.append(h);
        } else if (/^[-*•]\s+/.test(line)) {
            if (!listEl) {
                listEl = el('ul', undefined, 'digest-md-list');
                container.append(listEl);
            }
            const li = el('li');
            appendInlineFormatted(li, line.replace(/^[-*•]\s+/, ''));
            listEl.append(li);
        } else {
            flushList();
            const p = el('p', undefined, 'digest-md-p');
            appendInlineFormatted(p, line);
            container.append(p);
        }
    }
}

export class WeeklyDigestPanel {
    private aiState: AIAssistantState | null = null;
    private selectedId: string | null = null;
    private includeSnippetOverview = false;
    private busy = false;
    private generating = false;
    private generation = 0;
    private retryTarget?: string;
    private aiVersion = 0;
    private disposed = false;
    private statusText = '';
    private statusIsError = false;
    private unsubscribe: () => void;

    private banners = el('div', undefined, 'digest-banners');
    private controls = el('div', undefined, 'digest-controls');
    private list = el('div', undefined, 'digest-list');
    private detail = el('section', undefined, 'digest-detail');
    private statusBar = el('p', undefined, 'history-status');

    constructor(
        private readonly root: HTMLElement,
        private readonly bridge: DesktopBridge,
        private readonly saveAsSnippet: (title: string, body: string) => void,
    ) {
        root.className = 'weekly-digest';
        this.statusBar.setAttribute('role', 'status');
        const columns = el('div', undefined, 'history-columns digest-columns');
        const aside = el('aside');
        aside.append(el('div', '历史周报（最多保留 52 周）', 'digest-aside-title'), this.list);
        columns.append(aside, this.detail);
        root.append(this.banners, this.controls, columns, this.statusBar);

        this.unsubscribe = bridge.onAIStateChanged(next => {
            if (this.disposed) return;
            this.aiVersion++;
            this.aiState = next;
            this.render();
        });
        const aiVer = this.aiVersion;
        void bridge.getAIState().then(next => {
            if (this.disposed || aiVer !== this.aiVersion) return;
            this.aiState = next;
            this.render();
        }).catch(err => {
            if (!this.disposed) this.setStatus(err instanceof Error ? err.message : String(err), true);
        });
        this.render();
    }

    dispose(): void {
        this.disposed = true;
        if (this.generating) void this.bridge.cancelWeeklyDigest();
        this.generation++;
        this.unsubscribe();
        this.root.replaceChildren();
    }

    private setStatus(text: string, isError = false): void {
        this.statusText = text;
        this.statusIsError = isError;
        this.statusBar.textContent = text;
        this.statusBar.className = isError ? 'history-status error' : 'history-status';
    }

    private async runGenerate(target: 'current' | 'previous' | string): Promise<void> {
        if (this.busy) return;
        if (this.aiState && !this.aiState.isConfigured) {
            if (window.confirm('尚未配置大模型 API，是否前往「设置 → AI 助手」配置？')) {
                void this.bridge.openAISettings();
            }
            return;
        }
        const generation = ++this.generation;
        this.busy = true;
        this.retryTarget = undefined;
        this.setStatus('正在本机核对汇总范围…', false);
        this.render();
        const query = { target, includeSnippetOverview: this.includeSnippetOverview };
        try {
            const preview = await this.bridge.previewWeeklyDigest(query);
            if (this.disposed || generation !== this.generation) return;
            if (!window.confirm(this.previewText(preview))) {
                this.setStatus('已取消，未发送内容。', false);
                return;
            }
            this.generating = true;
            this.setStatus('正在生成 ' + preview.displayLabel + ' 汇总…', false);
            this.render();
            const record = await this.bridge.generateWeeklyDigest({ ...query, previewID: preview.id });
            if (this.disposed || generation !== this.generation) return;
            this.selectedId = record.id;
            this.setStatus(`已生成 ${record.weekKey} 每周汇总。`, false);
            const latest = await this.bridge.getAIState();
            if (!this.disposed && generation === this.generation) this.aiState = latest;
        } catch (err) {
            if (this.disposed || generation !== this.generation) return;
            this.retryTarget = target;
            this.setStatus(err instanceof Error ? err.message : String(err), true);
        } finally {
            if (!this.disposed && generation === this.generation) {
                this.busy = this.generating = false;
                this.render();
            }
        }
    }

    private previewText(preview: DigestPreview): string {
        return `${preview.displayLabel}\n剪贴板 ${preview.clipboardItemCount} 条 · 常用内容 ${preview.snippetItemCount} 条\n将发给${preview.destination}。\n\n确认发送并生成周报？`;
    }

    private button(label: string, action: () => void, className?: string): HTMLButtonElement {
        const btn = el('button', label, className);
        btn.type = 'button';
        btn.disabled = this.busy;
        btn.onclick = () => { if (!this.busy) action(); };
        return btn;
    }

    private render(): void {
        const state = this.aiState;
        this.banners.replaceChildren();
        this.controls.replaceChildren();
        this.list.replaceChildren();
        this.detail.replaceChildren();
        this.statusBar.textContent = this.statusText;
        this.statusBar.className = this.statusIsError ? 'history-status error' : 'history-status';

        if (!state) {
            this.detail.append(el('p', '正在加载每周汇总…', 'digest-empty'));
            return;
        }

        if (state.digestsLoadError) {
            const b = el('div', undefined, 'digest-banner warn');
            b.append(el('span', `每周汇总存档读取异常（原文件已保留）：${state.digestsLoadError}`));
            this.banners.append(b);
        }
        if (state.archiveLoadError) {
            const b = el('div', undefined, 'digest-banner warn');
            b.append(el('span', `本地剪贴板归档读取异常（原文件已保留）：${state.archiveLoadError}`));
            this.banners.append(b);
        }
        if (!state.isConfigured) {
            const b = el('div', undefined, 'digest-banner warn');
            b.append(
                el('span', '尚未配置大模型 API，配置后即可一键生成每周剪贴板与常用内容汇总。'),
                this.button('前往 AI 设置', () => { void this.bridge.openAISettings().catch(() => {}); }),
            );
            this.banners.append(b);
        } else if (!state.settings.clipboardArchiveEnabled) {
            const b = el('div', undefined, 'digest-banner info');
            b.append(
                el('span', '剪贴板本地 7 天归档当前未开启，每周汇总将仅覆盖本次运行的剪贴板及常用内容变更。'),
                this.button('前往开启归档', () => { void this.bridge.openAISettings().catch(() => {}); }),
            );
            this.banners.append(b);
        }

        if (state.pendingReminderWeek) {
            const rem = state.pendingReminderWeek;
            const b = el('div', undefined, 'digest-banner accent');
            b.append(
                el('span', `周期 ${rem.weekKey}（${rem.displayLabel}）尚未生成每周汇总。`),
                this.button('预览汇总', () => {
                    const target = rem.weekKey === state.currentWeek.weekKey ? 'current' : 'previous';
                    void this.runGenerate(target);
                }, 'primary'),
                this.button('本周不再提醒', () => {
                    void this.bridge.dismissWeeklyReminder().then(next => {
                        if (this.disposed) return;
                        this.aiState = next;
                        this.render();
                    }).catch(err => {
                        if (!this.disposed) this.setStatus(err instanceof Error ? err.message : String(err), true);
                    });
                }),
            );
            this.banners.append(b);
        }

        const genCurrent = this.button(`✦ 预览本周汇总（${state.currentWeek.shortLabel}）`, () => { void this.runGenerate('current'); }, 'primary');
        const genPrev = this.button(`预览上周汇总（${state.previousWeek.shortLabel}）`, () => { void this.runGenerate('previous'); });
        const overviewLabel = el('label', undefined, 'digest-check');
        const overviewCheck = el('input');
        overviewCheck.type = 'checkbox';
        overviewCheck.checked = this.includeSnippetOverview;
        overviewCheck.disabled = this.busy;
        overviewCheck.onchange = () => { this.includeSnippetOverview = overviewCheck.checked; };
        overviewLabel.append(overviewCheck, document.createTextNode('本周无常用内容更新时附带内容库概览'));
        if (this.generating) {
            const cancel = el('button', '取消生成');
            cancel.onclick = () => {
                this.generation++;
                this.busy = this.generating = false;
                void this.bridge.cancelWeeklyDigest();
                this.setStatus('已取消生成。', false);
                this.render();
            };
            this.controls.append(cancel);
        } else {
            this.controls.append(genCurrent, genPrev, overviewLabel);
            const retry = this.retryTarget;
            if (retry) this.controls.append(this.button('重新预览', () => { void this.runGenerate(retry); }));
        }

        const digests = state.digests;
        if (!digests.some(d => d.id === this.selectedId)) {
            this.selectedId = digests[0]?.id ?? null;
        }

        if (!digests.length) {
            this.list.append(el('p', '暂无已保存的周报。', 'digest-empty'));
            const empty = el('div', undefined, 'empty');
            empty.append(
                el('small', 'T-CUBE / 每周汇总'),
                el('h2', '沉淀每一周的高价值信息'),
                el('p', '由所选模型汇总本机剪贴板记录与常用内容变更，提炼主题、关键链接与待办事项。生成的周报保存在本机。'),
            );
            this.detail.append(empty);
            return;
        }

        for (const item of digests) {
            const row = this.button('', () => { this.selectedId = item.id; this.render(); }, `item${item.id === this.selectedId ? ' active' : ''}`);
            row.setAttribute('aria-pressed', String(item.id === this.selectedId));
            row.append(
                el('strong', `${item.weekKey} · ${formatDateYMD(item.weekStart)} ~ ${formatDateYMD(item.weekEnd)}`),
                el('span', `剪贴板 ${item.clipboardItemCount} 条 · 常用内容 ${item.snippetItemCount} 条`),
            );
            this.list.append(row);
        }

        const selected = digests.find(d => d.id === this.selectedId);
        if (!selected) return;
        this.renderDetail(selected);
    }

    private renderDetail(record: WeeklyDigestRecord): void {
        const expired = Date.now() - record.weekEnd > 7 * 86_400_000;
        const head = el('div', undefined, 'detail-head');
        const titleWrap = el('div');
        titleWrap.append(
            el('div', `${formatDateYMD(record.weekStart)} ~ ${formatDateYMD(record.weekEnd)} · 模型：${record.profileName}（${record.model}）`, 'group-name'),
            el('h2', `${record.weekKey} 每周汇总`),
            el('p', `生成于 ${formatDateTime(record.generatedAt)} · 剪贴板 ${record.clipboardItemCount} 条 · 常用内容 ${record.snippetItemCount} 条${record.skippedSensitiveCount > 0 ? ` · 已跳过敏感内容 ${record.skippedSensitiveCount} 条` : ''}`, 'digest-meta'),
        );
        head.append(titleWrap);

        const actions = el('div', undefined, 'actions digest-actions');
        actions.append(
            this.button('复制 Markdown', () => {
                void this.bridge.useSnippetText({ text: record.summaryMarkdown, paste: false }).then(res => {
                    if (!this.disposed) this.setStatus(res.status, false);
                }).catch(err => {
                    if (!this.disposed) this.setStatus(err instanceof Error ? err.message : String(err), true);
                });
            }),
            this.button('存入常用内容', () => {
                this.saveAsSnippet(`每周汇总 ${record.weekKey}`, record.summaryMarkdown);
            }),
            this.button('导出 .md…', () => {
                void this.bridge.exportWeeklyDigest(record.id).then(res => {
                    this.setStatus(res.status, false);
                }).catch(err => this.setStatus(err instanceof Error ? err.message : String(err), true));
            }),
        );
        const regenBtn = this.button('重新生成', () => { void this.runGenerate(record.weekKey); });
        if (expired) {
            regenBtn.disabled = true;
            regenBtn.title = '该周已超出 7 天本地归档保留期，无法重新生成';
        }
        actions.append(regenBtn);
        actions.append(
            this.button('删除', () => {
                if (!window.confirm(`确定删除 ${record.weekKey} 的每周汇总记录吗？此操作无法撤销。`)) return;
                void this.bridge.deleteWeeklyDigest(record.id).then(next => {
                    this.aiState = next;
                    this.setStatus(`已删除 ${record.weekKey} 汇总记录。`, false);
                    this.render();
                }).catch(err => this.setStatus(err instanceof Error ? err.message : String(err), true));
            }, 'danger'),
        );

        const mdContainer = el('div', undefined, 'digest-markdown');
        renderSafeMarkdown(mdContainer, record.summaryMarkdown);

        this.detail.append(head, actions, mdContainer);
    }
}
