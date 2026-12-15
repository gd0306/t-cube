import { COLLECTIBLE_CATALOG, collectibleSpec } from '../core/collectible-catalog';
import {
    compareCollectibleRarity,
    isCollectibleOwned,
    type CollectibleBridge,
    type CollectibleDrawRecord,
    type CollectibleOwnership,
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
> & Partial<Pick<CollectibleBridge, 'getCollectibles' | 'onCollectibles' | 'syncCollectibleGrants' | 'markCollectibleGrantBadgeSeen' | 'drawCollectibleBatch'>>;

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
    R: '晶韵流光共鸣',
    SR: '核心能场觉醒',
    SSR: '高阶领域展开',
    UR: '天穹棱光折射',
    SP: '视界奇点坍缩爆发',
};

type OwnedGridDensity = 'comfortable' | 'balanced' | 'compact' | 'dense';

function ownedGridDensityFor(count: number): OwnedGridDensity {
    if (count <= 3) return 'comfortable';
    if (count <= 6) return 'balanced';
    if (count <= 10) return 'compact';
    return 'dense';
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const DEFAULT_CONVERGENCE_MS = 1720;
const PREVIEW_DURATION_MS = 10_000;

type ModalPhase =
    | { kind: 'ready' }
    | { kind: 'converging'; count: number; startedAt: number }
    | { kind: 'revealed'; records: CollectibleDrawRecord[]; newThemeIds: Set<CollectibleThemeId>; selectedIndex: number };

interface ModalSession {
    backdrop: HTMLDivElement;
    phase: ModalPhase;
    drawing: boolean;
    confirming: boolean;
    didChooseAction: boolean;
    errorMessage: string | null;
    showcaseIndex: number;
    showcaseTimer: ReturnType<typeof setInterval> | null;
    convergenceTimer: ReturnType<typeof setTimeout> | null;
    convergenceRafId: number | null;
    previousFocus: HTMLElement | null;
    cleanupKeyListener: () => void;
    render(): void;
    close(clearUnchosenPreview: boolean): void;
}

interface CodexSession {
    backdrop: HTMLDivElement;
    previousFocus: HTMLElement | null;
    cleanupKeyListener: () => void;
    render(): void;
    close(): void;
}

interface CollectiblesController {
    snapshot: CollectibleSnapshot;
    previewThemeId: CollectibleThemeId | null;
    localPreviewTimer: ReturnType<typeof setTimeout> | null;
    busy: boolean;
    destroyed: boolean;
    modal: ModalSession | null;
    codexModal: CodexSession | null;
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

function prefersReducedMotion(): boolean {
    return (
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
}

function featureTagsFor(spec: CollectibleThemeSpec): string[] {
    const tags = ['软玻璃光学晶壳'];
    if (spec.hasInnerCore) tags.push('内部 3D 能量核');
    if (spec.hasOrbitalRings) tags.push('外溢轨道光环');
    if (spec.hasParticles) tags.push('悬浮星尘粒子');
    if (spec.hasFloatingWings) tags.push('四枚浮游光翼');
    return tags;
}

function formatEditionBadge(ownership: CollectibleOwnership | undefined): string | null {
    if (!ownership || ownership.serialNumber === undefined) return null;
    const serial = String(ownership.serialNumber).padStart(2, '0');
    if (ownership.editionLimit !== undefined) {
        return `#${serial}/${ownership.editionLimit}`;
    }
    return `#${serial}`;
}

/** Updates the glowing ticket count badge on the Appearance sidebar button. */
export function updateAppearanceNavBadge(tickets: number): void {
    const badge = document.querySelector<HTMLElement>('nav button[data-page="appearance"] .nav-badge');
    if (!badge) return;
    const count = Number.isFinite(tickets) ? Math.max(0, Math.floor(tickets)) : 0;
    if (count > 0) {
        badge.hidden = false;
        badge.textContent = String(count);
        badge.setAttribute('aria-label', `免费星穹祈愿 ${count} 次`);
    } else {
        badge.hidden = true;
        badge.textContent = '';
        badge.removeAttribute('aria-label');
    }
}

/** Renders the owned collectible themes section with Codex & Gacha modal entry points. */
export function renderCollectiblesSection(
    container: HTMLElement,
    initialSnapshot: CollectibleSnapshot,
    api: CollectiblesUIBridge,
    options: CollectiblesSectionOptions = {},
): CollectiblesSectionHandle {
    controllers.get(container)?.destroy();

    const root = el('div', undefined, 'collectible-root');
    container.replaceChildren(root);

    const controller: CollectiblesController = {
        snapshot: structuredClone(initialSnapshot),
        previewThemeId: options.previewThemeId ?? null,
        localPreviewTimer: null,
        busy: false,
        destroyed: false,
        modal: null,
        codexModal: null,
        api,
        options,
        renderGallery() {
            if (controller.destroyed) return;
            renderGalleryInto(root, controller);
            controller.codexModal?.render();
            if (controller.modal?.phase.kind === 'ready') {
                controller.modal.render();
            }
        },
        destroy() {
            if (controller.destroyed) return;
            controller.destroyed = true;
            clearLocalPreviewTimer(controller);
            controller.modal?.close(false);
            controller.modal = null;
            controller.codexModal?.close();
            controller.codexModal = null;
            controllers.delete(container);
        },
    };
    controllers.set(container, controller);

    controller.renderGallery();
    if (api.syncCollectibleGrants && initialSnapshot.readOnlyError === null) {
        void api.syncCollectibleGrants().then(result => {
            if (!controller.destroyed && result.addedTickets > 0) {
                applyNewSnapshot(controller, result.snapshot);
            }
        }).catch(() => undefined);
    }

    return {
        update(snapshot: CollectibleSnapshot, previewThemeId?: CollectibleThemeId | null) {
            if (controller.destroyed) return;
            controller.snapshot = structuredClone(snapshot);
            if (previewThemeId !== undefined) {
                controller.previewThemeId = previewThemeId;
                if (previewThemeId === null) {
                    clearLocalPreviewTimer(controller);
                }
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
    controller.options.onError?.(error);
}

function applyNewSnapshot(controller: CollectiblesController, next: CollectibleSnapshot): void {
    if (controller.destroyed) return;
    controller.snapshot = next;
    controller.options.onSnapshotChanged?.(next);
    if (controller.destroyed) return;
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
    controller.busy = true;
    controller.renderGallery();
    try {
        if (controller.previewThemeId !== null) {
            await controller.api.previewCollectible(null);
            if (controller.destroyed) return;
            clearLocalPreviewTimer(controller);
            controller.previewThemeId = null;
        }
        if (!isReadOnly && controller.snapshot.state.equippedThemeId !== null) {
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

function buildStatusRight(controller: CollectiblesController): HTMLDivElement {
    const snap = controller.snapshot;
    const isReadOnly = snap.readOnlyError !== null;
    const effectiveEquipped = isReadOnly ? null : snap.effectiveEquippedThemeId;
    const previewThemeId = controller.previewThemeId;

    const statusRight = el('div', undefined, 'collectible-active-status');
    if (previewThemeId !== null) {
        const spec = collectibleSpec(previewThemeId);
        const label = el('span', `当前预览：${spec.displayName}`, 'collectible-status-pill');
        label.dataset.rarity = spec.rarity;
        const stopBtn = btn(
            '停止预览',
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
    return statusRight;
}

function buildThemeCard(
    spec: CollectibleThemeSpec,
    controller: CollectiblesController,
    density: OwnedGridDensity | 'codex',
): HTMLElement {
    const snap = controller.snapshot;
    const isReadOnly = snap.readOnlyError !== null;
    const effectiveEquipped = isReadOnly ? null : snap.effectiveEquippedThemeId;
    const previewThemeId = controller.previewThemeId;

    const ownedEntry = snap.state.owned[spec.id];
    const isOwned = Boolean(ownedEntry && ownedEntry.count > 0);
    const ownedCountForSpec = ownedEntry?.count ?? 0;
    const editionBadge = formatEditionBadge(ownedEntry);
    const isEquipped = effectiveEquipped === spec.id;
    const isPreviewing = previewThemeId === spec.id;

    const card = el('article', undefined, 'collectible-card');
    card.dataset.themeId = spec.id;
    card.dataset.rarity = spec.rarity;
    card.dataset.density = density;
    card.dataset.owned = isOwned ? 'true' : 'false';
    card.dataset.equipped = isEquipped ? 'true' : 'false';
    card.dataset.previewing = isPreviewing ? 'true' : 'false';
    card.title = `${spec.displayName}（${spec.englishName}）：${spec.summary}`;

    const top = el('div', undefined, 'collectible-card-top');
    const rarityBadge = el('span', spec.rarity, 'collectible-rarity-badge');
    rarityBadge.dataset.rarity = spec.rarity;
    const ownedMetaLabel = editionBadge ?? (ownedCountForSpec > 1 ? `×${ownedCountForSpec}` : (density === 'dense' ? '✓' : '已拥有'));
    const meta = el(
        'span',
        isOwned ? ownedMetaLabel : '未拥有',
        'collectible-card-meta',
    );
    top.append(rarityBadge, meta);

    const artWrap = el('div', undefined, 'collectible-card-art-wrap');
    artWrap.append(createThemeArtwork(spec, 'collectible-card-art'));

    const name = el('div', spec.displayName, 'collectible-card-title');
    const summary = el('p', spec.summary, 'collectible-card-summary');

    let actionBtn: HTMLButtonElement;
    if (isOwned) {
        if (isEquipped) {
            actionBtn = btn('已佩戴', () => {}, 'collectible-card-action');
            actionBtn.dataset.state = 'equipped';
            actionBtn.disabled = true;
        } else {
            actionBtn = btn(
                '佩戴',
                () => {
                    void equipTheme(controller, spec.id);
                },
                'collectible-card-action',
            );
            actionBtn.dataset.state = 'owned';
            actionBtn.disabled = isReadOnly || controller.busy;
        }
    } else if (isPreviewing) {
        actionBtn = btn(
            '停止预览',
            () => {
                void startPreview(controller, null);
            },
            'collectible-card-action',
        );
        actionBtn.dataset.state = 'previewing';
        actionBtn.disabled = controller.busy;
    } else {
        actionBtn = btn(
            '预览',
            () => {
                void startPreview(controller, spec.id);
            },
            'collectible-card-action',
        );
        actionBtn.dataset.state = 'locked';
        actionBtn.disabled = controller.busy;
    }

    if (density === 'compact' || density === 'dense') {
        card.append(top, artWrap, name, actionBtn);
    } else {
        card.append(top, artWrap, name, summary, actionBtn);
    }
    return card;
}

function renderGalleryInto(root: HTMLElement, controller: CollectiblesController): void {
    const snap = controller.snapshot;
    const isReadOnly = snap.readOnlyError !== null;
    const effectiveEquipped = isReadOnly ? null : snap.effectiveEquippedThemeId;
    const previewThemeId = controller.previewThemeId;
    const ownedSpecs = ORDERED_CATALOG.filter(spec => isCollectibleOwned(snap.state, spec.id));
    const hasActivePresentation = previewThemeId !== null || effectiveEquipped !== null;

    const fragment = document.createDocumentFragment();

    // Header row (no outer ticket pill; codex + gacha buttons side by side)
    const headerRow = el('div', undefined, 'collectible-header');
    const headingWrap = el('div', undefined, 'collectible-heading');
    const titleRow = el('div', undefined, 'collectible-title-row');
    titleRow.append(createSparkleIcon(), el('strong', '星穹收藏主题', 'collectible-title'));
    headingWrap.append(
        titleRow,
        el('p', '通过星穹祈愿解锁 3D 万象收藏主题，静置自动 0Hz 省电', 'collectible-subtitle'),
    );

    const headerActions = el('div', undefined, 'collectible-header-actions');
    const codexBtn = btn(
        '主题图鉴',
        () => openCodexModal(controller),
        'collectible-codex-btn',
    );
    codexBtn.disabled = controller.codexModal !== null || controller.modal !== null;
    codexBtn.title = '查看全部收藏主题并实时预览效果';

    const drawBtn = btn(
        '星穹祈愿',
        () => {
            openGachaModal(controller);
        },
        'collectible-draw-btn',
    );
    const tickets = isReadOnly ? 0 : Math.max(0, snap.state.drawTickets);
    drawBtn.disabled = controller.modal !== null;
    drawBtn.title = '开启星穹祈愿与查看剩余祈愿机会';
    if (!isReadOnly && tickets > 0) {
        const dot = el('span', undefined, 'collectible-draw-red-dot');
        dot.setAttribute('aria-hidden', 'true');
        drawBtn.append(dot);
    }

    headerActions.append(codexBtn, drawBtn);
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
        const hint = el('span', '原文件未改动，仍可在「主题图鉴」中使用「预览」体验效果', 'collectible-readonly-hint');
        bannerActions.append(revealBtn, reloadBtn, hint);
        banner.append(bannerActions);
        fragment.append(banner);
    }

    // Status row
    const statusRow = el('div', undefined, 'collectible-status-row');
    statusRow.append(el('span', `已拥有主题 (${ownedSpecs.length})`, 'collectible-count'));
    statusRow.append(buildStatusRight(controller));
    fragment.append(statusRow);

    // Owned-only themes grid or sleek empty placeholder
    if (ownedSpecs.length === 0) {
        const emptyBox = el(
            'div',
            '暂未拥有收藏主题，点击「星穹祈愿」解锁，或在「主题图鉴」中提前预览。',
            'collectible-empty-placeholder',
        );
        fragment.append(emptyBox);
    } else {
        const density = ownedGridDensityFor(ownedSpecs.length);
        const grid = el('div', undefined, 'collectible-grid collectible-owned-grid');
        grid.dataset.density = density;
        for (const spec of ownedSpecs) {
            grid.append(buildThemeCard(spec, controller, density));
        }
        fragment.append(grid);
    }

    // Footer actions (only when owned themes exist or a collectible is active)
    if (ownedSpecs.length > 0 || hasActivePresentation) {
        const footer = el('div', undefined, 'collectible-footer');
        const unequipBtn = btn(
            '卸下收藏主题（恢复经典外观）',
            () => {
                void unequipToClassic(controller);
            },
            'collectible-unequip-btn',
        );
        unequipBtn.disabled = controller.busy || !hasActivePresentation;

        const replayBtn = btn(
            '重播桌面觉醒特效',
            () => {
                void replayAwakening(controller);
            },
            'collectible-replay-btn',
        );
        replayBtn.disabled = controller.busy || !hasActivePresentation;

        footer.append(unequipBtn, replayBtn);
        fragment.append(footer);
    }

    root.replaceChildren(fragment);
}

function openCodexModal(controller: CollectiblesController): void {
    if (controller.destroyed || controller.codexModal || controller.modal) return;

    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const backdrop = el('div', undefined, 'collectible-codex-backdrop');
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-labelledby', 'collectible-codex-title');

    const card = el('div', undefined, 'collectible-codex-card');
    const body = el('div', undefined, 'collectible-codex-body');
    card.append(body);
    backdrop.append(card);

    backdrop.addEventListener('click', event => {
        if (event.target === backdrop) {
            session.close();
        }
    });

    const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            session.close();
        }
    };
    window.addEventListener('keydown', onKeyDown, true);

    const session: CodexSession = {
        backdrop,
        previousFocus,
        cleanupKeyListener: () => window.removeEventListener('keydown', onKeyDown, true),
        render: () => renderCodexBody(controller, session, body),
        close: () => {
            session.cleanupKeyListener();
            backdrop.remove();
            if (controller.codexModal === session) {
                controller.codexModal = null;
            }
            if (session.previousFocus && session.previousFocus.isConnected) {
                session.previousFocus.focus();
            }
            if (!controller.destroyed) {
                controller.renderGallery();
            }
        },
    };

    controller.codexModal = session;
    document.body.append(backdrop);
    session.render();
    controller.renderGallery();
}

function renderCodexBody(
    controller: CollectiblesController,
    session: CodexSession,
    body: HTMLElement,
): void {
    const ownedCount = ORDERED_CATALOG.filter(spec => isCollectibleOwned(controller.snapshot.state, spec.id)).length;
    const fragment = document.createDocumentFragment();

    const header = el('div', undefined, 'collectible-codex-header');
    const headingWrap = el('div', undefined, 'collectible-codex-heading');
    const title = el('h2', '主题图鉴', 'collectible-codex-title');
    title.id = 'collectible-codex-title';
    const subtitle = el(
        'p',
        `已收录 ${ownedCount} / ${ORDERED_CATALOG.length} · 未拥有主题可点击「预览」在桌面体验效果`,
        'collectible-subtitle',
    );
    headingWrap.append(title, subtitle);

    const headerRight = el('div', undefined, 'collectible-codex-actions');
    headerRight.append(buildStatusRight(controller));
    const closeBtn = btn('完成', () => session.close(), 'collectible-codex-close-btn');
    headerRight.append(closeBtn);
    header.append(headingWrap, headerRight);

    const grid = el('div', undefined, 'collectible-grid collectible-codex-grid');
    for (const spec of ORDERED_CATALOG) {
        grid.append(buildThemeCard(spec, controller, 'codex'));
    }

    fragment.append(header, grid);
    body.replaceChildren(fragment);
}

function openGachaModal(controller: CollectiblesController): void {
    if (controller.destroyed || controller.modal) return;
    if (controller.codexModal) {
        controller.codexModal.close();
    }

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
        showcaseIndex: ORDERED_CATALOG.length - 1, // Spotlight SP Event Horizon first, then cycle smoothly.
        showcaseTimer: null,
        convergenceTimer: null,
        convergenceRafId: null,
        previousFocus,
        cleanupKeyListener: () => window.removeEventListener('keydown', onKeyDown, true),
        render: () => renderModalBody(controller, session, body),
        close: () => {
            if (session.showcaseTimer !== null) {
                clearInterval(session.showcaseTimer);
                session.showcaseTimer = null;
            }
            if (session.convergenceTimer !== null) {
                clearTimeout(session.convergenceTimer);
                session.convergenceTimer = null;
            }
            if (session.convergenceRafId !== null) {
                cancelAnimationFrame(session.convergenceRafId);
                session.convergenceRafId = null;
            }
            session.cleanupKeyListener();
            backdrop.remove();
            if (controller.modal === session) {
                controller.modal = null;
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

    const startShowcaseTimer = () => {
        if (session.showcaseTimer !== null || prefersReducedMotion()) return;
        session.showcaseTimer = setInterval(() => {
            if (controller.destroyed || controller.modal !== session || session.phase.kind !== 'ready') return;
            session.showcaseIndex = (session.showcaseIndex + 1) % ORDERED_CATALOG.length;
            session.render();
        }, 2200);
    };

    controller.modal = session;
    document.body.append(backdrop);
    session.render();
    startShowcaseTimer();
    controller.renderGallery();
    if (controller.api.syncCollectibleGrants && controller.snapshot.readOnlyError === null) {
        void controller.api.syncCollectibleGrants().then(result => {
            if (!controller.destroyed && result.addedTickets > 0) {
                const snap = structuredClone(result.snapshot);
                snap.state.hasUnseenGrantBadge = false;
                applyNewSnapshot(controller, snap);
                void controller.api.markCollectibleGrantBadgeSeen?.().catch(() => undefined);
            }
        }).catch(() => undefined);
    }
}

function createCloseIcon(): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'gacha-close-icon');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'M4 4l8 8M12 4l-8 8');
    svg.append(path);
    return svg;
}

function createThemeArtwork(spec: CollectibleThemeSpec, className: string): HTMLImageElement {
    const img = document.createElement('img');
    img.className = className;
    img.src = `assets/collectibles/${spec.id}.png`;
    img.alt = spec.displayName;
    img.draggable = false;
    return img;
}

function startConvergenceCanvasAnimation(
    canvas: HTMLCanvasElement,
    session: ModalSession,
    count: number,
    startedAt: number,
    durationMs: number,
): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const particleCount = count > 1 ? 34 : 22;
    const totalSec = Math.max(0.25, durationMs / 1000);

    const drawFrame = (now: number) => {
        if (session.phase.kind !== 'converging' || !canvas.isConnected) {
            session.convergenceRafId = null;
            return;
        }
        const elapsed = Math.max(0, (now - startedAt) / 1000);
        const p = Math.min(1, elapsed / totalSec);
        const easeInOut = p * p * (3 - 2 * p);
        const burstPhase = Math.max(0, (p - 0.68) / 0.32);

        const w = canvas.width;
        const h = canvas.height;
        const cx = w / 2;
        const cy = h / 2;
        const maxR = Math.min(w, h) * 0.48;

        ctx.clearRect(0, 0, w, h);

        // 1. Ambient astral nebula pulse
        const auraR = maxR * (0.65 + 0.35 * Math.sin(p * Math.PI));
        const auraGrad = ctx.createRadialGradient(cx, cy, 6, cx, cy, auraR);
        auraGrad.addColorStop(0, `rgba(143, 189, 255, ${(0.28 + 0.25 * burstPhase).toFixed(3)})`);
        auraGrad.addColorStop(0.55, 'rgba(168, 118, 255, 0.14)');
        auraGrad.addColorStop(1, 'rgba(168, 118, 255, 0)');
        ctx.fillStyle = auraGrad;
        ctx.beginPath();
        ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
        ctx.fill();

        // 2. Spiralling meteor streaks pulled into the singularity
        for (let i = 0; i < particleCount; i++) {
            const baseAngle = (i / particleCount) * Math.PI * 2;
            const speed = 1.15 + (i % 5) * 0.18;
            const localT = (p * speed + ((i * 0.17) % 0.55)) % 1;
            const distFactor = Math.pow(Math.max(0, 1 - localT), 1.45);
            const dir = i % 2 === 0 ? 1 : -1;
            const spiralAngle = baseAngle + localT * (count > 1 ? 3.8 : 2.6) * dir;
            const headR = maxR * (0.12 + 0.96 * distFactor);
            const tailR = headR + 18 + 26 * (1 - distFactor);
            const hx = cx + Math.cos(spiralAngle) * headR;
            const hy = cy + Math.sin(spiralAngle) * headR;
            const tx = cx + Math.cos(spiralAngle - 0.14 * dir) * tailR;
            const ty = cy + Math.sin(spiralAngle - 0.14 * dir) * tailR;

            const rgb = i % 3 === 0 ? '168, 240, 255' : i % 3 === 1 ? '189, 143, 255' : '255, 255, 255';
            const alpha = Math.sin(localT * Math.PI) * (0.55 + 0.45 * (1 - burstPhase * 0.5));
            const grad = ctx.createLinearGradient(tx, ty, hx, hy);
            grad.addColorStop(0, `rgba(${rgb}, 0)`);
            grad.addColorStop(1, `rgba(${rgb}, ${alpha.toFixed(3)})`);
            ctx.strokeStyle = grad;
            ctx.lineWidth = i % 4 === 0 ? 2.4 : 1.5;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(tx, ty);
            ctx.lineTo(hx, hy);
            ctx.stroke();
        }

        // 3. Three counter-rotating collapsing astral rings
        const ringSpecs: Array<[number, number, number, number[], number, string]> = [
            [0.92, 0.55, 2.2, [], 2.0, 'rgba(143, 204, 255, 0.62)'],
            [0.70, 0.48, -3.4, [10, 7], 1.8, 'rgba(194, 143, 255, 0.75)'],
            [0.48, 0.35, 5.2, [4, 6], 1.5, 'rgba(173, 245, 255, 0.72)'],
        ];
        for (const [base, collapse, spin, dash, width, color] of ringSpecs) {
            const r = maxR * Math.max(0.08, base - collapse * easeInOut);
            ctx.save();
            ctx.translate(cx, cy);
            ctx.rotate(elapsed * spin * (1 + easeInOut * 1.4));
            ctx.strokeStyle = color;
            ctx.lineWidth = width;
            ctx.setLineDash(dash);
            ctx.beginPath();
            ctx.arc(0, 0, r, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
        }

        // 4. Shockwave rings + starburst cross flare at peak convergence
        if (burstPhase > 0.01) {
            for (let waveIdx = 0; waveIdx < 2; waveIdx++) {
                const wp = Math.max(0, Math.min(1, burstPhase * 1.35 - waveIdx * 0.25));
                if (wp > 0) {
                    const wr = maxR * (0.14 + 0.92 * wp);
                    ctx.strokeStyle = `rgba(255, 255, 255, ${((1 - wp) * 0.72).toFixed(3)})`;
                    ctx.lineWidth = 2.5 * (1 - wp) + 0.5;
                    ctx.setLineDash([]);
                    ctx.beginPath();
                    ctx.arc(cx, cy, wr, 0, Math.PI * 2);
                    ctx.stroke();
                }
            }

            const flareLen = maxR * (0.35 + 0.95 * burstPhase);
            const flareThin = 2 + 4 * burstPhase;
            const hGrad = ctx.createLinearGradient(cx - flareLen, cy, cx + flareLen, cy);
            hGrad.addColorStop(0, 'rgba(255,255,255,0)');
            hGrad.addColorStop(0.5, `rgba(255,255,255,${(0.95 * burstPhase).toFixed(3)})`);
            hGrad.addColorStop(1, 'rgba(255,255,255,0)');
            ctx.fillStyle = hGrad;
            ctx.fillRect(cx - flareLen, cy - flareThin / 2, flareLen * 2, flareThin);

            const vLen = flareLen * 0.72;
            const vGrad = ctx.createLinearGradient(cx, cy - vLen, cx, cy + vLen);
            vGrad.addColorStop(0, 'rgba(194,235,255,0)');
            vGrad.addColorStop(0.5, `rgba(194,235,255,${(0.85 * burstPhase).toFixed(3)})`);
            vGrad.addColorStop(1, 'rgba(194,235,255,0)');
            ctx.fillStyle = vGrad;
            ctx.fillRect(cx - flareThin / 2, cy - vLen, flareThin, vLen * 2);
        }

        // 5. Singularity core orb
        const jitter = burstPhase > 0.1 ? Math.sin(elapsed * 58) * 2.2 * burstPhase : 0;
        const kx = cx + jitter;
        const ky = cy - jitter * 0.6;
        const coreR = 22 + 18 * easeInOut + 24 * burstPhase;
        const coreGrad = ctx.createRadialGradient(kx, ky, 2, kx, ky, coreR);
        coreGrad.addColorStop(0, 'rgba(255, 255, 255, 1)');
        coreGrad.addColorStop(0.35, 'rgba(184, 242, 255, 0.95)');
        coreGrad.addColorStop(0.7, 'rgba(143, 133, 255, 0.42)');
        coreGrad.addColorStop(1, 'rgba(143, 133, 255, 0)');
        ctx.fillStyle = coreGrad;
        ctx.beginPath();
        ctx.arc(kx, ky, coreR, 0, Math.PI * 2);
        ctx.fill();

        session.convergenceRafId = requestAnimationFrame(drawFrame);
    };

    session.convergenceRafId = requestAnimationFrame(drawFrame);
}

function buildPoolShowcase(
    controller: CollectiblesController,
    session: ModalSession,
): HTMLDivElement {
    const count = ORDERED_CATALOG.length;
    const activeIndex = ((session.showcaseIndex % count) + count) % count;
    const activeSpec = ORDERED_CATALOG[activeIndex];

    const wrap = el('div', undefined, 'gacha-pool-showcase');
    wrap.dataset.rarity = activeSpec.rarity;

    const stage = el('div', undefined, 'gacha-pool-stage');
    const trackOuter = el('div', undefined, 'gacha-pool-track-outer');
    const trackInner = el('div', undefined, 'gacha-pool-track-inner');
    stage.append(trackOuter, trackInner);

    for (let i = 0; i < count; i++) {
        const spec = ORDERED_CATALOG[i];
        let diff = (i - activeIndex) % count;
        if (diff > Math.floor(count / 2)) diff -= count;
        if (diff < -Math.floor(count / 2)) diff += count;
        const pos = diff === 0 ? 'center' : diff === -1 ? 'left' : diff === 1 ? 'right' : 'hidden';

        const orb = el('button', undefined, 'gacha-pool-orb');
        orb.type = 'button';
        orb.dataset.themeId = spec.id;
        orb.dataset.rarity = spec.rarity;
        orb.dataset.position = pos;
        orb.setAttribute('aria-label', `${spec.rarity} ${spec.displayName}`);
        orb.onclick = () => {
            if (controller.destroyed || session.drawing) return;
            session.showcaseIndex = i;
            session.render();
        };

        const aura = el('span', undefined, 'gacha-pool-orb-aura');
        const art = createThemeArtwork(spec, 'gacha-pool-orb-art');
        orb.append(aura, art);
        stage.append(orb);
    }

    const caption = el('div', undefined, 'gacha-pool-caption');
    const badge = el('span', activeSpec.rarity, 'collectible-rarity-badge');
    badge.dataset.rarity = activeSpec.rarity;
    const name = el('span', activeSpec.displayName, 'gacha-pool-name');
    caption.append(badge, name);

    const dots = el('div', undefined, 'gacha-pool-dots');
    for (let i = 0; i < count; i++) {
        const spec = ORDERED_CATALOG[i];
        const dot = btn('', () => {
            if (controller.destroyed || session.drawing) return;
            session.showcaseIndex = i;
            session.render();
        }, 'gacha-pool-dot');
        dot.dataset.rarity = spec.rarity;
        dot.dataset.active = i === activeIndex ? 'true' : 'false';
        dot.setAttribute('aria-label', `${spec.rarity} ${spec.displayName}`);
        dots.append(dot);
    }

    wrap.append(stage, caption, dots);
    return wrap;
}

function renderModalBody(
    controller: CollectiblesController,
    session: ModalSession,
    body: HTMLElement,
): void {
    if (session.convergenceRafId !== null) {
        cancelAnimationFrame(session.convergenceRafId);
        session.convergenceRafId = null;
    }

    const phase = session.phase;
    session.backdrop.dataset.phase = phase.kind;
    session.backdrop.dataset.multi = phase.kind === 'revealed' && phase.records.length > 1 ? 'true' : 'false';
    if (phase.kind === 'ready') {
        const activeSpec = ORDERED_CATALOG[((session.showcaseIndex % ORDERED_CATALOG.length) + ORDERED_CATALOG.length) % ORDERED_CATALOG.length];
        session.backdrop.dataset.rarity = activeSpec.rarity;
    } else if (phase.kind === 'converging') {
        // Neutral mystery aura — never reveal rarity color during convergence animation!
        session.backdrop.dataset.rarity = 'mystery';
    } else {
        const safeIdx = Math.min(Math.max(0, phase.selectedIndex), Math.max(0, phase.records.length - 1));
        session.backdrop.dataset.rarity = phase.records[safeIdx].rarity;
    }

    const fragment = document.createDocumentFragment();

    // Top-right close button (hidden during converging / confirming)
    if (phase.kind !== 'converging' && !session.confirming) {
        const closeBtn = btn('', () => {
            if (session.drawing || session.confirming) return;
            session.close(phase.kind !== 'ready');
        }, 'gacha-close-btn');
        closeBtn.setAttribute('aria-label', '关闭');
        closeBtn.title = '关闭';
        closeBtn.disabled = session.drawing;
        closeBtn.append(createCloseIcon());
        fragment.append(closeBtn);
    }

    const isReadOnly = controller.snapshot.readOnlyError !== null;
    const tickets = isReadOnly ? 0 : Math.max(0, controller.snapshot.state.drawTickets);

    if (phase.kind === 'ready') {
        const isStarterFreeDraw = !isReadOnly && tickets > 0 && controller.snapshot.state.stats.totalDraws === 0;

        const title = el('h2', '星穹祈愿 · 万象收藏池', 'gacha-modal-title');
        title.id = 'gacha-modal-title';

        const showcase = buildPoolShowcase(controller, session);
        fragment.append(title, showcase);

        if (session.errorMessage) {
            const errorBox = el('div', session.errorMessage, 'gacha-modal-error');
            errorBox.setAttribute('role', 'alert');
            fragment.append(errorBox);
        } else if (isReadOnly) {
            const warnBox = el('div', '收藏存档处于只读保护模式，请先处理异常文件', 'gacha-modal-error');
            warnBox.setAttribute('role', 'alert');
            fragment.append(warnBox);
        }

        const actions = el('div', undefined, 'gacha-modal-actions');
        const drawBtn = btn(
            isStarterFreeDraw ? '免费开启首次星穹祈愿' : '开启星穹祈愿',
            () => {
                void performGachaDraw(controller, session, 1);
            },
            'gacha-btn-primary',
        );
        drawBtn.disabled = session.drawing || isReadOnly || tickets < 1;
        if (session.drawing) {
            drawBtn.setAttribute('aria-busy', 'true');
        }
        actions.append(drawBtn);

        if (tickets >= 10) {
            const tenBtn = btn(
                '十连祈愿',
                () => {
                    void performGachaDraw(controller, session, 10);
                },
                'gacha-btn-primary gacha-btn-ten',
            );
            tenBtn.disabled = session.drawing || isReadOnly;
            actions.append(tenBtn);
        }

        const ticketsBadge = el('span', `剩余机会：${tickets}`, 'gacha-tickets-badge');
        ticketsBadge.dataset.hasTickets = tickets > 0 ? 'true' : 'false';
        actions.append(ticketsBadge);

        fragment.append(actions);
        body.replaceChildren(fragment);
        if (!drawBtn.disabled && document.activeElement !== drawBtn && !body.contains(document.activeElement)) {
            drawBtn.focus();
        }
        return;
    }

    if (phase.kind === 'converging') {
        const stage = el('div', undefined, 'gacha-converge-stage');
        stage.dataset.rarity = 'mystery';
        const canvas = document.createElement('canvas');
        canvas.className = 'gacha-converge-canvas';
        canvas.width = 300;
        canvas.height = 240;
        stage.append(canvas);

        const title = el('h2', phase.count > 1 ? '十连星穹裂隙开启中…' : '星穹裂隙开启中…', 'gacha-modal-title');
        title.id = 'gacha-modal-title';
        const mysteryLabel = el(
            'p',
            phase.count > 1 ? '十道星轨同时坍缩共鸣，即将揭晓' : '命运星轨坍缩共鸣，即将揭晓',
            'gacha-burst-label gacha-mystery-label',
        );

        fragment.append(stage, title, mysteryLabel);
        body.replaceChildren(fragment);
        const durationMs = controller.options.convergenceMs ?? DEFAULT_CONVERGENCE_MS;
        startConvergenceCanvasAnimation(canvas, session, phase.count, phase.startedAt, durationMs);
        return;
    }

    // Revealed phase (1-pull or 10-pull)
    const safeIdx = Math.min(Math.max(0, phase.selectedIndex), Math.max(0, phase.records.length - 1));
    const activeRecord = phase.records[safeIdx];
    const spec = collectibleSpec(activeRecord.themeId);
    const isAlreadyEquipped = !isReadOnly && controller.snapshot.effectiveEquippedThemeId === activeRecord.themeId;

    const panel = el('div', undefined, 'gacha-reveal-panel');

    if (phase.records.length === 1) {
        const badgeRow = el('div', undefined, 'gacha-reveal-badges');
        const rarityBadge = el('span', spec.rarity, 'collectible-rarity-badge gacha-reveal-rarity');
        rarityBadge.dataset.rarity = spec.rarity;
        const burstText = el('span', BURST_LABELS[spec.rarity], 'gacha-burst-label');
        burstText.dataset.rarity = spec.rarity;
        badgeRow.append(rarityBadge, burstText);
        if (phase.newThemeIds.has(spec.id)) {
            badgeRow.append(el('span', 'NEW', 'gacha-new-badge'));
        }

        const nameBlock = el('div', undefined, 'gacha-reveal-names');
        const title = el('h2', spec.displayName, 'gacha-reveal-title');
        title.id = 'gacha-modal-title';
        nameBlock.append(title, el('div', spec.englishName, 'gacha-reveal-english'));

        const artStage = el('div', undefined, 'gacha-reveal-art-stage');
        artStage.dataset.rarity = spec.rarity;
        artStage.append(createThemeArtwork(spec, 'gacha-reveal-art'));

        const summary = el('p', spec.summary, 'gacha-reveal-summary');

        const tagsRow = el('div', undefined, 'gacha-feature-tags');
        for (const tag of featureTagsFor(spec)) {
            const chip = el('span', tag, 'gacha-feature-tag');
            chip.dataset.rarity = spec.rarity;
            tagsRow.append(chip);
        }

        const previewHint = el(
            'p',
            isAlreadyEquipped ? '已自动收入图鉴 · 当前已佩戴此主题' : '已自动收入图鉴',
            'gacha-preview-hint',
        );

        panel.append(badgeRow, nameBlock, artStage, summary, tagsRow, previewHint);
    } else {
        const multiHeader = el('div', undefined, 'gacha-multi-header-block');
        const headerRow = el('div', undefined, 'gacha-multi-header');
        const title = el('h2', '十连星穹祈愿结果', 'gacha-modal-title');
        title.id = 'gacha-modal-title';
        const rarityBadge = el('span', spec.rarity, 'collectible-rarity-badge');
        rarityBadge.dataset.rarity = spec.rarity;
        const activeName = el('span', spec.displayName, 'gacha-multi-active-name');
        activeName.dataset.rarity = spec.rarity;
        headerRow.append(title, rarityBadge, activeName);
        if (isAlreadyEquipped) {
            headerRow.append(el('span', '当前已佩戴', 'gacha-equipped-pill'));
        }
        const activeSummary = el('p', spec.summary, 'gacha-multi-summary');
        multiHeader.append(headerRow, activeSummary);

        const seenNew = new Set<CollectibleThemeId>();
        const grid = el('div', undefined, 'gacha-multi-grid');
        phase.records.forEach((rec, idx) => {
            const recSpec = collectibleSpec(rec.themeId);
            const showNew = phase.newThemeIds.has(rec.themeId) && !seenNew.has(rec.themeId);
            if (showNew) seenNew.add(rec.themeId);

            const cardBtn = btn('', () => {
                if (controller.destroyed || session.drawing || session.confirming) return;
                session.phase = {
                    kind: 'revealed',
                    records: phase.records,
                    newThemeIds: phase.newThemeIds,
                    selectedIndex: idx,
                };
                session.render();
            }, 'gacha-multi-card');
            cardBtn.dataset.rarity = recSpec.rarity;
            cardBtn.dataset.selected = idx === safeIdx ? 'true' : 'false';
            cardBtn.dataset.highTier = compareCollectibleRarity(recSpec.rarity, 'SSR') >= 0 ? 'true' : 'false';

            const topRow = el('div', undefined, 'gacha-multi-card-top');
            const cardRarity = el('span', recSpec.rarity, 'collectible-rarity-badge');
            cardRarity.dataset.rarity = recSpec.rarity;
            topRow.append(cardRarity);
            if (showNew) {
                topRow.append(el('span', 'NEW', 'gacha-new-badge'));
            }

            const art = createThemeArtwork(recSpec, 'gacha-multi-card-art');
            const cardName = el('span', recSpec.displayName, 'gacha-multi-card-name');
            cardBtn.append(topRow, art, cardName);
            grid.append(cardBtn);
        });

        const previewHint = el(
            'p',
            '全部主题已自动收入图鉴 · 选中卡片后可点击下方「替换」更换桌面外观',
            'gacha-preview-hint',
        );

        panel.append(multiHeader, grid, previewHint);
    }

    if (session.errorMessage) {
        const errorBox = el('div', session.errorMessage, 'gacha-modal-error');
        errorBox.setAttribute('role', 'alert');
        panel.append(errorBox);
    }

    const actionsStack = el('div', undefined, 'gacha-reveal-actions-stack');
    let focusTarget: HTMLButtonElement | null = null;

    if (!isAlreadyEquipped) {
        const replaceBtn = btn(
            '替换',
            () => {
                void confirmEquipDrawnTheme(controller, session, activeRecord.themeId);
            },
            'gacha-btn-primary gacha-btn-replace',
        );
        replaceBtn.dataset.rarity = spec.rarity;
        replaceBtn.title = `将当前外观替换为「${spec.displayName}」`;
        replaceBtn.disabled = session.confirming || session.drawing || isReadOnly;
        actionsStack.append(replaceBtn);
        focusTarget = replaceBtn;
    }

    const redrawRow = el('div', undefined, 'gacha-modal-actions');
    const redrawOneBtn = btn(
        '再抽 1 次',
        () => {
            void performGachaDraw(controller, session, 1);
        },
        'gacha-btn-primary',
    );
    redrawOneBtn.disabled = session.drawing || session.confirming || isReadOnly || tickets < 1;
    redrawRow.append(redrawOneBtn);
    if (!focusTarget && !redrawOneBtn.disabled) {
        focusTarget = redrawOneBtn;
    }

    if (tickets >= 10) {
        const redrawTenBtn = btn(
            '再抽 10 次',
            () => {
                void performGachaDraw(controller, session, 10);
            },
            'gacha-btn-primary gacha-btn-ten',
        );
        redrawTenBtn.disabled = session.drawing || session.confirming || isReadOnly;
        redrawRow.append(redrawTenBtn);
    }

    const ticketsBadge = el('span', `剩余机会：${tickets}`, 'gacha-tickets-badge');
    ticketsBadge.dataset.hasTickets = tickets > 0 ? 'true' : 'false';
    redrawRow.append(ticketsBadge);

    actionsStack.append(redrawRow);
    panel.append(actionsStack);
    fragment.append(panel);
    body.replaceChildren(fragment);
    if (focusTarget && !focusTarget.disabled) {
        focusTarget.focus();
    }
}

async function performGachaDraw(
    controller: CollectiblesController,
    session: ModalSession,
    count: 1 | 10,
): Promise<void> {
    if (controller.destroyed || session.drawing || session.phase.kind === 'converging') return;
    session.drawing = true;
    session.didChooseAction = false;
    session.errorMessage = null;
    session.render();

    try {
        // Snapshot previously owned themes so newly unlocked items show a crisp NEW badge.
        const previouslyOwned = new Set<CollectibleThemeId>(
            ORDERED_CATALOG.filter(s => isCollectibleOwned(controller.snapshot.state, s.id)).map(s => s.id),
        );

        let nextSnapshot: CollectibleSnapshot;
        let records: CollectibleDrawRecord[];

        if (controller.api.drawCollectibleBatch) {
            const batch = await controller.api.drawCollectibleBatch(count);
            nextSnapshot = batch.snapshot;
            records = batch.records;
        } else if (count === 1) {
            const single = await controller.api.drawCollectible();
            nextSnapshot = single.snapshot;
            records = [single.record];
        } else {
            throw new Error('当前版本暂不支持十连祈愿。');
        }

        if (controller.destroyed || controller.modal !== session) return;

        applyNewSnapshot(controller, nextSnapshot);
        if (controller.destroyed || controller.modal !== session) return;

        const newThemeIds = new Set<CollectibleThemeId>(
            records.map(r => r.themeId).filter(id => !previouslyOwned.has(id)),
        );
        let bestIndex = 0;
        for (let i = 1; i < records.length; i++) {
            if (compareCollectibleRarity(records[i].rarity, records[bestIndex].rarity) > 0) {
                bestIndex = i;
            }
        }

        const durationMs = controller.options.convergenceMs ?? DEFAULT_CONVERGENCE_MS;
        if (prefersReducedMotion() || durationMs <= 0) {
            session.drawing = false;
            session.phase = { kind: 'revealed', records, newThemeIds, selectedIndex: bestIndex };
            session.render();
            return;
        }

        session.drawing = false;
        session.phase = { kind: 'converging', count, startedAt: performance.now() };
        session.render();

        session.convergenceTimer = setTimeout(() => {
            session.convergenceTimer = null;
            if (controller.destroyed || controller.modal !== session) return;
            session.phase = { kind: 'revealed', records, newThemeIds, selectedIndex: bestIndex };
            session.render();
        }, durationMs);
    } catch (error) {
        if (controller.destroyed || controller.modal !== session) return;
        session.drawing = false;
        session.errorMessage = formatSettingsError(error) || '祈愿失败，请稍后重试。';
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
        session.confirming = false;
        clearLocalPreviewTimer(controller);
        controller.previewThemeId = null;
        applyNewSnapshot(controller, next);
        session.render();
    } catch (error) {
        if (controller.destroyed || controller.modal !== session) return;
        session.confirming = false;
        session.errorMessage = formatSettingsError(error) || '替换失败，请稍后重试。';
        session.render();
    }
}
