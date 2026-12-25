import {
    clamp,
    MASCOT_ANIMATION_NAMES,
    MASCOT_CHAR_BASE_SIZE,
    MASCOT_POSES,
    MascotStateMachine,
    resolveMascotSpriteUrl,
    type MascotPack,
    type MascotParticleSpec,
    type MascotQuickAction,
    type MascotSnapshot,
} from '../shared/mascot';
import type { ViewState } from '../shared/contracts';

interface SpringAxis {
    value: number;
    velocity: number;
}

const MENU_SHOW_DELAY_MS = 150;
const MENU_HIDE_DELAY_MS = 650;
const MENU_FEEDBACK_HOLD_MS = 680;
const IDLE_CADENCE_MS = 75; // ~13.3 Hz low-CPU cadence for relaxed stand/sleepy/edge-peek idle

function stepSpring(axis: SpringAxis, target: number, dtSec: number, stiffness: number, damping: number): number {
    const dt = Math.min(dtSec, 0.04);
    const force = (target - axis.value) * stiffness;
    axis.velocity = (axis.velocity + force * dt) * Math.exp(-damping * dt);
    axis.value += axis.velocity * dt;
    if (Math.abs(target - axis.value) < 0.001 && Math.abs(axis.velocity) < 0.001) {
        axis.value = target;
        axis.velocity = 0;
    }
    return axis.value;
}

const stage = document.querySelector<HTMLElement>('#mascot-stage')!;
const spriteWrap = document.querySelector<HTMLElement>('#mascot-sprite-wrap')!;
const spriteImg = document.querySelector<HTMLImageElement>('#mascot-img')!;
const menuEl = document.querySelector<HTMLElement>('#mascot-menu')!;
const bubbleHeader = document.querySelector<HTMLElement>('#mascot-bubble-header');
const sleepBtn = menuEl.querySelector<HTMLButtonElement>('[data-action="toggle_sleep"]');
const particleLayer = document.querySelector<HTMLElement>('#mascot-particles')!;

const stateMachine = new MascotStateMachine();
const preloadedImages = new Map<string, HTMLImageElement>();

let viewState: ViewState | null = null;
let mascotSnapshot: MascotSnapshot | null = null;
let loadedPackSha = '';
let currentSpriteUrl = '';
let rafId = 0;
let idleTimer = 0;
let lastFrameAt = 0;
let clockElapsedMs = 0;
let lastSentOffsetX = 0;
let lastSentOffsetY = 0;
let lastMode = stateMachine.currentMode;

// Hover speech-bubble menu state
let spriteHovered = false;
let menuHovered = false;
let menuShowTimer = 0;
let menuHideTimer = 0;
let menuCollapseTimer = 0;
let bubbleFeedbackTimer = 0;
let bubbleFeedbackText: string | null = null;
let edgeRestoreSentAt = 0;

const springX: SpringAxis = { value: 0, velocity: 0 };
const springY: SpringAxis = { value: 0, velocity: 0 };
const springRot: SpringAxis = { value: 0, velocity: 0 };
const springSX: SpringAxis = { value: 1, velocity: 0 };
const springSY: SpringAxis = { value: 1, velocity: 0 };

function snapSprings(x: number, y: number, rot: number, sx: number, sy: number): void {
    springX.value = x;
    springY.value = y;
    springRot.value = rot;
    springSX.value = sx;
    springSY.value = sy;
    springX.velocity = 0;
    springY.velocity = 0;
    springRot.velocity = 0;
    springSX.velocity = 0;
    springSY.velocity = 0;
}

function clearMenuTimers(): void {
    if (menuShowTimer) {
        window.clearTimeout(menuShowTimer);
        menuShowTimer = 0;
    }
    if (menuHideTimer) {
        window.clearTimeout(menuHideTimer);
        menuHideTimer = 0;
    }
    if (menuCollapseTimer) {
        window.clearTimeout(menuCollapseTimer);
        menuCollapseTimer = 0;
    }
}

function clearBubbleFeedback(): void {
    if (bubbleFeedbackTimer) {
        window.clearTimeout(bubbleFeedbackTimer);
        bubbleFeedbackTimer = 0;
    }
    bubbleFeedbackText = null;
}

function defaultHeaderText(mode: string): string {
    return mode === 'sleepy' ? '「呼噜…叫醒我？💤」' : '「来一起玩呀 ✨」';
}

