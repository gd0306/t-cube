import type { Rect } from './contracts';

export const MASCOT_POSES = [
    'cradle_up',
    'hold_idle',
    'hold_happy',
    'peek_edge',
    'head_balance',
    'sleepy',
] as const;

export type MascotPose = typeof MASCOT_POSES[number];

export interface MascotLayout {
    defaultScale: number;
    offsetX: number;
    offsetY: number;
    overlapRatio: number;
}

export const DEFAULT_MASCOT_LAYOUT: Readonly<MascotLayout> = {
    defaultScale: 1,
    offsetX: 0,
    offsetY: 0,
    overlapRatio: 0.18,
};

export const MASCOT_BASE_WIDTH = 176;
export const MASCOT_BASE_HEIGHT = 160;
export const MASCOT_MIN_OFFSET_DY = -48;
export const MASCOT_MAX_OFFSET_DY = 28;
export const MASCOT_MIN_OFFSET_DX = -16;
export const MASCOT_MAX_OFFSET_DX = 16;
export const MASCOT_SLEEPY_TIMEOUT_MS = 75_000;
export const MASCOT_AUTO_PLAY_MIN_MS = 18_000;
export const MASCOT_AUTO_PLAY_MAX_MS = 32_000;

export interface MascotPack {
    id: string;
    name: string;
    version?: string;
    description?: string;
    sha256: string;
    assignedAt?: string;
    updatedAt?: string;
    layout: MascotLayout;
    poses: Partial<Record<MascotPose, string>>;
}

export interface MascotSnapshot {
    enabled: boolean;
    pack: MascotPack | null;
    lastSyncAt: string | null;
    lastError: string | null;
    syncing: boolean;
    storagePath: string;
}

export interface MascotSyncResult {
    status: 'updated' | 'unchanged' | 'unassigned' | 'offline';
    snapshot: MascotSnapshot;
    error: string | null;
}

export type MascotInteractionEvent =
    | { type: 'cube-spin'; dx: number; dy: number; timestamp: number }
    | { type: 'drag-motion'; vx: number; vy: number; dragging: boolean; timestamp: number }
    | { type: 'drag-end'; timestamp: number }
    | { type: 'voice-listen'; active: boolean; timestamp: number }
    | { type: 'voice-done'; timestamp: number }
    | { type: 'poke'; timestamp: number }
    | { type: 'wake'; timestamp: number };

export interface MascotCubeOffsetRequest {
    dy: number;
    dx?: number;
}

export interface MascotBridge {
    getMascotSnapshot(): Promise<MascotSnapshot>;
    syncMascot(): Promise<MascotSyncResult>;
    onMascotSnapshot(callback: (snapshot: MascotSnapshot) => void): () => void;
    onMascotInteraction(callback: (event: MascotInteractionEvent) => void): () => void;
    beginMascotPointer(button: 0 | 2): Promise<number>;
    endMascotPointer(request: { gestureId: number; button: 0 | 2; cancelled?: boolean }): Promise<void>;
    setMascotCubeOffset(request: MascotCubeOffsetRequest): Promise<void>;
    notifyMascotCubeSpin(delta: { dx: number; dy: number }): Promise<void>;
}

export function isMascotPose(value: unknown): value is MascotPose {
    return typeof value === 'string' && (MASCOT_POSES as readonly string[]).includes(value);
}

export function clamp(value: number, min: number, max: number): number {
    if (!Number.isFinite(value)) return min;
    return Math.max(min, Math.min(max, value));
}

export function normalizeMascotLayout(raw?: Partial<MascotLayout> | null): MascotLayout {
    return {
        defaultScale: clamp(raw?.defaultScale ?? DEFAULT_MASCOT_LAYOUT.defaultScale, 0.5, 2),
        offsetX: clamp(raw?.offsetX ?? DEFAULT_MASCOT_LAYOUT.offsetX, -120, 120),
        offsetY: clamp(raw?.offsetY ?? DEFAULT_MASCOT_LAYOUT.offsetY, -120, 120),
        overlapRatio: clamp(raw?.overlapRatio ?? DEFAULT_MASCOT_LAYOUT.overlapRatio, 0, 0.4),
    };
}

