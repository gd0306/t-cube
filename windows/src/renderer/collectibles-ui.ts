import { COLLECTIBLE_CATALOG, collectibleSpec } from '../core/collectible-catalog';
import {
    compareCollectibleRarity,
    ticketCost,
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
    R: '苍蓝星辉共鸣',
    SR: '紫耀能场觉醒',
    SSR: '绯红临界爆发',
    UR: '鎏金天穹降临',
    SP: '神话星虹视界坍缩',
};

type OwnedGridDensity = 'comfortable' | 'balanced' | 'compact' | 'dense';

function ownedGridDensityFor(count: number): OwnedGridDensity {
    if (count <= 3) return 'comfortable';
    if (count <= 6) return 'balanced';
    if (count <= 10) return 'compact';
    return 'dense';
}

const SVG_NS = 'http://www.w3.org/2000/svg';

type CeremonyLightTier = 'blue' | 'purple' | 'red' | 'gold' | 'rainbow';

function ceremonyLightTierFor(highestRarity: CollectibleRarity): CeremonyLightTier {
    if (highestRarity === 'SP') return 'rainbow';
    if (highestRarity === 'UR') return 'gold';
    if (highestRarity === 'SSR') return 'red';
    if (highestRarity === 'SR') return 'purple';
    return 'blue';
}

function ceremonyDurationMs(tier: CeremonyLightTier): number {
    if (tier === 'rainbow') return 7600;
    if (tier === 'gold') return 6600;
    if (tier === 'red') return 5600;
    if (tier === 'purple') return 4600;
    return 3600;
}

function ceremonyEscalationMarks(tier: CeremonyLightTier): readonly number[] {
    if (tier === 'rainbow') return [0.10, 0.24, 0.38, 0.52, 0.68];
    if (tier === 'gold') return [0.12, 0.30, 0.47, 0.65];
    if (tier === 'red') return [0.14, 0.36, 0.58];
    if (tier === 'purple') return [0.16, 0.46];
    return [0.20];
}

function ceremonyOpenStart(tier: CeremonyLightTier): number {
    if (tier === 'rainbow') return 0.86;
    if (tier === 'gold') return 0.84;
    if (tier === 'red') return 0.82;
    if (tier === 'purple') return 0.80;
    return 0.78;
}

function ceremonyStageTempo(stage: 0 | 1 | 2 | 3 | 4 | 5): number {
    if (stage === 0) return 0.75;
    if (stage === 1) return 1.00;
    if (stage === 2) return 1.32;
    if (stage === 3) return 1.68;
    if (stage === 4) return 2.08;
    return 2.55;
}

type ModalPhase =
    | { kind: 'ready' }
    | {
        kind: 'converging';
        count: number;
        tier: CeremonyLightTier;
        startedAt: number;
        records: CollectibleDrawRecord[];
        newThemeIds: Set<CollectibleThemeId>;
        selectedIndex: number;
    }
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
    maskedGallerySnapshot: CollectibleSnapshot | null;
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
        maskedGallerySnapshot: null,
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

function reportControllerError(controller: CollectiblesController, error: unknown): void {
    if (controller.destroyed) return;
    controller.options.onError?.(error);
}

function gallerySnapshotOf(controller: CollectiblesController): CollectibleSnapshot {
    return controller.maskedGallerySnapshot ?? controller.snapshot;
}

function releaseGalleryMask(controller: CollectiblesController): void {
    if (controller.maskedGallerySnapshot === null) return;
    controller.maskedGallerySnapshot = null;
    if (controller.destroyed) return;
    controller.options.onSnapshotChanged?.(controller.snapshot);
    if (controller.destroyed) return;
    controller.renderGallery();
}

function applyNewSnapshot(controller: CollectiblesController, next: CollectibleSnapshot): void {
    if (controller.destroyed) return;
    controller.snapshot = next;
    controller.options.onSnapshotChanged?.(next);
    if (controller.destroyed) return;
    controller.renderGallery();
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
    const snap = gallerySnapshotOf(controller);
    const isReadOnly = snap.readOnlyError !== null;
    const effectiveEquipped = isReadOnly ? null : snap.effectiveEquippedThemeId;

    const statusRight = el('div', undefined, 'collectible-active-status');
    if (effectiveEquipped !== null) {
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
    const snap = gallerySnapshotOf(controller);
    const isReadOnly = snap.readOnlyError !== null;
    const effectiveEquipped = isReadOnly ? null : snap.effectiveEquippedThemeId;

    const ownedEntry = snap.state.owned[spec.id];
    const isOwned = Boolean(ownedEntry && ownedEntry.count > 0);
    const ownedCountForSpec = ownedEntry?.count ?? 0;
    const editionBadge = formatEditionBadge(ownedEntry);
    const isEquipped = effectiveEquipped === spec.id;

    const card = el('article', undefined, 'collectible-card');
    card.dataset.themeId = spec.id;
    card.dataset.rarity = spec.rarity;
    card.dataset.density = density;
    card.dataset.owned = isOwned ? 'true' : 'false';
    card.dataset.equipped = isEquipped ? 'true' : 'false';
    card.dataset.previewing = 'false';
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
    } else {
        actionBtn = btn('未解锁', () => {}, 'collectible-card-action');
        actionBtn.dataset.state = 'locked';
        actionBtn.disabled = true;
    }

    if (density === 'compact' || density === 'dense') {
        card.append(top, artWrap, name, actionBtn);
    } else {
        card.append(top, artWrap, name, summary, actionBtn);
    }
    return card;
}