function actionFeedbackText(action: MascotQuickAction, wasSleeping: boolean): string {
    switch (action) {
        case 'dribble':
            return '「看我的运球！🏀」';
        case 'dance':
            return '「转圈跳舞咯~ 💃」';
        case 'toss':
            return '「接稳啦！🤹」';
        case 'head_balance':
            return '「稳稳顶住！🍊」';
        case 'poke':
        case 'poke_giggle':
            return '「嘿嘿好痒呀 💕」';
        case 'toggle_sleep':
        case 'sleep_toggle':
            return wasSleeping ? '「早安精神满满！☀️」' : '「晚安呼噜噜… 💤」';
    }
}

function syncBubbleHeader(mode: string): void {
    if (!bubbleHeader) return;
    const text = bubbleFeedbackText ?? defaultHeaderText(mode);
    if (bubbleHeader.textContent !== text) {
        bubbleHeader.textContent = text;
    }
}

function canOpenMenu(): boolean {
    if (!mascotSnapshot?.enabled || !mascotSnapshot.pack) return false;
    if (stateMachine.edgePeekSide !== null) return false;
    if (activePointer || viewState?.interactionActive) return false;
    const mode = stateMachine.currentMode;
    if (mode === 'chase' || mode === 'edge_peek' || mode === 'drag') return false;
    return true;
}

function openMenu(): void {
    if (!canOpenMenu()) return;
    if (menuCollapseTimer) {
        window.clearTimeout(menuCollapseTimer);
        menuCollapseTimer = 0;
    }
    syncBubbleHeader(stateMachine.currentMode);
    if (menuEl.hidden) {
        menuEl.hidden = false;
        // Force style flush so spring pop-in animates cleanly from closed state.
        void menuEl.offsetWidth;
    }
    menuEl.dataset.open = 'true';
}

function closeMenu(immediate = false): void {
    clearMenuTimers();
    clearBubbleFeedback();
    menuEl.dataset.open = 'false';
    if (immediate || viewState?.reducedMotion) {
        menuEl.hidden = true;
        return;
    }
    menuCollapseTimer = window.setTimeout(() => {
        menuCollapseTimer = 0;
        if (menuEl.dataset.open !== 'true') {
            menuEl.hidden = true;
        }
    }, 220);
}

function scheduleMenuShow(): void {
    if (!canOpenMenu()) return;
    if (menuHideTimer) {
        window.clearTimeout(menuHideTimer);
        menuHideTimer = 0;
    }
    if (!menuEl.hidden && menuEl.dataset.open === 'true') return;
    if (menuShowTimer) return;
    menuShowTimer = window.setTimeout(() => {
        menuShowTimer = 0;
        if (spriteHovered && canOpenMenu()) {
            openMenu();
        }
    }, MENU_SHOW_DELAY_MS);
}

function scheduleMenuHide(delayMs = MENU_HIDE_DELAY_MS): void {
    if (menuShowTimer) {
        window.clearTimeout(menuShowTimer);
        menuShowTimer = 0;
    }
    if (spriteHovered || menuHovered) return;
    if (menuEl.hidden) return;
    if (menuHideTimer) window.clearTimeout(menuHideTimer);
    menuHideTimer = window.setTimeout(() => {
        menuHideTimer = 0;
        if (!spriteHovered && !menuHovered) {
            closeMenu(false);
        }
    }, delayMs);
}

function preloadImageUrl(url: string): void {
    if (!url || preloadedImages.has(url)) return;
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    preloadedImages.set(url, img);
}

function preloadPackAssets(pack: MascotPack | null): void {
    const sha = pack?.sha256 ?? '';
    if (sha === loadedPackSha) return;
    loadedPackSha = sha;
    preloadedImages.clear();
    if (!pack) return;
    for (const pose of MASCOT_POSES) {
        const url = pack.poses[pose];
        if (url) preloadImageUrl(url);
    }
    if (pack.animations) {
        for (const name of MASCOT_ANIMATION_NAMES) {
            const clip = pack.animations[name];
            if (!clip) continue;
            for (const frameUrl of clip.frames) {
                preloadImageUrl(frameUrl);
            }
        }
    }
}

function spawnParticle(spec: MascotParticleSpec): void {
    if (viewState?.reducedMotion) return;
    while (particleLayer.childElementCount >= 14) {
        particleLayer.firstElementChild?.remove();
    }
    const el = document.createElement('span');
    el.className = 'mascot-particle';
    el.dataset.kind = spec.kind;
    el.textContent = spec.symbol;
    const drift = Math.round((Math.random() - 0.5) * 22);
    el.style.setProperty('--px', `${Math.round(spec.offsetX)}px`);
    el.style.setProperty('--py', `${Math.round(spec.offsetY)}px`);
    el.style.setProperty('--drift', `${drift}px`);
    const cleanup = () => el.remove();
    el.addEventListener('animationend', cleanup, { once: true });
    window.setTimeout(cleanup, 2500);
    particleLayer.append(el);
}