export function clampMascotCubeOffset(request: MascotCubeOffsetRequest): { dx: number; dy: number } {
    return {
        dx: Math.round(clamp(request.dx ?? 0, MASCOT_MIN_OFFSET_DX, MASCOT_MAX_OFFSET_DX)),
        dy: Math.round(clamp(request.dy, MASCOT_MIN_OFFSET_DY, MASCOT_MAX_OFFSET_DY)),
    };
}

export function formatMascotVersion(version?: string | number | null): string {
    if (version === undefined || version === null) return '';
    const trimmed = String(version).trim();
    if (!trimmed) return '';
    return trimmed.startsWith('v') || trimmed.startsWith('V') ? trimmed : `v${trimmed}`;
}

export function resolveMascotPoseUrl(pack: MascotPack | null | undefined, pose: MascotPose): string | null {
    if (!pack) return null;
    const direct = pack.poses[pose];
    if (direct) return direct;
    if (pose !== 'cradle_up' && pack.poses.cradle_up) return pack.poses.cradle_up;
    if (pose !== 'hold_idle' && pack.poses.hold_idle) return pack.poses.hold_idle;
    for (const candidate of MASCOT_POSES) {
        if (pack.poses[candidate]) return pack.poses[candidate]!;
    }
    return null;
}

/**
 * Computes the companion mascot window bounds anchored directly beneath the base widget frame.
 * The top edge overlaps the cube's bottom slightly so raised palms visibly cradle the cube.
 */
export function computeMascotBounds(
    widgetFrame: Rect,
    cubeScale: number,
    layout: MascotLayout,
    workArea: Rect,
): Rect {
    const safeScale = clamp(cubeScale, 0.65, 1.6);
    const normalized = normalizeMascotLayout(layout);
    const width = Math.max(72, Math.round(MASCOT_BASE_WIDTH * safeScale * normalized.defaultScale));
    const height = Math.max(64, Math.round(MASCOT_BASE_HEIGHT * safeScale * normalized.defaultScale));
    const overlap = Math.round(Math.min(widgetFrame.height * normalized.overlapRatio, height * 0.24));

    const idealX = Math.round(
        widgetFrame.x + (widgetFrame.width - width) / 2 + normalized.offsetX * safeScale,
    );
    const idealY = Math.round(
        widgetFrame.y + widgetFrame.height - overlap + normalized.offsetY * safeScale,
    );

    const maxX = Math.max(workArea.x, workArea.x + workArea.width - width);
    const maxY = Math.max(workArea.y, workArea.y + workArea.height - height);
    const x = Math.round(clamp(idealX, workArea.x, maxX));
    const y = Math.round(clamp(idealY, workArea.y, maxY));

    return { x, y, width, height };
}

export type MascotParticleKind = 'heart' | 'sparkle' | 'zzz' | 'note' | 'wake';

export interface MascotParticleSpec {
    kind: MascotParticleKind;
    symbol: '♥' | '✦' | 'Zzz' | '♪' | '!';
    offsetX: number;
    offsetY: number;
}

export type MascotMode =
    | 'cradle'
    | 'peek'
    | 'toss'
    | 'head_balance'
    | 'drag'
    | 'spin_react'
    | 'voice_listen'
    | 'voice_cheer'
    | 'poke_giggle'
    | 'sleepy';

export interface MascotFrameOutput {
    mode: MascotMode;
    pose: MascotPose;
    translateX: number;
    translateY: number;
    rotateDeg: number;
    scaleX: number;
    scaleY: number;
    cubeOffsetX: number;
    cubeOffsetY: number;
    blush: boolean;
    listeningAura: boolean;
    particles: MascotParticleSpec[];
    active: boolean;
}

export interface MascotEnvironmentState {
    hovered: boolean;
    reducedMotion: boolean;
    idlePowerSaving: boolean;
    visible: boolean;
    interactionActive: boolean;
}

/**
 * Pure deterministic 7-interaction state machine for the desktop mascot companion.
 * Drives pose selection, spring targets, cube vertical/horizontal bounce offsets, and micro-particles.
 */
