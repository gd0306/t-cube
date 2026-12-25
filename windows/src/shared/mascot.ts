import type { Rect } from './contracts';

export const MASCOT_POSES = [
    'stand_idle',
    'stand_blink',
    'run_right',
    'dribble',
    'dance_a',
    'dance_b',
    'cradle_up',
    'hold_idle',
    'hold_happy',
    'peek_edge',
    'head_balance',
    'sleepy',
] as const;

export type MascotPose = typeof MASCOT_POSES[number];

export const MASCOT_ANIMATION_NAMES = [
    'stand_idle',
    'chase_run',
    'dribble',
    'dance',
    'toss',
    'head_balance',
    'poke_giggle',
    'sleepy',
    'peek_edge',
] as const;

export type MascotAnimationName = typeof MASCOT_ANIMATION_NAMES[number];

export interface MascotAnimationClip {
    fps: number;
    loop: boolean;
    frames: string[];
}

export interface MascotAnchorOffset {
    cubeOffsetX?: number;
    cubeOffsetY?: number;
    mascotOffsetX?: number;
    mascotOffsetY?: number;
}

export interface MascotLayout {
    defaultScale: number;
    offsetX: number;
    offsetY: number;
    overlapRatio: number;
    mascotWidthRatio?: number;
    anchors?: Record<string, MascotAnchorOffset>;
}

export const DEFAULT_MASCOT_LAYOUT: Readonly<MascotLayout> = {
    defaultScale: 1,
    offsetX: 0,
    offsetY: 0,
    overlapRatio: 0.18,
};

export const MASCOT_BASE_WIDTH = 176;
export const MASCOT_BASE_HEIGHT = 188;
export const MASCOT_EDGE_PEEK_WIDTH = 92;
export const MASCOT_EDGE_PEEK_HEIGHT = 112;
export const MASCOT_MENU_WIDTH = 216;
export const MASCOT_MENU_HEIGHT = 204;
export const MASCOT_MENU_GAP = 32;
export const MASCOT_MIN_OFFSET_DY = -180;
export const MASCOT_MAX_OFFSET_DY = 380;
export const MASCOT_MIN_OFFSET_DX = -200;
export const MASCOT_MAX_OFFSET_DX = 200;
export const MASCOT_SLEEPY_TIMEOUT_MS = 75_000;
export const MASCOT_AUTO_PLAY_MIN_MS = 18_000;
export const MASCOT_AUTO_PLAY_MAX_MS = 32_000;
export const MASCOT_BLINK_MIN_MS = 2_400;
export const MASCOT_BLINK_MAX_MS = 4_800;
export const MASCOT_STROLL_MIN_MS = 12_000;
export const MASCOT_STROLL_MAX_MS = 22_000;
export const MASCOT_DANCE_DURATION_MS = 6_500;
export const MASCOT_DRIBBLE_DURATION_MS = 6_200;
export const MASCOT_CHASE_THRESHOLD_PX = 36;
export const MASCOT_CHASE_SURPRISE_MS = 220;
export const MASCOT_CHASE_SPEED_PX_PER_SEC = 400;
export const MASCOT_CHASE_MIN_DURATION_MS = 350;
export const MASCOT_CHASE_MAX_DURATION_MS = 2_200;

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
    animations?: Partial<Record<MascotAnimationName, MascotAnimationClip>>;
}

export interface MascotPackSummary {
    id: string;
    name: string;
    version?: string;
    description?: string;
    sha256: string;
    assignedAt?: string;
    thumbnailUrl: string | null;
    animationCount: number;
}

export interface MascotSnapshot {
    enabled: boolean;
    pack: MascotPack | null;
    activePackId: string | null;
    packs: MascotPackSummary[];
    lastSyncAt: string | null;
    lastError: string | null;
    syncing: boolean;
    storagePath: string;
}

export interface MascotSyncResult {
    status: 'updated' | 'unchanged' | 'unassigned' | 'cleared' | 'offline';
    snapshot: MascotSnapshot;
    error: string | null;
}

export const MASCOT_MENU_ACTIONS = [
    'dribble',
    'dance',
    'toss',
    'head_balance',
    'poke',
    'toggle_sleep',
    'open_settings',
] as const;

export type MascotMenuAction = typeof MASCOT_MENU_ACTIONS[number];

export interface MascotMenuState {
    side: 'left' | 'right';
    sleeping: boolean;
    packName: string;
}

export function isMascotMenuAction(value: unknown): value is MascotMenuAction {
    return typeof value === 'string' && (MASCOT_MENU_ACTIONS as readonly string[]).includes(value);
}

export type MascotQuickAction =
    | 'dribble'
    | 'dance'
    | 'toss'
    | 'head_balance'
    | 'poke'
    | 'toggle_sleep'
    | 'poke_giggle'
    | 'sleep_toggle';

export type MascotInteractionEvent =
    | { type: 'cube-spin'; dx: number; dy: number; timestamp: number }
    | { type: 'drag-motion'; vx: number; vy: number; dragging: boolean; timestamp: number }
    | { type: 'drag-end'; timestamp: number }
    | { type: 'voice-listen'; active: boolean; timestamp: number }
    | { type: 'voice-done'; timestamp: number }
    | { type: 'poke'; timestamp: number }
    | { type: 'wake'; timestamp: number }
    | { type: 'quick-action'; action: MascotQuickAction; timestamp: number }
    | {
        type: 'chase';
        active: boolean;
        dirX?: -1 | 1;
        progress?: number;
        arrived?: boolean;
        phase?: 'surprised' | 'running';
        timestamp: number;
    }
    | { type: 'edge-peek'; edge: 'left' | 'right' | null; timestamp: number }
    | { type: 'menu-side'; side: 'left' | 'right'; timestamp: number };

export interface MascotCubeOffsetRequest {
    dy: number;
    dx?: number;
}

export interface MascotBridge {
    getMascotSnapshot(): Promise<MascotSnapshot>;
    syncMascot(): Promise<MascotSyncResult>;
    selectMascotPack(packId: string): Promise<MascotSnapshot>;
    triggerMascotAction(action: MascotMenuAction): Promise<void>;
    closeMascotMenu(): Promise<void>;
    onMascotSnapshot(callback: (snapshot: MascotSnapshot) => void): () => void;
    onMascotInteraction(callback: (event: MascotInteractionEvent) => void): () => void;
    onMascotMenuState(callback: (state: MascotMenuState) => void): () => void;
    beginMascotPointer(button: 0 | 2): Promise<number>;
    endMascotPointer(request: { gestureId: number; button: 0 | 2; cancelled?: boolean }): Promise<void>;
    setMascotCubeOffset(request: MascotCubeOffsetRequest): Promise<void>;
    notifyMascotCubeSpin(delta: { dx: number; dy: number }): Promise<void>;
    restoreFromMascotEdgePeek(): Promise<void>;
}

export function isMascotPose(value: unknown): value is MascotPose {
    return typeof value === 'string' && (MASCOT_POSES as readonly string[]).includes(value);
}

export function isMascotAnimationName(value: unknown): value is MascotAnimationName {
    return typeof value === 'string' && (MASCOT_ANIMATION_NAMES as readonly string[]).includes(value);
}

export function clamp(value: number, min: number, max: number): number {
    if (!Number.isFinite(value)) return min;
    return Math.max(min, Math.min(max, value));
}

function sanitizeAnchors(raw: unknown): Record<string, MascotAnchorOffset> | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const out: Record<string, MascotAnchorOffset> = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
        const entry = value as Record<string, unknown>;
        const anchor: MascotAnchorOffset = {};
        if (typeof entry.cubeOffsetX === 'number' && Number.isFinite(entry.cubeOffsetX)) {
            anchor.cubeOffsetX = entry.cubeOffsetX;
        }
        if (typeof entry.cubeOffsetY === 'number' && Number.isFinite(entry.cubeOffsetY)) {
            anchor.cubeOffsetY = entry.cubeOffsetY;
        }
        if (typeof entry.mascotOffsetX === 'number' && Number.isFinite(entry.mascotOffsetX)) {
            anchor.mascotOffsetX = entry.mascotOffsetX;
        }
        if (typeof entry.mascotOffsetY === 'number' && Number.isFinite(entry.mascotOffsetY)) {
            anchor.mascotOffsetY = entry.mascotOffsetY;
        }
        if (Object.keys(anchor).length > 0) {
            out[key] = anchor;
        }
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

