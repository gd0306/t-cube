import { openRenameTargetDialog, openURLTargetPicker } from './url-target-picker';
import { renderMaintenance } from './maintenance';
import { renderLifecycle } from './lifecycle';
import { renderAISettings } from './ai-settings';
import { renderClipboardSyncSettings } from './clipboard-sync-settings';
import { defaultConfiguration, THEMES } from '../core/configuration';
import type { AICustomTextAction } from '../shared/ai-assistant';
import type { CollectibleSnapshot, CollectibleThemeId } from '../shared/collectibles';
import {
    formatMascotVersion,
    summarizeMascotPack,
    type MascotPackSummary,
    type MascotSnapshot,
} from '../shared/mascot';
import { AI_ACTIONS, AI_WORK_FACES, matchAIActionTarget, type BuiltInCubeAIActionId } from '../shared/shortcut-targets';
import {
    FACES,
    type Configuration,
    type Face,
    type Placement,
    type Snapshot,
    type ThemeId,
} from '../shared/contracts';
import { subscribe } from './util';
import { NameDraft, PreferenceQueue, formatSettingsError, shouldDeferSettingsRender } from './state';
import { ApplicationPicker } from './application-picker';
import {
    renderCollectiblesSection,
    type CollectiblesSectionHandle,
} from './collectibles-ui';
const applicationPicker = new ApplicationPicker();
const content = document.querySelector<HTMLElement>('#content')!,
    error = document.querySelector<HTMLElement>('#error')!;
let snapshot: Snapshot | undefined,
    face: Face = 'front',
    page = 'groups';
let preferences: PreferenceQueue | undefined;
let contentPointerActive = false;
let renderPending = false;
let aiCleanup: (() => void) | null = null;
let syncCleanup: (() => void) | null = null;
let collectiblesCleanup: (() => void) | null = null;
let lifecycleCleanup: (() => void) | null = null;
let collectiblesHandle: CollectiblesSectionHandle | null = null;
let collectiblesSnapshot: CollectibleSnapshot | null = null;
let mascotSnapshot: MascotSnapshot | null = null;
let mascotCardHost: HTMLElement | null = null;
let mascotSyncFeedback: { text: string; tone: 'ok' | 'error' } | null = null;
let mascotSyncInFlight = false;
let mascotSelectingId: string | null = null;
let lastPreviewThemeId: CollectibleThemeId | null = null;
let aiCustomActions: AICustomTextAction[] = [];
function currentPreviewThemeId(viewState = snapshot?.state): CollectibleThemeId | null {
    return viewState?.collectible?.isPreview ? viewState.collectible.theme : null;
}
function applyCollectiblesSnapshot(next: CollectibleSnapshot) {
    collectiblesSnapshot = next;
    if (page === 'appearance') {
        collectiblesHandle?.update(next, currentPreviewThemeId());
    }
}
void window.tcube.getAIState().then(state => { aiCustomActions = state.settings.customTextActions; }).catch(() => {});
window.tcube.onAIStateChanged(state => { aiCustomActions = state.settings.customTextActions; });
void window.tcube.getCollectibles?.().then(applyCollectiblesSnapshot).catch(() => {});
window.tcube.onCollectibles?.(applyCollectiblesSnapshot);
function applyMascotSnapshot(next: MascotSnapshot) {
    mascotSnapshot = next;
    if (page === 'appearance' && mascotCardHost && snapshot) {
        populateMascotCard(mascotCardHost, preferences?.draft ?? snapshot.state.configuration);
    }
}
void window.tcube.getMascotSnapshot?.().then(applyMascotSnapshot).catch(() => {});
window.tcube.onMascotSnapshot?.(applyMascotSnapshot);
const nameDraft = new NameDraft();
const labels: Record<ThemeId, string> = {
    aurora: '极光',
    ocean: '海洋',
    sunset: '晚霞',
    starfield: '星空',
    blossom: '花海',
    forest: '森林',
    prism: '幻彩水晶',
    moonstone: '月光凝露',
    auroraFlow: '极光流体',
};
function clearError() {
    error.replaceChildren();
}
function showError(reason: unknown) {
    const message = formatSettingsError(reason);
    if (!message) return;
    error.replaceChildren();
    const text = element('span', message, 'error-text');
    const dismiss = button('✕', clearError, 'error-dismiss');
    dismiss.title = '关闭提示';
    dismiss.setAttribute('aria-label', '关闭错误提示');
    error.append(text, dismiss);
}
function run(action: Promise<void>) {
    clearError();
    void action.catch((reason) => {
        showError(reason);
    });
}
window.tcube.onError((message) => {
    showError(message);
});
function element<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    text?: string,
    className?: string,
): HTMLElementTagNameMap[K] {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (className) el.className = className;
    return el;
}
function button(text: string, action: () => void, className?: string) {
    const el = element('button', text, className);
    el.type = 'button';
    el.onclick = action;
    return el;
}
function heading(title: string, description: string) {
    content.append(element('h2', title), element('p', description));
}
function save(edit: (config: Configuration) => void) {
    if (!preferences) return;
    run(preferences.edit(edit));
}
function row(title: string, control: HTMLElement, extra?: HTMLElement) {
    const wrap = element('div', undefined, 'row'),
        label = element('label', title);
    if ('id' in control) {
        control.id ||= `control-${Math.random().toString(36).slice(2)}`;
        label.htmlFor = control.id;
    }
    wrap.append(label, control);
    if (extra) wrap.append(extra);
    content.append(wrap);
}
function checkbox(value: boolean, change: (value: boolean) => void) {
    const el = element('input');
    el.type = 'checkbox';
    el.checked = value;
    el.onchange = () => change(el.checked);
    return el;
}
function range(
    value: number,
    min: number,
    max: number,
    step: number,
    change: (value: number) => void,
    format: (value: number) => string,
) {
    const el = element('input');
    el.type = 'range';
    el.min = String(min);
    el.max = String(max);
    el.step = String(step);
    el.value = String(value);
    const out = element('output', format(value));
    el.oninput = () => {
        out.textContent = format(Number(el.value));
    };
    el.onchange = () => change(Number(el.value));
    return [el, out] as const;
}
let activeSlotMenu: { menu: HTMLDivElement; trigger: HTMLButtonElement; cleanup: () => void } | null = null;
function closeSlotMenu(restoreFocus = false) {
    if (!activeSlotMenu) return;
    const { menu, trigger, cleanup } = activeSlotMenu;
    activeSlotMenu = null;
    cleanup();
    menu.remove();
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus && trigger.isConnected) trigger.focus();
}
type SlotMenuEntry =
    | { type: 'divider' }
    | { type: 'heading'; text: string }
    | { type: 'item'; label: string; action: () => void; disabled?: boolean; danger?: boolean };