export class MascotStateMachine {
    private mode: MascotMode = 'cradle';
    private modeElapsedMs = 0;
    private idleElapsedMs = 0;
    private breathingElapsedMs = 0;
    private nextAutoPlayMs: number;
    private nextAutoKind: 'toss' | 'head_balance' = 'toss';
    private tossPeakPx = 30;
    private tossSparkled = false;
    private balanceDurationMs = 7_500;
    private balanceCheerSparkled = false;
    private balanceWobbleSparkled = false;
    private sleepyParticleTimerMs = 0;
    private voiceParticleTimerMs = 0;
    private voiceListening = false;
    private dragging = false;
    private dragTiltDeg = 0;
    private dragLiftY = 0;
    private landingBounceMs = 0;
    private spinWiggleDir = 1;
    private wakeHopMs = 0;
    private peekPopMs = 0;
    private pendingParticles: MascotParticleSpec[] = [];
    private env: MascotEnvironmentState = {
        hovered: false,
        reducedMotion: false,
        idlePowerSaving: false,
        visible: true,
        interactionActive: false,
    };

    constructor(private readonly random: () => number = Math.random) {
        this.nextAutoPlayMs = this.rollAutoPlayDelay();
    }

    get currentMode(): MascotMode {
        return this.mode;
    }

    private rollAutoPlayDelay(): number {
        return MASCOT_AUTO_PLAY_MIN_MS + this.random() * (MASCOT_AUTO_PLAY_MAX_MS - MASCOT_AUTO_PLAY_MIN_MS);
    }

    private emitParticle(kind: MascotParticleKind, offsetX = 0, offsetY = 0): void {
        if (this.env.reducedMotion) return;
        const symbolMap: Record<MascotParticleKind, MascotParticleSpec['symbol']> = {
            heart: '♥',
            sparkle: '✦',
            zzz: 'Zzz',
            note: '♪',
            wake: '!',
        };
        this.pendingParticles.push({ kind, symbol: symbolMap[kind], offsetX, offsetY });
    }

    private enterMode(next: MascotMode): void {
        if (this.mode === next) return;
        this.mode = next;
        this.modeElapsedMs = 0;
    }

    private wakeFromSleep(): void {
        this.idleElapsedMs = 0;
        if (this.mode === 'sleepy') {
            this.wakeHopMs = 340;
            this.emitParticle('wake', 18, -26);
            this.enterMode('cradle');
        }
    }

    setEnvironment(next: Partial<MascotEnvironmentState>): void {
        const wasHovered = this.env.hovered;
        this.env = { ...this.env, ...next };

        if (!this.env.visible) {
            this.dragging = false;
            this.dragTiltDeg = 0;
            this.dragLiftY = 0;
            this.enterMode('cradle');
            return;
        }

        if (this.env.reducedMotion && (this.mode === 'toss' || this.mode === 'head_balance')) {
            this.enterMode('cradle');
        }

        if (this.env.hovered && !wasHovered) {
            this.wakeFromSleep();
            this.idleElapsedMs = 0;
            this.peekPopMs = 0;
            this.enterMode('peek');
        } else if (!this.env.hovered && wasHovered) {
            this.idleElapsedMs = 0;
            if (this.mode === 'peek') {
                this.peekPopMs = this.env.reducedMotion ? 0 : 280;
                this.enterMode(this.voiceListening ? 'voice_listen' : 'cradle');
            }
        }
    }

    startToss(peakPx = 30): void {
        if (this.env.reducedMotion || this.env.hovered || this.dragging) return;
        this.wakeFromSleep();
        this.tossPeakPx = clamp(peakPx, 16, 44);
        this.tossSparkled = false;
        this.enterMode('toss');
    }

    startHeadBalance(durationMs?: number): void {
        if (this.env.reducedMotion || this.env.hovered || this.dragging) return;
        this.wakeFromSleep();
        this.balanceDurationMs = clamp(durationMs ?? (6_000 + this.random() * 3_000), 4_000, 10_000);
        this.balanceCheerSparkled = false;
        this.balanceWobbleSparkled = false;
        this.enterMode('head_balance');
    }

