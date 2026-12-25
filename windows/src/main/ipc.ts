import { AI_WORK_FACES, BUILT_IN_ACTIONS, matchAIActionTarget, SYSTEM_SETTINGS, websiteURL } from '../shared/shortcut-targets';
import { isCollectibleThemeId } from '../core/collectible-catalog';
import { normalizeConfiguration } from '../core/configuration';
import { FACES } from '../shared/contracts';
import type { CollectibleThemeId, Configuration, Face, Hit, Placement, TargetRequest } from '../shared/contracts';
import {
    isMascotMenuAction,
    MASCOT_MAX_OFFSET_DX,
    MASCOT_MAX_OFFSET_DY,
    MASCOT_MIN_OFFSET_DX,
    MASCOT_MIN_OFFSET_DY,
} from '../shared/mascot';
import type { LauncherHost } from './application';
import type { InstalledApplications } from './applications';

export const CHANNELS = {
    getSnapshot: 'tcube:snapshot', state: 'tcube:state', icons: 'tcube:icons', error: 'tcube:error',
    beginPointer: 'tcube:pointer-begin', endPointer: 'tcube:pointer-end', applyConfiguration: 'tcube:configure',
    chooseTarget: 'tcube:choose', addURLTarget: 'tcube:add-url-target', dropTargets: 'tcube:drop', removeTarget: 'tcube:remove', moveTarget: 'tcube:move',
    renameTarget: 'tcube:rename-target', moveTargetToFace: 'tcube:move-target-face',
    renameGroup: 'tcube:rename', applyWorkFace: 'tcube:apply-work-face', pinAIAction: 'tcube:pin-ai-action',
    launch: 'tcube:launch', launchFace: 'tcube:launch-face', place: 'tcube:place', showSettings: 'tcube:settings',
    quit: 'tcube:quit', closeExpanded: 'tcube:close-expanded',
    listApplications: 'tcube:applications', applicationIcons: 'tcube:application-icons', addApplication: 'tcube:add-application',
    collectibles: 'tcube:collectibles',
    getCollectibles: 'tcube:collectibles-get',
    drawCollectible: 'tcube:collectibles-draw',
    drawCollectibleBatch: 'tcube:collectibles-draw-batch',
    equipCollectible: 'tcube:collectibles-equip',
    previewCollectible: 'tcube:collectibles-preview',
    replayCollectibleAwakening: 'tcube:collectibles-replay',
    reloadCollectibles: 'tcube:collectibles-reload',
    revealCollectiblesFile: 'tcube:collectibles-reveal',
    copyDeviceId: 'tcube:copy-device-id',
    syncCollectibleGrants: 'tcube:collectibles-sync-grants',
    markCollectibleGrantBadgeSeen: 'tcube:collectibles-mark-grant-seen',
    mascotSnapshot: 'tcube:mascot-snapshot',
    mascotInteraction: 'tcube:mascot-interaction',
    mascotMenuState: 'tcube:mascot-menu-state',
    getMascotSnapshot: 'tcube:mascot-get',
    syncMascot: 'tcube:mascot-sync',
    selectMascotPack: 'tcube:mascot-select-pack',
    triggerMascotAction: 'tcube:mascot-trigger-action',
    closeMascotMenu: 'tcube:mascot-close-menu',
    beginMascotPointer: 'tcube:mascot-pointer-begin',
    endMascotPointer: 'tcube:mascot-pointer-end',
    setMascotCubeOffset: 'tcube:mascot-cube-offset',
    notifyMascotCubeSpin: 'tcube:mascot-cube-spin',
    restoreFromMascotEdgePeek: 'tcube:mascot-edge-restore'
} as const;
export type WindowRole = 'widget' | 'mascot' | 'mascot-menu' | 'settings' | 'expanded' | 'library' | 'clipboard-quick' | 'cube-ai' | 'voice' | 'release-guide';
interface Sender { id: number; mainFrame: unknown }
interface Event { sender: Sender; senderFrame: unknown }
interface IPCRegistrar { handle(channel: string, handler: (event: Event, payload?: unknown) => Promise<unknown>): void }
const invalid = (): never => { throw new Error('Invalid request'); };
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid();
function face(value: unknown): Face { return FACES.includes(value as Face) ? value as Face : invalid(); }
function slot(value: unknown): number { return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 4 ? value : invalid(); }
function text(value: unknown, max: number): string { return typeof value === 'string' && value.trim().length > 0 && value.length <= max ? value : invalid(); }
function target(value: unknown): { face: Face; slot: number } { const request = record(value); return { face: face(request.face), slot: slot(request.slot) }; }
function hit(value: unknown): Hit | null { if (value === null) return null; const request = record(value); return { face: face(request.face), slot: request.slot === null ? null : slot(request.slot) }; }
function button(value: unknown): 0 | 2 { return value === 0 || value === 2 ? value : invalid(); }
function nullableCollectibleTheme(value: unknown): CollectibleThemeId | null {
    if (value === null) return null;
    return isCollectibleThemeId(value) ? value : invalid();
}
function noPayload(value: unknown): void {
    if (value !== undefined) invalid();
}

