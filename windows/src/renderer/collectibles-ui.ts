import { COLLECTIBLE_CATALOG, collectibleSpec } from '../core/collectible-catalog';
import {
    compareCollectibleRarity,
    isCollectibleOwned,
    type CollectibleBridge,
    type CollectibleDrawRecord,
    type CollectibleRarity,
    type CollectibleSnapshot,
    type CollectibleThemeId,
    type CollectibleThemeSpec,
} from '../shared/collectibles';
import { formatSettingsError } from './state';

export type CollectiblesUIBridge = Pick<
    CollectibleBridge,
    | 'drawCollectible'
    | 'equipCollectible'
    | 'previewCollectible'
    | 'replayCollectibleAwakening'
    | 'reloadCollectibles'
    | 'revealCollectiblesFile'
> & Partial<Pick<CollectibleBridge, 'getCollectibles' | 'onCollectibles'>>;

export interface CollectiblesSectionOptions {
    previewThemeId?: CollectibleThemeId | null;
    convergenceMs?: number;
    onSnapshotChanged?: (snapshot: CollectibleSnapshot) => void;
    onError?: (error: unknown) => void;
    onModalClosed?: () => void;
}

export interface CollectiblesSectionHandle {
    update(snapshot: CollectibleSnapshot, previewThemeId?: CollectibleThemeId | null): void;
    destroy(): void;
}

const ORDERED_CATALOG: readonly CollectibleThemeSpec[] = [...COLLECTIBLE_CATALOG].sort((lhs, rhs) =>
    compareCollectibleRarity(lhs.rarity, rhs.rarity),
);

const BURST_LABELS: Record<CollectibleRarity, string> = {
    R: '极光晶格共鸣',
    SR: '聚变熔核觉醒',
    SSR: '高压电弧临界',
    UR: '星穹棱镜折射',
    SP: '视界奇点坍缩爆发',
};

const SVG_NS = 'http://www.w3.org/2000/svg';
const DEFAULT_CONVERGENCE_MS = 2600;
const PREVIEW_DURATION_MS = 10_000;

type ModalPhase =
    | { kind: 'ready' }
    | { kind: 'converging'; record: CollectibleDrawRecord }
    | { kind: 'revealed'; record: CollectibleDrawRecord };

interface ModalSession {
    backdrop: HTMLDivElement;
    phase: ModalPhase;
    drawing: boolean;
    confirming: boolean;
    didChooseAction: boolean;
    errorMessage: string | null;
    convergenceTimer: ReturnType<typeof setTimeout> | null;
    previousFocus: HTMLElement | null;
    cleanupKeyListener: () => void;
    render(): void;
    close(clearUnchosenPreview: boolean): void;
}

interface CollectiblesController {
    snapshot: CollectibleSnapshot;
    previewThemeId: CollectibleThemeId | null;
    localPreviewTimer: ReturnType<typeof setTimeout> | null;
    busy: boolean;
    destroyed: boolean;
    modal: ModalSession | null;
    api: CollectiblesUIBridge;
    options: CollectiblesSectionOptions;
    renderGallery(): void;
    destroy(): void;
}

const controllers = new WeakMap<HTMLElement, CollectiblesController>();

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

function btn(text: string, onClick: () => void, className?: string): HTMLButtonElement {
    const node = el('button', text, className);
    node.type = 'button';
    node.onclick = onClick;
    return node;
}

function createSparkleIcon(): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'collectible-sparkle-icon');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute(
        'd',
        'm12 2.5 2.1 5.9L20 10.5l-5.9 2.1L12 18.5l-2.1-5.9L4 10.5l5.9-2.1ZM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8Z',
    );
    svg.append(path);
    return svg;
}

function createCubeEmblemIcon(): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'gacha-emblem-icon');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'm12 3 8.5 4.8v8.4L12 21l-8.5-4.8V7.8L12 3Zm0 9 8.5-4.2M12 12v9M12 12 3.5 7.8');
    svg.append(path);
    return svg;
}