    handleEvent(event: MascotInteractionEvent): void {
        switch (event.type) {
            case 'drag-motion': {
                this.wakeFromSleep();
                this.idleElapsedMs = 0;
                this.dragging = event.dragging;
                if (event.dragging) {
                    this.enterMode('drag');
                    const targetTilt = clamp(-event.vx * 0.42, -14, 14);
                    this.dragTiltDeg = this.dragTiltDeg * 0.55 + targetTilt * 0.45;
                    this.dragLiftY = clamp(-event.vy * 0.16, -6, 6);
                }
                break;
            }
            case 'drag-end': {
                this.dragging = false;
                this.dragTiltDeg = 0;
                this.dragLiftY = 0;
                this.idleElapsedMs = 0;
                if (!this.env.reducedMotion) this.landingBounceMs = 360;
                if (this.mode === 'drag') {
                    this.enterMode(this.env.hovered ? 'peek' : this.voiceListening ? 'voice_listen' : 'cradle');
                }
                break;
            }
            case 'cube-spin': {
                this.wakeFromSleep();
                this.idleElapsedMs = 0;
                if (!this.dragging && !this.env.hovered && !this.voiceListening) {
                    this.spinWiggleDir = event.dx >= 0 ? 1 : -1;
                    this.enterMode('spin_react');
                    this.modeElapsedMs = 0;
                }
                break;
            }
            case 'voice-listen': {
                this.voiceListening = event.active;
                if (event.active) {
                    this.wakeFromSleep();
                    this.idleElapsedMs = 0;
                    this.voiceParticleTimerMs = 0;
                    this.enterMode('voice_listen');
                    this.emitParticle('note', 22, -24);
                } else if (this.mode === 'voice_listen') {
                    this.enterMode(this.env.hovered ? 'peek' : 'cradle');
                }
                break;
            }
            case 'voice-done': {
                this.voiceListening = false;
                this.wakeFromSleep();
                this.idleElapsedMs = 0;
                this.enterMode('voice_cheer');
                this.emitParticle('sparkle', -18, -22);
                this.emitParticle('sparkle', 20, -28);
                break;
            }
            case 'poke': {
                const wasSleeping = this.mode === 'sleepy';
                this.wakeFromSleep();
                this.idleElapsedMs = 0;
                if (wasSleeping || this.env.reducedMotion || this.env.hovered) {
                    this.enterMode('poke_giggle');
                    this.emitParticle('heart', -14, -22);
                    this.emitParticle('heart', 16, -28);
                    break;
                }
                const roll = this.random();
                if (roll < 0.42) {
                    this.enterMode('poke_giggle');
                    this.emitParticle('heart', -16, -20);
                    this.emitParticle('heart', 14, -28);
                } else if (roll < 0.74) {
                    this.startToss(38);
                } else {
                    this.startHeadBalance();
                }
                break;
            }
            case 'wake': {
                this.wakeFromSleep();
                break;
            }
        }
    }