function renderGalleryInto(root: HTMLElement, controller: CollectiblesController): void {
    const snap = gallerySnapshotOf(controller);
    const isReadOnly = snap.readOnlyError !== null;
    const effectiveEquipped = isReadOnly ? null : snap.effectiveEquippedThemeId;
    const ownedSpecs = ORDERED_CATALOG.filter(spec => isCollectibleOwned(snap.state, spec.id));
    const hasActivePresentation = effectiveEquipped !== null;

    const fragment = document.createDocumentFragment();

    // Header row (no outer ticket pill; codex + gacha buttons side by side)
    const headerRow = el('div', undefined, 'collectible-header');
    const headingWrap = el('div', undefined, 'collectible-heading');
    const titleRow = el('div', undefined, 'collectible-title-row');
    titleRow.append(createSparkleIcon(), el('strong', '星穹收藏主题', 'collectible-title'));
    headingWrap.append(
        titleRow,
        el('p', '通过星穹祈愿解锁 3D 万象收藏主题，开启省电模式下静置时自动 0Hz 省电', 'collectible-subtitle'),
    );

    const headerActions = el('div', undefined, 'collectible-header-actions');
    const codexBtn = btn(
        '主题图鉴',
        () => openCodexModal(controller),
        'collectible-codex-btn',
    );
    codexBtn.disabled = controller.codexModal !== null || controller.modal !== null;
    codexBtn.title = '查看全部收藏主题与解锁进度';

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
    if (!isReadOnly && tickets >= ticketCost(snap.state, 1)) {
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
        const hint = el('span', '原文件未改动，修复后点击「重新读取」即可恢复', 'collectible-readonly-hint');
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
            '暂未拥有收藏主题，点击「星穹祈愿」解锁，或在「主题图鉴」中浏览全部主题。',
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
    const ownedCount = ORDERED_CATALOG.filter(spec => isCollectibleOwned(gallerySnapshotOf(controller).state, spec.id)).length;
    const fragment = document.createDocumentFragment();

    const header = el('div', undefined, 'collectible-codex-header');
    const headingWrap = el('div', undefined, 'collectible-codex-heading');
    const title = el('h2', '主题图鉴', 'collectible-codex-title');
    title.id = 'collectible-codex-title';
    const subtitle = el(
        'p',
        `已收录 ${ownedCount} / ${ORDERED_CATALOG.length} · 通过「星穹祈愿」收集解锁更多主题`,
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
                if (controller.maskedGallerySnapshot !== null) {
                    releaseGalleryMask(controller);
                } else {
                    controller.renderGallery();
                }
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

function hslCss(hueUnit: number, alpha = 1): string {
    const h = (((hueUnit % 1) + 1) % 1) * 360;
    return `hsla(${h.toFixed(1)}, 92%, 62%, ${alpha.toFixed(3)})`;
}

function ceremonyActiveStage(tier: CeremonyLightTier, p: number): 0 | 1 | 2 | 3 | 4 | 5 {
    const marks = ceremonyEscalationMarks(tier);
    let stage = 0;
    for (let i = 0; i < marks.length; i++) {
        if (p >= marks[i]) stage = i + 1;
    }
    return stage as 0 | 1 | 2 | 3 | 4 | 5;
}

function startConvergenceCanvasAnimation(
    canvas: HTMLCanvasElement,
    titleEl: HTMLElement,
    subtitleEl: HTMLElement,
    session: ModalSession,
    count: number,
    tier: CeremonyLightTier,
    startedAt: number,
    durationMs: number,
): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const totalSec = Math.max(0.25, durationMs / 1000);
    const sparkCount = count > 1 ? 48 : 34;
    const marks = ceremonyEscalationMarks(tier);
    const blueStart = marks[0] ?? 0.20;
    const openStart = ceremonyOpenStart(tier);

    const drawFrame = (now: number) => {
        if (session.phase.kind !== 'converging' || !canvas.isConnected) {
            session.convergenceRafId = null;
            return;
        }
        const elapsed = Math.max(0, (now - startedAt) / 1000);
        const p = Math.min(1, elapsed / totalSec);
        const stage = ceremonyActiveStage(tier, p);
        const isRainbow = stage === 5;
        const tempo = ceremonyStageTempo(stage);
        const crackP = Math.max(0, Math.min(1, (p - blueStart) / Math.max(0.01, openStart - blueStart)));
        const openP = Math.max(0, Math.min(1, (p - openStart) / Math.max(0.01, 1 - openStart)));

        const flickerFreq = 2.2 * tempo;
        const flickerWave = 0.5 + 0.5 * Math.sin(elapsed * flickerFreq * Math.PI * 2);
        const flickerBoost = stage === 0 ? 1.0 : (0.76 + 0.34 * flickerWave);

        const stageKey = stage === 0 ? 'sealed'
            : stage === 1 ? 'blue'
                : stage === 2 ? 'purple'
                    : stage === 3 ? 'red'
                        : stage === 4 ? 'gold'
                            : 'rainbow';
        if (titleEl.dataset.stage !== stageKey) {
            titleEl.dataset.stage = stageKey;
            if (stage === 0) {
                titleEl.textContent = count > 1 ? '十连星穹秘匣降临…' : '星穹秘匣降临…';
                subtitleEl.textContent = '封印正在松动，静候灵光破壳';
            } else if (stage === 1) {
                titleEl.textContent = '苍蓝星芒破封而出…';
                subtitleEl.textContent = count > 1 ? '十道星辉汇聚秘匣裂隙' : '晶辉正从秘匣裂隙涌出';
            } else if (stage === 2) {
                titleEl.textContent = '紫耀秘光涌现！';
                subtitleEl.textContent = '能量脉动加速，紫韵流光破茧升腾';
            } else if (stage === 3) {
                titleEl.textContent = '绯红炽光爆发！';
                subtitleEl.textContent = '高能临界突破，赤红光柱震彻苍穹';
            } else if (stage === 4) {
                titleEl.textContent = '璀璨金光降临！';
                subtitleEl.textContent = '稀世封印碎裂，鎏金光柱冲天而起';
            } else {
                titleEl.textContent = '神话彩光降临！！';
                subtitleEl.textContent = '维度奇点撕裂苍穹，至臻星虹喷涌而出';
            }
        }

        const w = canvas.width;
        const h = canvas.height;
        const cx = w * 0.5;
        const cy = h * 0.54;
        const maxR = Math.min(w, h) * 0.50;

        ctx.clearRect(0, 0, w, h);

        let shakeAmp = 0;
        if (p < blueStart) {
            shakeAmp = 0.8 * (p / Math.max(0.01, blueStart));
        } else if (p < openStart + 0.02) {
            const base = 1.8 + 4.4 * crackP;
            shakeAmp = base * (0.85 + 0.32 * tempo);
        }
        const jitterX = Math.sin(elapsed * (46 + 18 * tempo)) * shakeAmp;
        const jitterY = Math.cos(elapsed * (38 + 15 * tempo)) * shakeAmp * 0.65;

        const primaryOf = (alpha: number) =>
            stage === 0 ? `rgba(138, 158, 255, ${alpha.toFixed(3)})`
                : stage === 1 ? `rgba(61, 194, 255, ${alpha.toFixed(3)})`
                    : stage === 2 ? `rgba(178, 92, 255, ${alpha.toFixed(3)})`
                        : stage === 3 ? `rgba(255, 56, 76, ${alpha.toFixed(3)})`
                            : stage === 4 ? `rgba(255, 199, 41, ${alpha.toFixed(3)})`
                                : hslCss(elapsed * 0.65, alpha);
        const secondaryOf = (alpha: number) =>
            stage === 0 ? `rgba(189, 163, 255, ${alpha.toFixed(3)})`
                : stage === 1 ? `rgba(158, 240, 255, ${alpha.toFixed(3)})`
                    : stage === 2 ? `rgba(230, 184, 255, ${alpha.toFixed(3)})`
                        : stage === 3 ? `rgba(255, 158, 118, ${alpha.toFixed(3)})`
                            : stage === 4 ? `rgba(255, 240, 143, ${alpha.toFixed(3)})`
                                : hslCss(elapsed * 0.65 + 0.36, alpha);

        // 1. Expanding pulsing deep-space radial aura
        const auraR = maxR * (0.72 + 0.52 * crackP + 0.65 * openP) * (0.94 + 0.10 * flickerWave);
        const auraGrad = ctx.createRadialGradient(cx, cy, 6, cx, cy, auraR);
        if (isRainbow) {
            auraGrad.addColorStop(0, hslCss(elapsed * 0.55, Math.min(0.95, (0.56 + 0.32 * openP) * flickerBoost)));
            auraGrad.addColorStop(0.45, hslCss(elapsed * 0.55 + 0.28, 0.34 * flickerBoost));
            auraGrad.addColorStop(0.78, hslCss(elapsed * 0.55 + 0.58, 0.16));
            auraGrad.addColorStop(1, 'rgba(0,0,0,0)');
        } else {
            auraGrad.addColorStop(0, primaryOf(Math.min(0.92, (0.24 + 0.38 * crackP + 0.30 * openP) * flickerBoost)));
            auraGrad.addColorStop(0.55, secondaryOf(Math.min(0.65, (0.14 + 0.22 * crackP) * flickerBoost)));
            auraGrad.addColorStop(1, 'rgba(0,0,0,0)');
        }
        ctx.fillStyle = auraGrad;
        ctx.beginPath();
        ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
        ctx.fill();

        // 2. Rotating volumetric god-rays accelerating per rung
        if (p >= blueStart) {
            const rayCount = isRainbow ? 16 : stage === 4 ? 14 : stage === 3 ? 12 : stage === 2 ? 10 : 8;
            const rayBase = isRainbow ? 0.38 : stage === 4 ? 0.34 : stage === 3 ? 0.30 : stage === 2 ? 0.24 : 0.19;
            const rayAlpha = Math.min(0.85, rayBase * (0.40 + 0.60 * crackP + 0.45 * openP) * flickerBoost);
            const rayLen = maxR * (1.25 + 0.75 * openP);
            const spinSpeed = 0.28 * tempo;
            for (let i = 0; i < rayCount; i++) {
                const angle = (i * Math.PI * 2) / rayCount + elapsed * spinSpeed * (i % 2 === 0 ? 1 : -0.65);
                const spread = isRainbow ? 0.11 : stage >= 3 ? 0.095 : 0.08;
                const rayGrad = ctx.createRadialGradient(cx, cy, 8, cx, cy, rayLen);
                rayGrad.addColorStop(
                    0,
                    isRainbow
                        ? hslCss(i / rayCount + elapsed * 0.52, rayAlpha)
                        : (i % 2 === 0 ? primaryOf(rayAlpha) : secondaryOf(rayAlpha * 0.85)),
                );
                rayGrad.addColorStop(1, 'rgba(0,0,0,0)');
                ctx.fillStyle = rayGrad;
                ctx.beginPath();
                ctx.moveTo(cx, cy);
                ctx.lineTo(cx + Math.cos(angle - spread) * rayLen, cy + Math.sin(angle - spread) * rayLen);
                ctx.lineTo(cx + Math.cos(angle + spread) * rayLen, cy + Math.sin(angle + spread) * rayLen);
                ctx.closePath();
                ctx.fill();
            }
        }

        // 3. Towering Abyssal Sky Pillar pulsing faster with every tier upgrade
        if (p >= blueStart + 0.01) {
            const pillarGrow = Math.min(1, (p - blueStart) / 0.12);
            const tierWidth = isRainbow ? 56 : stage === 4 ? 48 : stage === 3 ? 41 : stage === 2 ? 35 : 28;
            const baseHalfW = tierWidth * pillarGrow * (0.90 + 0.16 * flickerWave) + 76 * openP;

            const outerGrad = ctx.createLinearGradient(cx - baseHalfW * 1.9, cy, cx + baseHalfW * 1.9, cy);
            outerGrad.addColorStop(0, 'rgba(0,0,0,0)');
            if (isRainbow) {
                outerGrad.addColorStop(0.35, hslCss(elapsed * 0.65, 0.36 * flickerBoost));
                outerGrad.addColorStop(0.65, hslCss(elapsed * 0.65 + 0.45, 0.36 * flickerBoost));
            } else {
                outerGrad.addColorStop(0.5, primaryOf(Math.min(0.85, (0.34 * pillarGrow + 0.22 * openP) * flickerBoost)));
            }
            outerGrad.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = outerGrad;
            ctx.fillRect(cx - baseHalfW * 1.9, 0, baseHalfW * 3.8, h);

            if (isRainbow) {
                const midGrad = ctx.createLinearGradient(cx, 0, cx, h);
                for (let s = 0; s <= 6; s++) {
                    midGrad.addColorStop(s / 6, hslCss(s / 6 - elapsed * 1.05, Math.min(0.95, (0.62 * pillarGrow + 0.25 * openP) * flickerBoost)));
                }
                ctx.fillStyle = midGrad;
                ctx.fillRect(cx - baseHalfW, 0, baseHalfW * 2, h);
            } else {
                const midGrad = ctx.createLinearGradient(cx - baseHalfW, cy, cx + baseHalfW, cy);
                midGrad.addColorStop(0, 'rgba(0,0,0,0)');
                midGrad.addColorStop(0.28, primaryOf(Math.min(0.95, 0.76 * pillarGrow * flickerBoost)));
                midGrad.addColorStop(0.5, secondaryOf(Math.min(0.98, 0.90 * pillarGrow * flickerBoost)));
                midGrad.addColorStop(0.72, primaryOf(Math.min(0.95, 0.76 * pillarGrow * flickerBoost)));
                midGrad.addColorStop(1, 'rgba(0,0,0,0)');
                ctx.fillStyle = midGrad;
                ctx.fillRect(cx - baseHalfW, 0, baseHalfW * 2, h);
            }

            const coreGrad = ctx.createLinearGradient(cx - baseHalfW * 0.36, cy, cx + baseHalfW * 0.36, cy);
            coreGrad.addColorStop(0, 'rgba(255,255,255,0)');
            coreGrad.addColorStop(0.5, `rgba(255,255,255,${Math.min(0.96, 0.88 * pillarGrow * flickerBoost).toFixed(3)})`);
            coreGrad.addColorStop(1, 'rgba(255,255,255,0)');
            ctx.fillStyle = coreGrad;
            ctx.fillRect(cx - baseHalfW * 0.36, 0, baseHalfW * 0.72, h);
        }

        // 4. Orbiting arcane sealing rings accelerating per rung
        const ringFade = Math.max(0, 1 - openP * 1.4);
        if (ringFade > 0.01) {
            for (let rIdx = 0; rIdx < 2; rIdx++) {
                const rx = (rIdx === 0 ? 116 : 88) * (1 - 0.12 * crackP + 0.32 * openP);
                const ry = rx * (rIdx === 0 ? 0.36 : 0.44);
                ctx.save();
                ctx.translate(cx, cy + 8);
                ctx.rotate((rIdx === 0 ? 0.26 : -0.34) + Math.sin(elapsed * 1.4 * tempo + rIdx) * 0.07);
                ctx.strokeStyle = isRainbow
                    ? hslCss(elapsed * 0.75 + rIdx * 0.45, 0.82 * ringFade)
                    : (rIdx === 0 ? primaryOf(0.76 * ringFade) : secondaryOf(0.72 * ringFade));
                ctx.lineWidth = rIdx === 0 ? 2.2 : 1.6;
                ctx.setLineDash(rIdx === 0 ? [12, 8] : [5, 7]);
                ctx.lineDashOffset = elapsed * tempo * (rIdx === 0 ? 58 : -76);
                ctx.beginPath();
                ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
                ctx.stroke();
                ctx.restore();
            }
        }

        // 5. Crackling lightning arcs for SSR (Red), UR (Gold), and SP (Rainbow)
        if (stage >= 3 && openP < 0.85) {
            const boltCount = isRainbow ? 6 : stage === 4 ? 5 : 4;
            const stepBucket = Math.floor(elapsed * (12 * tempo));
            ctx.setLineDash([]);
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            for (let b = 0; b < boltCount; b++) {
                const seed = (b + 1) * 37 + stepBucket * 13;
                const baseAngle = (b / boltCount) * Math.PI * 2 + Math.sin(seed) * 0.45;
                ctx.beginPath();
                ctx.moveTo(cx + jitterX, cy + jitterY);
                for (let seg = 1; seg <= 4; seg++) {
                    const dist = seg * (24 + 18 * crackP);
                    const perp = baseAngle + Math.PI * 0.5;
                    const zig = Math.sin(seed * 1.7 + seg * 3.1) * (10 + 8 * crackP);
                    ctx.lineTo(cx + Math.cos(baseAngle) * dist + Math.cos(perp) * zig, cy + Math.sin(baseAngle) * dist + Math.sin(perp) * zig);
                }
                ctx.strokeStyle = isRainbow
                    ? hslCss(b / boltCount + elapsed * 1.1, 0.92)
                    : stage === 4
                        ? 'rgba(255, 237, 140, 0.92)'
                        : 'rgba(255, 158, 143, 0.90)';
                ctx.lineWidth = 2.0;
                ctx.stroke();
            }
        }

        // 6. 3D Isometric Faceted Astral Reliquary Chest
        const chestAlpha = Math.max(0, 1 - openP * 1.55);
        if (chestAlpha > 0.01) {
            const bob = p < blueStart ? Math.sin(elapsed * 3.2) * 4 : 0;
            const bx = cx + jitterX;
            const by = cy + 12 + bob + jitterY;
            const cw = 52 * (1 + 0.08 * crackP + 0.16 * openP);
            const ch = 28 * (1 + 0.06 * crackP);
            const depth = 46;
            const lidLift = 10 * Math.pow(crackP, 1.6) + 52 * Math.pow(openP, 1.2);
            const trimStroke = stage === 0 ? `rgba(168, 189, 245, ${(0.65 * chestAlpha).toFixed(3)})` : primaryOf(0.92 * chestAlpha);

            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.moveTo(bx - cw, by);
            ctx.lineTo(bx, by + ch);
            ctx.lineTo(bx, by + ch + depth);
            ctx.lineTo(bx - cw, by + depth);
            ctx.closePath();
            ctx.fillStyle = `rgba(22, 28, 48, ${chestAlpha.toFixed(3)})`;
            ctx.fill();
            ctx.strokeStyle = trimStroke;
            ctx.lineWidth = 1.6;
            ctx.stroke();

            ctx.beginPath();
            ctx.moveTo(bx + cw, by);
            ctx.lineTo(bx, by + ch);
            ctx.lineTo(bx, by + ch + depth);
            ctx.lineTo(bx + cw, by + depth);
            ctx.closePath();
            ctx.fillStyle = `rgba(32, 41, 68, ${chestAlpha.toFixed(3)})`;
            ctx.fill();
            ctx.stroke();

            if (crackP > 0.02 || openP > 0.01) {
                ctx.beginPath();
                ctx.moveTo(bx - cw * 0.96, by - lidLift * 0.35);
                ctx.lineTo(bx, by + ch - lidLift * 0.25);
                ctx.lineTo(bx + cw * 0.96, by - lidLift * 0.35);
                ctx.lineTo(bx, by - ch * 0.85 - lidLift * 0.45);
                ctx.closePath();
                ctx.fillStyle = `rgba(255, 255, 255, ${(Math.min(1, 0.72 + 0.28 * crackP) * chestAlpha).toFixed(3)})`;
                ctx.fill();
                ctx.strokeStyle = primaryOf(0.95 * chestAlpha);
                ctx.lineWidth = 3.5;
                ctx.stroke();
            }

            const lidY = by - lidLift;
            ctx.beginPath();
            ctx.moveTo(bx, lidY - ch - 14);
            ctx.lineTo(bx + cw, lidY - 14);
            ctx.lineTo(bx, lidY + ch - 14);
            ctx.lineTo(bx - cw, lidY - 14);
            ctx.closePath();
            ctx.fillStyle = `rgba(48, 59, 92, ${chestAlpha.toFixed(3)})`;
            ctx.fill();
            ctx.strokeStyle = trimStroke;
            ctx.lineWidth = 1.8;
            ctx.stroke();

            ctx.beginPath();
            ctx.moveTo(bx - cw, lidY - 14);
            ctx.lineTo(bx, lidY + ch - 14);
            ctx.lineTo(bx, lidY + ch);
            ctx.lineTo(bx - cw, lidY);
            ctx.closePath();
            ctx.fillStyle = `rgba(36, 46, 74, ${chestAlpha.toFixed(3)})`;
            ctx.fill();
            ctx.lineWidth = 1.5;
            ctx.stroke();

            ctx.beginPath();
            ctx.moveTo(bx + cw, lidY - 14);
            ctx.lineTo(bx, lidY + ch - 14);
            ctx.lineTo(bx, lidY + ch);
            ctx.lineTo(bx + cw, lidY);
            ctx.closePath();
            ctx.fillStyle = `rgba(44, 56, 88, ${chestAlpha.toFixed(3)})`;
            ctx.fill();
            ctx.stroke();

            const lockY = by + ch + 4 - lidLift * 0.28;
            const lockR = 9 + 3 * crackP;
            ctx.beginPath();
            ctx.moveTo(bx, lockY - lockR);
            ctx.lineTo(bx + lockR * 0.78, lockY);
            ctx.lineTo(bx, lockY + lockR);
            ctx.lineTo(bx - lockR * 0.78, lockY);
            ctx.closePath();
            ctx.fillStyle = stage === 0 ? `rgba(255,255,255,${(0.85 * chestAlpha).toFixed(3)})` : primaryOf(chestAlpha);
            ctx.fill();
            ctx.strokeStyle = `rgba(255,255,255,${(0.95 * chestAlpha).toFixed(3)})`;
            ctx.lineWidth = 1.4;
            ctx.stroke();
        }

        // 7. Rising luminous energy shards accelerating with tier escalation
        for (let i = 0; i < sparkCount; i++) {
            const speed = (0.50 + (i % 5) * 0.16) * (0.72 + 0.38 * tempo);
            const localT = (elapsed * speed + ((i * 0.23) % 1)) % 1;
            const spreadX = Math.sin(i * 2.91) * (p < blueStart ? 96 : isRainbow ? 168 : 134);
            const sx = cx + spreadX * (0.45 + 0.55 * localT) + Math.sin(elapsed * 3 * tempo + i) * 10;
            const sy = cy + 68 - localT * (h * 0.88);
            const sparkR = (i % 4 === 0 ? 3.4 : 2.1) * Math.sin(localT * Math.PI);
            if (sparkR > 0.25) {
                const alpha = Math.sin(localT * Math.PI) * 0.94;
                ctx.fillStyle = isRainbow
                    ? hslCss(i * 0.13 + elapsed * 0.6, alpha)
                    : (i % 3 === 0 ? `rgba(255,255,255,${alpha.toFixed(3)})` : primaryOf(alpha));
                ctx.beginPath();
                ctx.moveTo(sx, sy - sparkR * 1.5);
                ctx.lineTo(sx + sparkR, sy);
                ctx.lineTo(sx, sy + sparkR * 1.5);
                ctx.lineTo(sx - sparkR, sy);
                ctx.closePath();
                ctx.fill();
            }
        }

        // 8. Sequential rung-escalation snap shockwaves + upgrade flash pulse
        ctx.setLineDash([]);
        for (let mIdx = 0; mIdx < marks.length; mIdx++) {
            const tMark = marks[mIdx];
            const wp = (p - tMark) / 0.11;
            if (wp > 0 && wp < 1) {
                const wr = maxR * (0.12 + 1.20 * wp);
                ctx.strokeStyle = isRainbow ? hslCss(elapsed * 0.7 + tMark, (1 - wp) * 0.92) : primaryOf((1 - wp) * 0.88);
                ctx.lineWidth = 3.4 * (1 - wp) + 0.8;
                ctx.beginPath();
                ctx.arc(cx, cy, wr, 0, Math.PI * 2);
                ctx.stroke();

                if (mIdx > 0 && wp < 0.45) {
                    const pulseAlpha = (1 - wp / 0.45) * 0.22;
                    ctx.fillStyle = primaryOf(pulseAlpha);
                    ctx.fillRect(0, 0, w, h);
                }
            }
        }

        // 9. Act 3 Climax: triple shockwave + starburst + tinted flash
        if (openP > 0.01) {
            for (let waveIdx = 0; waveIdx < 3; waveIdx++) {
                const wp = Math.max(0, Math.min(1, openP * 1.45 - waveIdx * 0.22));
                if (wp > 0) {
                    const wr = maxR * (0.14 + 1.32 * wp);
                    ctx.strokeStyle = isRainbow
                        ? hslCss(elapsed * 0.8 + waveIdx * 0.28, (1 - wp) * 0.92)
                        : (waveIdx === 0 ? `rgba(255,255,255,${((1 - wp) * 0.90).toFixed(3)})` : primaryOf((1 - wp) * 0.82));
                    ctx.lineWidth = 3.4 * (1 - wp) + 0.6;
                    ctx.beginPath();
                    ctx.arc(cx, cy, wr, 0, Math.PI * 2);
                    ctx.stroke();
                }
            }

            const flareLen = maxR * (0.55 + 1.45 * openP);
            const flareThin = 3 + 7.5 * openP;
            const hGrad = ctx.createLinearGradient(cx - flareLen, cy, cx + flareLen, cy);
            hGrad.addColorStop(0, 'rgba(255,255,255,0)');
            hGrad.addColorStop(0.35, primaryOf(0.95 * openP));
            hGrad.addColorStop(0.5, `rgba(255,255,255,${openP.toFixed(3)})`);
            hGrad.addColorStop(0.65, primaryOf(0.95 * openP));
            hGrad.addColorStop(1, 'rgba(255,255,255,0)');
            ctx.fillStyle = hGrad;
            ctx.fillRect(cx - flareLen, cy - flareThin / 2, flareLen * 2, flareThin);

            const vLen = flareLen * 0.85;
            const vGrad = ctx.createLinearGradient(cx, cy - vLen, cx, cy + vLen);
            vGrad.addColorStop(0, 'rgba(255,255,255,0)');
            vGrad.addColorStop(0.35, secondaryOf(0.92 * openP));
            vGrad.addColorStop(0.5, `rgba(255,255,255,${openP.toFixed(3)})`);
            vGrad.addColorStop(0.65, secondaryOf(0.92 * openP));
            vGrad.addColorStop(1, 'rgba(255,255,255,0)');
            ctx.fillStyle = vGrad;
            ctx.fillRect(cx - flareThin / 2, cy - vLen, flareThin, vLen * 2);

            const sunR = 26 + 95 * Math.pow(openP, 1.4);
            const sunGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, sunR);
            sunGrad.addColorStop(0, 'rgba(255,255,255,1)');
            sunGrad.addColorStop(0.38, secondaryOf(0.95));
            sunGrad.addColorStop(0.75, primaryOf(0.45));
            sunGrad.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = sunGrad;
            ctx.beginPath();
            ctx.arc(cx, cy, sunR, 0, Math.PI * 2);
            ctx.fill();
        }

        // Climax tinted veil right before reveal
        if (p > 0.88) {
            const peak = tier === 'rainbow' ? 0.94 : tier === 'gold' ? 0.90 : tier === 'red' ? 0.86 : tier === 'purple' ? 0.82 : 0.78;
            const flashAlpha = Math.min(1, (p - 0.88) / 0.12) * peak;
            if (tier === 'rainbow') {
                const fg = ctx.createLinearGradient(0, 0, w, h);
                fg.addColorStop(0, `rgba(255, 108, 158, ${flashAlpha.toFixed(3)})`);
                fg.addColorStop(0.35, `rgba(255, 224, 96, ${flashAlpha.toFixed(3)})`);
                fg.addColorStop(0.55, `rgba(255, 255, 255, ${flashAlpha.toFixed(3)})`);
                fg.addColorStop(0.78, `rgba(88, 245, 224, ${flashAlpha.toFixed(3)})`);
                fg.addColorStop(1, `rgba(164, 118, 255, ${flashAlpha.toFixed(3)})`);
                ctx.fillStyle = fg;
            } else if (tier === 'gold') {
                ctx.fillStyle = `rgba(255, 232, 130, ${flashAlpha.toFixed(3)})`;
            } else if (tier === 'red') {
                ctx.fillStyle = `rgba(255, 128, 128, ${flashAlpha.toFixed(3)})`;
            } else if (tier === 'purple') {
                ctx.fillStyle = `rgba(210, 158, 255, ${flashAlpha.toFixed(3)})`;
            } else {
                ctx.fillStyle = `rgba(165, 228, 255, ${flashAlpha.toFixed(3)})`;
            }
            ctx.fillRect(0, 0, w, h);
        }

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
        session.backdrop.dataset.animatedBg = 'false';
    } else if (phase.kind === 'converging') {
        // Neutral mystery aura — never reveal rarity color during convergence animation!
        session.backdrop.dataset.rarity = 'mystery';
        session.backdrop.dataset.animatedBg = 'false';
    } else {
        const safeIdx = Math.min(Math.max(0, phase.selectedIndex), Math.max(0, phase.records.length - 1));
        const activeRarity = phase.records[safeIdx].rarity;
        session.backdrop.dataset.rarity = activeRarity;
        session.backdrop.dataset.animatedBg = compareCollectibleRarity(activeRarity, 'SSR') >= 0 ? 'true' : 'false';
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
        const singleCost = ticketCost(controller.snapshot.state, 1);
        const isStarterFreeDraw = !isReadOnly && tickets >= singleCost && controller.snapshot.state.stats.totalDraws === 0;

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
        drawBtn.disabled = session.drawing || isReadOnly || tickets < singleCost;
        if (session.drawing) {
            drawBtn.setAttribute('aria-busy', 'true');
        }
        actions.append(drawBtn);

        const tenCost = ticketCost(controller.snapshot.state, 10);
        if (tickets >= tenCost) {
            const tenBtn = btn(
                tenCost === 9 ? '十连祈愿（含免费首抽）' : '十连祈愿',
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
        stage.dataset.tier = phase.tier;
        const canvas = document.createElement('canvas');
        canvas.className = 'gacha-converge-canvas';
        canvas.width = 460;
        canvas.height = 310;
        stage.append(canvas);

        const title = el('h2', phase.count > 1 ? '十连星穹秘匣降临…' : '星穹秘匣降临…', 'gacha-modal-title gacha-ceremony-title');
        title.id = 'gacha-modal-title';
        title.dataset.stage = 'sealed';
        const mysteryLabel = el(
            'p',
            '封印正在松动，静候灵光破壳',
            'gacha-burst-label gacha-mystery-label',
        );

        const skipBtn = btn(
            '跳过动画',
            () => {
                if (controller.destroyed || controller.modal !== session || session.phase.kind !== 'converging') return;
                if (session.convergenceTimer !== null) {
                    clearTimeout(session.convergenceTimer);
                    session.convergenceTimer = null;
                }
                if (session.convergenceRafId !== null) {
                    cancelAnimationFrame(session.convergenceRafId);
                    session.convergenceRafId = null;
                }
                releaseGalleryMask(controller);
                session.phase = {
                    kind: 'revealed',
                    records: phase.records,
                    newThemeIds: phase.newThemeIds,
                    selectedIndex: phase.selectedIndex,
                };
                session.render();
            },
            'gacha-skip-btn',
        );

        fragment.append(stage, title, mysteryLabel, skipBtn);
        body.replaceChildren(fragment);
        const durationMs = controller.options.convergenceMs ?? ceremonyDurationMs(phase.tier);
        startConvergenceCanvasAnimation(canvas, title, mysteryLabel, session, phase.count, phase.tier, phase.startedAt, durationMs);
        return;
    }

    // Revealed phase (1-pull or 10-pull)
    const safeIdx = Math.min(Math.max(0, phase.selectedIndex), Math.max(0, phase.records.length - 1));
    const activeRecord = phase.records[safeIdx];
    const spec = collectibleSpec(activeRecord.themeId);
    const isAlreadyEquipped = !isReadOnly && controller.snapshot.effectiveEquippedThemeId === activeRecord.themeId;

    const panel = el('div', undefined, 'gacha-reveal-panel');

    if (phase.records.length === 1) {
        const isNewSingle = phase.newThemeIds.has(spec.id);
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

        const artStage = el('div', undefined, 'gacha-reveal-art-stage');
        artStage.dataset.rarity = spec.rarity;
        artStage.append(createThemeArtwork(spec, 'gacha-reveal-art'));
        const cornerBadge = isNewSingle
            ? el('span', 'NEW', 'gacha-new-badge gacha-art-corner-badge')
            : el('span', '已拥有', 'gacha-owned-badge gacha-art-corner-badge');
        cornerBadge.dataset.badge = isNewSingle ? 'new' : 'owned';
        artStage.append(cornerBadge);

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

            const artWrap = el('div', undefined, 'gacha-multi-card-art-wrap');
            artWrap.append(createThemeArtwork(recSpec, 'gacha-multi-card-art'));
            const cardBadge = showNew
                ? el('span', 'NEW', 'gacha-new-badge gacha-multi-art-badge')
                : el('span', '已拥有', 'gacha-owned-badge gacha-multi-art-badge');
            cardBadge.dataset.badge = showNew ? 'new' : 'owned';
            artWrap.append(cardBadge);

            const cardName = el('span', recSpec.displayName, 'gacha-multi-card-name');
            cardBtn.append(topRow, artWrap, cardName);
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

        // Freeze the background gallery while the draw & opening animation play so results aren't spoiled behind the modal.
        const willAnimate = !prefersReducedMotion() && (controller.options.convergenceMs === undefined || controller.options.convergenceMs > 0);
        if (willAnimate) {
            controller.maskedGallerySnapshot = structuredClone(controller.snapshot);
        }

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

        if (controller.destroyed || controller.modal !== session) {
            controller.maskedGallerySnapshot = null;
            return;
        }

        const newThemeIds = new Set<CollectibleThemeId>(
            records.map(r => r.themeId).filter(id => !previouslyOwned.has(id)),
        );
        let bestIndex = 0;
        for (let i = 1; i < records.length; i++) {
            if (compareCollectibleRarity(records[i].rarity, records[bestIndex].rarity) > 0) {
                bestIndex = i;
            }
        }

        const tier = ceremonyLightTierFor(records[bestIndex].rarity);
        const durationMs = controller.options.convergenceMs ?? ceremonyDurationMs(tier);
        if (prefersReducedMotion() || durationMs <= 0) {
            controller.maskedGallerySnapshot = null;
            applyNewSnapshot(controller, nextSnapshot);
            if (controller.destroyed || controller.modal !== session) return;
            session.drawing = false;
            session.phase = { kind: 'revealed', records, newThemeIds, selectedIndex: bestIndex };
            session.render();
            return;
        }

        // Keep authoritative snapshot updated internally, but hold background gallery behind maskedGallerySnapshot until reveal.
        controller.snapshot = nextSnapshot;
        session.drawing = false;
        session.phase = {
            kind: 'converging',
            count,
            tier,
            startedAt: performance.now(),
            records,
            newThemeIds,
            selectedIndex: bestIndex,
        };
        session.render();

        session.convergenceTimer = setTimeout(() => {
            session.convergenceTimer = null;
            if (controller.destroyed || controller.modal !== session) return;
            releaseGalleryMask(controller);
            session.phase = { kind: 'revealed', records, newThemeIds, selectedIndex: bestIndex };
            session.render();
        }, durationMs);
    } catch (error) {
        if (controller.destroyed || controller.modal !== session) {
            controller.maskedGallerySnapshot = null;
            return;
        }
        releaseGalleryMask(controller);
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