function prefersReducedMotion(): boolean {
    return (
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
}

function featureTagsFor(spec: CollectibleThemeSpec): string[] {
    const tags = ['半透科幻晶壳'];
    if (spec.hasInnerCore) tags.push('内部 3D 能量核');
    if (spec.hasOrbitalRings) tags.push('外溢轨道光环');
    if (spec.hasParticles) tags.push('悬浮星尘粒子');
    if (spec.hasFloatingWings) tags.push('四枚浮游光翼');
    return tags;
}

/** Updates the glowing ticket count badge on the Appearance sidebar button. */
export function updateAppearanceNavBadge(tickets: number): void {
    const badge = document.querySelector<HTMLElement>('nav button[data-page="appearance"] .nav-badge');
    if (!badge) return;
    const count = Number.isFinite(tickets) ? Math.max(0, Math.floor(tickets)) : 0;
    if (count > 0) {
        badge.hidden = false;
        badge.textContent = String(count);
        badge.setAttribute('aria-label', `免费星穹抽卡 ${count} 次`);
    } else {
        badge.hidden = true;
        badge.textContent = '';
        badge.removeAttribute('aria-label');
    }
}

/** Renders the Star-Dome Gacha & 5-tier Collectible Gallery section inside the given container. */
export function renderCollectiblesSection(
    container: HTMLElement,
    snapshot: CollectibleSnapshot,
    api: CollectiblesUIBridge,
    options: CollectiblesSectionOptions = {},
): CollectiblesSectionHandle {
    const existing = controllers.get(container);
    if (existing) {
        existing.destroy();
    }

    const root = el('div', undefined, 'collectible-root');
    container.replaceChildren(root);

    const controller: CollectiblesController = {
        snapshot: structuredClone(snapshot),
        previewThemeId: options.previewThemeId ?? null,
        localPreviewTimer: null,
        busy: false,
        destroyed: false,
        modal: null,
        api,
        options,
        renderGallery: () => {
            if (controller.destroyed) return;
            renderGalleryInto(root, controller);
        },
        destroy: () => {
            if (controller.destroyed) return;
            controller.destroyed = true;
            clearLocalPreviewTimer(controller);
            controller.modal?.close(true);
            controller.modal = null;
            controllers.delete(container);
        },
    };
    controllers.set(container, controller);

    controller.renderGallery();

    return {
        update(nextSnapshot: CollectibleSnapshot, nextPreviewThemeId?: CollectibleThemeId | null) {
            if (controller.destroyed) return;
            controller.snapshot = structuredClone(nextSnapshot);
            if (nextPreviewThemeId !== undefined) {
                clearLocalPreviewTimer(controller);
                controller.previewThemeId = nextPreviewThemeId;
            }
            controller.renderGallery();
        },
        destroy() {
            controller.destroy();
        },
    };
}

function clearLocalPreviewTimer(controller: CollectiblesController): void {
    if (controller.localPreviewTimer !== null) {
        clearTimeout(controller.localPreviewTimer);
        controller.localPreviewTimer = null;
    }
}

function setLocalPreview(controller: CollectiblesController, themeId: CollectibleThemeId | null): void {
    if (controller.destroyed) return;
    clearLocalPreviewTimer(controller);
    controller.previewThemeId = themeId;
    if (themeId !== null) {
        controller.localPreviewTimer = setTimeout(() => {
            controller.localPreviewTimer = null;
            if (controller.destroyed) return;
            if (controller.previewThemeId === themeId) {
                controller.previewThemeId = null;
                controller.renderGallery();
            }
        }, PREVIEW_DURATION_MS);
    }
    controller.renderGallery();
}

function reportControllerError(controller: CollectiblesController, error: unknown): void {
    if (controller.destroyed) return;
    if (controller.options.onError) {
        controller.options.onError(error);
    }
}

function applyNewSnapshot(controller: CollectiblesController, next: CollectibleSnapshot): void {
    if (controller.destroyed) return;
    controller.snapshot = structuredClone(next);
    controller.options.onSnapshotChanged?.(next);
    controller.renderGallery();
}

async function startPreview(controller: CollectiblesController, themeId: CollectibleThemeId | null): Promise<void> {
    if (controller.destroyed || controller.busy) return;
    controller.busy = true;
    controller.renderGallery();
    try {
        await controller.api.previewCollectible(themeId);
        if (controller.destroyed) return;
        setLocalPreview(controller, themeId);
    } catch (error) {
        if (controller.destroyed) return;
        reportControllerError(controller, error);
    } finally {
        if (controller.destroyed) return;
        controller.busy = false;
        controller.renderGallery();
    }
}

async function equipTheme(controller: CollectiblesController, themeId: CollectibleThemeId | null): Promise<void> {
    if (controller.destroyed || controller.busy) return;
    controller.busy = true;
    controller.renderGallery();
    try {
        const next = await controller.api.equipCollectible(themeId);
        if (controller.destroyed) return;
        clearLocalPreviewTimer(controller);
        controller.previewThemeId = null;
        applyNewSnapshot(controller, next);
    } catch (error) {
        if (controller.destroyed) return;
        reportControllerError(controller, error);
    } finally {
        if (controller.destroyed) return;
        controller.busy = false;
        controller.renderGallery();
    }
}

async function unequipToClassic(controller: CollectiblesController): Promise<void> {
    if (controller.destroyed || controller.busy) return;
    const isReadOnly = controller.snapshot.readOnlyError !== null;
    const hasEquipped = !isReadOnly && controller.snapshot.effectiveEquippedThemeId !== null;
    const hasPreview = controller.previewThemeId !== null;
    if (!hasEquipped && !hasPreview) return;

    controller.busy = true;
    controller.renderGallery();
    try {
        if (hasPreview) {
            await controller.api.previewCollectible(null);
            if (controller.destroyed) return;
            clearLocalPreviewTimer(controller);
            controller.previewThemeId = null;
        }
        if (hasEquipped) {
            const next = await controller.api.equipCollectible(null);
            if (controller.destroyed) return;
            applyNewSnapshot(controller, next);
        }
    } catch (error) {
        if (controller.destroyed) return;
        reportControllerError(controller, error);
    } finally {
        if (controller.destroyed) return;
        controller.busy = false;
        controller.renderGallery();
    }
}

async function replayAwakening(controller: CollectiblesController): Promise<void> {
    if (controller.destroyed || controller.busy) return;
    controller.busy = true;
    controller.renderGallery();
    try {
        await controller.api.replayCollectibleAwakening();
        if (controller.destroyed) return;
    } catch (error) {
        if (controller.destroyed) return;
        reportControllerError(controller, error);
    } finally {
        if (controller.destroyed) return;
        controller.busy = false;
        controller.renderGallery();
    }
}

async function reloadStore(controller: CollectiblesController): Promise<void> {
    if (controller.destroyed || controller.busy) return;
    controller.busy = true;
    controller.renderGallery();
    try {
        const next = await controller.api.reloadCollectibles();
        if (controller.destroyed) return;
        applyNewSnapshot(controller, next);
    } catch (error) {
        if (controller.destroyed) return;
        reportControllerError(controller, error);
    } finally {
        if (controller.destroyed) return;
        controller.busy = false;
        controller.renderGallery();
    }
}

async function revealStorageFile(controller: CollectiblesController): Promise<void> {
    if (controller.destroyed) return;
    try {
        await controller.api.revealCollectiblesFile();
    } catch (error) {
        if (controller.destroyed) return;
        reportControllerError(controller, error);
    }
}

function renderGalleryInto(root: HTMLElement, controller: CollectiblesController): void {
    const snap = controller.snapshot;
    const isReadOnly = snap.readOnlyError !== null;
    const drawTickets = isReadOnly ? 0 : Math.max(0, snap.state.drawTickets);
    const hasTickets = drawTickets > 0;
    const effectiveEquipped = isReadOnly ? null : snap.effectiveEquippedThemeId;
    const previewThemeId = controller.previewThemeId;
    const ownedCount = ORDERED_CATALOG.filter(spec => isCollectibleOwned(snap.state, spec.id)).length;
    const hasActivePresentation = previewThemeId !== null || effectiveEquipped !== null;

    const fragment = document.createDocumentFragment();

    // Header row
    const headerRow = el('div', undefined, 'collectible-header');
    const headingWrap = el('div', undefined, 'collectible-heading');
    const titleRow = el('div', undefined, 'collectible-title-row');
    titleRow.append(createSparkleIcon(), el('strong', '星穹抽卡 · 科幻收藏主题', 'collectible-title'));
    headingWrap.append(
        titleRow,
        el('p', '通过抽卡解锁 5 档 3D 科幻能量主题，静置自动 0Hz 省电', 'collectible-subtitle'),
    );

    const headerActions = el('div', undefined, 'collectible-header-actions');
    const ticketPill = el(
        'span',
        hasTickets ? `免费首抽 × ${drawTickets}` : '抽卡次数 × 0',
        'collectible-ticket-pill',
    );
    ticketPill.dataset.hasTickets = hasTickets ? 'true' : 'false';
    ticketPill.setAttribute('aria-label', hasTickets ? `免费首抽 ${drawTickets} 次` : '当前抽卡次数为 0');

    const drawBtn = btn(
        '开启星穹抽卡',
        () => openGachaModal(controller),
        'collectible-draw-btn',
    );
    drawBtn.disabled = isReadOnly || drawTickets === 0 || controller.modal !== null;
    drawBtn.title = isReadOnly
        ? '收藏存档处于只读保护模式，请先处理异常文件'
        : hasTickets
            ? '开启星穹抽卡揭晓仪式'
            : '当前暂无可用抽卡次数';
    headerActions.append(ticketPill, drawBtn);
    headerRow.append(headingWrap, headerActions);
    fragment.append(headerRow);

    // Corrupt / read-only banner
    if (isReadOnly) {
        const banner = el('div', undefined, 'collectible-readonly-banner');
        banner.setAttribute('role', 'alert');
        banner.append(el('strong', '收藏存档处于只读保护模式', 'collectible-readonly-title'));
        if (snap.readOnlyError) {
            banner.append(el('p', snap.readOnlyError, 'collectible-readonly-detail'));
        }
        const pathCode = el('code', snap.storagePath, 'collectible-storage-path');
        banner.append(pathCode);

        const bannerActions = el('div', undefined, 'collectible-readonly-actions');
        const revealBtn = btn('在资源管理器中显示', () => {
            void revealStorageFile(controller);
        });
        const reloadBtn = btn('重新读取', () => {
            void reloadStore(controller);
        });
        reloadBtn.disabled = controller.busy;
        const hint = el('span', '原文件未改动，仍可使用「试看 10 秒」体验效果', 'collectible-readonly-hint');
        bannerActions.append(revealBtn, reloadBtn, hint);
        banner.append(bannerActions);
        fragment.append(banner);
    }

    // Status row
    const statusRow = el('div', undefined, 'collectible-status-row');
    statusRow.append(el('span', `收藏图鉴 (${ownedCount} / ${ORDERED_CATALOG.length})`, 'collectible-count'));
    const statusRight = el('div', undefined, 'collectible-active-status');
    if (previewThemeId !== null) {
        const spec = collectibleSpec(previewThemeId);
        const label = el('span', `当前试看：${spec.displayName}`, 'collectible-status-pill');
        label.dataset.rarity = spec.rarity;
        const stopBtn = btn(
            '停止试看',
            () => {
                void startPreview(controller, null);
            },
            'collectible-stop-preview-btn',
        );
        stopBtn.disabled = controller.busy;
        statusRight.append(label, stopBtn);
    } else if (effectiveEquipped !== null) {
        const spec = collectibleSpec(effectiveEquipped);
        const label = el('span', `当前佩戴：${spec.displayName}`, 'collectible-status-pill');
        label.dataset.rarity = spec.rarity;
        statusRight.append(label);
    } else {
        statusRight.append(el('span', '当前：经典外观', 'collectible-classic-status'));
    }
    statusRow.append(statusRight);
    fragment.append(statusRow);

    // 5-tier gallery cards in R < SR < SSR < UR < SP order
    const grid = el('div', undefined, 'collectible-grid');
    for (const spec of ORDERED_CATALOG) {
        const ownedEntry = snap.state.owned[spec.id];
        const isOwned = Boolean(ownedEntry && ownedEntry.count > 0);
        const ownedCountForSpec = ownedEntry?.count ?? 0;
        const isEquipped = effectiveEquipped === spec.id;
        const isPreviewing = previewThemeId === spec.id;

        const card = el('article', undefined, 'collectible-card');
        card.dataset.themeId = spec.id;
        card.dataset.rarity = spec.rarity;
        card.dataset.owned = isOwned ? 'true' : 'false';
        card.dataset.equipped = isEquipped ? 'true' : 'false';
        card.dataset.previewing = isPreviewing ? 'true' : 'false';
        card.title = `${spec.displayName}（${spec.englishName}）：${spec.summary}`;

        const top = el('div', undefined, 'collectible-card-top');
        const rarityBadge = el('span', spec.rarity, 'collectible-rarity-badge');
        rarityBadge.dataset.rarity = spec.rarity;
        const metaText = isOwned
            ? (ownedCountForSpec > 1 ? `×${ownedCountForSpec}` : '已拥有')
            : `${spec.dropWeight}%`;
        const meta = el('span', metaText, 'collectible-card-meta');
        meta.dataset.rarity = spec.rarity;
        top.append(rarityBadge, meta);

        const title = el('div', spec.displayName, 'collectible-card-title');
        const summary = el('p', spec.summary, 'collectible-card-summary');

        let actionBtn: HTMLButtonElement;
        if (isOwned) {
            if (isEquipped) {
                actionBtn = btn('已佩戴', () => {}, 'collectible-card-action');
                actionBtn.dataset.state = 'equipped';
                actionBtn.dataset.rarity = spec.rarity;
                actionBtn.disabled = true;
            } else {
                actionBtn = btn(
                    '佩戴',
                    () => {
                        void equipTheme(controller, spec.id);
                    },
                    'collectible-card-action',
                );
                actionBtn.dataset.state = 'equip';
                actionBtn.dataset.rarity = spec.rarity;
                actionBtn.disabled = isReadOnly || controller.busy;
            }
        } else if (isPreviewing) {
            actionBtn = btn(
                '停止试看',
                () => {
                    void startPreview(controller, null);
                },
                'collectible-card-action',
            );
            actionBtn.dataset.state = 'previewing';
            actionBtn.dataset.rarity = spec.rarity;
            actionBtn.disabled = controller.busy;
        } else {
            actionBtn = btn(
                '试看 10 秒',
                () => {
                    void startPreview(controller, spec.id);
                },
                'collectible-card-action',
            );
            actionBtn.dataset.state = 'preview';
            actionBtn.dataset.rarity = spec.rarity;
            // Preview remains available even in corrupt read-only mode.
            actionBtn.disabled = controller.busy;
        }

        card.append(top, title, summary, actionBtn);
        grid.append(card);
    }
    fragment.append(grid);

    // Footer actions
    const footer = el('div', undefined, 'collectible-footer');
    const unequipBtn = btn(
        '卸下收藏主题（恢复经典外观）',
        () => {
            void unequipToClassic(controller);
        },
        'collectible-unequip-btn',
    );
    unequipBtn.disabled = (!effectiveEquipped && previewThemeId === null) || controller.busy;

    const replayBtn = btn(
        '重播桌面觉醒特效',
        () => {
            void replayAwakening(controller);
        },
        'collectible-replay-btn',
    );
    replayBtn.disabled = !hasActivePresentation || controller.busy;

    footer.append(unequipBtn, replayBtn);
    fragment.append(footer);

    root.replaceChildren(fragment);
}

function openGachaModal(controller: CollectiblesController): void {
    if (controller.destroyed || controller.modal) return;
    const isReadOnly = controller.snapshot.readOnlyError !== null;
    const drawTickets = isReadOnly ? 0 : Math.max(0, controller.snapshot.state.drawTickets);
    if (isReadOnly || drawTickets === 0) return;

    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const backdrop = el('div', undefined, 'gacha-modal-backdrop');
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-labelledby', 'gacha-modal-title');

    const card = el('div', undefined, 'gacha-modal-card');
    const cosmicBg = el('div', undefined, 'gacha-cosmic-bg');
    cosmicBg.setAttribute('aria-hidden', 'true');
    const body = el('div', undefined, 'gacha-modal-body');
    card.append(cosmicBg, body);
    backdrop.append(card);

    const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            if (session.drawing || session.confirming) return;
            session.close(true);
        }
    };
    window.addEventListener('keydown', onKeyDown, true);

    const session: ModalSession = {
        backdrop,
        phase: { kind: 'ready' },
        drawing: false,
        confirming: false,
        didChooseAction: false,
        errorMessage: null,
        convergenceTimer: null,
        previousFocus,
        cleanupKeyListener: () => window.removeEventListener('keydown', onKeyDown, true),
        render: () => renderModalBody(controller, session, body),
        close: (clearUnchosenPreview: boolean) => {
            if (session.convergenceTimer !== null) {
                clearTimeout(session.convergenceTimer);
                session.convergenceTimer = null;
            }
            session.cleanupKeyListener();
            backdrop.remove();
            if (controller.modal === session) {
                controller.modal = null;
            }
            const shouldClearPreview =
                clearUnchosenPreview && !session.didChooseAction && session.phase.kind !== 'ready';
            if (shouldClearPreview) {
                clearLocalPreviewTimer(controller);
                controller.previewThemeId = null;
                void controller.api.previewCollectible(null).catch(error => reportControllerError(controller, error));
            }
            if (session.previousFocus && session.previousFocus.isConnected) {
                session.previousFocus.focus();
            }
            if (!controller.destroyed) {
                controller.renderGallery();
                controller.options.onModalClosed?.();
            }
        },
    };

    controller.modal = session;
    document.body.append(backdrop);
    session.render();
    controller.renderGallery();
}