    step(dtMs: number): MascotFrameOutput {
        const clampedDt = clamp(dtMs, 0, 250);
        this.modeElapsedMs += clampedDt;
        this.breathingElapsedMs += clampedDt;
        if (this.landingBounceMs > 0) this.landingBounceMs = Math.max(0, this.landingBounceMs - clampedDt);
        if (this.wakeHopMs > 0) this.wakeHopMs = Math.max(0, this.wakeHopMs - clampedDt);
        if (this.peekPopMs > 0) this.peekPopMs = Math.max(0, this.peekPopMs - clampedDt);

        const canAdvanceIdle =
            this.env.visible &&
            !this.env.hovered &&
            !this.env.interactionActive &&
            !this.dragging &&
            !this.voiceListening &&
            this.mode === 'cradle';

        if (canAdvanceIdle) {
            this.idleElapsedMs += clampedDt;
            if (this.idleElapsedMs >= MASCOT_SLEEPY_TIMEOUT_MS) {
                this.sleepyParticleTimerMs = 0;
                this.enterMode('sleepy');
                this.emitParticle('zzz', 16, -26);
            } else if (!this.env.reducedMotion && !this.env.idlePowerSaving) {
                this.nextAutoPlayMs -= clampedDt;
                if (this.nextAutoPlayMs <= 0) {
                    const kind = this.nextAutoKind;
                    this.nextAutoKind = kind === 'toss' ? 'head_balance' : 'toss';
                    this.nextAutoPlayMs = this.rollAutoPlayDelay();
                    if (kind === 'toss') this.startToss(30);
                    else this.startHeadBalance();
                }
            }
        }

        let pose: MascotPose = 'cradle_up';
        let translateX = 0;
        let translateY = 0;
        let rotateDeg = 0;
        let scaleX = 1;
        let scaleY = 1;
        let cubeOffsetX = 0;
        let cubeOffsetY = 0;
        let blush = false;
        let listeningAura = false;

        switch (this.mode) {
            case 'cradle': {
                const cyclePhase = (this.breathingElapsedMs % 14_000) / 14_000;
                pose = cyclePhase > 0.66 && cyclePhase < 0.92 ? 'hold_idle' : 'cradle_up';
                if (!this.env.reducedMotion && !this.env.idlePowerSaving) {
                    const breath = Math.sin((this.breathingElapsedMs / 3200) * Math.PI * 2);
                    scaleX = 1 + breath * 0.022;
                    scaleY = 1 - breath * 0.024;
                    translateY = breath * 1.4;
                }
                break;
            }
            case 'peek': {
                pose = 'peek_edge';
                if (!this.env.reducedMotion) {
                    const t = clamp(this.modeElapsedMs / 240, 0, 1);
                    const ease = 1 - (1 - t) ** 3;
                    translateY = 14 * ease + Math.sin(this.modeElapsedMs / 700) * 1.2;
                    scaleX = 1 + 0.02 * ease;
                    scaleY = 1 - 0.02 * ease;
                }
                break;
            }
            case 'toss': {
                const t = this.modeElapsedMs;
                const windupEnd = 180;
                const flightDuration = 720;
                const flightEnd = windupEnd + flightDuration;
                const catchEnd = flightEnd + 950;

                if (t < windupEnd) {
                    pose = 'cradle_up';
                    const u = t / windupEnd;
                    scaleX = 1 + 0.12 * Math.sin(u * Math.PI);
                    scaleY = 1 - 0.14 * Math.sin(u * Math.PI);
                    translateY = 5 * Math.sin(u * Math.PI);
                    cubeOffsetY = Math.round(4 * Math.sin(u * Math.PI));
                } else if (t < flightEnd) {
                    pose = 'cradle_up';
                    const u = (t - windupEnd) / flightDuration;
                    // Smooth parabolic trajectory: 0 -> -tossPeakPx -> 0
                    cubeOffsetY = Math.round(-this.tossPeakPx * 4 * u * (1 - u));
                    const stretch = Math.sin(u * Math.PI);
                    scaleX = 1 - 0.05 * stretch;
                    scaleY = 1 + 0.07 * stretch;
                    translateY = -4 * stretch;
                } else if (t < catchEnd) {
                    pose = 'hold_happy';
                    blush = true;
                    if (!this.tossSparkled) {
                        this.tossSparkled = true;
                        this.emitParticle('sparkle', -20, -24);
                        this.emitParticle('sparkle', 20, -28);
                    }
                    const u = (t - flightEnd) / 950;
                    const squat = Math.exp(-u * 6.5) * Math.sin(u * Math.PI * 3);
                    scaleX = 1 + 0.11 * squat;
                    scaleY = 1 - 0.11 * squat;
                    translateY = 4 * Math.max(0, squat);
                } else {
                    this.enterMode('cradle');
                }
                break;
            }
            case 'head_balance': {
                const t = this.modeElapsedMs;
                const entryEnd = 320;
                const wobbleStart = this.balanceDurationMs - 1400;
                const tossBackStart = this.balanceDurationMs - 500;
                const cheerEnd = this.balanceDurationMs + 550;

                if (t < entryEnd) {
                    pose = 'head_balance';
                    const u = t / entryEnd;
                    // Gentle hop up (-8px) then settle down onto head (+12px)
                    const hop = -8 * Math.sin(u * Math.PI) + 12 * u * u;
                    cubeOffsetY = Math.round(hop);
                    scaleX = 1 + 0.04 * Math.sin(u * Math.PI);
                    scaleY = 1 - 0.05 * Math.sin(u * Math.PI);
                } else if (t < wobbleStart) {
                    pose = 'head_balance';
                    const sway = Math.sin(((t - entryEnd) / 1400) * Math.PI * 2);
                    rotateDeg = sway * 6;
                    translateX = sway * 2.5;
                    cubeOffsetY = 12;
                    cubeOffsetX = Math.round(sway * 4);
                } else if (t < tossBackStart) {
                    pose = 'head_balance';
                    if (!this.balanceWobbleSparkled) {
                        this.balanceWobbleSparkled = true;
                        this.emitParticle('wake', -22, -26);
                    }
                    const u = (t - wobbleStart) / (tossBackStart - wobbleStart);
                    const wobble = Math.sin(u * Math.PI * 5) * (1 - u * 0.25);
                    rotateDeg = wobble * 11;
                    translateX = wobble * 4;
                    cubeOffsetY = 12;
                    cubeOffsetX = Math.round(wobble * 6);
                } else if (t < this.balanceDurationMs) {
                    pose = 'cradle_up';
                    const u = (t - tossBackStart) / (this.balanceDurationMs - tossBackStart);
                    // Toss back up from +12 -> -16 -> 0
                    const arc = 12 * (1 - u) - 18 * Math.sin(u * Math.PI);
                    cubeOffsetY = Math.round(arc);
                    scaleX = 1 - 0.05 * Math.sin(u * Math.PI);
                    scaleY = 1 + 0.07 * Math.sin(u * Math.PI);
                } else if (t < cheerEnd) {
                    pose = 'hold_happy';
                    blush = true;
                    if (!this.balanceCheerSparkled) {
                        this.balanceCheerSparkled = true;
                        this.emitParticle('sparkle', -18, -22);
                        this.emitParticle('sparkle', 20, -26);
                    }
                    const u = (t - this.balanceDurationMs) / 550;
                    const bounce = Math.exp(-u * 6) * Math.sin(u * Math.PI * 2.5);
                    scaleX = 1 + 0.08 * bounce;
                    scaleY = 1 - 0.08 * bounce;
                } else {
                    this.enterMode('cradle');
                }
                break;
            }
            case 'drag': {
                pose = 'hold_idle';
                if (!this.env.reducedMotion) {
                    rotateDeg = this.dragTiltDeg;
                    translateY = this.dragLiftY;
                    scaleX = 0.97;
                    scaleY = 1.03;
                }
                break;
            }
            case 'spin_react': {
                pose = 'hold_happy';
                if (!this.env.reducedMotion) {
                    const u = clamp(this.modeElapsedMs / 520, 0, 1);
                    const wiggle = Math.sin(u * Math.PI * 3) * (1 - u);
                    rotateDeg = this.spinWiggleDir * wiggle * 8;
                    translateY = -Math.abs(wiggle) * 4;
                    scaleX = 1 + 0.04 * Math.abs(wiggle);
                    scaleY = 1 - 0.03 * Math.abs(wiggle);
                }
                if (this.modeElapsedMs >= 520) {
                    this.enterMode('cradle');
                }
                break;
            }
            case 'voice_listen': {
                pose = 'cradle_up';
                listeningAura = true;
                if (!this.env.reducedMotion) {
                    const pulse = Math.sin((this.modeElapsedMs / 700) * Math.PI * 2);
                    translateY = -3 + pulse * 1.6;
                    scaleX = 1 + pulse * 0.025;
                    scaleY = 1.03 - pulse * 0.02;
                    this.voiceParticleTimerMs += clampedDt;
                    if (this.voiceParticleTimerMs >= 1100) {
                        this.voiceParticleTimerMs = 0;
                        this.emitParticle('note', (this.random() - 0.5) * 34, -26);
                    }
                }
                break;
            }
            case 'voice_cheer': {
                pose = 'hold_happy';
                blush = true;
                if (!this.env.reducedMotion) {
                    const u = clamp(this.modeElapsedMs / 1100, 0, 1);
                    const hop = Math.sin(u * Math.PI * 3) * (1 - u);
                    translateY = -Math.abs(hop) * 7;
                    scaleX = 1 + 0.06 * hop;
                    scaleY = 1 - 0.05 * hop;
                }
                if (this.modeElapsedMs >= 1100) {
                    this.enterMode(this.env.hovered ? 'peek' : 'cradle');
                }
                break;
            }
            case 'poke_giggle': {
                pose = 'hold_happy';
                blush = true;
                if (!this.env.reducedMotion) {
                    const u = clamp(this.modeElapsedMs / 1200, 0, 1);
                    const giggle = Math.sin(u * Math.PI * 5) * (1 - u * 0.65);
                    rotateDeg = giggle * 7;
                    translateY = -Math.abs(giggle) * 5;
                    scaleX = 1 + 0.07 * Math.abs(giggle);
                    scaleY = 1 - 0.06 * Math.abs(giggle);
                }
                if (this.modeElapsedMs >= 1200) {
                    this.enterMode(this.env.hovered ? 'peek' : 'cradle');
                }
                break;
            }
            case 'sleepy': {
                pose = 'sleepy';
                if (!this.env.reducedMotion && !this.env.idlePowerSaving) {
                    const nod = Math.sin((this.modeElapsedMs / 2800) * Math.PI * 2);
                    rotateDeg = nod * 3.5;
                    translateY = 4 + Math.max(0, nod) * 2;
                    scaleX = 1.02 + nod * 0.015;
                    scaleY = 0.96 - nod * 0.015;
                    this.sleepyParticleTimerMs += clampedDt;
                    if (this.sleepyParticleTimerMs >= 2200) {
                        this.sleepyParticleTimerMs = 0;
                        this.emitParticle('zzz', 14 + (this.random() - 0.5) * 14, -24);
                    }
                }
                break;
            }
        }

        // Overlay spring landing bounce, wake startled hop, and unhover pop-up.
        if (!this.env.reducedMotion) {
            if (this.landingBounceMs > 0) {
                const u = 1 - this.landingBounceMs / 360;
                const s = Math.exp(-u * 6) * Math.sin(u * Math.PI * 2.5);
                scaleX += 0.14 * s;
                scaleY -= 0.14 * s;
                translateY += 5 * Math.max(0, s);
            }
            if (this.wakeHopMs > 0) {
                const u = 1 - this.wakeHopMs / 340;
                const hop = Math.sin(u * Math.PI);
                translateY -= 10 * hop;
                scaleX -= 0.05 * hop;
                scaleY += 0.08 * hop;
            }
            if (this.peekPopMs > 0) {
                const u = 1 - this.peekPopMs / 280;
                const pop = Math.sin(u * Math.PI);
                translateY -= 5 * pop;
                scaleX -= 0.03 * pop;
                scaleY += 0.05 * pop;
            }
        }

        if (this.env.reducedMotion) {
            translateX = 0;
            translateY = 0;
            rotateDeg = 0;
            scaleX = 1;
            scaleY = 1;
            cubeOffsetX = 0;
            cubeOffsetY = 0;
        }

        const particles = this.pendingParticles.splice(0);
        const active =
            this.env.visible &&
            !this.env.reducedMotion &&
            (this.mode !== 'cradle' ||
                !this.env.idlePowerSaving ||
                this.landingBounceMs > 0 ||
                this.wakeHopMs > 0 ||
                this.peekPopMs > 0 ||
                particles.length > 0);

        return {
            mode: this.mode,
            pose,
            translateX,
            translateY,
            rotateDeg,
            scaleX,
            scaleY,
            cubeOffsetX,
            cubeOffsetY,
            blush,
            listeningAura,
            particles,
            active,
        };
    }
}
