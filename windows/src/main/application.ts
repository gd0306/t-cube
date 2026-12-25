import { AI_ACTIONS, BUILT_IN_ACTIONS, builtInActionTarget, AI_WORK_FACES, type AIWorkFaceID, isBatchLaunchableItem, isURLTarget, matchAIActionTarget, SYSTEM_SETTINGS, type BuiltInActionId, type CubeAIActionTarget } from '../shared/shortcut-targets';
import { validateTarget } from './targets';
import { addTarget, moveTarget, moveTargetToFace, normalizeConfiguration, removeTarget, renameGroup, renameTarget, replaceGroup, resolveAppearance } from '../core/configuration';
import { emptyDisplayPositionMemory, rememberDisplayPosition, restoreDisplayPosition, type DisplayDescriptor, type DisplayPositionMemory } from '../core/display-placement';
import type { DisplayPositionPersistence } from './display-position-store';
import { HoverGeometry } from '../core/hover';
import type { ConfigurationStore } from '../core/store';
import type { InputState } from '../native/win32';
import type { CollectibleBatchDrawResult, CollectibleDrawResult, CollectiblePresentation, CollectibleSnapshot, CollectibleThemeId } from '../shared/collectibles';
import type { RemoteGrantSyncResult } from '../shared/device-identity';
import { clampMascotCubeOffset, type MascotCubeOffsetRequest, type MascotInteractionEvent, type MascotMenuAction, type MascotSnapshot, type MascotSyncResult } from '../shared/mascot';
import type { Configuration, Face, Hit, LauncherItem, Placement, Point, Rect, RotationDrag, Snapshot, TargetRequest, URLTargetRequest, ViewState } from '../shared/contracts';
import type { CollectibleStore } from './collectible-store';
import type { DeviceGrantClient } from './device-grant-client';
import type { MascotStore } from './mascot-store';

export interface HostServices {
    platform: string;
    cursor(): Point;
    input(): InputState;
    screens(): Rect[];
    displays?(): DisplayDescriptor[];
    displayPositions?: DisplayPositionPersistence;
    setFrame(frame: Rect): void;
    setVisible(visible: boolean): void;
    summonShortcutStatus?(): ViewState['summonShortcut'];
    openPath(path: string): Promise<string>;
    openExternal(url: string): Promise<void>;
    runAction?(actionId: BuiltInActionId): Promise<void>;
    runAIAction?(target: CubeAIActionTarget, slotTitle: string): Promise<void>;
    voiceHoldEnabled?(): boolean;
    voiceHoldDurationMs?: number;
    onVoiceHoldStart?(): void;
    onVoiceHoldRelease?(): void;
    showSettings(): void;
    showExpanded(face: Face): void;
    closeExpanded(): void;
    stateChanged(state: ViewState): void;
    iconsChanged(icons: Record<string, string>): void;
    error(message: string): void;
    validateTarget(path: string, kind?: LauncherItem['kind']): Promise<LauncherItem>;
    chooseTarget(request: TargetRequest): Promise<string[]>;
    quit(): void;
    refreshIcons(configuration: Configuration): Promise<Record<string, string>>;
    collectibles?: CollectibleStore;
    collectiblePreviewDurationMs?: number;
    nowMs?: () => number;
    collectiblesChanged?(snapshot: CollectibleSnapshot): void;
    revealCollectiblesFile?(filePath: string): Promise<void> | void;
    copyText?(text: string): Promise<void> | void;
    deviceIdProvider?: () => Promise<string>;
    deviceGrantClient?: DeviceGrantClient;
    appVersion?: string;
    mascotStore?: MascotStore;
    mascotChanged?(snapshot: MascotSnapshot): void;
    mascotInteraction?(event: MascotInteractionEvent): void;
    setMascotCubeOffset?(offset: { dx: number; dy: number }): void;
    onWidgetDragEnd?(frame: Rect): void;
    restoreFromMascotEdgePeek?(): void;
    openMascotMenu?(): void;
    closeMascotMenu?(): void;
}
function hasClassicAppearanceChange(previous: Configuration, next: Configuration): boolean {
    if (
        previous.appearance.primaryHex !== next.appearance.primaryHex ||
        previous.appearance.secondaryHex !== next.appearance.secondaryHex ||
        previous.appearance.glowIntensity !== next.appearance.glowIntensity ||
        previous.appearance.surfaceStyle !== next.appearance.surfaceStyle ||
        previous.appearance.material !== next.appearance.material
    ) {
        return true;
    }
    if (previous.themeCycle.isEnabled !== next.themeCycle.isEnabled) return true;
    if (next.themeCycle.isEnabled) {
        return (
            previous.themeCycle.intervalSeconds !== next.themeCycle.intervalSeconds ||
            previous.themeCycle.themes.length !== next.themeCycle.themes.length ||
            previous.themeCycle.themes.some((theme, index) => theme !== next.themeCycle.themes[index])
        );
    }
    return false;
}
interface Gesture {
    id: number; source: 'widget' | 'mascot'; button: 0 | 2; origin: Point; frame: Rect; movedFrame: Rect;
    lastPointer: Point; lastSampleAt: number;
    dragged: boolean; moveOnly: boolean; released: boolean; releasedAt: number;
    startedAt: number; voiceTriggered: boolean;
    nativeDownSeen: boolean;
    hit: Hit | null | undefined;
}