function renderModalBody(
    controller: CollectiblesController,
    session: ModalSession,
    body: HTMLElement,
): void {
    const phase = session.phase;
    session.backdrop.dataset.phase = phase.kind;
    if (phase.kind === 'ready') {
        delete session.backdrop.dataset.rarity;
    } else {
        session.backdrop.dataset.rarity = phase.record.rarity;
    }

    const fragment = document.createDocumentFragment();

    if (phase.kind === 'ready') {
        const emblem = el('div', undefined, 'gacha-ready-emblem');
        emblem.append(createCubeEmblemIcon());

        const title = el('h2', '星穹祈愿 · 科幻收藏池', 'gacha-modal-title');
        title.id = 'gacha-modal-title';
        const subtitle = el(
            'p',
            '抽取 5 档 3D 多层能量魔方主题，立即在桌面预览觉醒特效',
            'gacha-modal-subtitle',
        );

        const odds = el('div', undefined, 'gacha-odds-row');
        for (const spec of ORDERED_CATALOG) {
            const pill = el('span', `${spec.rarity} ${spec.dropWeight}%`, 'gacha-odds-pill');
            pill.dataset.rarity = spec.rarity;
            odds.append(pill);
        }

        fragment.append(emblem, title, subtitle, odds);

        if (session.errorMessage) {
            const errorBox = el('div', session.errorMessage, 'gacha-modal-error');
            errorBox.setAttribute('role', 'alert');
            fragment.append(errorBox);
        }

        const actions = el('div', undefined, 'gacha-modal-actions');
        const cancelBtn = btn('暂不开启', () => session.close(false), 'gacha-btn-secondary');
        cancelBtn.disabled = session.drawing;

        const drawBtn = btn(
            '消耗 1 次抽卡机会开启',
            () => {
                void performGachaDraw(controller, session);
            },
            'gacha-btn-primary',
        );
        const isReadOnly = controller.snapshot.readOnlyError !== null;
        const tickets = isReadOnly ? 0 : controller.snapshot.state.drawTickets;
        drawBtn.disabled = session.drawing || isReadOnly || tickets === 0;
        if (session.drawing) {
            drawBtn.setAttribute('aria-busy', 'true');
        }
        actions.append(cancelBtn, drawBtn);
        fragment.append(actions);
        body.replaceChildren(fragment);
        if (!drawBtn.disabled) drawBtn.focus();
        else cancelBtn.focus();
        return;
    }

    if (phase.kind === 'converging') {
        const record = phase.record;
        const stage = el('div', undefined, 'gacha-converge-stage');
        stage.dataset.rarity = record.rarity;
        const outerRing = el('div', undefined, 'gacha-orb-outer');
        const innerRing = el('div', undefined, 'gacha-orb-inner');
        const burstRing = el('div', undefined, 'gacha-burst-ring');
        const core = el('div', undefined, 'gacha-orb-core');
        stage.append(outerRing, innerRing, burstRing, core);

        const title = el('h2', '星穹能量汇聚中…', 'gacha-modal-title');
        title.id = 'gacha-modal-title';
        const burstLabel = el('p', BURST_LABELS[record.rarity], 'gacha-burst-label');
        burstLabel.dataset.rarity = record.rarity;

        fragment.append(stage, title, burstLabel);
        body.replaceChildren(fragment);
        return;
    }

    // Revealed phase
    const record = phase.record;
    const spec = collectibleSpec(record.themeId);
    const panel = el('div', undefined, 'gacha-reveal-panel');

    const badgeRow = el('div', undefined, 'gacha-reveal-badges');
    const rarityBadge = el('span', spec.rarity, 'collectible-rarity-badge gacha-reveal-rarity');
    rarityBadge.dataset.rarity = spec.rarity;
    const burstText = el('span', BURST_LABELS[spec.rarity], 'gacha-burst-label');
    burstText.dataset.rarity = spec.rarity;
    badgeRow.append(rarityBadge, burstText);

    const nameBlock = el('div', undefined, 'gacha-reveal-names');
    const title = el('h2', spec.displayName, 'gacha-reveal-title');
    title.id = 'gacha-modal-title';
    nameBlock.append(title, el('div', spec.englishName, 'gacha-reveal-english'));

    const summary = el('p', spec.summary, 'gacha-reveal-summary');

    const tagsRow = el('div', undefined, 'gacha-feature-tags');
    for (const tag of featureTagsFor(spec)) {
        const chip = el('span', tag, 'gacha-feature-tag');
        chip.dataset.rarity = spec.rarity;
        tagsRow.append(chip);
    }

    const previewHint = el('p', '桌面立方体正在同步预览 3.4 秒觉醒特效', 'gacha-preview-hint');

    panel.append(badgeRow, nameBlock, summary, tagsRow, previewHint);

    if (session.errorMessage) {
        const errorBox = el('div', session.errorMessage, 'gacha-modal-error');
        errorBox.setAttribute('role', 'alert');
        panel.append(errorBox);
    }

    const actions = el('div', undefined, 'gacha-modal-actions');
    const keepBtn = btn(
        '放入图鉴',
        () => {
            if (controller.destroyed || session.confirming) return;
            session.confirming = true;
            session.didChooseAction = true;
            clearLocalPreviewTimer(controller);
            controller.previewThemeId = null;
            void controller.api.previewCollectible(null).catch(error => reportControllerError(controller, error));
            session.close(false);
        },
        'gacha-btn-secondary',
    );
    keepBtn.disabled = session.confirming;

    const equipBtn = btn(
        '立即佩戴',
        () => {
            void confirmEquipDrawnTheme(controller, session, record.themeId);
        },
        'gacha-btn-primary',
    );
    equipBtn.dataset.rarity = spec.rarity;
    equipBtn.disabled = session.confirming;

    actions.append(keepBtn, equipBtn);
    panel.append(actions);
    fragment.append(panel);
    body.replaceChildren(fragment);
    equipBtn.focus();
}