function pushCubeOffset(dx: number, dy: number): void {
    const rx = Math.round(dx);
    const ry = Math.round(dy);
    if (rx === lastSentOffsetX && ry === lastSentOffsetY) return;
    lastSentOffsetX = rx;
    lastSentOffsetY = ry;
    void window.tcube.setMascotCubeOffset({ dx: rx, dy: ry }).catch(() => undefined);
}

function isRenderable(): boolean {
    const pack = mascotSnapshot?.enabled ? mascotSnapshot.pack : null;
    if (!pack || document.hidden) return false;
    return Boolean(viewState?.visible || stateMachine.edgePeekSide !== null);
}

function syncEnvironment(): void {
    if (!viewState) return;
    const cubeScale = clamp(viewState.configuration?.scale ?? 1, 0.65, 1.6);
    const defaultScale = clamp(mascotSnapshot?.pack?.layout?.defaultScale ?? 1, 0.5, 2);
    const charSize = Math.max(76, Math.round(MASCOT_CHAR_BASE_SIZE * cubeScale * defaultScale));
    stage.style.setProperty('--mascot-char-size', `${charSize}px`);
    stateMachine.setEnvironment({
        hovered: viewState.hovered,
        reducedMotion: viewState.reducedMotion,
        idlePowerSaving: viewState.idlePowerSaving === true,
        visible: isRenderable(),
        interactionActive: viewState.interactionActive,
    });
    if (!canOpenMenu()) {
        closeMenu(true);
    }
}

function isSpringsSettled(
    tx: number,
    ty: number,
    trot: number,
    tsx: number,
    tsy: number,
): boolean {
    return (
        Math.abs(springX.value - tx) < 0.05 &&
        Math.abs(springY.value - ty) < 0.05 &&
        Math.abs(springRot.value - trot) < 0.05 &&
        Math.abs(springSX.value - tsx) < 0.002 &&
        Math.abs(springSY.value - tsy) < 0.002 &&
        Math.abs(springX.velocity) < 0.05 &&
        Math.abs(springY.velocity) < 0.05 &&
        Math.abs(springRot.velocity) < 0.05
    );
}

function cancelScheduledLoop(): void {
    if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
    }
    if (idleTimer) {
        window.clearTimeout(idleTimer);
        idleTimer = 0;
    }
}