function openSlotMenu(trigger: HTMLButtonElement, entries: SlotMenuEntry[]) {
    if (activeSlotMenu?.trigger === trigger) {
        closeSlotMenu(false);
        return;
    }
    closeSlotMenu(false);
    const menu = element('div', undefined, 'slot-menu');
    menu.setAttribute('role', 'menu');
    for (const entry of entries) {
        if (entry.type === 'divider') {
            const sep = element('div', undefined, 'slot-menu-sep');
            sep.setAttribute('role', 'separator');
            menu.append(sep);
        } else if (entry.type === 'heading') {
            menu.append(element('div', entry.text, 'slot-menu-heading'));
        } else {
            const itemBtn = element('button', entry.label, entry.danger ? 'slot-menu-item danger' : 'slot-menu-item');
            itemBtn.type = 'button';
            itemBtn.setAttribute('role', 'menuitem');
            itemBtn.disabled = Boolean(entry.disabled);
            itemBtn.onclick = () => {
                closeSlotMenu(false);
                entry.action();
            };
            menu.append(itemBtn);
        }
    }
    document.body.append(menu);
    const rect = trigger.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const margin = 10;
    const left = Math.max(margin, Math.min(rect.right - menuRect.width, window.innerWidth - menuRect.width - margin));
    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const top = spaceBelow >= menuRect.height || spaceBelow >= rect.top - margin
        ? Math.min(rect.bottom + 6, window.innerHeight - menuRect.height - margin)
        : Math.max(margin, rect.top - menuRect.height - 6);
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
    trigger.setAttribute('aria-expanded', 'true');

    const onPointerDown = (event: PointerEvent) => {
        const target = event.target as Node | null;
        if (target && (menu.contains(target) || trigger.contains(target))) return;
        closeSlotMenu(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            closeSlotMenu(true);
            return;
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        const enabled = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
        if (!enabled.length) return;
        event.preventDefault();
        const current = enabled.indexOf(document.activeElement as HTMLButtonElement);
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        enabled[(current + delta + enabled.length) % enabled.length].focus();
    };
    const onDismiss = () => closeSlotMenu(false);
    const detailEl = document.querySelector('.detail');
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onDismiss);
    detailEl?.addEventListener('scroll', onDismiss, { passive: true });
    activeSlotMenu = {
        menu,
        trigger,
        cleanup: () => {
            window.removeEventListener('pointerdown', onPointerDown, true);
            window.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('resize', onDismiss);
            detailEl?.removeEventListener('scroll', onDismiss);
        },
    };
}
function targetKindMenuEntries(targetFace: Face, slot: number, item: Snapshot['state']['configuration']['groups'][Face]['slots'][number]): SlotMenuEntry[] {
    return [
        { type: 'item', label: '添加应用', action: () => applicationPicker.open(targetFace, slot) },
        { type: 'item', label: '选择文件夹', action: () => run(window.tcube.chooseTarget({ face: targetFace, slot, kind: 'folder' })) },
        { type: 'item', label: '选择文件', action: () => run(window.tcube.chooseTarget({ face: targetFace, slot, kind: 'file' })) },
        { type: 'item', label: '添加网站', action: () => openURLTargetPicker(targetFace, slot, 'website', item) },
        { type: 'item', label: '系统设置', action: () => openURLTargetPicker(targetFace, slot, 'systemSettings', item) },
        { type: 'item', label: 'AI 快捷指令', action: () => openURLTargetPicker(targetFace, slot, 'aiAction', item, aiCustomActions) },
        { type: 'item', label: '内置动作', action: () => openURLTargetPicker(targetFace, slot, 'action', item) },
    ];
}
const actionDescriptions: Record<BuiltInCubeAIActionId, string> = {
    translate: '中英文互译，保留原意',
    polish: '修正语病，改善表达',
    summarize: '将原文整理为 3–5 条要点',
    extractActions: '提取行动项、负责人和时间',
    captureTemplate: '提取可复用的正文和字段',
    analyzeLog: '先核对原文，再分析异常和可能原因',
    incidentBrief: '先核对原文，再整理影响、进展和下一步',
    outline: '按主题梳理标题、章节和论点',
};