async function performGachaDraw(controller: CollectiblesController, session: ModalSession): Promise<void> {
    if (controller.destroyed || session.drawing || session.phase.kind !== 'ready') return;
    session.drawing = true;
    session.errorMessage = null;
    session.render();

    try {
        // Backend atomically deducts ticket and persists ownership before reveal animation starts.
        const result = await controller.api.drawCollectible();
        if (controller.destroyed || controller.modal !== session) return;

        applyNewSnapshot(controller, result.snapshot);
        setLocalPreview(controller, result.record.themeId);

        const durationMs = controller.options.convergenceMs ?? DEFAULT_CONVERGENCE_MS;
        if (prefersReducedMotion() || durationMs <= 0) {
            session.drawing = false;
            session.phase = { kind: 'revealed', record: result.record };
            session.render();
            return;
        }

        session.drawing = false;
        session.phase = { kind: 'converging', record: result.record };
        session.render();

        session.convergenceTimer = setTimeout(() => {
            session.convergenceTimer = null;
            if (controller.destroyed || controller.modal !== session) return;
            session.phase = { kind: 'revealed', record: result.record };
            session.render();
        }, durationMs);
    } catch (error) {
        if (controller.destroyed || controller.modal !== session) return;
        session.drawing = false;
        session.errorMessage = formatSettingsError(error) || '抽卡失败，请稍后重试。';
        session.render();
    }
}

async function confirmEquipDrawnTheme(
    controller: CollectiblesController,
    session: ModalSession,
    themeId: CollectibleThemeId,
): Promise<void> {
    if (controller.destroyed || session.confirming) return;
    session.confirming = true;
    session.errorMessage = null;
    session.render();

    try {
        const next = await controller.api.equipCollectible(themeId);
        if (controller.destroyed || controller.modal !== session) return;
        session.didChooseAction = true;
        clearLocalPreviewTimer(controller);
        controller.previewThemeId = null;
        applyNewSnapshot(controller, next);
        session.close(false);
    } catch (error) {
        if (controller.destroyed || controller.modal !== session) return;
        session.confirming = false;
        session.errorMessage = formatSettingsError(error) || '佩戴失败，请稍后重试。';
        session.render();
    }
}