function renderFrame(now: number): void {
    rafId = 0;
    idleTimer = 0;
    const pack = mascotSnapshot?.enabled ? mascotSnapshot.pack : null;
    if (!pack || !isRenderable()) {
        spriteImg.hidden = true;
        closeMenu(true);
        pushCubeOffset(0, 0);
        lastFrameAt = 0;
        return;
    }

    const dtMs = lastFrameAt ? Math.min(250, Math.max(0, now - lastFrameAt)) : 16;
    lastFrameAt = now;
    clockElapsedMs += dtMs;
    const frame = stateMachine.step(dtMs);

    if (frame.mode !== lastMode) {
        if (frame.mode === 'edge_peek' || lastMode === 'edge_peek') {
            snapSprings(frame.translateX, frame.translateY, frame.rotateDeg, frame.scaleX, frame.scaleY);
        }
        if (frame.mode === 'chase' || frame.mode === 'edge_peek' || frame.mode === 'drag') {
            closeMenu(true);
        }
        lastMode = frame.mode;
    }

    const nextUrl = resolveMascotSpriteUrl(pack, frame, clockElapsedMs, Boolean(viewState?.reducedMotion));
    if (nextUrl) {
        spriteImg.hidden = false;
        if (nextUrl !== currentSpriteUrl) {
            currentSpriteUrl = nextUrl;
            spriteImg.src = nextUrl;
        }
    } else {
        spriteImg.hidden = true;
    }

    stage.dataset.mode = frame.mode;
    stage.dataset.blush = frame.blush ? 'true' : 'false';
    stage.dataset.listening = frame.listeningAura ? 'true' : 'false';
    syncBubbleHeader(frame.mode);

    if (sleepBtn) {
        const label = frame.mode === 'sleepy' ? '☀️ 叫醒我' : '💤 哄睡觉';
        if (sleepBtn.textContent !== label) sleepBtn.textContent = label;
    }

    const hasAnimations = Boolean(pack.animations && Object.keys(pack.animations).length > 0);
    // Keep procedural squash/stretch subtle on top of multi-frame sprites so crisp 2D art stays distortion-free.
    const targetScaleX =
        hasAnimations && frame.mode === 'stand'
            ? 1 + (frame.scaleX - 1) * 0.65
            : frame.scaleX;
    const targetScaleY =
        hasAnimations && frame.mode === 'stand'
            ? 1 + (frame.scaleY - 1) * 0.65
            : frame.scaleY;
    const targetRot =
        hasAnimations && frame.mode === 'stand'
            ? frame.rotateDeg * 0.65
            : frame.rotateDeg;

    if (viewState?.reducedMotion) {
        snapSprings(frame.translateX, frame.translateY, targetRot, targetScaleX, targetScaleY);
        spriteWrap.style.transform = `translate3d(${frame.translateX.toFixed(2)}px, ${frame.translateY.toFixed(2)}px, 0px) rotate(${targetRot.toFixed(2)}deg) scale(${targetScaleX.toFixed(4)}, ${targetScaleY.toFixed(4)})`;
        pushCubeOffset(0, 0);
    } else {
        // Flip horizontal mirror cleanly without squishing to 0 width during chase/dribble/stroll.
        if (
            frame.mode !== 'dance' &&
            Math.sign(targetScaleX) !== 0 &&
            Math.sign(springSX.value) !== Math.sign(targetScaleX)
        ) {
            springSX.value = Math.sign(targetScaleX) * Math.max(0.94, Math.abs(springSX.value));
            springSX.velocity = 0;
        }

        const dtSec = dtMs / 1000;
        const fastSpring =
            frame.mode === 'dribble' ||
            frame.mode === 'dance' ||
            frame.mode === 'chase' ||
            frame.mode === 'stroll';
        const stiffness = fastSpring ? 340 : 220;
        const damping = fastSpring ? 22 : 18;
        const x = stepSpring(springX, frame.translateX, dtSec, stiffness, damping);
        const y = stepSpring(springY, frame.translateY, dtSec, stiffness + 20, damping + 1);
        const rot = stepSpring(springRot, targetRot, dtSec, fastSpring ? 280 : 190, fastSpring ? 20 : 16);
        const sx = stepSpring(springSX, targetScaleX, dtSec, fastSpring ? 380 : 260, fastSpring ? 24 : 20);
        const sy = stepSpring(springSY, targetScaleY, dtSec, fastSpring ? 360 : 260, fastSpring ? 24 : 20);
        spriteWrap.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0px) rotate(${rot.toFixed(2)}deg) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
        pushCubeOffset(frame.cubeOffsetX, frame.cubeOffsetY);
    }

    for (const particle of frame.particles) {
        spawnParticle(particle);
    }

    const settled = isSpringsSettled(
        frame.translateX,
        frame.translateY,
        targetRot,
        targetScaleX,
        targetScaleY,
    );

    if (viewState?.reducedMotion) {
        idleTimer = window.setTimeout(() => requestTick(), 1000);
        return;
    }

    if (viewState?.idlePowerSaving && !frame.active && settled) {
        lastFrameAt = 0;
        return;
    }

    if (
        frame.mode === 'dribble' ||
        frame.mode === 'dance' ||
        frame.mode === 'chase' ||
        frame.mode === 'stroll' ||
        frame.mode === 'toss' ||
        frame.mode === 'head_balance' ||
        frame.mode === 'drag' ||
        frame.mode === 'poke_giggle' ||
        frame.mode === 'spin_react' ||
        frame.mode === 'voice_cheer' ||
        !settled
    ) {
        rafId = window.requestAnimationFrame(renderFrame);
    } else {
        // Low-CPU ~13.3 Hz timer cadence for relaxed stand/sleepy/edge-peek idle (no 60fps RAF spin).
        idleTimer = window.setTimeout(() => renderFrame(performance.now()), IDLE_CADENCE_MS);
    }
}

function requestTick(): void {
    if (rafId || idleTimer) return;
    if (!isRenderable()) return;
    rafId = window.requestAnimationFrame(renderFrame);
}

let activePointer: { button: 0 | 2; id: Promise<number>; ended: boolean } | null = null;

spriteImg.addEventListener('contextmenu', event => event.preventDefault());
menuEl.addEventListener('contextmenu', event => event.preventDefault());

spriteImg.addEventListener('pointerenter', () => {
    if (stateMachine.edgePeekSide !== null) {
        const now = Date.now();
        if (now - edgeRestoreSentAt > 250) {
            edgeRestoreSentAt = now;
            void window.tcube.restoreFromMascotEdgePeek?.().catch(() => undefined);
        }
        return;
    }
    spriteHovered = true;
    scheduleMenuShow();
});