export function normalizeMascotLayout(raw?: Partial<MascotLayout> | null): MascotLayout {
    const anchors = sanitizeAnchors(raw?.anchors);
    const widthRatio =
        typeof raw?.mascotWidthRatio === 'number' && Number.isFinite(raw.mascotWidthRatio)
            ? clamp(raw.mascotWidthRatio, 0.4, 2)
            : undefined;
    return {
        defaultScale: clamp(raw?.defaultScale ?? DEFAULT_MASCOT_LAYOUT.defaultScale, 0.5, 2),
        offsetX: clamp(raw?.offsetX ?? DEFAULT_MASCOT_LAYOUT.offsetX, -120, 120),
        offsetY: clamp(raw?.offsetY ?? DEFAULT_MASCOT_LAYOUT.offsetY, -120, 120),
        overlapRatio: clamp(raw?.overlapRatio ?? DEFAULT_MASCOT_LAYOUT.overlapRatio, 0, 0.4),
        ...(widthRatio !== undefined ? { mascotWidthRatio: widthRatio } : {}),
        ...(anchors ? { anchors } : {}),
    };
}

export function clampMascotCubeOffset(request: MascotCubeOffsetRequest): { dx: number; dy: number } {
    return {
        dx: Math.round(clamp(request.dx ?? 0, MASCOT_MIN_OFFSET_DX, MASCOT_MAX_OFFSET_DX)),
        dy: Math.round(clamp(request.dy, MASCOT_MIN_OFFSET_DY, MASCOT_MAX_OFFSET_DY)),
    };
}

export function applyMascotCubeOffsetToFrame(
    widgetFrame: Rect,
    offset: MascotCubeOffsetRequest,
    workArea?: Rect,
): Rect {
    const clamped = clampMascotCubeOffset(offset);
    if (clamped.dx === 0 && clamped.dy === 0) {
        return {
            x: widgetFrame.x,
            y: widgetFrame.y,
            width: widgetFrame.width,
            height: widgetFrame.height,
        };
    }
    let x = Math.round(widgetFrame.x + clamped.dx);
    let y = Math.round(widgetFrame.y + clamped.dy);
    if (workArea) {
        const minX = Math.min(widgetFrame.x, workArea.x);
        const maxX = Math.max(widgetFrame.x, workArea.x + workArea.width - widgetFrame.width);
        const minY = Math.min(widgetFrame.y, workArea.y);
        const maxY = Math.max(widgetFrame.y, workArea.y + workArea.height - widgetFrame.height);
        x = Math.round(clamp(x, minX, maxX));
        y = Math.round(clamp(y, minY, maxY));
    }
    return {
        x,
        y,
        width: widgetFrame.width,
        height: widgetFrame.height,
    };
}

export function formatMascotVersion(version?: string | number | null): string {
    if (version === undefined || version === null) return '';
    const trimmed = String(version).trim();
    if (!trimmed) return '';
    return trimmed.startsWith('v') || trimmed.startsWith('V') ? trimmed : `v${trimmed}`;
}

const POSE_FALLBACKS: Record<MascotPose, readonly MascotPose[]> = {
    stand_idle: ['hold_idle', 'cradle_up'],
    stand_blink: ['sleepy', 'stand_idle', 'hold_idle', 'cradle_up'],
    run_right: ['stand_idle', 'hold_idle', 'cradle_up'],
    dribble: ['hold_happy', 'cradle_up', 'stand_idle'],
    dance_a: ['hold_happy', 'cradle_up', 'stand_idle'],
    dance_b: ['head_balance', 'hold_happy', 'cradle_up', 'stand_idle'],
    cradle_up: ['hold_idle', 'stand_idle'],
    hold_idle: ['stand_idle', 'cradle_up'],
    hold_happy: ['cradle_up', 'hold_idle', 'stand_idle'],
    peek_edge: ['stand_idle', 'hold_idle', 'cradle_up'],
    head_balance: ['cradle_up', 'hold_idle', 'stand_idle'],
    sleepy: ['stand_blink', 'hold_idle', 'cradle_up'],
};

export function resolveMascotPoseUrl(pack: MascotPack | null | undefined, pose: MascotPose): string | null {
    if (!pack) return null;
    const direct = pack.poses[pose];
    if (direct) return direct;
    for (const fallback of POSE_FALLBACKS[pose]) {
        if (pack.poses[fallback]) return pack.poses[fallback]!;
    }
    for (const candidate of MASCOT_POSES) {
        if (pack.poses[candidate]) return pack.poses[candidate]!;
    }
    return null;
}

export function summarizeMascotPack(pack: MascotPack): MascotPackSummary {
    const animationCount = pack.animations
        ? Object.values(pack.animations).filter(clip => Boolean(clip && clip.frames.length > 0)).length
        : 0;
    return {
        id: pack.id,
        name: pack.name,
        ...(pack.version ? { version: pack.version } : {}),
        ...(pack.description ? { description: pack.description } : {}),
        sha256: pack.sha256,
        ...(pack.assignedAt ? { assignedAt: pack.assignedAt } : {}),
        thumbnailUrl: resolveMascotPoseUrl(pack, 'stand_idle'),
        animationCount,
    };
}

function sampleClipFrame(clip: MascotAnimationClip, elapsedMs: number, reducedMotion: boolean): string {
    if (reducedMotion || clip.frames.length <= 1) return clip.frames[0];
    const fps = clamp(clip.fps, 1, 24);
    const rawIndex = Math.floor((Math.max(0, elapsedMs) / 1000) * fps);
    const index = clip.loop
        ? rawIndex % clip.frames.length
        : Math.min(clip.frames.length - 1, rawIndex);
    return clip.frames[index] ?? clip.frames[0];
}

function sampleDribbleFrame(clip: MascotAnimationClip, actionElapsedMs: number, reducedMotion: boolean): string {
    const count = clip.frames.length;
    if (reducedMotion || count <= 1) return clip.frames[0];
    const t = Math.max(0, actionElapsedMs);
    if (t < 450) return clip.frames[0];

    let phase = 0;
    if (t < 3200) {
        phase = ((t - 450) / 550) % 1;
    } else if (t < 3700) {
        const u = (t - 3200) / 500;
        const idx = count >= 4 ? (u < 0.35 ? 1 : u < 0.7 ? 2 : 3) : Math.min(count - 1, Math.floor(u * count));
        return clip.frames[idx] ?? clip.frames[0];
    } else if (t < 5500) {
        phase = ((t - 3700) / 600) % 1;
    } else {
        return clip.frames[count - 1] ?? clip.frames[0];
    }

    if (count === 4) {
        // Phase-lock slap-down (Frames 1 & 2) to cube dropping to +98 and lift (Frames 3 & 0) to rebound toward +34.
        const idx = phase < 0.2 ? 0 : phase < 0.45 ? 1 : phase < 0.7 ? 2 : 3;
        return clip.frames[idx];
    }
    const idx = Math.floor(phase * count) % count;
    return clip.frames[idx] ?? clip.frames[0];
}

function sampleTossFrame(clip: MascotAnimationClip, actionElapsedMs: number, reducedMotion: boolean): string {
    const count = clip.frames.length;
    if (reducedMotion || count <= 1) return clip.frames[0];
    const t = Math.max(0, actionElapsedMs);
    if (count >= 4) {
        if (t < 180) return clip.frames[0]; // crouch wind-up
        if (t < 500) return clip.frames[1]; // launch rise
        if (t < 900) return clip.frames[2]; // skyward launch apex
        return clip.frames[3]; // happy catch
    }
    return sampleClipFrame(clip, t, reducedMotion);
}

/**
 * Resolves the active 2D sprite data URL for a state-machine frame, preferring multi-frame
 * animation clips when present and gracefully falling back to legacy single-frame poses.
 */