function renderGroups(data: Snapshot) {
    closeSlotMenu(false);
    heading('立方体入口', '为六个面安排应用、文件夹、文件、网站、系统设置、AI 快捷指令或内置动作。');
    const tabs = element('div', undefined, 'tabs');
    const directions = { front: '正面', right: '右面', back: '背面', left: '左面', top: '顶面', bottom: '底面' };
    FACES.forEach((f) => {
        const b = button(
            data.state.configuration.groups[f].name,
            () => {
                face = f;
                render();
            },
            f === face ? 'active' : '',
        );
        const group = data.state.configuration.groups[f];
        const info = `${directions[f]} · ${group.slots.filter(Boolean).length}/4`;
        b.title = `${group.name}（${info}）`;
        b.replaceChildren(element('span', group.name), element('small', info));
        b.setAttribute('aria-pressed', String(f === face));
        tabs.append(b);
    });
    content.append(tabs);
    const group = data.state.configuration.groups[face],
        nameRow = element('div', undefined, 'name'),
        label = element('label', '分组名称'),
        input = element('input');
    input.type = 'text';
    input.value = nameDraft.value(face, group.name);
    input.id = 'group-name';
    label.htmlFor = input.id;
    const editingFace = face;
    input.oninput = () => nameDraft.change(editingFace, input.value);
    input.onchange = () => {
        const name = input.value;
        nameDraft.commit(editingFace, name);
        clearError();
        void window.tcube.renameGroup({ face: editingFace, name }).catch((reason) => {
            nameDraft.clear(editingFace);
            showError(reason);
            render();
        });
    };
    input.onblur = () => {
        if (!contentPointerActive) setTimeout(render, 0);
    };
    const presetMenu = element('select', undefined, 'work-face');
    presetMenu.setAttribute('aria-label', 'AI 工作面');
    presetMenu.append(new Option('AI 工作面', ''));
    for (const preset of AI_WORK_FACES) presetMenu.append(new Option(preset.name, preset.id));
    presetMenu.onchange = () => {
        const preset = AI_WORK_FACES.find(item => item.id === presetMenu.value);
        presetMenu.value = '';
        if (!preset) return;
        const actions = preset.actions.map(id => AI_ACTIONS.find(action => action.id === id)!.name);
        const change = group.slots.some(Boolean) ? '将替换当前面的名称和四个入口' : '将更新名称并填入四个入口';
        if (!window.confirm(`将「${preset.name}」套用到「${group.name}」？\n\n${actions.join(' · ')}\n\n${change}。不会删除本地文件，也不会调用模型。`)) return;
        nameDraft.clear(editingFace);
        run(window.tcube.applyWorkFace(editingFace, preset.id));
    };
    nameRow.append(label, input, presetMenu);
    content.append(nameRow);
    const slots = element('div', undefined, 'slots');
    group.slots.forEach((item, slot) => {
        const line = element('div', undefined, 'slot');
        line.append(element('span', String(slot + 1).padStart(2, '0'), 'number'));
        if (item) {
            if (data.icons[item.id]) {
                const img = element('img');
                img.src = data.icons[item.id];
                img.alt = '';
                line.append(img);
            }
            const meta = element('div', undefined, 'slot-meta');
            meta.append(element('span', item.name, 'item'));
            const aiMatch = item.kind === 'action' ? matchAIActionTarget(item.path) : null;
            const pathLabel = aiMatch?.kind === 'builtIn' && aiMatch.name === item.name
                ? actionDescriptions[aiMatch.actionId]
                : aiMatch ? `AI 快捷指令 · ${aiMatch.name}` : item.path;
            const detail = element('small', pathLabel, 'item-path');
            detail.title = item.path;
            meta.append(detail);
            line.append(meta);

            const up = button('↑', () =>
                run(window.tcube.moveTarget({ face, source: slot, destination: slot - 1 })),
                'slot-icon-btn',
            );
            up.disabled = slot === 0;
            up.title = '向前移动';
            up.setAttribute('aria-label', `上移 ${item.name}`);
            const down = button('↓', () =>
                run(window.tcube.moveTarget({ face, source: slot, destination: slot + 1 })),
                'slot-icon-btn',
            );
            down.disabled = slot === 3;
            down.title = '向后移动';
            down.setAttribute('aria-label', `下移 ${item.name}`);

            const moreBtn = element('button', '⋯', 'slot-menu-trigger');
            moreBtn.type = 'button';
            moreBtn.title = '入口选项';
            moreBtn.setAttribute('aria-haspopup', 'menu');
            moreBtn.setAttribute('aria-expanded', 'false');
            moreBtn.setAttribute('aria-label', `${item.name}的入口选项`);
            moreBtn.onclick = () => {
                const moveEntries: SlotMenuEntry[] = FACES.filter(other => other !== face).map(other => {
                    const otherGroup = data.state.configuration.groups[other];
                    const count = otherGroup.slots.filter(Boolean).length;
                    return {
                        type: 'item',
                        label: `${otherGroup.name}（${count}/4）`,
                        disabled: count >= 4,
                        action: () => run(window.tcube.moveTargetToFace({ sourceFace: face, sourceSlot: slot, targetFace: other })),
                    };
                });
                openSlotMenu(moreBtn, [
                    { type: 'item', label: '重命名…', action: () => openRenameTargetDialog(face, slot, item.name) },
                    { type: 'divider' },
                    { type: 'heading', text: '移动到其他面' },
                    ...moveEntries,
                    { type: 'divider' },
                    { type: 'heading', text: '重新选择目标' },
                    ...targetKindMenuEntries(face, slot, item),
                    { type: 'divider' },
                    { type: 'item', label: '移除入口', danger: true, action: () => run(window.tcube.removeTarget({ face, slot })) },
                ]);
            };
            line.append(up, down, moreBtn);
        } else {
            const placeholder = element('span', '+', 'slot-placeholder');
            placeholder.setAttribute('aria-hidden', 'true');
            const meta = element('div', undefined, 'slot-meta');
            meta.append(element('span', `入口 ${slot + 1}`, 'item empty'));
            line.append(placeholder, meta);

            const addBtn = element('button', '添加… ▾', 'slot-menu-trigger slot-add-trigger');
            addBtn.type = 'button';
            addBtn.setAttribute('aria-haspopup', 'menu');
            addBtn.setAttribute('aria-expanded', 'false');
            addBtn.setAttribute('aria-label', `在位置 ${slot + 1} 添加入口`);
            addBtn.onclick = () => openSlotMenu(addBtn, targetKindMenuEntries(face, slot, null));
            line.append(addBtn);
        }
        line.ondragover = (event) => {
            event.preventDefault();
        };
        line.ondrop = (event) => {
            event.preventDefault();
            const files = Array.from(event.dataTransfer?.files ?? []);
            if (files.length)
                run(
                    window.tcube.dropTargets({
                        paths: window.tcube.getDroppedPaths(files),
                        face,
                        slot,
                    }),
                );
        };
        slots.append(line);
    });
    content.append(slots, element('p', '可拖入应用、文件夹或文件。网站和文件使用系统默认程序打开。'));
}
function clearCollectibleForClassicAppearance() {
    const previewing = Boolean(snapshot?.state.collectible?.isPreview);
    const snap = collectiblesSnapshot;
    const hasEquipped = snap
        ? (!snap.readOnlyError && snap.effectiveEquippedThemeId !== null)
        : Boolean(snapshot?.state.collectible && !snapshot.state.collectible.isPreview);
    if (previewing) {
        void window.tcube.previewCollectible?.(null).then(() => {
            if (page === 'appearance' && collectiblesSnapshot) {
                collectiblesHandle?.update(collectiblesSnapshot, null);
            }
        }).catch(() => {});
    }
    if (hasEquipped) {
        void (window.tcube.equipCollectible?.(null).then(next => {
            if (next) applyCollectiblesSnapshot(next);
        }) ?? Promise.resolve()).catch(showError);
    }
}
function populateMascotCard(host: HTMLElement, config: Configuration) {
    const snap = mascotSnapshot;
    const enabled = config.mascotEnabled !== false;
    const pack = snap?.pack ?? null;
    const ownedPacks: MascotPackSummary[] =
        snap?.packs && snap.packs.length > 0
            ? snap.packs
            : pack
                ? [summarizeMascotPack(pack)]
                : [];
    const activeId = snap?.activePackId ?? pack?.id ?? null;

    host.replaceChildren();
    const header = element('div', undefined, 'mascot-card-header');
    const titleWrap = element('div', undefined, 'mascot-card-heading');
    titleWrap.append(element('h3', '桌面玩偶陪伴'));
    titleWrap.append(
        element(
            'p',
            '由管理端按设备下发，支持多帧序列动画与立方体深度联动；单击玩偶可轮换触发拍篮球、抛接、顶头平衡、跳舞与害羞大笑，单独拖动立方体会侧身小碎步追击。',
            'mascot-card-desc',
        ),
    );
    header.append(titleWrap);

    const toggleLabel = element('label', undefined, 'mascot-card-toggle');
    const toggle = checkbox(enabled, value => {
        save(c => {
            c.mascotEnabled = value;
        });
    });
    toggle.setAttribute('aria-label', '启用桌面玩偶');
    toggleLabel.append(toggle, element('span', '启用桌面玩偶'));
    header.append(toggleLabel);
    host.append(header);

    const actions = element('div', undefined, 'mascot-card-actions');
    const syncBtn = button(
        mascotSyncInFlight ? '同步中…' : '立即同步',
        () => {
            if (mascotSyncInFlight || typeof window.tcube.syncMascot !== 'function') return;
            mascotSyncInFlight = true;
            mascotSyncFeedback = null;
            populateMascotCard(host, preferences?.draft ?? config);
            void window.tcube
                .syncMascot()
                .then(result => {
                    mascotSnapshot = result.snapshot;
                    if (result.status === 'updated' && result.snapshot.pack) {
                        const count = result.snapshot.packs.length;
                        mascotSyncFeedback = {
                            text:
                                count > 1
                                    ? `已同步 ${count} 个玩偶，当前使用「${result.snapshot.pack.name}」`
                                    : `已更新「${result.snapshot.pack.name}」`,
                            tone: 'ok',
                        };
                    } else if (result.status === 'unchanged') {
                        mascotSyncFeedback = { text: '当前玩偶已是最新', tone: 'ok' };
                    } else if (result.status === 'unassigned' || result.status === 'cleared') {
                        mascotSyncFeedback = { text: '当前设备暂未分配玩偶', tone: 'ok' };
                    } else {
                        mascotSyncFeedback = {
                            text: result.error || '无法连接服务，已保留本地缓存',
                            tone: 'error',
                        };
                    }
                })
                .catch(reason => {
                    mascotSyncFeedback = {
                        text: formatSettingsError(reason) || '同步桌面玩偶失败',
                        tone: 'error',
                    };
                })
                .finally(() => {
                    mascotSyncInFlight = false;
                    if (page === 'appearance' && mascotCardHost === host && snapshot) {
                        populateMascotCard(host, preferences?.draft ?? snapshot.state.configuration);
                    }
                });
        },
        'mascot-sync-btn',
    );
    syncBtn.disabled = mascotSyncInFlight || typeof window.tcube.syncMascot !== 'function';
    actions.append(syncBtn);

    if (mascotSyncFeedback) {
        const pill = element(
            'span',
            mascotSyncFeedback.text,
            `device-identity-feedback ${mascotSyncFeedback.tone}`,
        );
        pill.setAttribute('role', 'status');
        actions.append(pill);
    }

    if (ownedPacks.length === 0) {
        const body = element('div', undefined, 'mascot-card-body');
        const thumb = element('div', undefined, 'mascot-card-thumb');
        thumb.append(element('span', '🧸', 'mascot-card-placeholder'));

        const meta = element('div', undefined, 'mascot-card-meta');
        const nameRow = element('div', undefined, 'mascot-card-name-row');
        nameRow.append(element('strong', '暂未分配桌面玩偶', 'mascot-card-name'));
        meta.append(nameRow);

        const statusText = snap?.lastError
            ? snap.lastError
            : '当前设备尚未分配玩偶，可点击右侧立即同步';
        meta.append(element('span', statusText, 'mascot-card-status'));

        body.append(thumb, meta, actions);
        host.append(body);
        return;
    }

    const toolbar = element('div', undefined, 'mascot-card-toolbar');
    const summaryText =
        ownedPacks.length >= 2
            ? `已拥有 ${ownedPacks.length} 个桌面玩偶 · 点击可随时切换（仅后台撤回才会移除）${enabled ? '' : ' · 当前已关闭显示'}`
            : enabled
                ? '已下发 · 正在桌面陪伴立方体'
                : '已下发 · 当前已关闭显示';
    toolbar.append(element('span', summaryText, 'mascot-card-status'), actions);
    host.append(toolbar);

    const grid = element('div', undefined, 'mascot-wardrobe-grid');
    grid.setAttribute('role', 'list');

    for (const item of ownedPacks) {
        const isActive = item.id === activeId;
        const isSelecting = mascotSelectingId === item.id;
        const itemBtn = document.createElement('button');
        itemBtn.type = 'button';
        itemBtn.className = `mascot-wardrobe-item${isActive ? ' active' : ''}`;
        itemBtn.setAttribute('role', 'listitem');
        itemBtn.setAttribute('aria-pressed', String(isActive));
        itemBtn.disabled = isSelecting || (mascotSelectingId !== null && !isActive);

        const thumb = element('div', undefined, 'mascot-wardrobe-thumb');
        if (item.thumbnailUrl) {
            const img = element('img');
            img.src = item.thumbnailUrl;
            img.alt = item.name;
            thumb.append(img);
        } else {
            thumb.append(element('span', '🧸', 'mascot-card-placeholder'));
        }

        const meta = element('div', undefined, 'mascot-wardrobe-meta');
        const titleRow = element('div', undefined, 'mascot-wardrobe-title-row');
        titleRow.append(element('strong', item.name, 'mascot-wardrobe-name'));
        const versionText = formatMascotVersion(item.version);
        if (versionText) {
            titleRow.append(element('span', versionText, 'mascot-card-version'));
        }
        meta.append(titleRow);

        if (item.description) {
            meta.append(element('span', item.description, 'mascot-wardrobe-desc'));
        }

        const stateRow = element('div', undefined, 'mascot-wardrobe-state-row');
        if (isActive) {
            stateRow.append(element('span', '当前使用中', 'mascot-wardrobe-badge active'));
        } else {
            stateRow.append(
                element('span', isSelecting ? '切换中…' : '点击切换', 'mascot-wardrobe-badge'),
            );
        }
        meta.append(stateRow);

        itemBtn.append(thumb, meta);
        itemBtn.onclick = () => {
            if (isActive || mascotSelectingId !== null || typeof window.tcube.selectMascotPack !== 'function') {
                return;
            }
            mascotSelectingId = item.id;
            mascotSyncFeedback = null;
            populateMascotCard(host, preferences?.draft ?? config);
            void window.tcube
                .selectMascotPack(item.id)
                .then(next => {
                    mascotSnapshot = next;
                    mascotSyncFeedback = { text: `已切换为「${item.name}」`, tone: 'ok' };
                })
                .catch(reason => {
                    mascotSyncFeedback = {
                        text: formatSettingsError(reason) || '切换桌面玩偶失败',
                        tone: 'error',
                    };
                })
                .finally(() => {
                    mascotSelectingId = null;
                    if (page === 'appearance' && mascotCardHost === host && snapshot) {
                        populateMascotCard(host, preferences?.draft ?? snapshot.state.configuration);
                    }
                });
        };

        grid.append(itemBtn);
    }

    host.append(grid);
}
function renderAppearance(data: Snapshot) {
    const config = data.state.configuration;
    heading('外观与主题', '选择材质、颜色与动效。修改后立即生效并保存。');
    const reset = button('恢复默认外观', () => {
        clearCollectibleForClassicAppearance();
        save(c => {
            c.appearance = structuredClone(defaultConfiguration().appearance);
            c.themeCycle = structuredClone(defaultConfiguration().themeCycle);
        });
    }, 'restore-defaults');
    reset.title = '恢复本页的材质、颜色、光效和轮换设置，保留入口与其他设置';
    content.append(reset);
    if (typeof window.tcube.getCollectibles === 'function' || collectiblesSnapshot) {
        const collectiblesHost = element('section', undefined, 'settings-group collectible-section');
        content.append(collectiblesHost);
        const initialCollectibles: CollectibleSnapshot = collectiblesSnapshot ?? {
            state: {
                version: 1,
                starterGrant: { issued: false, grantId: null, issuedAt: null },
                drawTickets: 0,
                equippedThemeId: null,
                owned: {},
                stats: { totalDraws: 0, pityCounter: 0 },
                history: [],
            },
            readOnlyError: null,
            storagePath: '',
            effectiveEquippedThemeId: null,
        };
        const handle = renderCollectiblesSection(collectiblesHost, initialCollectibles, window.tcube, {
            previewThemeId: currentPreviewThemeId(data.state),
            onSnapshotChanged: applyCollectiblesSnapshot,
            onError: showError,
            onModalClosed: () => {
                if (renderPending) render();
            },
        });
        collectiblesHandle = handle;
        collectiblesCleanup = () => {
            handle.destroy();
            if (collectiblesHandle === handle) collectiblesHandle = null;
        };
    }
    if (typeof window.tcube.getMascotSnapshot === 'function' || mascotSnapshot) {
        const card = element('section', undefined, 'settings-group mascot-card');
        mascotCardHost = card;
        populateMascotCard(card, config);
        content.append(card);
    }
    content.append(element('h3', '立方体材质'));
    const material = element('select');
    for (const [value, title] of [['glass', '玻璃'], ['slime', '史莱姆']]) {
        const option = element('option', title);
        option.value = value;
        material.append(option);
    }
    material.value = config.appearance.material;
    material.onchange = () => {
        clearCollectibleForClassicAppearance();
        save(c => { c.appearance.material = material.value as Configuration['appearance']['material']; });
    };
    row('材质', material);
    content.append(element('p', '史莱姆随鼠标牵引并弹性回弹，图标保持稳定；切换或轮换主题不会改变材质。'));
    content.append(element('h3', '主题预设'));
    const themes = element('div', undefined, 'themes');
    for (const id of Object.keys(THEMES) as ThemeId[]) {
        const b = button(
            labels[id],
            () => {
                clearCollectibleForClassicAppearance();
                save((c) => {
                    c.appearance = { ...THEMES[id], glowIntensity: c.appearance.glowIntensity, material: c.appearance.material };
                });
            },
            JSON.stringify(THEMES[id]) ===
                JSON.stringify({
                    primaryHex: config.appearance.primaryHex,
                    secondaryHex: config.appearance.secondaryHex,
                    surfaceStyle: config.appearance.surfaceStyle,
                })
                ? 'active'
                : '',
        );
        const swatch = element('span', undefined, 'swatch');
        b.disabled = config.themeCycle.isEnabled;
        swatch.style.background = `linear-gradient(135deg, ${THEMES[id].primaryHex}, ${THEMES[id].secondaryHex})`;
        b.prepend(swatch);
        themes.append(b);
    }
    content.append(themes);
    for (const [key, title] of [
        ['primaryHex', '主色'],
        ['secondaryHex', '辅助色'],
    ] as const) {
        const color = element('input');
        color.type = 'color';
        color.value = config.appearance[key];
        color.disabled = config.themeCycle.isEnabled;
        color.onchange = () => {
            clearCollectibleForClassicAppearance();
            save((c) => {
                c.appearance[key] = color.value;
            });
        };
        row(title, color);
    }
    const [glow, glowOut] = range(
        config.appearance.glowIntensity,
        0,
        1,
        0.05,
        (v) => {
            clearCollectibleForClassicAppearance();
            save((c) => {
                c.appearance.glowIntensity = v;
            });
        },
        (v) => `${Math.round(v * 100)}%`,
    );
    row('光晕强度', glow, glowOut);
    const style = element('select');
    for (const [value, title] of [
        ['clear', '通透柔边'],
        ['iridescent', '幻彩折光'],
        ['moonstone', '月光柔雾'],
        ['aurora', '极光流体'],
    ]) {
        const option = element('option', title);
        option.value = value;
        style.append(option);
    }
    style.value = config.appearance.surfaceStyle;
    style.disabled = config.themeCycle.isEnabled;
    style.onchange = () => {
        clearCollectibleForClassicAppearance();
        save((c) => {
            c.appearance.surfaceStyle = style.value as Configuration['appearance']['surfaceStyle'];
        });
    };
    row('光效样式', style);
    content.append(element('h3', '主题轮换'));
    row(
        '启用轮换',
        checkbox(config.themeCycle.isEnabled, (value) => {
            if (value && config.themeCycle.themes.length < 2) {
                showError('请至少选择两个主题。');
                render();
                return;
            }
            clearCollectibleForClassicAppearance();
            save((c) => {
                c.themeCycle.isEnabled = value;
            });
        }),
    );
    const checks = element('div', undefined, 'checks');
    for (const id of Object.keys(THEMES) as ThemeId[]) {
        const label = element('label'),
            input = checkbox(config.themeCycle.themes.includes(id), (checked) => {
                const current = preferences?.draft ?? config;
                const selected = checked
                    ? [...current.themeCycle.themes, id]
                    : current.themeCycle.themes.filter((t) => t !== id);
                if (current.themeCycle.isEnabled && selected.length < 2) {
                    showError('轮换至少需要两个主题。');
                    render();
                    return;
                }
                clearCollectibleForClassicAppearance();
                save((c) => {
                    c.themeCycle.themes = selected;
                });
            });
        label.append(input, document.createTextNode(` ${labels[id]}`));
        checks.append(label);
    }
    content.append(checks);
    const interval = element('select');
    for (const seconds of [10, 20]) {
        const option = element('option', `${seconds} 秒`);
        option.value = String(seconds);
        interval.append(option);
    }
    interval.value = String(config.themeCycle.intervalSeconds);
    interval.onchange = () => {
        clearCollectibleForClassicAppearance();
        save((c) => {
            c.themeCycle.intervalSeconds = Number(interval.value) as 10 | 20;
        });
    };
    row('轮换间隔', interval);
}
function renderBehavior(data: Snapshot) {
    const config = data.state.configuration;
    heading('交互与位置', '左键拖动位置 · 右键拖动旋转 · 滚轮旋转 · 右键轻点设置');
    row(
        '悬停放大',
        checkbox(config.hover.isEnabled, (v) =>
            save((c) => {
                c.hover.isEnabled = v;
            }),
        ),
    );
    const [hover, out] = range(
        config.hover.multiplier,
        1.1,
        4,
        0.1,
        (v) =>
            save((c) => {
                c.hover.multiplier = v;
            }),
        (v) => `${v.toFixed(1)}×`,
    );
    hover.disabled = !config.hover.isEnabled;
    row('放大倍数', hover, out);
    const [delay,delayOut] = range(config.hover.delaySeconds ?? 0.18,0,1.5,0.05,v=>save(c=>{c.hover.delaySeconds=v;}),v=>`${v.toFixed(2)} 秒`);
    delay.disabled = !config.hover.isEnabled;
    row('悬停延迟',delay,delayOut);
    const [scale, scaleOut] = range(
        config.scale,
        0.65,
        1.6,
        0.05,
        (v) =>
            save((c) => {
                c.scale = v;
            }),
        (v) => `${Math.round(v * 100)}%`,
    );
    row('默认大小', scale, scaleOut);
    row(
        '空闲时旋转',
        checkbox(config.autoRotatesWhenIdle, (v) =>
            save((c) => {
                c.autoRotatesWhenIdle = v;
            }),
        ),
    );
    row(
        '点击展开面',
        checkbox(config.expandsFacesOnClick, (v) =>
            save((c) => {
                c.expandsFacesOnClick = v;
            }),
        ),
    );
    row('靠边自动收起', checkbox(config.edgeCollapseEnabled, value => save(c => { c.edgeCollapseEnabled = value; })));
    row('全屏应用时隐藏', checkbox(config.hideWhenFullscreen, value => save(c => { c.hideWhenFullscreen = value; })));
    content.append(element('p', '靠近屏幕左右外侧边缘，移开鼠标后收起；悬停窄边条恢复。全屏隐藏只影响立方体所在屏幕。', 'hint'));
    content.append(element('h3', '快捷键与手势'));
    const shortcut = data.state.summonShortcut;
    const shortcutStatus = element('p', !(config.summonShortcutEnabled ?? true) ? '快捷键已关闭。'
        : shortcut === 'unavailable' ? '快捷键不可用。解除冲突后，关闭并重新启用以重试。'
        : shortcut && shortcut !== 'disabled' ? `当前绑定：${shortcut}` : '正在检查快捷键…', 'hint');
    shortcutStatus.setAttribute('role', 'status');
    row('全局热键召唤立方体', checkbox(config.summonShortcutEnabled ?? true, value => save(c => { c.summonShortcutEnabled = value; })));
    content.append(shortcutStatus);
    const nearPointer = checkbox(config.summonNearPointer ?? false, value => save(c => { c.summonNearPointer = value; }));
    nearPointer.disabled = !(config.summonShortcutEnabled ?? true);
    row('召唤时移到鼠标指针附近', nearPointer);
    const [holdSec, holdOut] = range(
        config.controlHoldDuration ?? 1,
        0.5,
        2.5,
        0.1,
        v => save(c => { c.controlHoldDuration = v; }),
        v => `${v.toFixed(1)} 秒`,
    );
    row('Ctrl 长按剪贴板触发时长', holdSec, holdOut);
    content.append(element('h3', '快速放置'));
    const placements = element('div', undefined, 'placements');
    for (const [id, title] of [
        ['topLeft', '左上'],
        ['topRight', '右上'],
        ['center', '居中'],
        ['bottomLeft', '左下'],
        ['bottomRight', '右下'],
    ] as [Placement, string][])
        placements.append(button(title, () => run(window.tcube.place(id))));
    content.append(placements);
}
function renderPerformance() {
    heading('性能', '默认静置时停止旋转与流动光效，鼠标移入恢复；关闭省电后使用较低的空闲动画频率。');
    const holder=element('div');content.append(holder);
    void window.tcube.getPerformanceSettings().then(settings=>{
        const input=checkbox(settings.idlePowerSaving,()=>{});
        input.onchange=()=>{
            const value=input.checked;input.disabled=true;
            clearError();
            void window.tcube.setPerformanceSettings(value).catch(reason=>{input.checked=!value;showError(reason);}).finally(()=>{input.disabled=false;});
        };
        input.setAttribute('aria-label','静置时省电');
        const label=element('label','静置时省电（推荐）');label.prepend(input);holder.append(label);
    }).catch(reason=>{holder.textContent=String(reason);});
}
function render(force = false) {
    if (!snapshot && page !== 'ai' && page !== 'sync') return;
    if (!force && page === 'ai' && content.querySelector('.ai-settings-root')) return;
    if (!force && page === 'sync' && content.querySelector('.sync-settings-root')) return;
    renderPending = true;
    if (
        !force &&
        (contentPointerActive ||
            Boolean(document.querySelector('.gacha-modal-backdrop')) ||
            shouldDeferSettingsRender(page, document.activeElement?.id ?? null, document.activeElement?.tagName))
    )
        return;
    renderPending = false;
    closeSlotMenu(false);
    aiCleanup?.();
    aiCleanup = null;
    syncCleanup?.();
    syncCleanup = null;
    collectiblesCleanup?.();
    collectiblesCleanup = null;
    mascotCardHost = null;
    lifecycleCleanup?.();
    lifecycleCleanup = null;
    content.replaceChildren();
    if (page === 'ai') {
        aiCleanup = renderAISettings(content, () => selectPage('groups'));
        return;
    }
    if (page === 'sync') {
        syncCleanup = renderClipboardSyncSettings(content);
        return;
    }
    if (!snapshot) return;
    const data = {
        ...snapshot,
        state: {
            ...snapshot.state,
            configuration: preferences?.draft ?? snapshot.state.configuration,
        },
    };
    if (page === 'groups') renderGroups(data);
    else if (page === 'appearance') renderAppearance(data);
    else if (page === 'behavior') renderBehavior(data);
    else if(page === 'maintenance') renderMaintenance(content);
    else if(page === 'lifecycle') lifecycleCleanup = renderLifecycle(content);
    else renderPerformance();
    if (page === 'appearance' || page === 'behavior') {
        let group: HTMLElement | undefined;
        for (const child of Array.from(content.children)) {
            if (child.tagName === 'H3') {
                group = element('div', undefined, 'settings-group');
                content.insertBefore(group, child);
            }
            if (group && child !== group) group.append(child);
        }
    }
}