spriteImg.addEventListener('pointerleave', () => {
    spriteHovered = false;
    scheduleMenuHide();
});

menuEl.addEventListener('pointerenter', () => {
    menuHovered = true;
    if (menuHideTimer) {
        window.clearTimeout(menuHideTimer);
        menuHideTimer = 0;
    }
});

menuEl.addEventListener('pointerleave', () => {
    menuHovered = false;
    scheduleMenuHide();
});

menuEl.addEventListener('pointerdown', event => {
    event.stopPropagation();
});

menuEl.addEventListener('click', event => {
    const btn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('.mascot-menu-btn');
    if (!btn) return;
    const action = btn.dataset.action as MascotQuickAction | undefined;
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    const wasSleeping = stateMachine.currentMode === 'sleepy';
    stateMachine.triggerAction(action);
    clearBubbleFeedback();
    bubbleFeedbackText = actionFeedbackText(action, wasSleeping);
    syncBubbleHeader(stateMachine.currentMode);
    bubbleFeedbackTimer = window.setTimeout(() => {
        bubbleFeedbackTimer = 0;
        bubbleFeedbackText = null;
        if (!spriteHovered && !menuHovered) {
            closeMenu(false);
        } else {
            syncBubbleHeader(stateMachine.currentMode);
        }
    }, MENU_FEEDBACK_HOLD_MS);
    spriteHovered = false;
    menuHovered = false;
    requestTick();
});

spriteImg.addEventListener('pointerdown', event => {
    if (stateMachine.edgePeekSide !== null) {
        event.preventDefault();
        void window.tcube.restoreFromMascotEdgePeek?.().catch(() => undefined);
        return;
    }
    if (event.button !== 0 && event.button !== 2) return;
    if (activePointer && !viewState?.interactionActive) activePointer = null;
    if (activePointer) return;
    event.preventDefault();
    closeMenu(true);
    spriteImg.setPointerCapture(event.pointerId);
    const button = event.button as 0 | 2;
    activePointer = { button, id: window.tcube.beginMascotPointer(button), ended: false };
    requestTick();
});

function finishPointer(event: PointerEvent): void {
    const gesture = activePointer;
    if (!gesture || gesture.ended) return;
    gesture.ended = true;
    activePointer = null;
    void gesture.id
        .then(gestureId =>
            window.tcube.endMascotPointer({
                gestureId,
                button: gesture.button,
                cancelled: event.type !== 'pointerup',
            }),
        )
        .catch(() => undefined);
}

spriteImg.addEventListener('pointerup', finishPointer);
spriteImg.addEventListener('pointercancel', finishPointer);
spriteImg.addEventListener('lostpointercapture', finishPointer);

document.addEventListener('visibilitychange', () => {
    syncEnvironment();
    if (document.hidden) {
        closeMenu(true);
        cancelScheduledLoop();
        pushCubeOffset(0, 0);
    } else {
        requestTick();
    }
});

window.addEventListener('pagehide', () => {
    closeMenu(true);
    cancelScheduledLoop();
    pushCubeOffset(0, 0);
});

window.tcube.onState(nextState => {
    viewState = nextState;
    syncEnvironment();
    requestTick();
});

window.tcube.onMascotSnapshot(nextSnapshot => {
    mascotSnapshot = nextSnapshot;
    preloadPackAssets(nextSnapshot.pack);
    syncEnvironment();
    if (!nextSnapshot.enabled || !nextSnapshot.pack) {
        closeMenu(true);
        cancelScheduledLoop();
        spriteImg.hidden = true;
        pushCubeOffset(0, 0);
        return;
    }
    requestTick();
});

window.tcube.onMascotInteraction(event => {
    if (event.type === 'menu-side') {
        stage.dataset.menuSide = event.side;
        return;
    }
    if (event.type === 'edge-peek') {
        if (event.edge) {
            closeMenu(true);
        }
        stateMachine.handleEvent(event);
        syncEnvironment();
        requestTick();
        return;
    }
    if (event.type === 'chase' && event.active) {
        closeMenu(true);
    }
    stateMachine.handleEvent(event);
    requestTick();
});

void Promise.all([
    window.tcube.getSnapshot(),
    window.tcube.getMascotSnapshot(),
])
    .then(([snap, mascot]) => {
        viewState = snap.state;
        mascotSnapshot = mascot;
        preloadPackAssets(mascot.pack);
        syncEnvironment();
        requestTick();
    })
    .catch(() => undefined);