/** Authorization runs before parsing and before touching any privileged host operation. */
export function registerIPC(ipc: IPCRegistrar, host: LauncherHost, roleForSender: (sender: Sender) => WindowRole | null, applications?: InstalledApplications, isRestoring: () => boolean = () => false): () => Promise<void> {
    const pendingMutations = new Set<Promise<unknown>>();
    const untracked = new Set<string>([CHANNELS.getSnapshot, CHANNELS.listApplications, CHANNELS.applicationIcons,
        CHANNELS.launch, CHANNELS.launchFace, CHANNELS.showSettings, CHANNELS.quit, CHANNELS.closeExpanded,
        CHANNELS.getCollectibles, CHANNELS.revealCollectiblesFile, CHANNELS.copyDeviceId,
        CHANNELS.getMascotSnapshot, CHANNELS.triggerMascotAction, CHANNELS.closeMascotMenu,
        CHANNELS.setMascotCubeOffset, CHANNELS.notifyMascotCubeSpin,
        CHANNELS.restoreFromMascotEdgePeek]);
    const handle = (name: string, roles: WindowRole[], operation: (value: unknown) => unknown) => {
        ipc.handle(name, async (event, value) => {
            const role = roleForSender(event.sender);
            if (!role || !roles.includes(role) || event.senderFrame !== event.sender.mainFrame) throw new Error('Not authorized');
            if (isRestoring() && ![CHANNELS.getSnapshot, CHANNELS.getCollectibles, CHANNELS.getMascotSnapshot, CHANNELS.closeMascotMenu, CHANNELS.showSettings, CHANNELS.quit, CHANNELS.closeExpanded].includes(name as any)) throw new Error('正在恢复备份，请稍候。');
            // Reserve before running the operation: pickers and validation can await before
            // reaching the host's persistence queue, and must finish before an import or quit.
            const pending = Promise.resolve().then(() => operation(value));
            if (!untracked.has(name)) pendingMutations.add(pending);
            try { return await pending; }
            catch (error) {
                if (role !== 'settings') host.reportError(error);
                throw error;
            }
            finally { pendingMutations.delete(pending); }
        });
    };
    handle(CHANNELS.getSnapshot, ['widget', 'mascot', 'settings', 'expanded', 'library'], () => host.snapshot);
    const catalog = () => { if (!applications) throw new Error('应用列表不可用'); return applications; };
    handle(CHANNELS.listApplications, ['settings'], value => {
        if (value !== undefined && typeof value !== 'boolean') invalid();
        return catalog().list(value as boolean | undefined);
    });
    handle(CHANNELS.applicationIcons, ['settings'], value => {
        if (!Array.isArray(value) || value.length > 32) invalid();
        return catalog().icons((value as unknown[]).map(id => text(id, 64)));
    });
    handle(CHANNELS.addApplication, ['settings'], async value => {
        const request = record(value), destination = target(value);
        const item = await catalog().materialize(text(request.applicationId, 64));
        return host.addApplication(destination, item);
    });
    handle(CHANNELS.beginPointer, ['widget'], value => host.beginPointer(button(value)));
    handle(CHANNELS.endPointer, ['widget'], value => {
        const request = record(value);
        if (!Number.isSafeInteger(request.gestureId) || (request.gestureId as number) < 1) invalid();
        if (request.cancelled !== undefined && typeof request.cancelled !== 'boolean') invalid();
        return host.endPointer({ gestureId: request.gestureId as number, button: button(request.button), hit: hit(request.hit), cancelled: request.cancelled as boolean | undefined });
    });
    handle(CHANNELS.applyConfiguration, ['settings'], value => {
        // Bound the entire JSON request before the core walks nested structures.
        if (JSON.stringify(value)?.length > 131072) invalid();
        return host.applyConfiguration(normalizeConfiguration(value) as Configuration);
    });
    handle(CHANNELS.chooseTarget, ['settings'], value => {
        const request = record(value);
        if (request.kind !== 'application' && request.kind !== 'folder' && request.kind !== 'file') invalid();
        return host.chooseTarget({ ...target(value), kind: request.kind } as TargetRequest);
    });
    handle(CHANNELS.addURLTarget, ['settings'], value => {
        const request = record(value), destination = target(value);
        if (request.kind === 'website') {
            const url = text(request.url, 8192), name = text(request.name, 120);
            websiteURL(url);
            return host.addURLTarget({ ...destination, kind: 'website', name, url });
        }
        if (request.kind === 'systemSettings') {
            const settingsId = text(request.settingsId, 64);
            if (!SYSTEM_SETTINGS.some(page => page.id === settingsId)) invalid();
            return host.addURLTarget({ ...destination, kind: 'systemSettings', settingsId });
        }
        if (request.kind === 'action') {
            const actionId = text(request.actionId, 160);
            const isBuiltIn = BUILT_IN_ACTIONS.some(entry => entry.id === actionId || entry.uri === actionId);
            const isAI = matchAIActionTarget(actionId) !== null;
            if (!isBuiltIn && !isAI) invalid();
            const customName = request.name === undefined ? undefined : text(request.name, 120);
            return host.addURLTarget({ ...destination, kind: 'action', actionId, ...(customName ? { name: customName } : {}) });
        }
        return invalid();
    });
    handle(CHANNELS.dropTargets, ['settings'], value => {
        const request = record(value);
        if (!Array.isArray(request.paths) || request.paths.length < 1 || request.paths.length > 4) invalid();
        const paths = (request.paths as unknown[]).map(value => text(value, 32767));
        return host.dropTargets({ paths, face: face(request.face), slot: request.slot === undefined ? undefined : slot(request.slot) });
    });
    handle(CHANNELS.removeTarget, ['settings'], value => host.removeTarget(target(value)));
    handle(CHANNELS.moveTarget, ['settings'], value => { const request = record(value); return host.moveTarget({ face: face(request.face), source: slot(request.source), destination: slot(request.destination) }); });
    handle(CHANNELS.renameTarget, ['settings'], value => { const request = record(value); return host.renameTarget({ face: face(request.face), slot: slot(request.slot), name: text(request.name, 120) }); });
    handle(CHANNELS.moveTargetToFace, ['settings'], value => { const request = record(value); return host.moveTargetToFace({ sourceFace: face(request.sourceFace), sourceSlot: slot(request.sourceSlot), targetFace: face(request.targetFace) }); });
    handle(CHANNELS.renameGroup, ['settings'], value => { const request = record(value); return host.renameGroup({ face: face(request.face), name: text(request.name, 120) }); });
    handle(CHANNELS.applyWorkFace, ['settings'], value => {
        const request = record(value);
        const preset = AI_WORK_FACES.find(item => item.id === request.preset);
        if (!preset) return invalid();
        return host.applyWorkFace(face(request.face), preset.id);
    });
    handle(CHANNELS.pinAIAction, ['settings'], value => {
        const request = record(value);
        const actionUri = text(request.actionUri, 160);
        if (!matchAIActionTarget(actionUri)) invalid();
        return host.pinAIAction({ face: face(request.face), actionUri, name: text(request.name, 120) });
    });
    handle(CHANNELS.launch, ['expanded'], value => host.launch(target(value)));
    handle(CHANNELS.launchFace, ['expanded'], value => host.launchFace(face(value)));
    handle(CHANNELS.place, ['settings'], value => {
        if (!['topLeft', 'topRight', 'bottomLeft', 'bottomRight', 'center'].includes(value as string)) invalid();
        return host.place(value as Placement);
    });
    handle(CHANNELS.showSettings, ['widget', 'settings', 'expanded'], () => host.showSettings());
    handle(CHANNELS.quit, ['settings'], () => host.quit());
    handle(CHANNELS.closeExpanded, ['widget', 'expanded'], () => host.closeExpanded());
    handle(CHANNELS.getCollectibles, ['settings', 'widget'], value => { noPayload(value); return host.getCollectibles(); });
    handle(CHANNELS.drawCollectible, ['settings'], value => { noPayload(value); return host.drawCollectible(); });
    handle(CHANNELS.drawCollectibleBatch, ['settings'], value => {
        if (value !== 1 && value !== 10) invalid();
        return host.drawCollectibleBatch(value as number);
    });
    handle(CHANNELS.equipCollectible, ['settings'], value => host.equipCollectible(nullableCollectibleTheme(value)));
    handle(CHANNELS.previewCollectible, ['settings'], value => host.previewCollectible(nullableCollectibleTheme(value)));
    handle(CHANNELS.replayCollectibleAwakening, ['settings'], value => { noPayload(value); return host.replayCollectibleAwakening(); });
    handle(CHANNELS.reloadCollectibles, ['settings'], value => { noPayload(value); return host.reloadCollectibles(); });
    handle(CHANNELS.revealCollectiblesFile, ['settings'], value => { noPayload(value); return host.revealCollectiblesFile(); });
    handle(CHANNELS.copyDeviceId, ['settings'], value => { noPayload(value); return host.copyDeviceId(); });
    handle(CHANNELS.syncCollectibleGrants, ['settings'], value => { noPayload(value); return host.syncCollectibleGrants(); });
    handle(CHANNELS.markCollectibleGrantBadgeSeen, ['settings'], value => { noPayload(value); return host.markCollectibleGrantBadgeSeen(); });
    handle(CHANNELS.getMascotSnapshot, ['mascot', 'settings'], value => { noPayload(value); return host.getMascotSnapshot(); });
    handle(CHANNELS.syncMascot, ['settings'], value => { noPayload(value); return host.syncMascot(); });
    handle(CHANNELS.selectMascotPack, ['settings'], value => host.selectMascotPack(text(value, 64)));
    handle(CHANNELS.triggerMascotAction, ['mascot-menu'], value => {
        if (!isMascotMenuAction(value)) return invalid();
        return host.triggerMascotAction(value);
    });
    handle(CHANNELS.closeMascotMenu, ['mascot-menu'], value => {
        noPayload(value);
        return host.closeMascotMenu();
    });
    handle(CHANNELS.beginMascotPointer, ['mascot'], value => host.beginMascotPointer(button(value)));
    handle(CHANNELS.endMascotPointer, ['mascot'], value => {
        const request = record(value);
        if (!Number.isSafeInteger(request.gestureId) || (request.gestureId as number) < 1) invalid();
        if (request.cancelled !== undefined && typeof request.cancelled !== 'boolean') invalid();
        return host.endMascotPointer({
            gestureId: request.gestureId as number,
            button: button(request.button),
            cancelled: request.cancelled as boolean | undefined,
        });
    });
    handle(CHANNELS.setMascotCubeOffset, ['mascot'], value => {
        const request = record(value);
        if (
            typeof request.dy !== 'number' ||
            !Number.isFinite(request.dy) ||
            request.dy < MASCOT_MIN_OFFSET_DY ||
            request.dy > MASCOT_MAX_OFFSET_DY
        ) {
            invalid();
        }
        if (
            request.dx !== undefined &&
            (typeof request.dx !== 'number' ||
                !Number.isFinite(request.dx) ||
                request.dx < MASCOT_MIN_OFFSET_DX ||
                request.dx > MASCOT_MAX_OFFSET_DX)
        ) {
            invalid();
        }
        return host.setMascotCubeOffset({ dy: request.dy as number, ...(request.dx !== undefined ? { dx: request.dx as number } : {}) });
    });
    handle(CHANNELS.notifyMascotCubeSpin, ['widget'], value => {
        const request = record(value);
        if (typeof request.dx !== 'number' || !Number.isFinite(request.dx)) invalid();
        if (typeof request.dy !== 'number' || !Number.isFinite(request.dy)) invalid();
        return host.notifyMascotCubeSpin({ dx: request.dx as number, dy: request.dy as number });
    });
    handle(CHANNELS.restoreFromMascotEdgePeek, ['mascot'], value => {
        noPayload(value);
        return host.restoreFromMascotEdgePeek();
    });
    return async () => {
        while (pendingMutations.size) await Promise.allSettled([...pendingMutations]);
    };
}