/** Application state is independent of Electron, so input and persistence can be verified without opening other apps. */
export class LauncherHost {
    readonly geometry: HoverGeometry;
    private configuration: Configuration;
    private gesture: Gesture | null = null;
    private rotationDrag: RotationDrag | null = null;
    private sequence = 0;
    private visible = true;
    private presentationHidden = false;
    get manualVisible(): boolean { return this.visible; }
    get activeDragSource(): 'widget' | 'mascot' | null {
        const gesture = this.gesture;
        if (!gesture || gesture.released || !gesture.dragged || gesture.button !== 0) return null;
        return gesture.source;
    }
    /** Sample before Ctrl shrinks hover geometry; callers latch this reservation until release. */
    get controlHoldReserved(): boolean {
        if (!this.visible || this.presentationHidden) return false;
        if (this.gesture && !this.gesture.released) return true;
        // A queued first Ctrl make can be consumed after the pointer has already exited.
        // Preserve the last sampled hover until poll observes that Ctrl transition.
        if (!this.controlHeld && this.geometry.hovered) return true;
        const pointer = this.services.cursor(), frame = this.geometry.displayFrame;
        return pointer.x >= frame.x && pointer.y >= frame.y
            && pointer.x < frame.x + frame.width && pointer.y < frame.y + frame.height;
    }
    /** Transient desktop hiding must never change tray intent or saved geometry. */
    setPresentationHidden(hidden: boolean): void {
        if (this.presentationHidden === hidden) return;
        this.presentationHidden = hidden;
        if (hidden) this.geometry.resetHover();
        this.services.setVisible(this.visible && !hidden); this.publish();
    }
    private idlePowerSaving = false;
    setIdlePowerSaving(enabled: boolean): void { this.idlePowerSaving = enabled; this.publish(); }
    private reducedMotion = false;
    private controlHeld = false;
    private expandedFace: Face | null = null;
    private icons: Record<string, string> = {};
    private configVersion = 0;
    private lastState = '';
    private lastFrame = '';
    private elapsed = 0;
    private cycleEpoch = 0;
    private iconGeneration = 0;
    private position: Point | null = null;
    private displayMemory: DisplayPositionMemory = emptyDisplayPositionMemory();
    private displayPositionsInitialized = false;
    private pointer: Point | null = null;
    private readonly pendingSideEffects = new Set<Promise<void>>();
    private readonly pendingPersistence = new Set<Promise<unknown>>();
    private readonly collectibles: CollectibleStore | null;
    private collectiblesInitialized = false;
    private collectiblesInitPromise: Promise<CollectibleSnapshot> | null = null;
    private collectiblePreview: CollectiblePresentation | null = null;
    private collectibleAwakeningStartedAt = 0;
    private previewTimer: NodeJS.Timeout | null = null;
    private previewToken = 0;
    private resolvedDeviceId: string | null = null;
    private deviceIdPromise: Promise<string> | null = null;
    private activeGrantSync: Promise<RemoteGrantSyncResult> | null = null;
    private readonly mascotStore: MascotStore | null;
    private mascotCubeOffset: { dx: number; dy: number } = { dx: 0, dy: 0 };
    private mascotSleeping = false;
    private lastSpinPulseAt = 0;
    get isMascotSleeping(): boolean { return this.mascotSleeping; }
    constructor(private readonly store: ConfigurationStore, private readonly services: HostServices) {
        this.collectibles = services.collectibles ?? null;
        this.mascotStore = services.mascotStore ?? null;
        this.configuration = store.snapshot;
        const size = 164 * this.configuration.scale;
        this.geometry = new HoverGeometry({ ...(this.configuration.windowPosition ?? { x: 120, y: 120 }), width: size, height: size }, this.configuration.hover, services.screens, () => this.elapsed);
        this.geometry.onUserPositionCommit = point => { this.position = point; };
        this.publish();
    }
    get drawTickets(): number {
        if (!this.collectibles) return 0;
        const snap = this.collectibles.snapshot;
        if (this.collectibles.isReadOnly || snap.readOnlyError !== null) return 0;
        return Math.max(0, snap.state.drawTickets);
    }
    get activeCollectiblePresentation(): CollectiblePresentation | undefined {
        if (this.collectiblePreview) return { ...this.collectiblePreview };
        const equipped = this.collectibles?.effectiveEquippedThemeId;
        if (!equipped) return undefined;
        return { theme: equipped, startedAt: this.collectibleAwakeningStartedAt, isPreview: false };
    }
    get presentationState() {
        return {
            visible: this.visible && !this.presentationHidden, hovered: this.geometry.hovered,
            interactionActive: Boolean(this.gesture && !this.gesture.released), expandedFace: this.expandedFace,
            edgeCollapseEnabled: this.configuration.edgeCollapseEnabled, hideWhenFullscreen: this.configuration.hideWhenFullscreen,
        };
    }
    get snapshot(): Snapshot {
        return { state: structuredClone(this.viewState()), icons: { ...this.icons } };
    }
    // Internal comparison only. Clone at the boundary before exposing mutable state.
    private viewState(): ViewState {
        const resolved = resolveAppearance(this.configuration, this.elapsed - this.cycleEpoch);
        const collectible = this.activeCollectiblePresentation;
        const { visible, hovered, interactionActive, expandedFace } = this.presentationState;
        let pointer: Point | null = null;
        if (resolved.appearance.material === 'slime' && this.visible && this.geometry.hovered && !interactionActive && this.pointer) {
            const frame = this.geometry.displayFrame;
            pointer = { x: Math.max(0, Math.min(1, (this.pointer.x - frame.x) / frame.width)),
                y: Math.max(0, Math.min(1, (this.pointer.y - frame.y) / frame.height)) };
        }
        let hoverPointer: Point | null = null;
        if (this.visible && this.geometry.hovered && !interactionActive && this.pointer
            && Object.values(this.configuration.groups).some(group => group.slots.some(Boolean))) {
            const frame = this.geometry.displayFrame;
            const x = (this.pointer.x - frame.x) / frame.width, y = (this.pointer.y - frame.y) / frame.height;
            if (x >= 0 && x < 1 && y >= 0 && y < 1) hoverPointer = { x, y };
        }
        return { idlePowerSaving: this.idlePowerSaving, summonShortcut: this.services.summonShortcutStatus?.(), configuration: this.configuration, displayedAppearance: resolved.appearance,
            activeTheme: resolved.theme, ...(collectible ? { collectible } : {}), hovered, pointer, hoverPointer, controlHeld: this.controlHeld,
            interactionActive, rotationDrag: this.rotationDrag, reducedMotion: this.reducedMotion,
            visible, expandedFace, platform: this.services.platform };
    }
    reportError(error: unknown): void { this.services.error(error instanceof Error ? error.message : String(error)); }
    async refreshIcons(): Promise<void> {
        const generation = ++this.iconGeneration;
        const icons = await this.services.refreshIcons(this.configuration);
        if (generation !== this.iconGeneration) return;
        this.icons = icons; this.services.iconsChanged({ ...icons });
    }
    private publish(): void {
        const gesture = this.gesture;
        const activeInteraction = Boolean(gesture && !gesture.released);
        if (this.geometry.hovered || activeInteraction || !this.visible || this.presentationHidden
            || this.expandedFace !== null || this.reducedMotion || this.configuration.mascotEnabled === false) {
            this.resetMascotCubeOffset();
        }
        const frame = gesture && !gesture.released && gesture.dragged ? gesture.movedFrame : this.geometry.displayFrame;
        const frameKey = `${frame.x},${frame.y},${frame.width},${frame.height}`;
        if (frameKey !== this.lastFrame) { this.lastFrame = frameKey; this.services.setFrame(frame); }
        this.publishState();
    }
    private publishState(): void {
        const state = this.viewState();
        const c = state.collectible;
        const p = state.pointer;
        const hp = state.hoverPointer;
        const rd = state.rotationDrag;
        const key = [
            this.configVersion,
            state.idlePowerSaving ? 1 : 0,
            state.summonShortcut ?? '',
            state.activeTheme ?? '',
            state.displayedAppearance.primaryHex,
            state.displayedAppearance.secondaryHex,
            state.displayedAppearance.glowIntensity,
            state.displayedAppearance.surfaceStyle,
            state.displayedAppearance.material,
            c ? `${c.theme}:${c.startedAt}:${c.isPreview ? 1 : 0}` : '',
            state.hovered ? 1 : 0,
            p ? `${p.x},${p.y}` : '',
            hp ? `${hp.x},${hp.y}` : '',
            state.controlHeld ? 1 : 0,
            state.interactionActive ? 1 : 0,
            rd ? `${rd.id},${rd.x},${rd.y}` : '',
            state.reducedMotion ? 1 : 0,
            state.visible ? 1 : 0,
            state.expandedFace ?? '',
            state.platform,
        ].join('|');
        if (key !== this.lastState) { this.lastState = key; this.services.stateChanged(structuredClone(state)); }
    }
    private async update(edit: (config: Configuration) => Configuration | void, { publish = true }: { publish?: boolean } = {}): Promise<void> {
        const pending = this.store.update(edit);
        this.pendingPersistence.add(pending);
        try {
            const configuration = await pending;
            const previousCycle = this.configuration.themeCycle, nextCycle = configuration.themeCycle;
            // Compare acknowledged saves, so queued edits of the same cycle do not restart it twice.
            if (previousCycle.isEnabled !== nextCycle.isEnabled || previousCycle.intervalSeconds !== nextCycle.intervalSeconds
                || previousCycle.themes.length !== nextCycle.themes.length
                || previousCycle.themes.some((theme, index) => theme !== nextCycle.themes[index])) this.cycleEpoch = this.elapsed;
            this.configuration = configuration;
            this.configVersion++;
            if (publish) this.publish();
        }
        finally { this.pendingPersistence.delete(pending); }
    }
    private async savePosition(): Promise<void> {
        if (!this.position) return;
        const point = this.position; this.position = null;
        const displays = this.services.displays?.();
        if (displays) this.displayMemory = rememberDisplayPosition(this.displayMemory, this.geometry.restingFrame, displays);
        const writes: Promise<unknown>[] = [this.update(config => { config.windowPosition = point; })];
        if (displays && this.services.displayPositions) writes.push(this.services.displayPositions.save(structuredClone(this.displayMemory)));
        for (const write of writes) this.pendingPersistence.add(write);
        const results = await Promise.allSettled(writes);
        for (const write of writes) this.pendingPersistence.delete(write);
        const errors = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected').map(result => result.reason);
        if (errors.length === 1) throw errors[0];
        if (errors.length) throw new AggregateError(errors, 'Could not save widget position');
    }
    private detach(task: Promise<void>, persists = false): void {
        const tracked = task.catch(error => this.reportError(error));
        this.pendingSideEffects.add(tracked);
        if (persists) this.pendingPersistence.add(tracked);
        void tracked.then(() => { this.pendingSideEffects.delete(tracked); this.pendingPersistence.delete(tracked); });
    }
    /** Drain input-triggered work for orderly lifecycle completion without blocking native sampling. */
    async whenIdle({ includeLaunches = true }: { includeLaunches?: boolean } = {}): Promise<void> {
        while (true) {
            const pending = new Set([...this.pendingPersistence, ...(includeLaunches ? this.pendingSideEffects : [])]);
            if (!pending.size) return;
            await Promise.allSettled(pending);
        }
    }
    poll(elapsedSeconds = this.elapsed, reducedMotion = this.reducedMotion): void {
        this.elapsed = elapsedSeconds; this.reducedMotion = reducedMotion;
        const input = this.services.input(), pointer = this.services.cursor();
        this.pointer = { ...pointer };
        // macOS preview updates Control using before-input-event instead of unavailable Win32 polling.
        if (input.available) this.controlHeld = input.controlHeld;
        if (this.visible && !this.presentationHidden) { this.geometry.pointerChanged(pointer); this.geometry.setControlHeld(this.controlHeld); this.geometry.tick(); }
        const gesture = this.gesture;
        if (gesture && !gesture.released) {
            gesture.moveOnly ||= this.controlHeld;
            const dx = pointer.x - gesture.origin.x, dy = pointer.y - gesture.origin.y;
            if (!gesture.voiceTriggered && Math.hypot(dx, dy) >= 5) gesture.dragged = true;
            if (!gesture.voiceTriggered && !gesture.dragged && !gesture.moveOnly && gesture.button === 0 && gesture.source === 'widget'
                && this.services.voiceHoldEnabled?.()
                && this.nowMs() - gesture.startedAt >= (this.services.voiceHoldDurationMs ?? 420)) {
                gesture.voiceTriggered = true;
                gesture.moveOnly = true;
                this.services.onVoiceHoldStart?.();
                this.emitMascotInteraction({ type: 'voice-listen', active: true, timestamp: this.nowMs() });
            }
            if (gesture.dragged && gesture.button === 2 && gesture.source === 'widget') {
                this.rotationDrag = { id: gesture.id, x: dx, y: dy };
                const stepDx = pointer.x - gesture.lastPointer.x;
                const stepDy = pointer.y - gesture.lastPointer.y;
                if (Math.hypot(stepDx, stepDy) >= 2) {
                    this.notifyMascotCubeSpin({ dx: stepDx, dy: stepDy });
                }
            } else if (gesture.dragged && gesture.button === 0) {
                const now = this.nowMs();
                const dtMs = Math.max(8, now - gesture.lastSampleAt);
                const vx = ((pointer.x - gesture.lastPointer.x) / dtMs) * 16;
                const vy = ((pointer.y - gesture.lastPointer.y) / dtMs) * 16;
                gesture.movedFrame = { ...gesture.frame, x: gesture.frame.x + dx, y: gesture.frame.y + dy };
                this.services.setFrame(gesture.movedFrame);
                this.lastFrame = `${gesture.movedFrame.x},${gesture.movedFrame.y},${gesture.movedFrame.width},${gesture.movedFrame.height}`;
                if (gesture.source === 'mascot') {
                    this.emitMascotInteraction({ type: 'drag-motion', vx, vy, dragging: true, timestamp: now });
                }
                gesture.lastSampleAt = now;
            }
            gesture.lastPointer = { ...pointer };
            // After popup deactivation Win32 can report both buttons up throughout
            // a captured drag. Only a matching down-to-up transition proves release.
            if (input.available) {
                if (gesture.button === 0 ? input.primaryDown : input.secondaryDown) gesture.nativeDownSeen = true;
                else if (gesture.nativeDownSeen) this.release(gesture);
            }
        }
        if (this.gesture?.released && this.gesture.button === 2 && this.gesture.hit === undefined
            && Date.now() - this.gesture.releasedAt >= 150) this.dispatchClick(this.gesture);
        if (this.gesture?.released && Date.now() - this.gesture.releasedAt > 1500) this.gesture = null;
        // During a drag the platform frame follows the pointer; hover remains frozen until release.
        if (!this.gesture || this.gesture.released || !this.gesture.dragged) this.publish();
        else this.publishState();
        if (this.position) this.detach(this.savePosition(), true);
    }
    setFallbackControl(held: boolean): void { this.controlHeld = held; this.geometry.setControlHeld(held); this.publish(); }
    beginPointer(button: 0 | 2, source: 'widget' | 'mascot' = 'widget'): number {
        if (this.gesture && !this.gesture.released) return this.gesture.id;
        this.resetMascotCubeOffset();
        this.closeExpanded();
        this.closeMascotMenu();
        const input = this.services.input();
        if (input.available) this.controlHeld = input.controlHeld;
        const origin = this.services.cursor();
        this.pointer = { ...origin };
        this.geometry.pointerChanged(origin); this.geometry.setControlHeld(this.controlHeld);
        const frame = this.geometry.displayFrame;
        this.geometry.setInteractionActive(true);
        const startedAt = this.nowMs();
        this.gesture = { id: ++this.sequence, source, button, origin, frame, movedFrame: frame,
            lastPointer: { ...origin }, lastSampleAt: startedAt, dragged: false,
            nativeDownSeen: input.available && (button === 0 ? input.primaryDown : input.secondaryDown),
            startedAt, voiceTriggered: false,
            moveOnly: this.controlHeld, released: false, releasedAt: 0, hit: undefined };
        this.rotationDrag = button === 2 && source === 'widget' ? { id: this.sequence, x: 0, y: 0 } : null;
        this.publish(); return this.gesture.id;
    }
    beginMascotPointer(button: 0 | 2): number {
        return this.beginPointer(button, 'mascot');
    }
    async endMascotPointer(request: { gestureId: number; button: 0 | 2; cancelled?: boolean }): Promise<void> {
        return this.endPointer({ gestureId: request.gestureId, button: request.button, hit: null, cancelled: request.cancelled });
    }
    async endPointer(request: { gestureId: number; button: 0 | 2; hit: Hit | null; cancelled?: boolean }): Promise<void> {
        const gesture = this.gesture;
        if (!gesture || gesture.id !== request.gestureId || gesture.button !== request.button || gesture.hit !== undefined) return;
        if (gesture.released && Date.now() - gesture.releasedAt > 1500) { this.gesture = null; return; }
        gesture.moveOnly ||= request.cancelled === true;
        gesture.hit = request.hit;
        if (!gesture.released && (!gesture.nativeDownSeen || !this.services.input().available)) {
            this.poll(); // Sample final displacement before the fallback mouseup.
            this.release(gesture);
        } else if (gesture.released) this.dispatchClick(gesture);
    }
    private release(gesture: Gesture): void {
        if (gesture.released) return;
        gesture.released = true; gesture.releasedAt = Date.now();
        if (gesture.dragged && gesture.button === 0) {
            this.geometry.commitMovedFrame(gesture.movedFrame);
            // Refresh desired hover against the moved display while hover geometry is still frozen.
            this.geometry.pointerChanged(this.services.cursor());
            if (gesture.source === 'mascot') {
                this.emitMascotInteraction({ type: 'drag-end', timestamp: this.nowMs() });
            } else {
                this.services.onWidgetDragEnd?.(this.geometry.restingFrame);
            }
        }
        this.geometry.setInteractionActive(false);
        this.publish();
        if (this.position) this.detach(this.savePosition(), true);
        if (gesture.voiceTriggered) {
            this.services.onVoiceHoldRelease?.();
            return;
        }
        if (gesture.hit !== undefined || gesture.dragged || gesture.moveOnly) this.dispatchClick(gesture);
    }
    expandFace(face: Face): void {
        this.closeMascotMenu();
        this.expandedFace = face;
        this.services.showExpanded(face);
        this.publish();
    }
    private dispatchClick(gesture: Gesture): void {
        if (this.gesture !== gesture) return;
        this.gesture = null;
        if (gesture.dragged || gesture.moveOnly) return;
        if (gesture.button === 2) {
            if (gesture.source === 'mascot') {
                if (this.configuration.mascotEnabled !== false) {
                    this.services.openMascotMenu?.();
                }
                return;
            }
            this.showSettings();
            return;
        }
        if (gesture.source === 'mascot') {
            this.emitMascotInteraction({ type: 'poke', timestamp: this.nowMs() });
            return;
        }
        if (!gesture.hit) return;
        if (this.configuration.expandsFacesOnClick) {
            this.expandedFace = gesture.hit.face; this.services.showExpanded(gesture.hit.face); this.publish();
        } else if (gesture.hit.slot !== null) this.detach(this.launch({ face: gesture.hit.face, slot: gesture.hit.slot }));
    }
    async applyConfiguration(input: Configuration): Promise<void> {
        // Renderers may change preferences, but only explicit target operations can edit groups.
        let classicAppearanceChanged = false;
        let mascotEnabledChanged = false;
        await this.update(current => {
            const next = normalizeConfiguration({ ...input, groups: current.groups, windowPosition: current.windowPosition });
            classicAppearanceChanged = hasClassicAppearanceChange(current, next);
            mascotEnabledChanged = (current.mascotEnabled !== false) !== (next.mascotEnabled !== false);
            return next;
        }, { publish: false });
        try {
            if (classicAppearanceChanged) {
                await this.clearEquippedForClassicAppearance({ publish: false });
            }
        } finally {
            const size = 164 * this.configuration.scale;
            this.geometry.configure({ width: size, height: size }, this.configuration.hover);
            if (this.displayPositionsInitialized && this.services.displays) this.restoreDisplayFrame();
            if (this.visible && this.pointer && (!this.configuration.hover.isEnabled || this.configuration.hover.delaySeconds === 0)) this.geometry.pointerChanged(this.pointer);
            if (mascotEnabledChanged) {
                if (this.configuration.mascotEnabled === false) {
                    this.resetMascotCubeOffset();
                    this.closeMascotMenu();
                    this.mascotSleeping = false;
                }
                this.services.mascotChanged?.(this.getMascotSnapshot());
            }
            this.publish();
        }
    }
    private resetMascotCubeOffset(): void {
        if (this.mascotCubeOffset.dx === 0 && this.mascotCubeOffset.dy === 0) return;
        this.mascotCubeOffset = { dx: 0, dy: 0 };
        this.services.setMascotCubeOffset?.({ dx: 0, dy: 0 });
    }
    private emitMascotInteraction(event: MascotInteractionEvent): void {
        if (this.configuration.mascotEnabled === false) return;
        if (
            event.type === 'poke' ||
            event.type === 'wake' ||
            event.type === 'drag-motion' ||
            event.type === 'cube-spin' ||
            (event.type === 'voice-listen' && event.active) ||
            event.type === 'voice-done' ||
            (event.type === 'chase' && event.active)
        ) {
            this.mascotSleeping = false;
        }
        this.services.mascotInteraction?.(event);
    }
    getMascotSnapshot(): MascotSnapshot {
        const enabled = this.configuration.mascotEnabled !== false;
        if (!this.mascotStore) {
            return {
                enabled,
                pack: null,
                activePackId: null,
                packs: [],
                lastSyncAt: null,
                lastError: null,
                syncing: false,
                storagePath: '',
            };
        }
        return this.mascotStore.snapshot(enabled);
    }
    async initializeMascot(): Promise<MascotSnapshot> {
        if (this.mascotStore) {
            await this.mascotStore.load();
        }
        const snap = this.getMascotSnapshot();
        this.services.mascotChanged?.(snap);
        return snap;
    }
    async syncMascot(): Promise<MascotSyncResult> {
        const enabled = this.configuration.mascotEnabled !== false;
        if (!this.mascotStore) {
            const snapshot = this.getMascotSnapshot();
            return { status: 'offline', snapshot, error: '当前环境未配置桌面玩偶服务。' };
        }
        const deviceId = await this.resolveDeviceId().catch(() => undefined);
        if (!deviceId) {
            const snapshot = this.getMascotSnapshot();
            return { status: 'offline', snapshot, error: '设备标识暂不可用，无法同步桌面玩偶。' };
        }
        const result = await this.mascotStore.sync(deviceId, this.services.appVersion, enabled);
        if (!result.snapshot.pack) {
            this.resetMascotCubeOffset();
            this.closeMascotMenu();
            this.mascotSleeping = false;
        }
        this.services.mascotChanged?.(result.snapshot);
        return result;
    }
    async selectMascotPack(packId: string): Promise<MascotSnapshot> {
        const enabled = this.configuration.mascotEnabled !== false;
        if (!this.mascotStore) {
            throw new Error('当前环境未配置桌面玩偶服务。');
        }
        const snapshot = await this.mascotStore.selectPack(packId, enabled);
        this.resetMascotCubeOffset();
        this.closeMascotMenu();
        this.mascotSleeping = false;
        this.services.mascotChanged?.(snapshot);
        return snapshot;
    }
    triggerMascotAction(action: MascotMenuAction): void {
        this.closeMascotMenu();
        if (action === 'open_settings') {
            this.showSettings();
            return;
        }
        if (this.configuration.mascotEnabled === false) return;
        if (action === 'toggle_sleep') {
            this.mascotSleeping = !this.mascotSleeping;
        } else {
            this.mascotSleeping = false;
        }
        this.emitMascotInteraction({ type: 'quick-action', action, timestamp: this.nowMs() });
    }
    closeMascotMenu(): void {
        this.services.closeMascotMenu?.();
    }
    setMascotCubeOffset(request: MascotCubeOffsetRequest): void {
        const blocked =
            this.configuration.mascotEnabled === false ||
            this.reducedMotion ||
            this.geometry.hovered ||
            Boolean(this.gesture && !this.gesture.released) ||
            !this.visible ||
            this.presentationHidden ||
            this.expandedFace !== null;
        if (blocked) {
            this.resetMascotCubeOffset();
            return;
        }
        const next = clampMascotCubeOffset(request);
        if (next.dx === this.mascotCubeOffset.dx && next.dy === this.mascotCubeOffset.dy) return;
        this.mascotCubeOffset = next;
        this.services.setMascotCubeOffset?.({ ...next });
    }
    notifyMascotCubeSpin(delta: { dx: number; dy: number }): void {
        const now = this.nowMs();
        if (now - this.lastSpinPulseAt < 120) return;
        this.lastSpinPulseAt = now;
        this.emitMascotInteraction({ type: 'cube-spin', dx: delta.dx, dy: delta.dy, timestamp: now });
    }
    notifyMascotVoiceListen(active: boolean): void {
        this.emitMascotInteraction({ type: 'voice-listen', active, timestamp: this.nowMs() });
    }
    notifyMascotVoiceDone(): void {
        this.emitMascotInteraction({ type: 'voice-done', timestamp: this.nowMs() });
    }
    restoreFromMascotEdgePeek(): void {
        this.services.restoreFromMascotEdgePeek?.();
    }
    private nowMs(): number {
        return this.services.nowMs ? this.services.nowMs() : Date.now();
    }
    private requireCollectibleStore(): CollectibleStore {
        if (!this.collectibles) throw new Error('收藏系统未初始化');
        return this.collectibles;
    }
    private async trackPersistence<T>(promise: Promise<T>): Promise<T> {
        this.pendingPersistence.add(promise);
        try { return await promise; }
        finally { this.pendingPersistence.delete(promise); }
    }
    private cancelPreviewTimer(): void {
        this.previewToken += 1;
        if (this.previewTimer) {
            clearTimeout(this.previewTimer);
            this.previewTimer = null;
        }
    }
    private startPreviewPresentation(theme: CollectibleThemeId): void {
        this.cancelPreviewTimer();
        const token = this.previewToken;
        const epoch = this.nowMs();
        this.collectiblePreview = { theme, startedAt: epoch, isPreview: true };
        this.publish();

        const duration = this.services.collectiblePreviewDurationMs ?? 10_000;
        const timer = setTimeout(() => {
            if (this.previewToken !== token) return;
            this.previewTimer = null;
            this.collectiblePreview = null;
            this.publish();
        }, duration);
        timer.unref?.();
        this.previewTimer = timer;
    }
    private async resolveDeviceId(): Promise<string | undefined> {
        if (this.resolvedDeviceId) return this.resolvedDeviceId;
        if (!this.services.deviceIdProvider) return undefined;
        if (!this.deviceIdPromise) {
            this.deviceIdPromise = this.services.deviceIdProvider().then(id => {
                this.resolvedDeviceId = id;
                return id;
            });
        }
        return await this.deviceIdPromise;
    }
    private decorateCollectibleSnapshot(snapshot: CollectibleSnapshot): CollectibleSnapshot {
        return this.resolvedDeviceId ? { ...snapshot, deviceId: this.resolvedDeviceId } : snapshot;
    }
    private async clearEquippedForClassicAppearance({ publish = true }: { publish?: boolean } = {}): Promise<void> {
        this.cancelPreviewTimer();
        const hadPreview = this.collectiblePreview !== null;
        this.collectiblePreview = null;
        if (!this.collectibles) {
            if (publish && hadPreview) this.publish();
            return;
        }
        const current = this.collectibles.snapshot;
        if (this.collectibles.isReadOnly || current.readOnlyError !== null) {
            if (publish && hadPreview) this.publish();
            return;
        }
        if (current.state.equippedThemeId !== null) {
            const updated = this.decorateCollectibleSnapshot(await this.trackPersistence(this.collectibles.equip(null)));
            this.services.collectiblesChanged?.(updated);
            if (publish) this.publish();
            return;
        }
        if (publish && hadPreview) this.publish();
    }
    async initializeCollectibles(): Promise<CollectibleSnapshot> {
        const store = this.requireCollectibleStore();
        await this.resolveDeviceId().catch(() => undefined);
        if (this.collectiblesInitialized) {
            return this.decorateCollectibleSnapshot(store.snapshot);
        }
        if (!this.collectiblesInitPromise) {
            let settled = false;
            let pending: Promise<CollectibleSnapshot> | null = null;
            pending = (async () => {
                try {
                    const snap = this.decorateCollectibleSnapshot(await this.trackPersistence(store.loadOrBootstrap()));
                    this.collectiblesInitialized = true;
                    this.publish();
                    this.services.collectiblesChanged?.(snap);
                    return snap;
                } finally {
                    settled = true;
                    if (this.collectiblesInitPromise === pending) {
                        this.collectiblesInitPromise = null;
                    }
                }
            })();
            if (!settled) {
                this.collectiblesInitPromise = pending;
            }
            return await pending;
        }
        return await this.collectiblesInitPromise;
    }
    async getCollectibles(): Promise<CollectibleSnapshot> {
        const store = this.requireCollectibleStore();
        if (!this.collectiblesInitialized) {
            return await this.initializeCollectibles();
        }
        await this.resolveDeviceId().catch(() => undefined);
        return this.decorateCollectibleSnapshot(store.snapshot);
    }
    async drawCollectible(): Promise<CollectibleDrawResult> {
        const store = this.requireCollectibleStore();
        if (!this.collectiblesInitialized) {
            await this.initializeCollectibles();
        }
        const raw = await this.trackPersistence(store.draw());
        const result: CollectibleDrawResult = {
            ...raw,
            snapshot: this.decorateCollectibleSnapshot(raw.snapshot),
        };
        this.startPreviewPresentation(result.record.themeId);
        this.services.collectiblesChanged?.(result.snapshot);
        return result;
    }
    async drawCollectibleBatch(count: number): Promise<CollectibleBatchDrawResult> {
        const store = this.requireCollectibleStore();
        if (!this.collectiblesInitialized) {
            await this.initializeCollectibles();
        }
        // Does NOT start desktop preview early so the suspense convergence animation never spoils the result.
        const raw = await this.trackPersistence(store.drawBatch(count));
        const result: CollectibleBatchDrawResult = {
            ...raw,
            snapshot: this.decorateCollectibleSnapshot(raw.snapshot),
        };
        this.services.collectiblesChanged?.(result.snapshot);
        return result;
    }
    async equipCollectible(themeId: CollectibleThemeId | null): Promise<CollectibleSnapshot> {
        const store = this.requireCollectibleStore();
        if (!this.collectiblesInitialized) {
            await this.initializeCollectibles();
        }
        const updated = this.decorateCollectibleSnapshot(await this.trackPersistence(store.equip(themeId)));
        this.cancelPreviewTimer();
        this.collectiblePreview = null;
        if (themeId !== null) {
            this.collectibleAwakeningStartedAt = this.nowMs();
        }
        this.publish();
        this.services.collectiblesChanged?.(updated);
        return updated;
    }
    previewCollectible(themeId: CollectibleThemeId | null): void {
        if (themeId === null) {
            this.cancelPreviewTimer();
            if (this.collectiblePreview !== null) {
                this.collectiblePreview = null;
                this.publish();
            }
            return;
        }
        this.startPreviewPresentation(themeId);
    }
    replayCollectibleAwakening(): void {
        if (this.collectiblePreview) {
            const epoch = this.services.nowMs
                ? this.services.nowMs()
                : Math.max(Date.now(), this.collectiblePreview.startedAt + 1);
            this.collectiblePreview = { theme: this.collectiblePreview.theme, startedAt: epoch, isPreview: true };
            this.publish();
            return;
        }
        if (this.collectibles) {
            const snap = this.collectibles.snapshot;
            if (!this.collectibles.isReadOnly && snap.readOnlyError === null && snap.effectiveEquippedThemeId) {
                const epoch = this.services.nowMs
                    ? this.services.nowMs()
                    : Math.max(Date.now(), this.collectibleAwakeningStartedAt + 1);
                this.collectibleAwakeningStartedAt = epoch;
                this.publish();
            }
        }
    }
    async reloadCollectibles(): Promise<CollectibleSnapshot> {
        const store = this.requireCollectibleStore();
        await this.resolveDeviceId().catch(() => undefined);
        const snap = this.decorateCollectibleSnapshot(await this.trackPersistence(store.reload()));
        this.collectiblesInitialized = true;
        this.publish();
        this.services.collectiblesChanged?.(snap);
        return snap;
    }
    async revealCollectiblesFile(): Promise<void> {
        const store = this.requireCollectibleStore();
        if (!this.services.revealCollectiblesFile) {
            throw new Error('暂不支持打开收藏存档位置');
        }
        await this.services.revealCollectiblesFile(store.filePath);
    }
    async copyDeviceId(): Promise<string> {
        const deviceId = await this.resolveDeviceId();
        if (!deviceId) {
            throw new Error('设备标识暂不可用');
        }
        if (!this.services.copyText) {
            throw new Error('暂不支持写入剪贴板');
        }
        await this.services.copyText(deviceId);
        return deviceId;
    }
    async syncCollectibleGrants(): Promise<RemoteGrantSyncResult> {
        if (this.activeGrantSync) {
            return await this.activeGrantSync;
        }
        const task = (async (): Promise<RemoteGrantSyncResult> => {
            const store = this.requireCollectibleStore();
            if (!this.collectiblesInitialized) {
                await this.initializeCollectibles();
            }
            const deviceId = await this.resolveDeviceId();
            const currentSnap = this.decorateCollectibleSnapshot(store.snapshot);
            if (store.isReadOnly || currentSnap.readOnlyError !== null) {
                return {
                    snapshot: currentSnap,
                    addedTickets: 0,
                    newlyAppliedGrantIds: [],
                    error: currentSnap.readOnlyError ?? '收藏存档处于只读保护模式。',
                };
            }
            if (!deviceId || !this.services.deviceGrantClient) {
                return {
                    snapshot: currentSnap,
                    addedTickets: 0,
                    newlyAppliedGrantIds: [],
                    error: '当前环境未配置权益同步服务。',
                };
            }

            const client = this.services.deviceGrantClient;
            const rawApplied = currentSnap.state.appliedGrantIds ?? [];
            const appliedBefore = rawApplied.length > 500 ? rawApplied.slice(-500) : rawApplied;
            const grants = await client.claim(deviceId, this.services.appVersion, appliedBefore);
            const applyResult = await this.trackPersistence(store.applyRemoteGrants(grants));
            const decorated = this.decorateCollectibleSnapshot(applyResult.snapshot);

            const appliedSet = new Set(decorated.state.appliedGrantIds ?? []);
            const ackIds = [...new Set([
                ...applyResult.newlyAppliedGrantIds,
                ...grants.map(g => g.grantId).filter(id => appliedSet.has(id)),
            ])];
            for (let i = 0; i < ackIds.length; i += 200) {
                const batch = ackIds.slice(i, i + 200);
                await client.ack(deviceId, batch).catch(() => undefined);
            }

            if (applyResult.didResetCollection) {
                this.cancelPreviewTimer();
                this.collectiblePreview = null;
                this.publish();
            }

            if (applyResult.newlyAppliedGrantIds.length > 0) {
                this.services.collectiblesChanged?.(decorated);
            }

            return {
                snapshot: decorated,
                addedTickets: applyResult.addedTickets,
                newlyAppliedGrantIds: applyResult.newlyAppliedGrantIds,
                didResetCollection: applyResult.didResetCollection,
                error: null,
            };
        })();

        this.activeGrantSync = task;
        try {
            return await task;
        } finally {
            if (this.activeGrantSync === task) {
                this.activeGrantSync = null;
            }
        }
    }
    async markCollectibleGrantBadgeSeen(): Promise<CollectibleSnapshot> {
        const store = this.requireCollectibleStore();
        if (!this.collectiblesInitialized) {
            await this.initializeCollectibles();
        }
        const current = this.decorateCollectibleSnapshot(store.snapshot);
        if (store.isReadOnly || current.readOnlyError !== null || !current.state.hasUnseenGrantBadge) {
            return current;
        }
        const updated = this.decorateCollectibleSnapshot(await this.trackPersistence(store.clearUnseenGrantBadge()));
        this.services.collectiblesChanged?.(updated);
        return updated;
    }
    dispose(): void {
        this.cancelPreviewTimer();
    }
    /** The archive service has validated and written the complete configuration before this call. */
    async applyImportedConfiguration(input: Configuration): Promise<void> {
        normalizeConfiguration(input);
        await this.whenIdle({ includeLaunches: false });
        const loaded = await this.store.load();
        if (JSON.stringify(normalizeConfiguration(input)) !== JSON.stringify(loaded)) throw new Error('Imported configuration does not match the restored file');
        this.configuration = loaded; this.configVersion++; this.position = null; this.gesture = null; this.rotationDrag = null;
        this.cycleEpoch = this.elapsed; this.closeExpanded();
        const size = 164 * loaded.scale;
        this.geometry.configure({ width: size, height: size }, loaded.hover);
        this.geometry.restoreRestingFrame(loaded.windowPosition ?? { x: 120, y: 120 });
        this.position = null;
        if (this.services.displays) {
            this.displayMemory = rememberDisplayPosition(this.displayMemory, this.geometry.restingFrame, this.services.displays());
            if (this.services.displayPositions) {
                const pending = this.services.displayPositions.save(structuredClone(this.displayMemory));
                this.pendingPersistence.add(pending);
                try { await pending; }
                finally { this.pendingPersistence.delete(pending); }
            }
        }
        await this.refreshIcons(); this.publish();
    }
    async repairLauncher(request: {face: Face; slot: number}, replacement: string, expectedId: string): Promise<void> {
        const old = this.configuration.groups[request.face].slots[request.slot];
        if (!old || old.id !== expectedId) throw new Error('入口已变更，请重新检查。');
        const item = await this.services.validateTarget(replacement, old.kind);
        await this.update(config => {
            if (config.groups[request.face].slots[request.slot]?.id !== expectedId) throw new Error('入口已变更，请重新检查。');
            return addTarget(config, request.face, {...item, name: old.name}, request.slot, true);
        });
        await this.refreshIcons();
    }
    async chooseTarget(request: TargetRequest): Promise<void> {
        const paths = await this.services.chooseTarget(request);
        if (!paths.length) return;
        const item = await this.services.validateTarget(paths[0], request.kind);
        await this.update(config => addTarget(config, request.face, item, request.slot, true));
        await this.refreshIcons();
    }
    async addURLTarget(request: URLTargetRequest): Promise<void> {
        const page = request.kind === 'systemSettings' ? SYSTEM_SETTINGS.find(page => page.id === request.settingsId) : undefined;
        if (request.kind === 'systemSettings' && !page) throw new Error('Invalid system settings target');
        let value: string;
        if (request.kind === 'website') {
            value = request.url;
        } else if (request.kind === 'systemSettings') {
            value = page!.uri;
        } else {
            const builtIn = BUILT_IN_ACTIONS.find(entry => entry.id === request.actionId || entry.uri === request.actionId);
            const ai = builtIn ? null : matchAIActionTarget(request.actionId);
            if (!builtIn && !ai) throw new Error('Invalid built-in action');
            value = builtIn ? builtIn.uri : ai!.uri;
        }
        const item = await validateTarget(value, request.kind);
        if (request.kind === 'website') {
            if (typeof request.name !== 'string' || !request.name.trim() || request.name.length > 120) throw new Error('Invalid name');
            item.name = request.name.trim();
        } else if (request.kind === 'action' && typeof request.name === 'string' && request.name.trim()) {
            item.name = request.name.trim().slice(0, 120);
        }
        await this.update(config => addTarget(config, request.face, item, request.slot, true));
        await this.refreshIcons();
    }
    async applyWorkFace(face: Face, presetId: AIWorkFaceID): Promise<void> {
        const preset = AI_WORK_FACES.find(item => item.id === presetId);
        if (!preset) throw new Error('未知的 AI 工作面。');
        const slots = await Promise.all(
            preset.actions.map(id => {
                const entry = AI_ACTIONS.find(action => action.id === id)!;
                return validateTarget(entry.uri, 'action');
            }),
        );
        await this.update(config => replaceGroup(config, face, preset.name, [slots[0], slots[1], slots[2], slots[3]]));
        await this.refreshIcons();
    }
    async pinAIAction(request: { face: Face; actionUri: string; name: string }): Promise<void> {
        const ai = matchAIActionTarget(request.actionUri);
        if (!ai) throw new Error('Invalid AI action target');
        const item = await validateTarget(ai.uri, 'action');
        if (request.name.trim()) item.name = request.name.trim().slice(0, 120);
        await this.update(config => addTarget(config, request.face, item));
        await this.refreshIcons();
    }
    async addApplication(request: { face: Face; slot: number }, item: LauncherItem): Promise<void> {
        const validated = await this.services.validateTarget(item.path, 'application');
        await this.update(config => addTarget(config, request.face, { ...validated, name: item.name }, request.slot, true));
        await this.refreshIcons();
    }
    async dropTargets(request: { paths: string[]; face: Face; slot?: number }): Promise<void> {
        const items = await Promise.all(request.paths.map(value => this.services.validateTarget(value)));
        await this.update(config => {
            let next = config;
            items.forEach((item, index) => { next = addTarget(next, request.face, item, index === 0 ? request.slot : undefined, index === 0 && request.slot !== undefined); });
            return next;
        });
        await this.refreshIcons();
    }
    async removeTarget(request: { face: Face; slot: number }): Promise<void> {
        await this.update(config => removeTarget(config, request.face, request.slot)); await this.refreshIcons();
    }
    async moveTarget(request: { face: Face; source: number; destination: number }): Promise<void> {
        await this.update(config => moveTarget(config, request.face, request.source, request.destination));
    }
    async renameTarget(request: { face: Face; slot: number; name: string }): Promise<void> {
        await this.update(config => renameTarget(config, request.face, request.slot, request.name));
    }
    async moveTargetToFace(request: { sourceFace: Face; sourceSlot: number; targetFace: Face }): Promise<void> {
        await this.update(config => moveTargetToFace(config, request.sourceFace, request.sourceSlot, request.targetFace));
        await this.refreshIcons();
    }
    async renameGroup(request: { face: Face; name: string }): Promise<void> { await this.update(config => renameGroup(config, request.face, request.name)); }
    private async launchItem(item: LauncherItem): Promise<void> {
        // Revalidate stored targets before calling any native launch handler.
        await this.services.validateTarget(item.path, item.kind);
        if (item.kind === 'action') {
            const ai = matchAIActionTarget(item.path);
            if (ai) {
                await this.services.runAIAction?.(ai, item.name);
                return;
            }
            const action = builtInActionTarget(item.path);
            if (this.services.runAction) await this.services.runAction(action.id);
            else if (action.id === 'hideCube') this.setVisible(false);
            return;
        }
        if (isURLTarget(item.kind)) {
            const validated = await validateTarget(item.path, item.kind);
            await this.services.openExternal(validated.path);
            return;
        }
        const error = await this.services.openPath(item.path);
        if (error) throw new Error(`Could not open ${item.name}: ${error}`);
    }
    async launch(request: { face: Face; slot: number }): Promise<void> {
        if (this.controlHeld) return;
        const item = this.configuration.groups[request.face].slots[request.slot];
        if (!item) throw new Error('This slot is empty');
        // Close the initiating popup before awaiting services, so a slow launch cannot close a later popup.
        this.closeExpanded();
        await this.launchItem(item);
    }
    async launchFace(face: Face): Promise<number> {
        if (this.controlHeld) return 0;
        const items = this.configuration.groups[face].slots.filter((item): item is LauncherItem =>
            item !== null && isBatchLaunchableItem(item));
        if (!items.length) return 0;
        this.closeExpanded();
        let launched = 0;
        for (const item of items) {
            try { await this.launchItem(item); launched++; }
            catch (error) { this.reportError(error); }
        }
        return launched;
    }
    async summonNear(point: Point): Promise<void> {
        if (this.gesture && !this.gesture.released) return;
        this.closeExpanded();
        const size = this.geometry.restingFrame;
        const screens = this.services.screens();
        const area = screens.find(s => point.x >= s.x && point.y >= s.y && point.x < s.x + s.width && point.y < s.y + s.height) ?? screens[0];
        const x = area ? Math.round(Math.max(area.x, Math.min(point.x - size.width / 2, area.x + area.width - size.width))) : Math.round(point.x - size.width / 2);
        const y = area ? Math.round(Math.max(area.y, Math.min(point.y - size.height / 2, area.y + area.height - size.height))) : Math.round(point.y - size.height / 2);
        this.geometry.commitMovedFrame({ x, y, width: size.width, height: size.height });
        this.setVisible(true);
        await this.savePosition();
        this.publish();
    }
    async place(placement: Placement): Promise<void> {
        if (this.gesture && !this.gesture.released) return;
        this.closeExpanded(); this.setVisible(true);
        this.geometry.place(placement); await this.savePosition(); this.publish();
    }
    async initializeDisplayPositions(): Promise<void> {
        if (this.displayPositionsInitialized) return;
        const memory = this.services.displayPositions ? await this.services.displayPositions.load() : emptyDisplayPositionMemory();
        this.displayMemory = memory;
        const displays = this.services.displays?.();
        if (displays && memory.activeDisplayId === null) {
            const frame = { ...this.geometry.restingFrame, ...(this.configuration.windowPosition ?? {}) };
            this.displayMemory = rememberDisplayPosition(memory, frame, displays);
        }
        this.displayPositionsInitialized = true;
        this.restoreDisplayFrame(); this.publish();
    }
    private restoreDisplayFrame(): void {
        const displays = this.services.displays?.();
        const frame = this.geometry.restingFrame;
        if (displays) this.geometry.restoreRestingFrame(restoreDisplayPosition(this.displayMemory, frame, displays, frame));
        else this.geometry.restoreRestingFrame(frame);
    }
    async refreshDisplays(): Promise<void> {
        this.gesture = null; this.rotationDrag = null; this.closeExpanded();
        const size = 164 * this.configuration.scale;
        this.geometry.configure({ width: size, height: size }, this.configuration.hover);
        this.restoreDisplayFrame(); this.publish();
    }
    showSettings(): void { this.closeExpanded(); this.closeMascotMenu(); this.services.showSettings(); }
    closeExpanded(): void { if (this.expandedFace !== null) { this.expandedFace = null; this.services.closeExpanded(); this.publish(); } }
    setVisible(visible: boolean): void {
        this.visible = visible;
        if (!visible) { this.gesture = null; this.geometry.resetHover(); this.closeExpanded(); this.closeMascotMenu(); }
        this.services.setVisible(visible && !this.presentationHidden);
        this.publish();
    }
    quit(): void { this.services.quit(); }
}
