import {
    MASCOT_POSES,
    MascotStateMachine,
    resolveMascotPoseUrl,
    type MascotPack,
    type MascotParticleSpec,
    type MascotPose,
    type MascotSnapshot,
} from '../shared/mascot';
import type { ViewState } from '../shared/contracts';

interface SpringAxis {
    value: number;
    velocity: number;
}

function stepSpring(axis: SpringAxis, target: number, dtSec: number, stiffness: number, damping: number): number {
    const dt = Math.min(dtSec, 0.05);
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
const particleLayer = document.querySelector<HTMLElement>('#mascot-particles')!;

const stateMachine = new MascotStateMachine();
const preloadedImages = new Map<MascotPose, HTMLImageElement>();

let viewState: ViewState | null = null;
let mascotSnapshot: MascotSnapshot | null = null;
let loadedPackSha = '';
let currentPoseUrl = '';
let rafId = 0;
let idleTimer = 0;
let lastFrameAt = 0;
let lastSentOffsetX = 0;
let lastSentOffsetY = 0;

const springX: SpringAxis = { value: 0, velocity: 0 };
const springY: SpringAxis = { value: 0, velocity: 0 };
const springRot: SpringAxis = { value: 0, velocity: 0 };
const springSX: SpringAxis = { value: 1, velocity: 0 };
const springSY: SpringAxis = { value: 1, velocity: 0 };

function preloadPackPoses(pack: MascotPack | null): void {
    const sha = pack?.sha256 ?? '';
    if (sha === loadedPackSha) return;
    loadedPackSha = sha;
    preloadedImages.clear();
    if (!pack) return;
    for (const pose of MASCOT_POSES) {
        const url = pack.poses[pose];
        if (!url) continue;
        const img = new Image();
        img.src = url;
        preloadedImages.set(pose, img);
    }
}

function spawnParticle(spec: MascotParticleSpec): void {
    if (viewState?.reducedMotion) return;
    while (particleLayer.childElementCount >= 12) {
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

function syncEnvironment(): void {
    if (!viewState) return;
    stateMachine.setEnvironment({
        hovered: viewState.hovered,
        reducedMotion: viewState.reducedMotion,
        idlePowerSaving: viewState.idlePowerSaving === true,
        visible: viewState.visible && !document.hidden && Boolean(mascotSnapshot?.enabled && mascotSnapshot?.pack),
        interactionActive: viewState.interactionActive,
    });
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
    if (!pack || !viewState?.visible || document.hidden) {
        spriteImg.hidden = true;
        pushCubeOffset(0, 0);
        lastFrameAt = 0;
        return;
    }

    const dtMs = lastFrameAt ? Math.min(250, Math.max(0, now - lastFrameAt)) : 16;
    lastFrameAt = now;
    const frame = stateMachine.step(dtMs);

    const nextUrl = resolveMascotPoseUrl(pack, frame.pose);
    if (nextUrl) {
        spriteImg.hidden = false;
        if (nextUrl !== currentPoseUrl) {
            currentPoseUrl = nextUrl;
            spriteImg.src = nextUrl;
        }
    } else {
        spriteImg.hidden = true;
    }

    stage.dataset.mode = frame.mode;
    stage.dataset.blush = frame.blush ? 'true' : 'false';
    stage.dataset.listening = frame.listeningAura ? 'true' : 'false';

    if (viewState.reducedMotion) {
        springX.value = 0;
        springY.value = 0;
        springRot.value = 0;
        springSX.value = 1;
        springSY.value = 1;
        springX.velocity = springY.velocity = springRot.velocity = springSX.velocity = springSY.velocity = 0;
        spriteWrap.style.transform = 'translate3d(0px, 0px, 0px) rotate(0deg) scale(1, 1)';
        pushCubeOffset(0, 0);
    } else {
        const dtSec = dtMs / 1000;
        const x = stepSpring(springX, frame.translateX, dtSec, 220, 18);
        const y = stepSpring(springY, frame.translateY, dtSec, 240, 19);
        const rot = stepSpring(springRot, frame.rotateDeg, dtSec, 190, 16);
        const sx = stepSpring(springSX, frame.scaleX, dtSec, 260, 20);
        const sy = stepSpring(springSY, frame.scaleY, dtSec, 260, 20);
        spriteWrap.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0px) rotate(${rot.toFixed(2)}deg) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
        pushCubeOffset(frame.cubeOffsetX, frame.cubeOffsetY);
    }

    for (const particle of frame.particles) {
        spawnParticle(particle);
    }

    const settled = isSpringsSettled(
        frame.translateX,
        frame.translateY,
        frame.rotateDeg,
        frame.scaleX,
        frame.scaleY,
    );

    if (viewState.reducedMotion) {
        // Only check sleepy timeout periodically in reduced-motion mode.
        idleTimer = window.setTimeout(() => requestTick(), 1000);
        return;
    }

    if (viewState.idlePowerSaving && !frame.active && settled) {
        lastFrameAt = 0;
        return;
    }

    if (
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
        // Gentle 30fps cadence for idle breathing / sleepy / voice listen.
        idleTimer = window.setTimeout(() => {
            rafId = window.requestAnimationFrame(renderFrame);
        }, 33);
    }
}

function requestTick(): void {
    if (rafId || idleTimer) return;
    if (!mascotSnapshot?.enabled || !mascotSnapshot.pack || !viewState?.visible || document.hidden) return;
    rafId = window.requestAnimationFrame(renderFrame);
}

let activePointer: { button: 0 | 2; id: Promise<number>; ended: boolean } | null = null;

spriteImg.addEventListener('contextmenu', event => event.preventDefault());
spriteImg.addEventListener('pointerdown', event => {
    if (event.button !== 0 && event.button !== 2) return;
    if (activePointer && !viewState?.interactionActive) activePointer = null;
    if (activePointer) return;
    event.preventDefault();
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
        cancelScheduledLoop();
        pushCubeOffset(0, 0);
    } else {
        requestTick();
    }
});

window.addEventListener('pagehide', () => {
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
    preloadPackPoses(nextSnapshot.pack);
    syncEnvironment();
    if (!nextSnapshot.enabled || !nextSnapshot.pack) {
        cancelScheduledLoop();
        spriteImg.hidden = true;
        pushCubeOffset(0, 0);
        return;
    }
    requestTick();
});

window.tcube.onMascotInteraction(event => {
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
        preloadPackPoses(mascot.pack);
        syncEnvironment();
        requestTick();
    })
    .catch(() => undefined);