function selectPage(nextPage: string) {
    const targetBtn = document.querySelector<HTMLButtonElement>(`nav button[data-page="${nextPage}"]`);
    if (!targetBtn) return;
    page = nextPage;
    clearError();
    document.querySelectorAll('nav button').forEach((el) => {
        el.classList.toggle('active', el === targetBtn);
        if (el === targetBtn) el.setAttribute('aria-current', 'page');
        else el.removeAttribute('aria-current');
    });
    document.querySelector('.detail')!.scrollTop = 0;
    render(true);
}

document.querySelectorAll<HTMLButtonElement>('nav button').forEach((b) => {
    b.onclick = () => selectPage(b.dataset.page!);
});
window.tcube.onSelectSettingsPage((targetPage) => selectPage(targetPage));
document.querySelector<HTMLButtonElement>('#quit')!.onclick = () => run(window.tcube.quit());
let renderedKey = '';
subscribe((data) => {
    snapshot = data;
    if (!preferences) {
        preferences = new PreferenceQueue(
            data.state.configuration,
            (config) => window.tcube.applyConfiguration(config),
            async () => (await window.tcube.getSnapshot()).state.configuration,
            render,
        );
    } else preferences.update(data.state.configuration);
    for (const groupFace of FACES)
        nameDraft.observe(groupFace, data.state.configuration.groups[groupFace].name);
    const nextPreview = currentPreviewThemeId(data.state);
    const previewChanged = nextPreview !== lastPreviewThemeId;
    lastPreviewThemeId = nextPreview;
    const key = JSON.stringify([data.state.configuration, data.icons, data.state.summonShortcut]);
    if (key !== renderedKey) {
        renderedKey = key;
        render();
    } else if (previewChanged && page === 'appearance' && collectiblesSnapshot) {
        collectiblesHandle?.update(collectiblesSnapshot, nextPreview);
    }
});

content.addEventListener(
    'pointerdown',
    () => {
        contentPointerActive = true;
    },
    true,
);
function finishContentPointer() {
    if (!contentPointerActive) return;
    setTimeout(() => {
        contentPointerActive = false;
        if (renderPending) render();
    }, 0);
}
window.addEventListener('pointerup', finishContentPointer, true);
window.addEventListener('pointercancel', finishContentPointer, true);
window.addEventListener('blur', finishContentPointer);
content.addEventListener('focusout', () => {
    setTimeout(() => { if (renderPending) render(); }, 0);
});