export function resolveMascotSpriteUrl(
    pack: MascotPack | null | undefined,
    frame: Pick<MascotFrameOutput, 'mode' | 'pose' | 'actionElapsedMs'>,
    clockElapsedMs: number,
    reducedMotion = false,
): string | null {
    if (!pack) return null;
    const animations = pack.animations;
    if (!animations) {
        return resolveMascotPoseUrl(pack, frame.pose);
    }

    const pickClip = (name: MascotAnimationName): MascotAnimationClip | null => {
        const clip = animations[name];
        return clip && clip.frames.length > 0 ? clip : null;
    };

    switch (frame.mode) {
        case 'stand':
        case 'cradle': {
            const clip = pickClip('stand_idle');
            if (clip) return sampleClipFrame(clip, clockElapsedMs, reducedMotion);
            break;
        }
        case 'chase': {
            if (frame.pose === 'run_right') {
                const clip = pickClip('chase_run');
                if (clip) return sampleClipFrame(clip, frame.actionElapsedMs, reducedMotion);
            } else if (frame.pose === 'hold_happy') {
                const clip = pickClip('poke_giggle');
                if (clip) return sampleClipFrame(clip, frame.actionElapsedMs, reducedMotion);
            } else {
                const clip = pickClip('stand_idle');
                if (clip) return clip.frames[0];
            }
            break;
        }
        case 'stroll': {
            if (frame.pose === 'run_right') {
                const clip = pickClip('chase_run');
                if (clip) return sampleClipFrame(clip, frame.actionElapsedMs, reducedMotion);
            } else {
                const clip = pickClip('stand_idle');
                if (clip) return sampleClipFrame(clip, clockElapsedMs, reducedMotion);
            }
            break;
        }
        case 'dribble': {
            if (frame.pose === 'hold_happy') {
                const cheer = pickClip('poke_giggle');
                if (cheer) return sampleClipFrame(cheer, Math.max(0, frame.actionElapsedMs - 5500), reducedMotion);
            }
            const clip = pickClip('dribble');
            if (clip) return sampleDribbleFrame(clip, frame.actionElapsedMs, reducedMotion);
            break;
        }
        case 'dance': {
            if (frame.pose === 'hold_happy') {
                const cheer = pickClip('poke_giggle');
                if (cheer) return sampleClipFrame(cheer, frame.actionElapsedMs, reducedMotion);
            }
            const clip = pickClip('dance');
            if (clip) return sampleClipFrame(clip, frame.actionElapsedMs, reducedMotion);
            break;
        }
        case 'toss': {
            const clip = pickClip('toss');
            if (clip) return sampleTossFrame(clip, frame.actionElapsedMs, reducedMotion);
            break;
        }
        case 'head_balance': {
            if (frame.pose === 'hold_happy') {
                const cheer = pickClip('poke_giggle');
                if (cheer) return sampleClipFrame(cheer, frame.actionElapsedMs, reducedMotion);
            }
            const clip = pickClip('head_balance');
            if (clip) return sampleClipFrame(clip, frame.actionElapsedMs, reducedMotion);
            break;
        }
        case 'poke_giggle':
        case 'spin_react':
        case 'voice_cheer': {
            const clip = pickClip('poke_giggle');
            if (clip) return sampleClipFrame(clip, frame.actionElapsedMs, reducedMotion);
            break;
        }
        case 'sleepy': {
            const clip = pickClip('sleepy');
            if (clip) return sampleClipFrame(clip, frame.actionElapsedMs, reducedMotion);
            break;
        }
        case 'edge_peek':
        case 'peek': {
            const clip = pickClip('peek_edge');
            if (clip) return sampleClipFrame(clip, frame.actionElapsedMs, reducedMotion);
            break;
        }
        case 'voice_listen': {
            const clip = pickClip('toss');
            if (clip && clip.frames.length >= 2) return clip.frames[1];
            break;
        }
        case 'drag': {
            const clip = pickClip('stand_idle');
            if (clip) return clip.frames[0];
            break;
        }
    }

    return resolveMascotPoseUrl(pack, frame.pose);
}

/**
 * Computes the companion mascot window bounds anchored directly beneath the base widget frame.
 * Transparent side gutters inside the widened window remain click-through on Windows while
 * keeping the mascot sprite centered directly beneath the cube.
 */
export function computeMascotBounds(
    widgetFrame: Rect,
    cubeScale: number,
    layout: MascotLayout,
    workArea: Rect,
): Rect {
    const safeScale = clamp(cubeScale, 0.65, 1.6);
    const normalized = normalizeMascotLayout(layout);
    const effectiveScale = safeScale * normalized.defaultScale;
    const width = Math.max(96, Math.round((MASCOT_BASE_WIDTH * effectiveScale) / 2) * 2);
    const height = Math.max(96, Math.round((MASCOT_BASE_HEIGHT * effectiveScale) / 2) * 2);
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

/**
 * Determines which side of the mascot sprite has better room inside the monitor work area.
 */
export function computeMascotMenuSide(mascotBounds: Rect, workArea: Rect): 'left' | 'right' {
    const centerX = mascotBounds.x + mascotBounds.width / 2;
    const spaceRight = workArea.x + workArea.width - centerX;
    const spaceLeft = centerX - workArea.x;
    const threshold = Math.max(220, Math.round(mascotBounds.width * 1.25));
    return spaceRight < threshold && spaceLeft > spaceRight ? 'left' : 'right';
}

/**
 * Computes bounds for the dedicated focusable right-click speech-bubble action popup window,
 * keeping a crisp 32px separation from the mascot and flipping sides cleanly near screen edges.
 */
export function computeMascotMenuBounds(
    mascotBounds: Rect,
    workArea: Rect,
): { bounds: Rect; side: 'left' | 'right' } {
    const width = MASCOT_MENU_WIDTH;
    const height = MASCOT_MENU_HEIGHT;
    const gap = MASCOT_MENU_GAP;

    const rightX = mascotBounds.x + mascotBounds.width + gap;
    const rightFits = rightX + width <= workArea.x + workArea.width;

    let x: number;
    let side: 'left' | 'right';
    if (rightFits) {
        x = rightX;
        side = 'right';
    } else {
        x = Math.max(workArea.x, mascotBounds.x - gap - width);
        side = 'left';
    }

    const idealY = Math.round(mascotBounds.y + (mascotBounds.height - height) / 2);
    const minY = workArea.y + 8;
    const maxY = Math.max(minY, workArea.y + workArea.height - height - 8);
    const y = Math.round(clamp(idealY, minY, maxY));

    return {
        bounds: { x: Math.round(x), y, width, height },
        side,
    };
}

/**
 * Computes compact mascot window bounds tucked tightly against the collapsed screen edge
 * beside the 10x56 edge handle, so ~56px of the mascot's face and peeking paw protrude out.
 */
export function computeMascotEdgePeekBounds(
    edgeHandle: Rect,
    edge: 'left' | 'right',
    cubeScale: number,
    layout: MascotLayout,
    workArea: Rect,
): Rect {
    const safeScale = clamp(cubeScale, 0.75, 1.35);
    const normalized = normalizeMascotLayout(layout);
    const layoutFactor = clamp(normalized.defaultScale, 0.8, 1.25);
    const width = Math.max(72, Math.round(MASCOT_EDGE_PEEK_WIDTH * safeScale * layoutFactor));
    const height = Math.max(84, Math.round(MASCOT_EDGE_PEEK_HEIGHT * safeScale * layoutFactor));

    const x = edge === 'left' ? workArea.x : workArea.x + workArea.width - width;
    const idealY = Math.round(edgeHandle.y + edgeHandle.height / 2 - height / 2);
    const maxY = Math.max(workArea.y, workArea.y + workArea.height - height);
    const y = Math.round(clamp(idealY, workArea.y, maxY));

    return { x, y, width, height };
}

export interface MascotChaseStepResult {
    bounds: Rect;
    phase: 'idle' | 'surprised' | 'running' | 'arrived';
    dirX: -1 | 1;
    progress: number;
    event: Extract<MascotInteractionEvent, { type: 'chase' }> | null;
}

/**
 * Pure deterministic controller for smooth mascot scampering after an independently dragged cube.
 */
export class MascotChaseController {
    private phase: 'idle' | 'surprised' | 'running' = 'idle';
    private currentBounds: Rect | null = null;
    private startBounds: Rect | null = null;
    private targetBounds: Rect | null = null;
    private phaseElapsedMs = 0;
    private runDurationMs = MASCOT_CHASE_MIN_DURATION_MS;
    private dirX: -1 | 1 = 1;

    get isActive(): boolean {
        return this.phase !== 'idle';
    }

    get currentPhase(): 'idle' | 'surprised' | 'running' {
        return this.phase;
    }

    get bounds(): Rect | null {
        return this.currentBounds ? { ...this.currentBounds } : null;
    }

    reset(bounds?: Rect | null): void {
        this.phase = 'idle';
        this.currentBounds = bounds ? { ...bounds } : null;
        this.startBounds = null;
        this.targetBounds = null;
        this.phaseElapsedMs = 0;
        this.runDurationMs = MASCOT_CHASE_MIN_DURATION_MS;
    }

    private computeDuration(distancePx: number, allowShort: boolean): number {
        const rawMs = (distancePx / MASCOT_CHASE_SPEED_PX_PER_SEC) * 1000;
        if (allowShort && distancePx < MASCOT_CHASE_THRESHOLD_PX) {
            return clamp(rawMs, 160, MASCOT_CHASE_MIN_DURATION_MS);
        }
        return clamp(rawMs, MASCOT_CHASE_MIN_DURATION_MS, MASCOT_CHASE_MAX_DURATION_MS);
    }

    /**
     * Starts a chase if distance >= threshold (or on drag release), or seamlessly retargets mid-chase.
     * Returns an initial event if the chase just transitioned into the surprised/running phase.
     */
    startOrRetarget(
        currentBounds: Rect,
        targetBounds: Rect,
        now: number,
        allowBelowThreshold = false,
    ): Extract<MascotInteractionEvent, { type: 'chase' }> | null {
        const from = this.currentBounds ?? currentBounds;
        const dx = targetBounds.x - from.x;
        const dy = targetBounds.y - from.y;
        const dist = Math.hypot(dx, dy);

        if (dist < 1 && from.width === targetBounds.width && from.height === targetBounds.height) {
            return null;
        }
        if (Math.abs(dx) >= 2) {
            this.dirX = dx >= 0 ? 1 : -1;
        }

        if (this.phase === 'running') {
            this.startBounds = { ...from };
            this.currentBounds = { ...from };
            this.targetBounds = { ...targetBounds };
            this.phaseElapsedMs = 0;
            this.runDurationMs = this.computeDuration(dist, true);
            return {
                type: 'chase',
                active: true,
                phase: 'running',
                dirX: this.dirX,
                progress: 0,
                timestamp: now,
            };
        }

        if (this.phase === 'surprised') {
            this.targetBounds = { ...targetBounds };
            this.runDurationMs = this.computeDuration(dist, false);
            return null;
        }

        if (dist < MASCOT_CHASE_THRESHOLD_PX && !allowBelowThreshold) {
            return null;
        }

        this.currentBounds = { ...from };
        this.startBounds = { ...from };
        this.targetBounds = { ...targetBounds };
        this.phaseElapsedMs = 0;
        this.runDurationMs = this.computeDuration(dist, allowBelowThreshold);

        if (dist >= MASCOT_CHASE_THRESHOLD_PX) {
            this.phase = 'surprised';
            return {
                type: 'chase',
                active: true,
                phase: 'surprised',
                dirX: this.dirX,
                progress: 0,
                timestamp: now,
            };
        }

        this.phase = 'running';
        return {
            type: 'chase',
            active: true,
            phase: 'running',
            dirX: this.dirX,
            progress: 0,
            timestamp: now,
        };
    }

    step(dtMs: number, now: number): MascotChaseStepResult {
        const dt = clamp(dtMs, 0, 250);
        if (this.phase === 'idle' || !this.currentBounds || !this.startBounds || !this.targetBounds) {
            return {
                bounds: this.currentBounds ? { ...this.currentBounds } : { x: 0, y: 0, width: 0, height: 0 },
                phase: 'idle',
                dirX: this.dirX,
                progress: 1,
                event: null,
            };
        }

        this.phaseElapsedMs += dt;

        if (this.phase === 'surprised') {
            if (this.phaseElapsedMs >= MASCOT_CHASE_SURPRISE_MS) {
                this.phase = 'running';
                this.phaseElapsedMs = 0;
                this.startBounds = { ...this.currentBounds };
                return {
                    bounds: { ...this.currentBounds },
                    phase: 'running',
                    dirX: this.dirX,
                    progress: 0,
                    event: {
                        type: 'chase',
                        active: true,
                        phase: 'running',
                        dirX: this.dirX,
                        progress: 0,
                        timestamp: now,
                    },
                };
            }
            return {
                bounds: { ...this.currentBounds },
                phase: 'surprised',
                dirX: this.dirX,
                progress: 0,
                event: null,
            };
        }

        const progress = clamp(this.phaseElapsedMs / Math.max(1, this.runDurationMs), 0, 1);
        const ease = 1 - (1 - progress) * (1 - progress);
        const lerp = (a: number, b: number) => Math.round(a + (b - a) * ease);

        const nextBounds: Rect = {
            x: lerp(this.startBounds.x, this.targetBounds.x),
            y: lerp(this.startBounds.y, this.targetBounds.y),
            width: lerp(this.startBounds.width, this.targetBounds.width),
            height: lerp(this.startBounds.height, this.targetBounds.height),
        };
        this.currentBounds = nextBounds;

        if (progress >= 1) {
            const finalBounds = { ...this.targetBounds };
            this.currentBounds = finalBounds;
            this.phase = 'idle';
            this.startBounds = null;
            this.targetBounds = null;
            return {
                bounds: finalBounds,
                phase: 'arrived',
                dirX: this.dirX,
                progress: 1,
                event: {
                    type: 'chase',
                    active: false,
                    arrived: true,
                    dirX: this.dirX,
                    progress: 1,
                    timestamp: now,
                },
            };
        }

        return {
            bounds: { ...nextBounds },
            phase: 'running',
            dirX: this.dirX,
            progress,
            event: {
                type: 'chase',
                active: true,
                phase: 'running',
                dirX: this.dirX,
                progress,
                timestamp: now,
            },
        };
    }
}

export type MascotParticleKind =
    | 'heart'
    | 'sparkle'
    | 'zzz'
    | 'note'
    | 'note2'
    | 'wake'
    | 'dust'
    | 'basketball';

export interface MascotParticleSpec {
    kind: MascotParticleKind;
    symbol: '♥' | '✦' | 'Zzz' | '♪' | '♫' | '!' | '💨' | '🏀';
    offsetX: number;
    offsetY: number;
}

export type MascotMode =
    | 'stand'
    | 'stroll'
    | 'dribble'
    | 'dance'
    | 'chase'
    | 'edge_peek'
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
    actionElapsedMs: number;
    facingDir: -1 | 1;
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
 * Pure deterministic interaction state machine for the desktop mascot companion.
 * Supports relaxed stand + natural blinking + stroll, 4-phase disco dance, chase scamper,
 * edge-collapse peeking, hover quick-actions, toss/head-balance, voice, poke, and sleepy mode.
 */
export class MascotStateMachine {
    private mode: MascotMode = 'stand';
    private modeElapsedMs = 0;
    private idleElapsedMs = 0;
    private breathingElapsedMs = 0;
    private nextAutoPlayMs: number;
    private autoPlayIndex = 0;
    private nextStrollMs: number;

    // Blinking timers
    private blinkCountdownMs: number;
    private blinkRemainingMs = 0;
    private doubleBlinkPending = false;
    private doubleBlinkGapMs = 0;

    // Stroll state
    private strollDir: -1 | 1 = 1;
    private strollWalkMs = 640;
    private strollDustEmitted = false;
    private strollMidDustEmitted = false;

    // Dance state
    private danceParticleTimerMs = 0;
    private danceFinaleEmitted = false;
    private dancePhase3Emitted = false;

    // Dribble state
    private dribbleRightBounceIndex = -1;
    private dribbleLeftBounceIndex = -1;
    private dribbleCrossoverEmitted = false;
    private dribbleFinaleEmitted = false;
    private pokeCycleIndex = 0;

    // Chase state
    private chaseDir: -1 | 1 = 1;
    private chasePhase: 'surprised' | 'running' | 'arrived' = 'running';
    private chaseDustTimerMs = 0;
    private chaseDustToggle = false;
    private chaseArrivedElapsedMs = 0;

    // Edge peek state
    private edgePeekEdge: 'left' | 'right' | null = null;

    // Toss & head balance state
    private tossPeakPx = 30;
    private tossSparkled = false;
    private balanceDurationMs = 7_500;
    private balanceCheerSparkled = false;
    private balanceWobbleSparkled = false;

    // Ambient / reaction state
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
        this.nextStrollMs = this.rollStrollDelay();
        this.blinkCountdownMs = this.rollBlinkDelay();
    }

    get currentMode(): MascotMode {
        return this.mode;
    }

    get edgePeekSide(): 'left' | 'right' | null {
        return this.edgePeekEdge;
    }

    private rollAutoPlayDelay(): number {
        return MASCOT_AUTO_PLAY_MIN_MS + this.random() * (MASCOT_AUTO_PLAY_MAX_MS - MASCOT_AUTO_PLAY_MIN_MS);
    }

    private rollStrollDelay(): number {
        return MASCOT_STROLL_MIN_MS + this.random() * (MASCOT_STROLL_MAX_MS - MASCOT_STROLL_MIN_MS);
    }

    private rollBlinkDelay(): number {
        return MASCOT_BLINK_MIN_MS + this.random() * (MASCOT_BLINK_MAX_MS - MASCOT_BLINK_MIN_MS);
    }

    private emitParticle(kind: MascotParticleKind, offsetX = 0, offsetY = 0): void {
        if (this.env.reducedMotion) return;
        const symbolMap: Record<MascotParticleKind, MascotParticleSpec['symbol']> = {
            heart: '♥',
            sparkle: '✦',
            zzz: 'Zzz',
            note: '♪',
            note2: '♫',
            wake: '!',
            dust: '💨',
            basketball: '🏀',
        };
        this.pendingParticles.push({ kind, symbol: symbolMap[kind], offsetX, offsetY });
    }

    private enterMode(next: MascotMode): void {
        if (this.mode === next) return;
        this.mode = next;
        this.modeElapsedMs = 0;
    }

    private restMode(): MascotMode {
        if (this.edgePeekEdge) return 'edge_peek';
        if (this.env.hovered) return 'peek';
        if (this.voiceListening) return 'voice_listen';
        return 'stand';
    }

    private wakeFromSleep(): void {
        this.idleElapsedMs = 0;
        if (this.mode === 'sleepy') {
            this.wakeHopMs = 340;
            this.emitParticle('wake', 18, -26);
            this.enterMode(this.edgePeekEdge ? 'edge_peek' : 'stand');
        }
    }

    private advanceBlink(dtMs: number): boolean {
        if (this.env.reducedMotion || this.env.idlePowerSaving) {
            this.blinkRemainingMs = 0;
            this.doubleBlinkPending = false;
            this.doubleBlinkGapMs = 0;
            return false;
        }
        if (this.blinkRemainingMs > 0) {
            this.blinkRemainingMs = Math.max(0, this.blinkRemainingMs - dtMs);
            if (this.blinkRemainingMs === 0) {
                if (this.doubleBlinkPending) {
                    this.doubleBlinkPending = false;
                    this.doubleBlinkGapMs = 110;
                } else {
                    this.blinkCountdownMs = this.rollBlinkDelay();
                }
            }
            return this.blinkRemainingMs > 0;
        }
        if (this.doubleBlinkGapMs > 0) {
            this.doubleBlinkGapMs = Math.max(0, this.doubleBlinkGapMs - dtMs);
            if (this.doubleBlinkGapMs === 0) {
                this.blinkRemainingMs = 135;
                return true;
            }
            return false;
        }
        this.blinkCountdownMs -= dtMs;
        if (this.blinkCountdownMs <= 0) {
            this.blinkRemainingMs = 130 + this.random() * 30;
            this.doubleBlinkPending = this.random() < 0.22;
            return true;
        }
        return false;
    }

    setEnvironment(next: Partial<MascotEnvironmentState>): void {
        const wasHovered = this.env.hovered;
        this.env = { ...this.env, ...next };

        if (this.edgePeekEdge) {
            this.dragging = false;
            this.dragTiltDeg = 0;
            this.dragLiftY = 0;
            this.enterMode('edge_peek');
            return;
        }

        if (!this.env.visible) {
            this.dragging = false;
            this.dragTiltDeg = 0;
            this.dragLiftY = 0;
            this.enterMode('stand');
            return;
        }

        if (
            this.env.reducedMotion &&
            (this.mode === 'toss' ||
                this.mode === 'head_balance' ||
                this.mode === 'dance' ||
                this.mode === 'dribble' ||
                this.mode === 'stroll')
        ) {
            this.enterMode('stand');
        }

        if (this.env.hovered && !wasHovered) {
            this.wakeFromSleep();
            this.idleElapsedMs = 0;
            this.peekPopMs = 0;
            if (this.mode !== 'chase') {
                this.enterMode('peek');
            }
        } else if (!this.env.hovered && wasHovered) {
            this.idleElapsedMs = 0;
            if (this.mode === 'peek') {
                this.peekPopMs = this.env.reducedMotion ? 0 : 280;
                this.enterMode(this.voiceListening ? 'voice_listen' : 'stand');
            }
        }
    }

    startToss(peakPx = 30, force = false): void {
        if (this.env.reducedMotion || this.dragging || this.edgePeekEdge) return;
        if (!force && this.env.hovered) return;
        this.wakeFromSleep();
        this.idleElapsedMs = 0;
        this.nextStrollMs = this.rollStrollDelay();
        this.tossPeakPx = clamp(peakPx, 16, 44);
        this.tossSparkled = false;
        this.enterMode('toss');
    }

    startHeadBalance(durationMs?: number, force = false): void {
        if (this.env.reducedMotion || this.dragging || this.edgePeekEdge) return;
        if (!force && this.env.hovered) return;
        this.wakeFromSleep();
        this.idleElapsedMs = 0;
        this.nextStrollMs = this.rollStrollDelay();
        this.balanceDurationMs = clamp(durationMs ?? (6_000 + this.random() * 3_000), 4_000, 10_000);
        this.balanceCheerSparkled = false;
        this.balanceWobbleSparkled = false;
        this.enterMode('head_balance');
    }

    startDance(force = false): void {
        if (this.env.reducedMotion || this.dragging || this.edgePeekEdge) return;
        if (!force && this.env.hovered) return;
        this.wakeFromSleep();
        this.idleElapsedMs = 0;
        this.nextStrollMs = this.rollStrollDelay();
        this.danceParticleTimerMs = 0;
        this.danceFinaleEmitted = false;
        this.dancePhase3Emitted = false;
        this.enterMode('dance');
        this.emitParticle('note', -16, -24);
    }

    startDribble(force = false): void {
        if (this.env.reducedMotion || this.dragging || this.edgePeekEdge) return;
        if (!force && this.env.hovered) return;
        this.wakeFromSleep();
        this.idleElapsedMs = 0;
        this.nextStrollMs = this.rollStrollDelay();
        this.dribbleRightBounceIndex = -1;
        this.dribbleLeftBounceIndex = -1;
        this.dribbleCrossoverEmitted = false;
        this.dribbleFinaleEmitted = false;
        this.enterMode('dribble');
        this.modeElapsedMs = 0;
        this.emitParticle('basketball', 28, -18);
    }

    startStroll(dir?: -1 | 1): void {
        if (this.env.reducedMotion || this.env.hovered || this.dragging || this.edgePeekEdge) return;
        this.wakeFromSleep();
        const steps = 3 + Math.floor(this.random() * 3); // 3-5 tiny footsteps
        this.strollDir = dir ?? (this.random() < 0.5 ? -1 : 1);
        this.strollWalkMs = steps * 150;
        this.strollDustEmitted = false;
        this.strollMidDustEmitted = false;
        this.nextStrollMs = this.rollStrollDelay();
        this.enterMode('stroll');
    }

    startPokeGiggle(): void {
        if (this.edgePeekEdge) return;
        this.wakeFromSleep();
        this.idleElapsedMs = 0;
        this.nextStrollMs = this.rollStrollDelay();
        this.enterMode('poke_giggle');
        this.modeElapsedMs = 0;
        this.emitParticle('heart', -16, -20);
        this.emitParticle('heart', 14, -28);
        this.emitParticle('heart', 2, -34);
    }

    startSleep(): void {
        if (this.dragging || this.edgePeekEdge) return;
        this.sleepyParticleTimerMs = 0;
        this.enterMode('sleepy');
        this.emitParticle('zzz', 16, -26);
    }

    triggerAction(action: MascotQuickAction): void {
        if (this.edgePeekEdge || this.dragging || this.mode === 'chase') return;
        switch (action) {
            case 'dribble':
                this.startDribble(true);
                break;
            case 'dance':
                this.startDance(true);
                break;
            case 'toss':
                this.startToss(32, true);
                break;
            case 'head_balance':
                this.startHeadBalance(undefined, true);
                break;
            case 'poke':
            case 'poke_giggle':
                this.startPokeGiggle();
                break;
            case 'toggle_sleep':
            case 'sleep_toggle':
                if (this.mode === 'sleepy') {
                    this.wakeFromSleep();
                } else {
                    this.startSleep();
                }
                break;
        }
    }

    handleEvent(event: MascotInteractionEvent): void {
        switch (event.type) {
            case 'edge-peek': {
                this.edgePeekEdge = event.edge;
                if (event.edge) {
                    this.dragging = false;
                    this.dragTiltDeg = 0;
                    this.dragLiftY = 0;
                    this.enterMode('edge_peek');
                } else if (this.mode === 'edge_peek') {
                    this.idleElapsedMs = 0;
                    this.enterMode(this.restMode());
                }
                break;
            }
            case 'menu-side': {
                break;
            }
            case 'chase': {
                if (this.edgePeekEdge) break;
                if (event.active) {
                    this.wakeFromSleep();
                    this.idleElapsedMs = 0;
                    this.dragging = false;
                    if (event.dirX === -1 || event.dirX === 1) this.chaseDir = event.dirX;
                    const nextPhase = event.phase ?? 'running';
                    const enteringSurprised =
                        nextPhase === 'surprised' && (this.mode !== 'chase' || this.chasePhase !== 'surprised');
                    this.chasePhase = nextPhase;
                    this.chaseArrivedElapsedMs = 0;
                    if (this.mode !== 'chase') {
                        this.chaseDustTimerMs = 0;
                        this.enterMode('chase');
                    }
                    if (enteringSurprised) {
                        this.modeElapsedMs = 0;
                        this.emitParticle('wake', this.chaseDir * 16, -28);
                    }
                } else if (event.arrived) {
                    if (event.dirX === -1 || event.dirX === 1) this.chaseDir = event.dirX;
                    this.chasePhase = 'arrived';
                    this.chaseArrivedElapsedMs = 0;
                    this.enterMode('chase');
                    this.emitParticle('sparkle', -18, -24);
                    this.emitParticle('sparkle', 20, -28);
                } else if (this.mode === 'chase') {
                    this.enterMode(this.restMode());
                }
                break;
            }
            case 'drag-motion': {
                if (this.edgePeekEdge) break;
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
                    this.enterMode(this.restMode());
                }
                break;
            }
            case 'cube-spin': {
                if (this.edgePeekEdge) break;
                this.wakeFromSleep();
                this.idleElapsedMs = 0;
                if (!this.dragging && !this.env.hovered && !this.voiceListening && this.mode !== 'chase') {
                    this.spinWiggleDir = event.dx >= 0 ? 1 : -1;
                    this.enterMode('spin_react');
                    this.modeElapsedMs = 0;
                }
                break;
            }
            case 'voice-listen': {
                this.voiceListening = event.active;
                if (this.edgePeekEdge) break;
                if (event.active) {
                    this.wakeFromSleep();
                    this.idleElapsedMs = 0;
                    this.voiceParticleTimerMs = 0;
                    this.enterMode('voice_listen');
                    this.emitParticle('note', 22, -24);
                } else if (this.mode === 'voice_listen') {
                    this.enterMode(this.restMode());
                }
                break;
            }
            case 'voice-done': {
                this.voiceListening = false;
                if (this.edgePeekEdge) break;
                this.wakeFromSleep();
                this.idleElapsedMs = 0;
                this.enterMode('voice_cheer');
                this.emitParticle('sparkle', -18, -22);
                this.emitParticle('sparkle', 20, -28);
                break;
            }
            case 'poke': {
                if (this.edgePeekEdge) break;
                const wasSleeping = this.mode === 'sleepy';
                this.wakeFromSleep();
                this.idleElapsedMs = 0;
                if (wasSleeping || this.env.reducedMotion || this.env.hovered) {
                    this.startPokeGiggle();
                    break;
                }
                const sequence = ['dribble', 'toss', 'head_balance', 'dance', 'poke_giggle'] as const;
                const chosen = sequence[this.pokeCycleIndex % sequence.length];
                this.pokeCycleIndex++;
                if (chosen === 'dribble') {
                    this.startDribble(true);
                } else if (chosen === 'toss') {
                    this.startToss(76, true);
                } else if (chosen === 'head_balance') {
                    this.startHeadBalance(undefined, true);
                } else if (chosen === 'dance') {
                    this.startDance(true);
                } else {
                    this.startPokeGiggle();
                }
                break;
            }
            case 'wake': {
                this.wakeFromSleep();
                break;
            }
            case 'quick-action': {
                this.triggerAction(event.action);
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
            !this.edgePeekEdge &&
            !this.env.hovered &&
            !this.env.interactionActive &&
            !this.dragging &&
            !this.voiceListening &&
            (this.mode === 'stand' || this.mode === 'cradle');

        if (canAdvanceIdle) {
            this.idleElapsedMs += clampedDt;
            if (this.idleElapsedMs >= MASCOT_SLEEPY_TIMEOUT_MS) {
                this.startSleep();
            } else if (!this.env.reducedMotion && !this.env.idlePowerSaving) {
                this.nextAutoPlayMs -= clampedDt;
                this.nextStrollMs -= clampedDt;
                if (this.nextAutoPlayMs <= 0) {
                    const order = ['toss', 'dribble', 'head_balance', 'dance'] as const;
                    const kind = order[this.autoPlayIndex % order.length];
                    this.autoPlayIndex++;
                    this.nextAutoPlayMs = this.rollAutoPlayDelay();
                    if (kind === 'toss') this.startToss(30);
                    else if (kind === 'dribble') this.startDribble();
                    else if (kind === 'head_balance') this.startHeadBalance();
                    else this.startDance();
                } else if (this.nextStrollMs <= 0) {
                    this.startStroll();
                }
            }
        }

        let pose: MascotPose = 'stand_idle';
        let facingDir: -1 | 1 = 1;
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
            case 'stand':
            case 'cradle': {
                const blinking = this.advanceBlink(clampedDt);
                pose = blinking ? 'stand_blink' : 'stand_idle';
                if (!this.env.reducedMotion && !this.env.idlePowerSaving) {
                    const breath = Math.sin((this.breathingElapsedMs / 3200) * Math.PI * 2);
                    scaleX = 1 + breath * 0.022;
                    scaleY = 1 - breath * 0.024;
                    translateY = breath * 1.4;
                    // Occasional curious gentle head tilt (±4°)
                    const tiltWave = Math.sin((this.breathingElapsedMs / 7600) * Math.PI * 2);
                    if (Math.abs(tiltWave) > 0.62) {
                        const t = (Math.abs(tiltWave) - 0.62) / 0.38;
                        rotateDeg = Math.sign(tiltWave) * t * 4;
                    }
                }
                break;
            }
            case 'stroll': {
                const t = this.modeElapsedMs;
                const walkOutEnd = this.strollWalkMs;
                const pauseEnd = walkOutEnd + 420;
                const walkBackEnd = pauseEnd + this.strollWalkMs;
                const settleEnd = walkBackEnd + 240;

                if (t < walkOutEnd) {
                    pose = 'run_right';
                    facingDir = this.strollDir;
                    const u = clamp(t / Math.max(1, walkOutEnd), 0, 1);
                    const hopPhase = (t / 120) * Math.PI;
                    translateX = this.strollDir * 14 * u;
                    translateY = -Math.abs(Math.sin(hopPhase)) * 4.5;
                    rotateDeg = this.strollDir * Math.sin(hopPhase) * 4.5;
                    scaleX = this.strollDir;
                    if (!this.strollDustEmitted && u > 0.15) {
                        this.strollDustEmitted = true;
                        this.emitParticle('dust', -this.strollDir * 18, 16);
                    }
                } else if (t < pauseEnd) {
                    const pt = t - walkOutEnd;
                    pose = pt >= 130 && pt <= 270 ? 'stand_blink' : 'stand_idle';
                    facingDir = this.strollDir;
                    translateX = this.strollDir * 14;
                    scaleX = this.strollDir;
                    rotateDeg = this.strollDir * 3;
                } else if (t < walkBackEnd) {
                    pose = 'run_right';
                    facingDir = -this.strollDir as -1 | 1;
                    const u = clamp((t - pauseEnd) / Math.max(1, this.strollWalkMs), 0, 1);
                    const hopPhase = ((t - pauseEnd) / 120) * Math.PI;
                    translateX = this.strollDir * 14 * (1 - u);
                    translateY = -Math.abs(Math.sin(hopPhase)) * 4.5;
                    rotateDeg = -this.strollDir * Math.sin(hopPhase) * 4.5;
                    scaleX = -this.strollDir;
                    if (!this.strollMidDustEmitted && u > 0.2) {
                        this.strollMidDustEmitted = true;
                        this.emitParticle('sparkle', this.strollDir * 14, -18);
                    }
                } else if (t < settleEnd) {
                    const st = t - walkBackEnd;
                    pose = st >= 40 && st <= 180 ? 'stand_blink' : 'stand_idle';
                    facingDir = 1;
                    translateX = 0;
                    scaleX = 1;
                } else {
                    this.enterMode(this.restMode());
                }
                break;
            }
            case 'dribble': {
                const t = this.modeElapsedMs;
                const phase1End = 450;
                const phase2End = 3200;
                const phase3End = 3700;
                const phase4End = 5500;
                const phase5End = MASCOT_DRIBBLE_DURATION_MS;
                const handX = 72;
                const palmY = 158;
                const floorDrop = 64; // bounces between +158 (touching slapping palm) and +222 (floor beside feet)

                if (t < phase1End) {
                    // Phase 1 (0-450ms): pull cube cleanly down from above head right into Lulu's outstretched right hand
                    pose = 'dribble';
                    facingDir = 1;
                    const u = clamp(t / phase1End, 0, 1);
                    const ease = u * u * (3 - 2 * u);
                    cubeOffsetX = Math.round(handX * ease);
                    cubeOffsetY = Math.round((palmY + 12) * ease);
                    translateY = 3 * ease;
                    rotateDeg = 3.5 * ease;
                    scaleX = 1 + 0.03 * Math.sin(u * Math.PI);
                    scaleY = 1 - 0.03 * Math.sin(u * Math.PI);
                } else if (t < phase2End) {
                    // Phase 2 (450-3200ms): 5 rhythmic right-hand dribbles directly under Lulu's palm (dx: +72, dy: +158..+222)
                    pose = 'dribble';
                    facingDir = 1;
                    const cycle = (t - phase1End) / 550;
                    const bounceIndex = Math.floor(cycle);
                    const phase = cycle % 1;
                    const drop = 1 - Math.pow(Math.abs(Math.cos(phase * Math.PI)), 0.55);
                    cubeOffsetX = handX;
                    cubeOffsetY = Math.round(palmY + floorDrop * drop);
                    const slap = Math.sin(phase * Math.PI);
                    translateY = 2.5 * slap;
                    rotateDeg = 3 + 3.5 * slap;
                    scaleX = 1 + 0.035 * slap;
                    scaleY = 1 - 0.035 * slap;
                    if (bounceIndex !== this.dribbleRightBounceIndex) {
                        this.dribbleRightBounceIndex = bounceIndex;
                        if (bounceIndex === 1 || bounceIndex === 3) {
                            this.emitParticle('basketball', 34, -14);
                        }
                    }
                } else if (t < phase3End) {
                    // Phase 3 (3200-3700ms): crossover bounce in front of knees from right (+72) to left (-72)
                    pose = 'dribble';
                    facingDir = -1;
                    const u = clamp((t - phase2End) / (phase3End - phase2End), 0, 1);
                    const arc = Math.sin(u * Math.PI);
                    cubeOffsetX = Math.round(handX - handX * 2 * u);
                    cubeOffsetY = Math.round(palmY + 24 + 34 * arc);
                    translateX = -4 * arc;
                    translateY = 3.5 * arc;
                    rotateDeg = -5 * arc;
                    scaleX = -(1 + 0.04 * arc);
                    scaleY = 1 - 0.04 * arc;
                    if (!this.dribbleCrossoverEmitted) {
                        this.dribbleCrossoverEmitted = true;
                        this.emitParticle('sparkle', 0, -24);
                        this.emitParticle('basketball', -24, -16);
                    }
                } else if (t < phase4End) {
                    // Phase 4 (3700-5500ms): 3 left-hand dribbles directly under Lulu's mirrored left palm (dx: -72, dy: +158..+222)
                    pose = 'dribble';
                    facingDir = -1;
                    const cycle = (t - phase3End) / 600;
                    const bounceIndex = Math.floor(cycle);
                    const phase = cycle % 1;
                    const drop = 1 - Math.pow(Math.abs(Math.cos(phase * Math.PI)), 0.55);
                    cubeOffsetX = -handX;
                    cubeOffsetY = Math.round(palmY + floorDrop * drop);
                    const slap = Math.sin(phase * Math.PI);
                    translateY = 2.5 * slap;
                    rotateDeg = -(3 + 3.5 * slap);
                    scaleX = -(1 + 0.035 * slap);
                    scaleY = 1 - 0.035 * slap;
                    if (bounceIndex !== this.dribbleLeftBounceIndex) {
                        this.dribbleLeftBounceIndex = bounceIndex;
                        if (bounceIndex === 1) {
                            this.emitParticle('basketball', -34, -14);
                        }
                    }
                } else if (t < phase5End) {
                    // Phase 5 (5500-6200ms): celebratory pop-toss arcing cube smoothly back up to resting (0, 0)
                    pose = 'hold_happy';
                    facingDir = 1;
                    blush = true;
                    const u = clamp((t - phase4End) / (phase5End - phase4End), 0, 1);
                    const inv = 1 - u;
                    cubeOffsetX = Math.round(-handX * inv * inv);
                    cubeOffsetY = Math.round(palmY * inv * inv - 42 * Math.sin(u * Math.PI));
                    const hop = Math.sin(u * Math.PI * 2) * (1 - u * 0.65);
                    translateY = -Math.abs(hop) * 6;
                    scaleX = 1 + 0.06 * hop;
                    scaleY = 1 - 0.05 * hop;
                    rotateDeg = Math.sin(u * Math.PI) * 4 * inv;
                    if (!this.dribbleFinaleEmitted) {
                        this.dribbleFinaleEmitted = true;
                        this.emitParticle('sparkle', -18, -24);
                        this.emitParticle('heart', 18, -28);
                    }
                } else {
                    this.enterMode(this.restMode());
                }
                break;
            }
            case 'dance': {
                const t = this.modeElapsedMs;
                const phase1End = 1700;
                const phase2End = 3400;
                const phase3End = 5000;
                const finaleEnd = MASCOT_DANCE_DURATION_MS;

                if (t < phase1End) {
                    // Phase 1 (0-1.7s, Groove Sway)
                    const u = t / phase1End;
                    const beat = Math.floor(t / 425);
                    pose = beat % 3 === 0 ? 'dance_a' : beat % 3 === 1 ? 'stand_idle' : 'dance_b';
                    const sway = Math.sin(u * Math.PI * 4);
                    translateX = sway * 10;
                    translateY = -Math.abs(sway) * 5;
                    rotateDeg = sway * 8;
                    scaleX = beat % 2 === 0 ? 1 : -1;
                    scaleY = 1 + Math.abs(sway) * 0.04;
                    cubeOffsetX = Math.round(sway * 5);
                    cubeOffsetY = Math.round(-Math.abs(sway) * 5);
                    this.danceParticleTimerMs += clampedDt;
                    if (this.danceParticleTimerMs >= 520) {
                        this.danceParticleTimerMs = 0;
                        this.emitParticle('note', (this.random() - 0.5) * 34, -26);
                    }
                } else if (t < phase2End) {
                    // Phase 2 (1.7-3.4s, Patter Hop + Cube Disco Sync)
                    const pt = t - phase1End;
                    const hopPhase = (pt / 140) * Math.PI;
                    const beat = Math.floor(pt / 280);
                    pose = beat % 2 === 0 ? 'cradle_up' : 'hold_happy';
                    translateY = -Math.abs(Math.sin(hopPhase)) * 7;
                    translateX = Math.sin(pt / 280 * Math.PI) * 5;
                    rotateDeg = Math.sin(hopPhase * 0.5) * 7;
                    scaleX = 1 + 0.05 * Math.cos(hopPhase);
                    scaleY = 1 - 0.05 * Math.cos(hopPhase);
                    cubeOffsetX = Math.round(Math.sin((pt / 280) * Math.PI) * 12);
                    cubeOffsetY = Math.round(-16 * Math.abs(Math.sin(hopPhase)));
                    this.danceParticleTimerMs += clampedDt;
                    if (this.danceParticleTimerMs >= 420) {
                        this.danceParticleTimerMs = 0;
                        this.emitParticle(beat % 2 === 0 ? 'note' : 'note2', (this.random() - 0.5) * 38, -28);
                    }
                } else if (t < phase3End) {
                    // Phase 3 (3.4-5.0s, Spin & Wiggle)
                    const pt = t - phase2End;
                    const u = clamp(pt / (phase3End - phase2End), 0, 1);
                    if (!this.dancePhase3Emitted) {
                        this.dancePhase3Emitted = true;
                        this.emitParticle('note2', -20, -24);
                        this.emitParticle('sparkle', 20, -26);
                    }
                    pose = Math.floor(u * 4) % 2 === 0 ? 'dance_a' : 'dance_b';
                    // Smooth 360° horizontal spin illusion (1 -> 0.12 -> -1 -> 0.12 -> 1)
                    const rawCos = Math.cos(u * Math.PI * 2);
                    scaleX = (rawCos >= 0 ? 1 : -1) * Math.max(0.12, Math.abs(rawCos));
                    scaleY = 1 + 0.06 * Math.sin(u * Math.PI * 2);
                    translateY = -Math.abs(Math.sin(u * Math.PI * 2)) * 9;
                    rotateDeg = Math.sin(u * Math.PI * 4) * 9;
                    cubeOffsetX = Math.round(Math.sin(u * Math.PI * 4) * 10);
                    cubeOffsetY = Math.round(-12 * Math.abs(Math.sin(u * Math.PI * 2)));
                    this.danceParticleTimerMs += clampedDt;
                    if (this.danceParticleTimerMs >= 320) {
                        this.danceParticleTimerMs = 0;
                        this.emitParticle(
                            this.random() < 0.5 ? 'sparkle' : 'note2',
                            (this.random() - 0.5) * 44,
                            -22 - this.random() * 14,
                        );
                    }
                } else if (t < finaleEnd) {
                    // Phase 4 (5.0-6.5s, Finale Bow & Heart)
                    const u = clamp((t - phase3End) / (finaleEnd - phase3End), 0, 1);
                    pose = 'hold_happy';
                    blush = true;
                    if (!this.danceFinaleEmitted) {
                        this.danceFinaleEmitted = true;
                        this.emitParticle('heart', -18, -24);
                        this.emitParticle('heart', 18, -30);
                        this.emitParticle('sparkle', 0, -34);
                    }
                    const bounce = Math.sin(u * Math.PI * 2) * (1 - u * 0.7);
                    translateY = -Math.abs(bounce) * 7;
                    scaleX = 1 + 0.08 * bounce;
                    scaleY = 1 - 0.06 * bounce;
                    rotateDeg = Math.sin(u * Math.PI) * 5 * (1 - u);
                    cubeOffsetY = Math.round(-10 * Math.sin(u * Math.PI) * (1 - u));
                    cubeOffsetX = 0;
                } else {
                    this.enterMode(this.restMode());
                }
                break;
            }
            case 'chase': {
                if (this.chasePhase === 'surprised') {
                    pose = 'stand_idle';
                    facingDir = this.chaseDir;
                    const u = clamp(this.modeElapsedMs / MASCOT_CHASE_SURPRISE_MS, 0, 1);
                    const hop = Math.sin(u * Math.PI);
                    translateY = -8 * hop;
                    scaleX = this.chaseDir * (1 - 0.06 * hop);
                    scaleY = 1 + 0.09 * hop;
                    rotateDeg = -this.chaseDir * 5 * hop;
                } else if (this.chasePhase === 'running') {
                    pose = 'run_right';
                    facingDir = this.chaseDir;
                    const stepPhase = (this.modeElapsedMs / 115) * Math.PI;
                    scaleX = this.chaseDir;
                    scaleY = 1 + Math.sin(stepPhase * 2) * 0.04;
                    translateY = -Math.abs(Math.sin(stepPhase)) * 6.5;
                    rotateDeg = this.chaseDir * (6 + Math.sin(stepPhase) * 3);
                    this.chaseDustTimerMs += clampedDt;
                    if (this.chaseDustTimerMs >= 180) {
                        this.chaseDustTimerMs = 0;
                        this.chaseDustToggle = !this.chaseDustToggle;
                        this.emitParticle(
                            this.chaseDustToggle ? 'dust' : 'sparkle',
                            -this.chaseDir * 22,
                            14,
                        );
                    }
                } else {
                    // Arrived celebration: cute braking lean + hold_happy ^ ^
                    this.chaseArrivedElapsedMs += clampedDt;
                    const t = this.chaseArrivedElapsedMs;
                    pose = 'hold_happy';
                    blush = true;
                    if (t < 220) {
                        facingDir = this.chaseDir;
                        const u = t / 220;
                        rotateDeg = -this.chaseDir * 10 * (1 - u);
                        scaleX = this.chaseDir * (1 + 0.09 * (1 - u));
                        scaleY = 1 - 0.09 * (1 - u);
                        translateY = 4 * (1 - u);
                    } else if (t < 720) {
                        facingDir = 1;
                        const u = (t - 220) / 500;
                        const hop = Math.sin(u * Math.PI * 2) * (1 - u);
                        translateY = -Math.abs(hop) * 6;
                        scaleX = 1 + 0.06 * hop;
                        scaleY = 1 - 0.05 * hop;
                    } else {
                        this.enterMode(this.restMode());
                    }
                }
                break;
            }
            case 'edge_peek': {
                const blinking = this.advanceBlink(clampedDt);
                pose = blinking ? 'stand_blink' : 'peek_edge';
                const isLeft = this.edgePeekEdge !== 'right';
                facingDir = isLeft ? 1 : -1;
                const sway = !this.env.reducedMotion ? Math.sin((this.breathingElapsedMs / 2600) * Math.PI * 2) * 1.6 : 0;
                scaleX = isLeft ? 1 : -1;
                scaleY = 1;
                rotateDeg = (isLeft ? 22 : -22) + sway;
                translateX = isLeft ? -18 : 18;
                translateY = !this.env.reducedMotion ? Math.sin((this.breathingElapsedMs / 3200) * Math.PI * 2) * 1.5 : 0;
                cubeOffsetX = 0;
                cubeOffsetY = 0;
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
                const windupEnd = 260;
                const flightDuration = 820;
                const flightEnd = windupEnd + flightDuration;
                const catchEnd = flightEnd + 780;
                const cuppedHandsY = 126;
                const apexY = -Math.max(68, this.tossPeakPx);

                if (t < windupEnd) {
                    // Crouch and pull cube right into Lulu's cupped hands before launching
                    pose = 'cradle_up';
                    const u = t / windupEnd;
                    const ease = u * u * (3 - 2 * u);
                    scaleX = 1 + 0.10 * Math.sin(u * Math.PI);
                    scaleY = 1 - 0.12 * Math.sin(u * Math.PI);
                    translateY = 5 * ease;
                    cubeOffsetY = Math.round(cuppedHandsY * ease);
                } else if (t < flightEnd) {
                    // Launch skyward from cuppedHandsY -> apexY -> back down to cuppedHandsY
                    pose = 'cradle_up';
                    const u = (t - windupEnd) / flightDuration;
                    const arc = 4 * u * (1 - u);
                    cubeOffsetY = Math.round(cuppedHandsY + (apexY - cuppedHandsY) * arc);
                    const stretch = Math.sin(u * Math.PI);
                    scaleX = 1 - 0.05 * stretch;
                    scaleY = 1 + 0.07 * stretch;
                    translateY = -4 * stretch;
                } else if (t < catchEnd) {
                    // Cushion catch in hands then float smoothly back to resting (0, 0)
                    pose = 'hold_happy';
                    blush = true;
                    if (!this.tossSparkled) {
                        this.tossSparkled = true;
                        this.emitParticle('sparkle', -20, -24);
                        this.emitParticle('sparkle', 20, -28);
                    }
                    const u = (t - flightEnd) / 780;
                    const inv = 1 - u;
                    cubeOffsetY = Math.round(cuppedHandsY * inv * inv);
                    const squat = Math.exp(-u * 6.5) * Math.sin(u * Math.PI * 3);
                    scaleX = 1 + 0.11 * squat;
                    scaleY = 1 - 0.11 * squat;
                    translateY = 4 * Math.max(0, squat);
                } else {
                    this.enterMode(this.restMode());
                }
                break;
            }
            case 'head_balance': {
                const t = this.modeElapsedMs;
                const entryEnd = 360;
                const wobbleStart = this.balanceDurationMs - 1400;
                const tossBackStart = this.balanceDurationMs - 520;
                const cheerEnd = this.balanceDurationMs + 550;
                const headRestY = 50;

                if (t < entryEnd) {
                    pose = 'head_balance';
                    const u = t / entryEnd;
                    const ease = u * u * (3 - 2 * u);
                    cubeOffsetY = Math.round(headRestY * ease);
                    scaleX = 1 + 0.04 * Math.sin(u * Math.PI);
                    scaleY = 1 - 0.05 * Math.sin(u * Math.PI);
                } else if (t < wobbleStart) {
                    pose = 'head_balance';
                    const sway = Math.sin(((t - entryEnd) / 1400) * Math.PI * 2);
                    rotateDeg = sway * 6;
                    translateX = sway * 3;
                    cubeOffsetY = headRestY + Math.round(Math.abs(sway) * 3);
                    cubeOffsetX = Math.round(sway * 14);
                } else if (t < tossBackStart) {
                    pose = 'head_balance';
                    if (!this.balanceWobbleSparkled) {
                        this.balanceWobbleSparkled = true;
                        this.emitParticle('wake', -22, -26);
                    }
                    const u = (t - wobbleStart) / (tossBackStart - wobbleStart);
                    const wobble = Math.sin(u * Math.PI * 5) * (1 - u * 0.25);
                    rotateDeg = wobble * 11;
                    translateX = wobble * 4.5;
                    cubeOffsetY = headRestY + Math.round(Math.abs(wobble) * 4);
                    cubeOffsetX = Math.round(wobble * 18);
                } else if (t < this.balanceDurationMs) {
                    pose = 'cradle_up';
                    const u = (t - tossBackStart) / (this.balanceDurationMs - tossBackStart);
                    const arc = headRestY * (1 - u) - 24 * Math.sin(u * Math.PI);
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
                    this.enterMode(this.restMode());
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
                    this.enterMode(this.restMode());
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
                    this.enterMode(this.restMode());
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
                    this.enterMode(this.restMode());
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
        if (!this.env.reducedMotion && this.mode !== 'edge_peek') {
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

        if (this.env.reducedMotion && this.mode !== 'edge_peek') {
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
            (this.mode !== 'stand' && this.mode !== 'cradle' ||
                !this.env.idlePowerSaving ||
                this.landingBounceMs > 0 ||
                this.wakeHopMs > 0 ||
                this.peekPopMs > 0 ||
                particles.length > 0);

        return {
            mode: this.mode,
            pose,
            actionElapsedMs: this.modeElapsedMs,
            facingDir,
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
