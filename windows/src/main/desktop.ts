import { refreshWidgetInput, showInactiveWithInputRefresh } from './widget-input-refresh';
import { DisplayInputPanel } from './display-input-panel';
import { DisplayInputService } from './display-input-service';
import { DisplayInputStore } from './display-input-store';
import { buildDisplayInputTrayItems } from './display-input-tray';
import {bindEdgeVisibility} from './edge-visibility';
import { DesktopPresentation, isFullscreenOnDisplay, edgeHandleWindowLayout, presentationProtection } from '../core/desktop-presentation';
import { fullscreenFrameOnDisplay } from '../native/fullscreen';
import { ControlHoldGesture } from '../core/control-hold';
import { observeControlInterference } from '../native/control-input';
import { release } from 'node:os';
import {OfficeServices,type OfficeOptions} from './office-services';
import {DisplayPositionStore} from './display-position-store';
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, powerMonitor, screen, shell, Tray } from 'electron';
import type { BrowserWindowConstructorOptions } from 'electron';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { ConfigurationStore } from '../core/store';
import { applyWindowRoundedCorners, readInputState, readReducedMotion } from '../native/win32';
import type { Face, Placement, Rect, SummonShortcutStatus } from '../shared/contracts';
import { LauncherHost } from './application';
import { CollectibleStore, WindowsRegistryEntitlementLedger } from './collectible-store';
import { HttpDeviceGrantClient } from './device-grant-client';
import { resolveWindowsDeviceId } from './device-identity';
import { MascotStore } from './mascot-store';
import {
    applyMascotCubeOffsetToFrame,
    clampMascotCubeOffset,
    computeMascotBounds,
    computeMascotEdgePeekBounds,
    computeMascotMenuBounds,
    computeMascotMenuSide,
    MascotChaseController,
    type MascotInteractionEvent,
    type MascotMenuState,
    type MascotSnapshot,
} from '../shared/mascot';
import { IconCache } from './icons';
import { CHANNELS, registerIPC } from './ipc';
import type { WindowRole } from './ipc';
import { FEATURE_CHANNELS } from '../shared/feature-channels';
import { validateTarget } from './targets';
import { createApplicationCatalog } from './application-discovery';
import type { InstalledApplications } from './applications';

const EXPANDED_IDLE_DISPOSE_MS = 45_000;
const MASCOT_MENU_IDLE_DISPOSE_MS = 45_000;
const EDGE_IDLE_DISPOSE_MS = 45_000;
const SETTINGS_IDLE_DISPOSE_MS = 120_000;
const MASCOT_SYNC_INTERVAL_MS = 60_000;

export function userDataDirectory(platform: string, appData: string, override = process.env.TCUBE_USER_DATA_DIR): string {
    return override ? path.resolve(override) : path.join(appData, platform === 'darwin' ? 'T-Cube-Windows-Preview' : 'T-Cube');
}

/** Owns desktop resources; LauncherHost owns all configuration and gesture decisions. */
export class DesktopApplication {
    host!: LauncherHost;
    widget!: BrowserWindow;
    private widgetFrame!: Rect;
    mascotWindow: BrowserWindow | null = null;
    mascotMenuWindow: BrowserWindow | null = null;
    private mascotStore: MascotStore | null = null;
    private mascotSyncTimer: NodeJS.Timeout | null = null;
    private mascotCubeOffset: { dx: number; dy: number } = { dx: 0, dy: 0 };
    private mascotBoundsKey = '';
    private mascotCurrentBounds: Rect | null = null;
    private mascotMenuSide: 'left' | 'right' = 'right';
    private mascotMenuReady = false;
    private mascotMenuState: MascotMenuState | null = null;
    private mascotMenuIdleTimer: NodeJS.Timeout | null = null;
    private readonly mascotChase = new MascotChaseController();
    private mascotChaseTimer: NodeJS.Timeout | null = null;
    private mascotChaseLastTick = 0;
    private mascotEdgePeek: { edge: 'left' | 'right'; handle: Rect; workArea: Rect } | null = null;
    private mascotReady = false;
    private wasVoiceActive = false;
    settings: BrowserWindow | null = null;
    expanded: BrowserWindow | null = null;
    private tray: Tray | null = null;
    private trayScale: number | undefined;
    private displayInputService: DisplayInputService | null = null;
    private displayInput: DisplayInputPanel | null = null;
    private displayInputUnsubscribe: (() => void) | null = null;
    private displayInputRefreshTimer: NodeJS.Timeout | null = null;
    private roles = new Map<number, WindowRole>();
    private timer: NodeJS.Timeout | null = null;
    private quitting = false;
    private quitCancelled: (() => void) | null = null;
    private pollActive = false;
    private previousButtons = false;
    private readonly iconCache = new IconCache({
        onWebsiteIconChanged: () => {
            if (this.host && !this.quitting) void this.host.refreshIcons().catch(error => this.host.reportError(error));
        },
    });
    private readonly started = Date.now();
    private readonly controlHold=new ControlHoldGesture();
    private controlInput:ReturnType<typeof observeControlInterference>|undefined;
    private readonly resetControlHold=()=>{this.controlInput?.baseline();this.controlHold.reset();};
    private readonly handleSystemSuspend=()=>{this.resetControlHold();this.office?.handleSystemSuspend();};
    private readonly handleSystemResume=()=>{this.resetControlHold();this.scheduleDisplayInputRefresh();this.office?.handleSystemResume();};
    private office: OfficeServices | null = null;
    private whenLauncherOperationsIdle: () => Promise<void> = async () => {};
    private reducedMotion = false;
    private preferenceSample = 0;
    private readonly presentation = new DesktopPresentation();
    private edgeWindow: BrowserWindow | null = null;
    private fullscreenSample = 0;
    private fullscreenFrame: Rect | null = null;
    private fullscreenDisplay = '';
    private handleFrame = '';
    private wasCollapsed = false;
    private edgeReady = false;
    private edgeShape: Rect | null = null;
    private registeredSummonShortcut: 'Control+Alt+Space' | 'Alt+Shift+Space' | null = null;
    private summonShortcutEnabled: boolean | undefined;
    private pendingSettingsPage: string | null = null;
    private applicationCatalog: InstalledApplications | null = null;
    private sessionHardened = false;
    private settingsIdleTimer: NodeJS.Timeout | null = null;
    private expandedIdleTimer: NodeJS.Timeout | null = null;
    private edgeIdleTimer: NodeJS.Timeout | null = null;
    private releaseGuideTimer: NodeJS.Timeout | null = null;
    constructor(readonly directory = __dirname, private readonly officeOptions: Pick<OfficeOptions,'historyReader'> = {}) {}
    async start(): Promise<void> {
        const file = path.join(app.getPath('userData'), 'configuration.json');
        const firstLaunch = await access(file).then(() => false, error => {
            if (error.code === 'ENOENT') return true;
            throw error;
        });
        const store = new ConfigurationStore(file);
        try { await store.load(); }
        catch (error) {
            const answer = await dialog.showMessageBox({ type: 'error', title: 'T-Cube configuration',
                message: 'The configuration could not be read.',
                detail: `${String(error)}\n\nBack up the existing file and reset to defaults? The original bytes will be preserved in a .backup file.`,
                buttons: ['Cancel', 'Back up and reset'], defaultId: 0, cancelId: 0, noLink: true });
            if (answer.response !== 1) { app.quit(); return; }
            await store.backupAndReset();
        }
        this.widget = this.createWindow('widget', { title: 'T-Cube', width: 164, height: 164, frame: false,
            transparent: true, backgroundColor: '#00000000', resizable: false, hasShadow: false,
            focusable: process.platform !== 'win32', skipTaskbar: true, alwaysOnTop: true, thickFrame: false });
        this.widgetFrame = this.widget.getBounds();
        const collectiblesStore = new CollectibleStore(
            path.join(app.getPath('userData'), 'collectibles.json'),
            { ledger: new WindowsRegistryEntitlementLedger() },
        );
        this.mascotStore = new MascotStore(
            path.join(app.getPath('userData'), 'mascots', 'active-mascot.json'),
        );
        this.host = new LauncherHost(store, {
            platform: process.platform, cursor: () => screen.getCursorScreenPoint(), input: readInputState,
            screens: () => screen.getAllDisplays().map(display => display.workArea),
            displays: () => {
                const primary = screen.getPrimaryDisplay().id;
                return screen.getAllDisplays().sort((a,b) => Number(b.id === primary)-Number(a.id === primary)).map(display => ({id:String(display.id),workArea:display.workArea}));
            },
            displayPositions: new DisplayPositionStore(path.join(app.getPath('userData'),'display-positions.json')),
            collectibles: collectiblesStore,
            mascotStore: this.mascotStore,
            deviceIdProvider: () => resolveWindowsDeviceId(),
            deviceGrantClient: new HttpDeviceGrantClient(),
            appVersion: app.getVersion(),
            collectiblesChanged: snapshot => {
                this.broadcast(CHANNELS.collectibles, snapshot);
                this.updateTray();
            },
            mascotChanged: snapshot => {
                this.syncMascotWindow(snapshot);
                this.broadcastMascotSnapshot(snapshot);
            },
            mascotInteraction: event => {
                this.sendMascotInteraction(event);
            },
            setMascotCubeOffset: offset => {
                this.applyMascotCubeOffset(offset);
            },
            onWidgetDragEnd: frame => {
                this.widgetFrame = this.roundFrame(frame);
                this.handleWidgetDragPosition(true);
            },
            restoreFromMascotEdgePeek: () => {
                this.restoreFromMascotEdgePeek();
            },
            openMascotMenu: () => {
                this.openMascotMenu();
            },
            closeMascotMenu: () => {
                this.closeMascotMenu();
            },
            revealCollectiblesFile: filePath => { shell.showItemInFolder(filePath); },
            copyText: text => { clipboard.writeText(text); },
            setFrame: frame => {
                this.widgetFrame = this.roundFrame(frame);
                this.widget.setBounds(this.effectiveWidgetBounds(), false);
                const dragSource = this.host?.activeDragSource ?? null;
                if (dragSource === 'widget') {
                    this.handleWidgetDragPosition(false);
                } else if (dragSource === 'mascot') {
                    this.stopMascotChase(false);
                    this.syncMascotWindowBounds();
                } else if (this.mascotChase.isActive) {
                    this.handleWidgetDragPosition(false);
                } else {
                    this.syncMascotWindowBounds();
                }
            },
            setVisible: visible => {
                if (!visible) {
                    this.mascotCubeOffset = { dx: 0, dy: 0 };
                    this.widget.hide();
                    this.syncMascotWindow();
                } else if (process.platform === 'win32') {
                    showInactiveWithInputRefresh(this.widget, () => this.widgetFrame,
                        () => !this.quitting && !this.host.presentationState.interactionActive);
                    this.syncMascotWindow();
                } else {
                    this.widget.show();
                    this.syncMascotWindow();
                }
                this.updateTray();
            },
            summonShortcutStatus: () => this.summonShortcutStatus(),
            openPath: target => shell.openPath(target),
            openExternal: url => shell.openExternal(url),
            runAction: async actionId => {
                if (actionId === 'clipboardHistory') await this.office?.showClipboardHistory();
                else if (actionId === 'snippetLibrary') await this.office?.showLibrary();
                else if (actionId === 'weeklyDigest') await this.office?.showWeeklyDigest();
                else if (actionId === 'hideCube' && this.host.snapshot.state.visible) this.toggleWidget();
            },
            runAIAction: async (target, slotTitle) => {
                const anchor = this.host.geometry.restingFrame;
                await this.office?.showCubeAIAction(target, slotTitle, anchor);
            },
            voiceHoldEnabled: () => Boolean(this.office?.ai.getState().settings.voiceControlEnabled),
            onVoiceHoldStart: () => {
                this.host.closeExpanded();
                void this.office?.voice.beginSession().catch(error => this.host.reportError(error));
            },
            onVoiceHoldRelease: () => {
                this.office?.focusVoiceHUD();
            },
            showSettings: () => this.showSettings(), showExpanded: face => this.showExpanded(face),
            closeExpanded: () => { this.expanded?.hide(); this.scheduleExpandedDispose(); },
            stateChanged: state => {
                if (this.tray && state.configuration.scale !== this.trayScale) this.updateTray();
                this.controlHold.setDurationSeconds(state.configuration.controlHoldDuration ?? 1);
                this.syncSummonShortcut(state.configuration.summonShortcutEnabled ?? true);
                if (this.widget && !this.widget.isDestroyed()) {
                    this.widget.webContents.setBackgroundThrottling(state.idlePowerSaving === true);
                }
                if (this.mascotWindow && !this.mascotWindow.isDestroyed()) {
                    this.mascotWindow.webContents.setBackgroundThrottling(state.idlePowerSaving === true);
                }
                this.broadcast(CHANNELS.state, { ...state, summonShortcut: this.summonShortcutStatus() });
                this.syncMascotWindowBounds();
            },
            iconsChanged: icons => this.broadcast(CHANNELS.icons, icons), error: message => this.broadcastError(message),
            validateTarget,
            chooseTarget: async request => {
                const options: Electron.OpenDialogOptions = request.kind === 'folder'
                    ? { title: '选择文件夹', properties: ['openDirectory'] }
                    : request.kind === 'file' ? { title: '选择文件', properties: ['openFile'] }
                    : { title: '选择应用程序文件', properties: ['openFile'], filters: [{ name: '应用程序', extensions: ['exe'] }, { name: '快捷方式', extensions: ['lnk'] }] };
                const result = await dialog.showOpenDialog(this.settings ?? this.widget, options);
                return result.canceled ? [] : result.filePaths;
            },
            quit: () => app.quit(), refreshIcons: config => this.iconCache.forConfiguration(config)
        });
        await this.host.initializeDisplayPositions().catch(error => {
            void dialog.showMessageBox({type:'warning',message:'显示器位置记忆暂不可用，原文件已保留。',detail:String(error),buttons:['继续']});
        });
        await this.host.initializeCollectibles().catch(error => {
            this.host.reportError(error);
        });
        await this.host.initializeMascot().catch(() => undefined);
        void this.host.syncCollectibleGrants().catch(() => undefined);
        void this.host.syncMascot().catch(() => undefined);
        this.mascotSyncTimer = setInterval(() => {
            if (!this.quitting) void this.host.syncMascot().catch(() => undefined);
        }, MASCOT_SYNC_INTERVAL_MS);
        this.mascotSyncTimer.unref();
        this.office = new OfficeServices({...this.officeOptions,host:this.host,directory:app.getPath('userData'),rendererPath:this.html('library'),
            whenLauncherOperationsIdle:()=>this.whenLauncherOperationsIdle(),historyChanged:()=>this.updateTray(),
            openAISettings:()=>this.showSettings('ai'),
            broadcastAIState:state=>{if(this.settings&&!this.settings.isDestroyed()&&this.settings.isVisible())this.settings.webContents.send(FEATURE_CHANNELS.aiStateChanged,state);},
            broadcastClipboardSyncState:state=>{if(this.settings&&!this.settings.isDestroyed()&&this.settings.isVisible())this.settings.webContents.send(FEATURE_CHANNELS.clipboardSyncStateChanged,state);},
            broadcastVoiceModelState:state=>{if(this.settings&&!this.settings.isDestroyed()&&this.settings.isVisible())this.settings.webContents.send(FEATURE_CHANNELS.voiceModelStateChanged,state);},
            onExecuteVoiceAction:async action=>{
                if(action.kind==='expandFace'){
                    this.office?.dismissCubeAI();
                    this.host.expandFace(action.face);
                } else if(action.kind==='launchSlot'){
                    this.host.closeExpanded();
                    await this.host.launch({face:action.face,slot:action.slot});
                } else if(action.kind==='builtInAction'){
                    this.host.closeExpanded();
                    if(action.action==='clipboardHistory')await this.office?.showClipboardHistory();
                    else if(action.action==='snippetLibrary')await this.office?.showLibrary();
                    else if(action.action==='weeklyDigest')await this.office?.showWeeklyDigest();
                    else if(action.action==='settings')this.showSettings();
                    else if(action.action==='hideCube'&&this.host.snapshot.state.visible)this.toggleWidget();
                } else if(action.kind==='aiAction'){
                    this.host.closeExpanded();
                    await this.office?.showCubeAIAction(action.target,action.title,this.host.geometry.restingFrame);
                } else if(action.kind==='adHocClipboardAI'){
                    this.host.closeExpanded();
                    await this.office?.showCubeAIAction(null,action.title,this.host.geometry.restingFrame,action.instruction);
                }
                this.host.notifyMascotVoiceDone();
            },
            createQuickWindow:()=>{
                const supportsAcrylic=process.platform==='win32'&&Number(release().split('.')[2])>=22621;
                const window=this.createWindow('clipboard-quick',{title:'T-Cube · 剪贴板历史',width:380,height:520,frame:false,transparent:false,backgroundMaterial:supportsAcrylic?'acrylic':undefined,backgroundColor:nativeTheme.shouldUseDarkColors?'#1b222d':'#f8fafd',resizable:false,movable:true,hasShadow:true,skipTaskbar:true,alwaysOnTop:true,thickFrame:false});
                const material=()=>{
                    const solid=!supportsAcrylic||nativeTheme.prefersReducedTransparency||nativeTheme.inForcedColorsMode;
                    if(supportsAcrylic)window.setBackgroundMaterial(solid?'none':'acrylic');
                    // Electron's 'none' setter resets the backing color to white; restore the system-theme fallback explicitly.
                    window.setBackgroundColor(solid?(nativeTheme.shouldUseDarkColors?'#1b222d':'#f8fafd'):'#00000000');
                };
                material();applyWindowRoundedCorners(window.getNativeWindowHandle());nativeTheme.on('updated',material);window.once('closed',()=>nativeTheme.removeListener('updated',material));return window;
            },
            createCubeAIWindow:()=>{
                const supportsAcrylic=process.platform==='win32'&&Number(release().split('.')[2])>=22621;
                const window=this.createWindow('cube-ai',{title:'T-Cube · AI 快捷指令',width:420,height:460,frame:false,transparent:false,backgroundMaterial:supportsAcrylic?'acrylic':undefined,backgroundColor:nativeTheme.shouldUseDarkColors?'#1b222d':'#f8fafd',resizable:false,movable:true,hasShadow:true,skipTaskbar:true,alwaysOnTop:true,thickFrame:false});
                const material=()=>{
                    const solid=!supportsAcrylic||nativeTheme.prefersReducedTransparency||nativeTheme.inForcedColorsMode;
                    if(supportsAcrylic)window.setBackgroundMaterial(solid?'none':'acrylic');
                    window.setBackgroundColor(solid?(nativeTheme.shouldUseDarkColors?'#1b222d':'#f8fafd'):'#00000000');
                };
                material();applyWindowRoundedCorners(window.getNativeWindowHandle());nativeTheme.on('updated',material);window.once('closed',()=>nativeTheme.removeListener('updated',material));return window;
            },
            createVoiceWindow:()=>{
                const supportsAcrylic=process.platform==='win32'&&Number(release().split('.')[2])>=22621;
                const window=this.createWindow('voice',{title:'T-Cube · 语音指令',width:332,height:132,frame:false,transparent:false,backgroundMaterial:supportsAcrylic?'acrylic':undefined,backgroundColor:nativeTheme.shouldUseDarkColors?'#1b222d':'#f8fafd',resizable:false,movable:false,hasShadow:true,skipTaskbar:true,alwaysOnTop:true,thickFrame:false});
                const material=()=>{
                    const solid=!supportsAcrylic||nativeTheme.prefersReducedTransparency||nativeTheme.inForcedColorsMode;
                    if(supportsAcrylic)window.setBackgroundMaterial(solid?'none':'acrylic');
                    window.setBackgroundColor(solid?(nativeTheme.shouldUseDarkColors?'#1b222d':'#f8fafd'):'#00000000');
                };
                material();applyWindowRoundedCorners(window.getNativeWindowHandle());nativeTheme.on('updated',material);window.once('closed',()=>nativeTheme.removeListener('updated',material));return window;
            },
            createReleaseGuideWindow:()=>{
                const supportsAcrylic=process.platform==='win32'&&Number(release().split('.')[2])>=22621;
                const window=this.createWindow('release-guide',{title:'T-Cube · 新功能向导',width:520,height:420,frame:false,transparent:false,backgroundMaterial:supportsAcrylic?'acrylic':undefined,backgroundColor:nativeTheme.shouldUseDarkColors?'#1b222d':'#f8fafd',resizable:false,movable:true,hasShadow:true,skipTaskbar:false,alwaysOnTop:true,thickFrame:false});
                const material=()=>{
                    const solid=!supportsAcrylic||nativeTheme.prefersReducedTransparency||nativeTheme.inForcedColorsMode;
                    if(supportsAcrylic)window.setBackgroundMaterial(solid?'none':'acrylic');
                    window.setBackgroundColor(solid?(nativeTheme.shouldUseDarkColors?'#1b222d':'#f8fafd'):'#00000000');
                };
                material();applyWindowRoundedCorners(window.getNativeWindowHandle());nativeTheme.on('updated',material);window.once('closed',()=>nativeTheme.removeListener('updated',material));return window;
            },
            createLibraryWindow:()=>this.createWindow('library',{title:'T-Cube · 常用内容',width:940,height:680,minWidth:800,minHeight:560,backgroundColor:'#f6f8fc',autoHideMenuBar:true,alwaysOnTop:true}),
            role:id=>this.roles.get(id)??null});
        await this.office.start();
        this.controlHold.setDurationSeconds(this.host.snapshot.state.configuration.controlHoldDuration ?? 1);
        this.syncSummonShortcut(this.host.snapshot.state.configuration.summonShortcutEnabled ?? true);
        try{this.controlInput=observeControlInterference(this.widget,()=>this.controlHold.interrupt(),()=>{
            this.controlHold.update({available:true,controlHeld:false,interrupted:false},performance.now());
        },()=>{
            // Receipt of the physical make packet is a conservative origin, earlier than the next idle poll.
            this.controlHold.update({available:true,controlHeld:true,interrupted:this.host.controlHoldReserved||Boolean(this.office?.isRestoring)||Boolean(this.controlInput?.otherHeld())},performance.now());
        },()=>{if(this.host.controlHoldReserved)this.controlHold.interrupt();});if(process.platform==='win32'&&!this.controlInput.available)throw new Error('Raw Input unavailable');}catch{this.host.reportError('Ctrl 长按快捷历史暂不可用，可从托盘打开剪贴板历史。');}
        powerMonitor.on('suspend',this.handleSystemSuspend);powerMonitor.on('resume',this.handleSystemResume);
        this.widget.once('closed',()=>{this.controlInput?.dispose();this.controlInput=undefined;});
        this.applicationCatalog = createApplicationCatalog(this.directory, app.getPath('userData'));
        this.whenLauncherOperationsIdle = registerIPC(ipcMain, this.host, sender => this.roles.get(sender.id) ?? null,
            this.applicationCatalog,()=>this.office?.isRestoring??false);
        this.widget.setAlwaysOnTop(true, 'floating');
        await this.widget.loadFile(this.html('widget'));
        this.widget.show();
        this.syncMascotWindow();
        const trayImage = process.platform === 'win32'
            ? path.join(this.directory, 'assets', 'tray.ico')
            : nativeImage.createFromPath(path.join(this.directory, 'assets', 'tray.png')).resize({ width: 24, height: 24 });
        this.tray = new Tray(trayImage);
        this.displayInputService = new DisplayInputService(this.directory, new DisplayInputStore(path.join(app.getPath('userData'), 'display-inputs.json')));
        this.displayInput = new DisplayInputPanel(this.directory, this.displayInputService);
        this.displayInputUnsubscribe = this.displayInputService.subscribe(() => { if (!this.quitting) this.updateTray(); });
        this.tray.setToolTip('T-Cube'); this.updateTray();
        void this.displayInputService.refreshSnapshot();
        this.tray.on('click', () => this.toggleWidget());
        this.timer = setTimeout(() => this.tick(), 16);
        void this.host.refreshIcons().catch(error => this.host.reportError(error));
        const refreshDisplays = () => { this.displayInput?.cancel(); this.scheduleDisplayInputRefresh(); this.presentation.reset(); this.fullscreenSample = 0; this.handleFrame = ''; this.edgeReady = false; this.edgeShape = null; this.hideEdgeWindow(); this.setMascotEdgePeek(null); this.stopMascotChase(false); void this.host.refreshDisplays().catch(error => this.host.reportError(error)); };
        screen.on('display-added', refreshDisplays);
        screen.on('display-removed', refreshDisplays);
        screen.on('display-metrics-changed', refreshDisplays);
        app.on('before-quit', event => {
            if (this.quitting) return;
            event.preventDefault(); this.quitting = true; this.office?.setQuitting(true); this.displayInput?.cancel();
            // A last drag save must finish before windows are destroyed. External launches do not delay quit.
            void (async () => {
                await this.displayInput?.whenIdle(); await this.office?.whenIdle(); await this.whenLauncherOperationsIdle(); await this.host.whenIdle({ includeLaunches: false });
                const library = this.office?.libraryWindow;
                if (library && !library.isDestroyed()) {
                    const closed = await new Promise<boolean>(resolve => {
                        const onClosed = () => { this.quitCancelled=null; resolve(true); };
                        this.quitCancelled = () => { library.removeListener('closed',onClosed); this.quitCancelled=null; resolve(false); };
                        library.once('closed',onClosed); library.close();
                    });
                    if (!closed) return;
                }
                app.quit();
            })().catch(error => {
                this.host.reportError(error); app.quit();
            });
        });
        app.on('will-quit', () => this.dispose());
        app.on('activate', () => { this.revealManually(); });
        app.on('second-instance', () => this.showSettings());
        this.releaseGuideTimer = setTimeout(() => {
            this.releaseGuideTimer = null;
            if (this.quitting || !this.office) return;
            void this.office.presentReleaseGuideIfNeeded(
                app.getVersion(),
                firstLaunch ? () => { if (!this.quitting) this.showSettings(); } : undefined,
            ).then(shown => {
                if (!shown && firstLaunch && !this.quitting) this.showSettings();
            }).catch(() => {
                if (firstLaunch && !this.quitting) this.showSettings();
            });
        }, 550);
    }
    private roundFrame(frame: Rect): Rect {
        return { x: Math.round(frame.x), y: Math.round(frame.y), width: Math.round(frame.width), height: Math.round(frame.height) };
    }
    private html(role: WindowRole): string { return path.join(this.directory, 'renderer', `${role}.html`); }
    private clearTimer(timer: NodeJS.Timeout | null): null {
        if (timer) clearTimeout(timer);
        return null;
    }
    private scheduleSettingsDispose(): void {
        this.settingsIdleTimer = this.clearTimer(this.settingsIdleTimer);
        const window = this.settings;
        if (!window || window.isDestroyed() || window.isVisible() || this.quitting) return;
        this.settingsIdleTimer = setTimeout(() => {
            this.settingsIdleTimer = null;
            if (this.settings === window && !window.isDestroyed() && !window.isVisible() && !this.quitting) {
                window.destroy();
            }
        }, SETTINGS_IDLE_DISPOSE_MS);
        this.settingsIdleTimer.unref();
    }
    private scheduleExpandedDispose(): void {
        this.expandedIdleTimer = this.clearTimer(this.expandedIdleTimer);
        const window = this.expanded;
        if (!window || window.isDestroyed() || window.isVisible() || this.quitting) return;
        this.expandedIdleTimer = setTimeout(() => {
            this.expandedIdleTimer = null;
            if (this.expanded === window && !window.isDestroyed() && !window.isVisible() && !this.quitting) {
                window.destroy();
            }
        }, EXPANDED_IDLE_DISPOSE_MS);
        this.expandedIdleTimer.unref();
    }
    private scheduleEdgeDispose(): void {
        if (this.edgeIdleTimer) return;
        const window = this.edgeWindow;
        if (!window || window.isDestroyed() || window.isVisible() || this.wasCollapsed || this.quitting) return;
        this.edgeIdleTimer = setTimeout(() => {
            this.edgeIdleTimer = null;
            if (this.edgeWindow === window && !window.isDestroyed() && !window.isVisible() && !this.wasCollapsed && !this.quitting) {
                window.destroy();
                this.edgeWindow = null;
                this.handleFrame = '';
                this.edgeReady = false;
                this.edgeShape = null;
            }
        }, EDGE_IDLE_DISPOSE_MS);
        this.edgeIdleTimer.unref();
    }
    private hideEdgeWindow(): void {
        if (this.edgeWindow && !this.edgeWindow.isDestroyed() && this.edgeWindow.isVisible()) this.edgeWindow.hide();
        this.scheduleEdgeDispose();
    }
    private syncWindowSnapshot(window: BrowserWindow, role: WindowRole): void {
        if (window.isDestroyed() || !this.host) return;
        if (role === 'mascot-menu') {
            if (this.mascotMenuState) {
                window.webContents.send(CHANNELS.mascotMenuState, this.mascotMenuState);
            }
            return;
        }
        const snapshot = this.host.snapshot;
        window.webContents.send(CHANNELS.state, { ...snapshot.state, summonShortcut: this.summonShortcutStatus() });
        window.webContents.send(CHANNELS.icons, snapshot.icons);
        if (role === 'settings') {
            if (this.office) {
                window.webContents.send(FEATURE_CHANNELS.aiStateChanged, this.office.ai.getState());
                window.webContents.send(FEATURE_CHANNELS.clipboardSyncStateChanged, this.office.clipboardSync.getState());
            }
            void this.host.getCollectibles().then(collectibles => {
                if (!window.isDestroyed() && window.isVisible()) {
                    window.webContents.send(CHANNELS.collectibles, collectibles);
                }
            }).catch(() => {});
            window.webContents.send(CHANNELS.mascotSnapshot, this.host.getMascotSnapshot());
        } else if (role === 'mascot') {
            window.webContents.send(CHANNELS.mascotSnapshot, this.host.getMascotSnapshot());
            window.webContents.send(CHANNELS.mascotInteraction, {
                type: 'menu-side',
                side: this.mascotMenuSide,
                timestamp: Date.now(),
            } satisfies MascotInteractionEvent);
            window.webContents.send(CHANNELS.mascotInteraction, {
                type: 'edge-peek',
                edge: this.mascotEdgePeek?.edge ?? null,
                timestamp: Date.now(),
            } satisfies MascotInteractionEvent);
        }
    }
    private createWindow(role: WindowRole, options: BrowserWindowConstructorOptions): BrowserWindow {
        const window = new BrowserWindow({ paintWhenInitiallyHidden: false, ...options, show: false, icon: path.join(this.directory, 'assets', 'icon.png'),
            webPreferences: { preload: path.join(this.directory, 'preload.cjs'), sandbox: true, contextIsolation: true,
                nodeIntegration: false, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false,
                backgroundThrottling: role !== 'widget' && role !== 'mascot' } });
        this.roles.set(window.webContents.id, role);
        window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        window.webContents.on('will-prevent-unload', event => {
            const discard = dialog.showMessageBoxSync(window, {type:'question', title:'尚未保存的内容',
                message:'当前编辑尚未保存，退出并放弃修改？', buttons:['继续编辑','放弃并退出'], defaultId:0, cancelId:0, noLink:true});
            if (discard === 1) event.preventDefault();
            else if (this.quitting) {
                this.quitting = false; this.office?.setQuitting(false);
                this.quitCancelled?.();
                if (this.timer) clearTimeout(this.timer);
                this.timer = setTimeout(() => this.tick(), 16);
            }
        });
        window.webContents.on('will-navigate', event => event.preventDefault());
        window.webContents.on('will-frame-navigate', event => event.preventDefault());
        window.webContents.on('will-attach-webview', event => event.preventDefault());
        if (!this.sessionHardened) {
            this.sessionHardened = true;
            window.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) => {
                const mediaTypes = 'mediaTypes' in details ? details.mediaTypes : undefined;
                const allowed = this.roles.get(contents.id) === 'voice'
                    && permission === 'media'
                    && (!mediaTypes || mediaTypes.every((type: string) => type === 'audio'));
                callback(allowed);
            });
            window.webContents.session.setPermissionCheckHandler((contents, permission, _origin, details) => {
                if (!contents) return false;
                return this.roles.get(contents.id) === 'voice'
                    && permission === 'media'
                    && (!details.mediaType || details.mediaType === 'audio');
            });
            window.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
                (_details, callback) => callback({ cancel: true }));
        }
        window.webContents.on('before-input-event', (_event, input) => {
            if (input.key === 'Escape' && input.type === 'keyDown') {
                this.host?.closeExpanded();
                this.closeMascotMenu();
            }
            if (process.platform !== 'win32') this.host?.setFallbackControl(input.control || (input.key === 'Control' && input.type === 'keyDown'));
        });
        if (role !== 'widget') {
            window.on('show', () => this.syncWindowSnapshot(window, role));
        }
        const id = window.webContents.id;
        window.on('closed', () => this.roles.delete(id));
        if (role === 'widget' || role === 'clipboard-quick') {
            window.on('close', event => {
                if (!this.quitting) {
                    event.preventDefault(); window.hide();
                    if (role === 'widget') this.host?.setVisible(false);
                }
            });
        }
        return window;
    }
    private broadcast(channel: string, value: unknown): void {
        if (this.widget && !this.widget.isDestroyed()) this.widget.webContents.send(channel, value);
        if (channel === CHANNELS.state && this.mascotWindow && !this.mascotWindow.isDestroyed() && this.mascotReady) {
            this.mascotWindow.webContents.send(channel, value);
        }
        for (const window of [this.settings, this.expanded, this.office?.libraryWindow]) {
            if (window && !window.isDestroyed() && window.isVisible()) window.webContents.send(channel, value);
        }
    }
    private effectiveWidgetBounds(): Rect {
        const workArea = screen.getDisplayMatching(this.widgetFrame).workArea;
        return applyMascotCubeOffsetToFrame(this.widgetFrame, this.mascotCubeOffset, workArea);
    }
    private applyMascotCubeOffset(offset: { dx: number; dy: number }): void {
        this.mascotCubeOffset = clampMascotCubeOffset(offset);
        if (!this.widget || this.widget.isDestroyed() || !this.widget.isVisible()) return;
        this.widget.setBounds(this.effectiveWidgetBounds(), false);
    }
    private broadcastMascotSnapshot(snapshot: MascotSnapshot): void {
        if (this.mascotWindow && !this.mascotWindow.isDestroyed() && this.mascotReady) {
            this.mascotWindow.webContents.send(CHANNELS.mascotSnapshot, snapshot);
        }
        if (this.settings && !this.settings.isDestroyed() && this.settings.isVisible()) {
            this.settings.webContents.send(CHANNELS.mascotSnapshot, snapshot);
        }
    }
    private sendMascotInteraction(event: MascotInteractionEvent, allowHidden = false): void {
        if (!this.mascotWindow || this.mascotWindow.isDestroyed() || !this.mascotReady) return;
        if (!allowHidden && !this.mascotWindow.isVisible()) return;
        this.mascotWindow.webContents.send(CHANNELS.mascotInteraction, event);
    }
    private computeCurrentMascotBounds(snapshot: MascotSnapshot): { bounds: Rect; workArea: Rect } | null {
        if (!snapshot.pack || !this.host) return null;
        if (this.mascotEdgePeek) {
            return {
                bounds: computeMascotEdgePeekBounds(
                    this.mascotEdgePeek.handle,
                    this.mascotEdgePeek.edge,
                    this.host.snapshot.state.configuration.scale,
                    snapshot.pack.layout,
                    this.mascotEdgePeek.workArea,
                ),
                workArea: this.mascotEdgePeek.workArea,
            };
        }
        const baseFrame = this.widgetFrame ?? this.host.geometry.displayFrame;
        const display = screen.getDisplayMatching(baseFrame);
        return {
            bounds: computeMascotBounds(
                baseFrame,
                this.host.snapshot.state.configuration.scale,
                snapshot.pack.layout,
                display.workArea,
            ),
            workArea: display.workArea,
        };
    }
    private ensureMascotLayering(): void {
        if (this.mascotWindow && !this.mascotWindow.isDestroyed()) {
            this.mascotWindow.setAlwaysOnTop(true, 'floating');
        }
        if (this.widget && !this.widget.isDestroyed() && this.widget.isVisible()) {
            this.widget.setAlwaysOnTop(true, 'floating');
        }
    }
    private applyMascotWindowBounds(bounds: Rect, workArea: Rect): void {
        if (!this.mascotWindow || this.mascotWindow.isDestroyed()) return;
        this.mascotCurrentBounds = { ...bounds };
        const key = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;
        if (key !== this.mascotBoundsKey) {
            this.mascotBoundsKey = key;
            this.mascotWindow.setBounds(bounds, false);
        }
        const nextSide = computeMascotMenuSide(bounds, workArea);
        if (nextSide !== this.mascotMenuSide) {
            this.mascotMenuSide = nextSide;
            this.sendMascotInteraction({ type: 'menu-side', side: nextSide, timestamp: Date.now() }, true);
        }
    }
    private syncMascotWindowBounds(snapshot = this.host?.getMascotSnapshot()): void {
        if (!this.mascotWindow || this.mascotWindow.isDestroyed() || !this.host || !snapshot) return;
        const computed = this.computeCurrentMascotBounds(snapshot);
        if (!computed) return;
        if (this.mascotChase.isActive && !this.mascotEdgePeek) {
            const current = this.mascotCurrentBounds ?? this.mascotWindow.getBounds();
            const ev = this.mascotChase.startOrRetarget(current, computed.bounds, Date.now(), true);
            if (ev) this.sendMascotInteraction(ev);
            return;
        }
        this.mascotChase.reset(computed.bounds);
        this.applyMascotWindowBounds(computed.bounds, computed.workArea);
    }
    private stopMascotChase(notifyCancel = true): void {
        if (this.mascotChaseTimer) {
            clearInterval(this.mascotChaseTimer);
            this.mascotChaseTimer = null;
        }
        const wasActive = this.mascotChase.isActive;
        this.mascotChase.reset(this.mascotCurrentBounds);
        if (notifyCancel && wasActive) {
            this.sendMascotInteraction({ type: 'chase', active: false, arrived: false, timestamp: Date.now() });
        }
    }
    private handleWidgetDragPosition(isRelease: boolean): void {
        if (!this.mascotWindow || this.mascotWindow.isDestroyed() || !this.host || this.mascotEdgePeek) return;
        const snapshot = this.host.getMascotSnapshot();
        if (!snapshot.enabled || !snapshot.pack || !this.host.presentationState.visible) return;
        const computed = this.computeCurrentMascotBounds(snapshot);
        if (!computed) return;
        if (this.reducedMotion) {
            if (isRelease) {
                this.stopMascotChase(false);
                this.applyMascotWindowBounds(computed.bounds, computed.workArea);
            }
            return;
        }
        const current = this.mascotCurrentBounds ?? this.mascotWindow.getBounds();
        const event = this.mascotChase.startOrRetarget(current, computed.bounds, Date.now(), isRelease);
        if (event) {
            this.closeMascotMenu();
            this.sendMascotInteraction(event);
        }
        if (this.mascotChase.isActive) {
            if (!this.mascotChaseTimer) {
                this.mascotChaseLastTick = Date.now();
                this.mascotChaseTimer = setInterval(() => this.stepMascotChase(), 32);
                this.mascotChaseTimer.unref();
            }
        } else if (isRelease) {
            this.applyMascotWindowBounds(computed.bounds, computed.workArea);
        }
    }
    private stepMascotChase(): void {
        if (
            this.quitting ||
            !this.mascotWindow ||
            this.mascotWindow.isDestroyed() ||
            !this.mascotChase.isActive ||
            this.mascotEdgePeek ||
            !this.host
        ) {
            this.stopMascotChase(false);
            return;
        }
        const now = Date.now();
        const dt = Math.max(8, now - this.mascotChaseLastTick);
        this.mascotChaseLastTick = now;
        const result = this.mascotChase.step(dt, now);
        const workArea = screen.getDisplayMatching(result.bounds).workArea;
        this.applyMascotWindowBounds(result.bounds, workArea);
        if (result.event) this.sendMascotInteraction(result.event);
        if (result.phase === 'arrived' || result.phase === 'idle') {
            this.stopMascotChase(false);
            this.syncMascotWindowBounds();
        }
    }
    private setMascotEdgePeek(next: { edge: 'left' | 'right'; handle: Rect; workArea: Rect } | null): void {
        const prev = this.mascotEdgePeek;
        const same =
            prev === next ||
            (prev !== null &&
                next !== null &&
                prev.edge === next.edge &&
                prev.handle.x === next.handle.x &&
                prev.handle.y === next.handle.y &&
                prev.handle.width === next.handle.width &&
                prev.handle.height === next.handle.height);
        if (same) return;
        this.mascotEdgePeek = next;
        if (next) {
            this.closeMascotMenu();
            this.stopMascotChase(false);
            this.applyMascotCubeOffset({ dx: 0, dy: 0 });
        }
        this.syncMascotWindow();
        this.sendMascotInteraction({ type: 'edge-peek', edge: next?.edge ?? null, timestamp: Date.now() }, true);
    }
    private restoreFromMascotEdgePeek(): void {
        if (!this.host || this.quitting) return;
        this.setMascotEdgePeek(null);
        this.presentation.reset();
        this.wasCollapsed = false;
        this.hideEdgeWindow();
        this.host.setPresentationHidden(false);
        this.syncMascotWindow();
    }
    private scheduleMascotMenuDispose(): void {
        this.mascotMenuIdleTimer = this.clearTimer(this.mascotMenuIdleTimer);
        const window = this.mascotMenuWindow;
        if (!window || window.isDestroyed() || window.isVisible() || this.quitting) return;
        this.mascotMenuIdleTimer = setTimeout(() => {
            this.mascotMenuIdleTimer = null;
            if (this.mascotMenuWindow === window && !window.isDestroyed() && !window.isVisible() && !this.quitting) {
                window.destroy();
            }
        }, MASCOT_MENU_IDLE_DISPOSE_MS);
        this.mascotMenuIdleTimer.unref();
    }
    private closeMascotMenu(): void {
        this.mascotMenuState = null;
        if (this.mascotMenuWindow && !this.mascotMenuWindow.isDestroyed() && this.mascotMenuWindow.isVisible()) {
            this.mascotMenuWindow.hide();
        }
        this.scheduleMascotMenuDispose();
    }
    private destroyMascotMenuWindow(): void {
        this.mascotMenuIdleTimer = this.clearTimer(this.mascotMenuIdleTimer);
        this.mascotMenuState = null;
        if (this.mascotMenuWindow && !this.mascotMenuWindow.isDestroyed()) {
            this.mascotMenuWindow.destroy();
        }
        this.mascotMenuWindow = null;
        this.mascotMenuReady = false;
    }
    private openMascotMenu(): void {
        if (
            this.quitting ||
            !this.host ||
            !this.mascotWindow ||
            this.mascotWindow.isDestroyed() ||
            !this.mascotWindow.isVisible() ||
            this.mascotEdgePeek !== null
        ) {
            return;
        }
        const snapshot = this.host.getMascotSnapshot();
        if (!snapshot.enabled || !snapshot.pack) return;
        this.host.closeExpanded();
        const mascotBounds = this.mascotCurrentBounds ?? this.mascotWindow.getBounds();
        const workArea = screen.getDisplayMatching(mascotBounds).workArea;
        const { bounds, side } = computeMascotMenuBounds(mascotBounds, workArea);
        const nextState: MascotMenuState = {
            side,
            sleeping: this.host.isMascotSleeping,
            packName: snapshot.pack.name,
        };
        this.mascotMenuState = nextState;
        this.mascotMenuIdleTimer = this.clearTimer(this.mascotMenuIdleTimer);

        if (!this.mascotMenuWindow || this.mascotMenuWindow.isDestroyed()) {
            const window = this.createWindow('mascot-menu', {
                title: 'T-Cube Mascot Menu',
                ...bounds,
                frame: false,
                transparent: true,
                backgroundColor: '#00000000',
                resizable: false,
                movable: false,
                hasShadow: false,
                focusable: true,
                skipTaskbar: true,
                alwaysOnTop: true,
                thickFrame: false,
            });
            this.mascotMenuWindow = window;
            this.mascotMenuReady = false;
            window.on('blur', () => this.closeMascotMenu());
            window.on('show', () => {
                this.mascotMenuIdleTimer = this.clearTimer(this.mascotMenuIdleTimer);
            });
            window.on('hide', () => {
                this.scheduleMascotMenuDispose();
                if (process.platform !== 'win32') return;
                setImmediate(() => {
                    if (
                        this.quitting ||
                        this.mascotMenuWindow !== window ||
                        window.isDestroyed() ||
                        window.isVisible() ||
                        this.host.presentationState.interactionActive
                    ) {
                        return;
                    }
                    refreshWidgetInput(this.widget, () => this.widgetFrame);
                });
            });
            window.once('closed', () => {
                this.mascotMenuIdleTimer = this.clearTimer(this.mascotMenuIdleTimer);
                if (this.mascotMenuWindow === window) {
                    this.mascotMenuWindow = null;
                    this.mascotMenuReady = false;
                }
            });
            void window
                .loadFile(this.html('mascot-menu'))
                .then(() => {
                    if (window.isDestroyed() || this.mascotMenuWindow !== window || this.quitting) return;
                    this.mascotMenuReady = true;
                    if (!this.mascotMenuState) return;
                    window.webContents.send(CHANNELS.mascotMenuState, this.mascotMenuState);
                    window.setBounds(bounds, false);
                    window.setAlwaysOnTop(true, 'floating');
                    window.show();
                    window.focus();
                })
                .catch(error => {
                    if (!window.isDestroyed()) this.host.reportError(error);
                });
            return;
        }

        if (this.mascotMenuReady) {
            this.mascotMenuWindow.webContents.send(CHANNELS.mascotMenuState, nextState);
            this.mascotMenuWindow.setBounds(bounds, false);
            this.mascotMenuWindow.setAlwaysOnTop(true, 'floating');
            this.mascotMenuWindow.show();
            this.mascotMenuWindow.focus();
        }
    }
    private destroyMascotWindow(): void {
        this.destroyMascotMenuWindow();
        this.stopMascotChase(false);
        if (this.mascotWindow && !this.mascotWindow.isDestroyed()) {
            this.mascotWindow.destroy();
        }
        this.mascotWindow = null;
        this.mascotReady = false;
        this.mascotBoundsKey = '';
        this.mascotCurrentBounds = null;
    }
    private syncMascotWindow(snapshot = this.host?.getMascotSnapshot()): void {
        if (!snapshot || !this.host || this.quitting) {
            this.destroyMascotWindow();
            return;
        }
        if (!snapshot.enabled || !snapshot.pack) {
            this.applyMascotCubeOffset({ dx: 0, dy: 0 });
            this.destroyMascotWindow();
            return;
        }
        const edgePeeking = this.mascotEdgePeek !== null && this.host.manualVisible;
        const visible = this.host.presentationState.visible || edgePeeking;
        if (!visible) {
            this.closeMascotMenu();
            this.stopMascotChase(false);
            this.applyMascotCubeOffset({ dx: 0, dy: 0 });
            if (this.mascotWindow && !this.mascotWindow.isDestroyed() && this.mascotWindow.isVisible()) {
                this.mascotWindow.hide();
            }
            return;
        }
        const computed = this.computeCurrentMascotBounds(snapshot);
        if (!computed) return;
        const { bounds, workArea } = computed;
        if (!this.mascotWindow || this.mascotWindow.isDestroyed()) {
            const window = this.createWindow('mascot', {
                title: 'T-Cube Mascot',
                ...bounds,
                frame: false,
                transparent: true,
                backgroundColor: '#00000000',
                resizable: false,
                hasShadow: false,
                focusable: false,
                skipTaskbar: true,
                alwaysOnTop: true,
                thickFrame: false,
            });
            this.mascotWindow = window;
            this.mascotReady = false;
            this.mascotBoundsKey = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;
            this.mascotCurrentBounds = { ...bounds };
            this.mascotMenuSide = computeMascotMenuSide(bounds, workArea);
            this.mascotChase.reset(bounds);
            window.once('closed', () => {
                if (this.mascotWindow === window) {
                    this.stopMascotChase(false);
                    this.mascotWindow = null;
                    this.mascotReady = false;
                    this.mascotBoundsKey = '';
                    this.mascotCurrentBounds = null;
                }
            });
            void window.loadFile(this.html('mascot')).then(() => {
                if (window.isDestroyed() || this.mascotWindow !== window || this.quitting) return;
                this.mascotReady = true;
                const latest = this.host.getMascotSnapshot();
                if (!latest.enabled || !latest.pack) {
                    this.destroyMascotWindow();
                    return;
                }
                this.syncWindowSnapshot(window, 'mascot');
                this.syncMascotWindowBounds(latest);
                if (this.host.presentationState.visible || (this.mascotEdgePeek !== null && this.host.manualVisible)) {
                    window.showInactive();
                    this.ensureMascotLayering();
                }
            }).catch(error => {
                if (!window.isDestroyed()) this.host.reportError(error);
            });
            return;
        }
        this.syncMascotWindowBounds(snapshot);
        if (this.mascotReady && !this.mascotWindow.isVisible()) {
            this.mascotWindow.showInactive();
            this.ensureMascotLayering();
        }
    }
    private broadcastError(message: string): void {
        if (!message || message.startsWith('SENSITIVE_CONFIRM_REQUIRED:')) return;
        if (this.widget && !this.widget.isDestroyed()) this.widget.webContents.send(CHANNELS.error, message);
        if (this.settings && !this.settings.isDestroyed() && this.settings.isVisible()) {
            this.settings.webContents.send(CHANNELS.error, message);
        }
    }
    private tick(): void {
        if (this.pollActive || !this.host || this.quitting) return;
        this.pollActive = true;
        let controlHeld=false;
        try {
            const input = readInputState(), buttons = input.primaryDown || input.secondaryDown;
            if (buttons && !this.previousButtons) {
                const p = screen.getCursorScreenPoint();
                if (this.expanded?.isVisible()) {
                    const r = this.expanded.getBounds();
                    if (p.x < r.x || p.y < r.y || p.x >= r.x + r.width || p.y >= r.y + r.height) this.host.closeExpanded();
                }
                if (this.mascotMenuWindow?.isVisible()) {
                    const r = this.mascotMenuWindow.getBounds();
                    if (p.x < r.x || p.y < r.y || p.x >= r.x + r.width || p.y >= r.y + r.height) this.closeMascotMenu();
                }
            }
            this.previousButtons = buttons;
            controlHeld=input.controlHeld;
            const now = Date.now();
            if(this.office?.isRestoring)this.controlHold.interrupt();
            const holdInterrupted = this.host.controlHoldReserved||buttons||(input.controlHeld&&Boolean(this.controlInput?.otherHeld()));
            if(input.available&&Boolean(this.controlInput?.available)&&input.controlHeld&&!holdInterrupted){
                this.office?.warmClipboardQuick();
            }
            if(this.controlHold.update({available:input.available&&Boolean(this.controlInput?.available),controlHeld:input.controlHeld,
                interrupted:holdInterrupted},performance.now())){
                void this.office?.showClipboardQuick().catch(error=>this.host.reportError(error));
            }
            if (now - this.preferenceSample > 1000) { this.reducedMotion = readReducedMotion(); this.preferenceSample = now; }
            const voiceActive = Boolean(this.office?.isVoiceVisible);
            if (voiceActive !== this.wasVoiceActive) {
                this.wasVoiceActive = voiceActive;
                this.host.notifyMascotVoiceListen(voiceActive);
            }
            this.updatePresentation(now);
            this.host.poll((now - this.started) / 1000, this.reducedMotion);
        } catch (error) { this.host.reportError(error); }
        finally {
            this.pollActive = false;
            if (!this.quitting) {
                const state = this.host.presentationState;
                const interval = controlHeld || state.interactionActive || state.hovered || this.expanded?.isVisible() || this.mascotMenuWindow?.isVisible() ? 16 : state.visible ? 80 : this.wasCollapsed ? 80 : 250;
                this.timer = setTimeout(() => this.tick(), interval);
            }
        }
    }
    private updatePresentation(now: number): void {
        const state = this.host.presentationState;
        if (!state.edgeCollapseEnabled && !state.hideWhenFullscreen) {
            this.presentation.reset(); this.wasCollapsed = false; this.setMascotEdgePeek(null); this.host.setPresentationHidden(false);
            if (this.edgeWindow) { this.edgeIdleTimer = this.clearTimer(this.edgeIdleTimer); this.edgeWindow.destroy(); this.edgeWindow = null; this.handleFrame = ''; this.edgeReady = false; this.edgeShape = null; }
            this.fullscreenFrame = null; this.fullscreenSample = 0; return;
        }
        const frame = this.host.geometry.restingFrame;
        const display = screen.getDisplayMatching(frame), displayKey = JSON.stringify([display.id, display.bounds, display.scaleFactor]);
        if (displayKey !== this.fullscreenDisplay) { this.fullscreenDisplay = displayKey; this.fullscreenSample = 0; this.fullscreenFrame = null; }
        if (state.hideWhenFullscreen && this.host.manualVisible && now - this.fullscreenSample >= 1000) {
            const physical = fullscreenFrameOnDisplay(screen.dipToScreenRect(null,display.bounds));
            this.fullscreenFrame = physical ? screen.screenToDipRect(null, physical) : null; this.fullscreenSample = now;
        } else if (!state.hideWhenFullscreen) { this.fullscreenFrame = null; this.fullscreenSample = 0; }
        const result = this.presentation.update({frame,displays:screen.getAllDisplays().map(display=>display.workArea),physicalDisplays:screen.getAllDisplays().map(display=>display.bounds),cursor:screen.getCursorScreenPoint(),
            enabled:state.edgeCollapseEnabled,fullscreen:state.hideWhenFullscreen && isFullscreenOnDisplay(this.fullscreenFrame,display.bounds),
            manualVisible:this.host.manualVisible,...presentationProtection(state,Boolean(this.settings?.isVisible())||Boolean(this.mascotMenuWindow?.isVisible())||Boolean(this.office?.isCubeAIVisible)||Boolean(this.office?.isVoiceVisible)||Boolean(this.office?.isReleaseGuideVisible)),now});
        this.wasCollapsed = result.collapsed;
        if (result.handle) {
            this.edgeIdleTimer = this.clearTimer(this.edgeIdleTimer);
            const ready = this.showEdgeHandle(result.handle);
            if (ready && this.host.manualVisible) {
                const workArea = screen.getDisplayMatching(result.handle).workArea;
                const edge: 'left' | 'right' = Math.abs(result.handle.x - workArea.x) <= 2 ? 'left' : 'right';
                this.setMascotEdgePeek({ edge, handle: result.handle, workArea });
            } else {
                this.setMascotEdgePeek(null);
            }
            this.host.setPresentationHidden(ready && this.host.manualVisible);
        } else {
            this.hideEdgeWindow();
            this.setMascotEdgePeek(null);
            this.host.setPresentationHidden(!result.visible && this.host.manualVisible);
        }
    }
    private showEdgeHandle(frame: Rect): boolean {
        if (!this.edgeWindow) {
            this.edgeWindow = new BrowserWindow({title:'T-Cube Edge',width:10,height:56,minWidth:10,maxWidth:10,minHeight:56,maxHeight:56,show:false,paintWhenInitiallyHidden:false,frame:false,transparent:true,hasShadow:false,resizable:false,focusable:false,
                skipTaskbar:true,alwaysOnTop:true,thickFrame:false,webPreferences:{preload:path.join(this.directory,'edge-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
            bindEdgeVisibility(this.edgeWindow);
            this.edgeWindow.webContents.setWindowOpenHandler(()=>({action:'deny'}));
            this.edgeWindow.setMenu(null);
            const loadingWindow = this.edgeWindow;
            void loadingWindow.loadFile(path.join(this.directory,'renderer','edge.html')).then(()=>this.prepareEdgeWindow(loadingWindow)).catch(error=>{if(!loadingWindow.isDestroyed())this.host.reportError(error);});
            this.edgeWindow.setAlwaysOnTop(true,'floating');
        }
        const key = JSON.stringify(frame);
        if (key !== this.handleFrame) {
            const window = this.edgeWindow;
            this.edgeReady = false; window.hide();
            window.setBounds(this.roundFrame(frame));
            const layout = edgeHandleWindowLayout(frame,window.getBounds(),screen.getDisplayMatching(frame).workArea);
            window.setBounds(this.roundFrame(layout.frame));
            const actual = window.getBounds();
            this.edgeShape = {x:Math.round(frame.x-actual.x),y:Math.round(frame.y-actual.y),width:Math.round(frame.width),height:Math.round(frame.height)};
            if (process.platform === 'win32') window.setShape([this.edgeShape]);
            this.handleFrame = key;
            if (!window.webContents.isLoading()) void this.prepareEdgeWindow(window);
        }
        if (this.edgeReady && this.host.manualVisible && !this.edgeWindow.isVisible()) this.edgeWindow.showInactive();
        return this.edgeReady && this.edgeWindow.isVisible();
    }
    private async prepareEdgeWindow(window: BrowserWindow): Promise<void> {
        if (window.isDestroyed() || this.edgeWindow !== window || !this.edgeShape) return;
        const key = this.handleFrame,shape=this.edgeShape;
        try {
            await window.webContents.executeJavaScript(`document.querySelector('div').style.transform='translate(${shape.x}px,${shape.y}px)'`);
            if (window.isDestroyed() || this.edgeWindow !== window || key !== this.handleFrame) return;
            this.edgeReady = true;
            if (this.wasCollapsed && this.host.manualVisible) window.showInactive();
        } catch (error) { if (!window.isDestroyed()) this.host.reportError(error); }
    }
    private revealManually(): void {
        this.setMascotEdgePeek(null); this.presentation.reveal(); this.wasCollapsed = false; this.hideEdgeWindow(); this.host.setPresentationHidden(false); this.host.setVisible(true);
    }
    showSettings(page?: string): void {
        if (page) this.pendingSettingsPage = page;
        this.settingsIdleTimer = this.clearTimer(this.settingsIdleTimer);
        if (!this.settings || this.settings.isDestroyed()) {
            const supportsAcrylic = process.platform === 'win32' && Number(release().split('.')[2]) >= 22621;
            const window = this.createWindow('settings', { title: 'T-Cube · 设置', width: 1060, height: 780, minWidth: 800, minHeight: 580,
                backgroundColor: nativeTheme.shouldUseDarkColors ? '#20252d' : '#eef2f7',
                backgroundMaterial: supportsAcrylic ? 'acrylic' : undefined, autoHideMenuBar: true });
            this.settings = window;
            const updateMaterial = () => {
                const solid = nativeTheme.prefersReducedTransparency || nativeTheme.inForcedColorsMode;
                if (supportsAcrylic) window.setBackgroundMaterial(solid ? 'none' : 'acrylic');
                window.setBackgroundColor(supportsAcrylic && !solid ? '#00000000' : nativeTheme.shouldUseDarkColors ? '#20252d' : '#eef2f7');
            };
            updateMaterial();
            nativeTheme.on('updated', updateMaterial);
            window.on('show', () => { this.settingsIdleTimer = this.clearTimer(this.settingsIdleTimer); });
            window.on('hide', () => this.scheduleSettingsDispose());
            window.once('closed', () => {
                nativeTheme.removeListener('updated', updateMaterial);
                this.settingsIdleTimer = this.clearTimer(this.settingsIdleTimer);
                if (this.settings === window) {
                    this.settings = null;
                    this.pendingSettingsPage = null;
                }
                this.applicationCatalog?.releaseCache();
            });
            void window.loadFile(this.html('settings')).then(() => {
                if (window.isDestroyed() || this.settings !== window) return;
                window.show(); window.focus();
                if (this.pendingSettingsPage) {
                    const targetPage = this.pendingSettingsPage;
                    this.pendingSettingsPage = null;
                    window.webContents.send(FEATURE_CHANNELS.selectSettingsPage, targetPage);
                }
            }).catch(error => this.host.reportError(error));
        } else {
            this.settings.show(); this.settings.focus();
            if (this.pendingSettingsPage && !this.settings.isDestroyed()) {
                const targetPage = this.pendingSettingsPage;
                this.pendingSettingsPage = null;
                this.settings.webContents.send(FEATURE_CHANNELS.selectSettingsPage, targetPage);
            }
        }
        this.host?.closeExpanded();
        this.office?.dismissCubeAI();
        if (this.host) { this.setMascotEdgePeek(null); this.presentation.reset(); this.wasCollapsed = false; this.hideEdgeWindow(); this.host.setPresentationHidden(false); }
    }
    private showExpanded(_face: Face): void {
        const frame = this.widget.getBounds(), work = screen.getDisplayMatching(frame).workArea;
        const width = 244, height = 272;
        const bounds = { x: Math.round(Math.max(work.x, Math.min(frame.x + frame.width / 2 - width / 2, work.x + work.width - width))),
            y: Math.round(Math.max(work.y, Math.min(frame.y + frame.height / 2 - height / 2, work.y + work.height - height))), width, height };
        this.expandedIdleTimer = this.clearTimer(this.expandedIdleTimer);
        if (!this.expanded || this.expanded.isDestroyed()) {
            const window = this.createWindow('expanded', { title: 'T-Cube Expanded', ...bounds, transparent: true, backgroundColor: '#00000000',
                frame: false, resizable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false });
            this.expanded = window;
            window.on('blur', () => this.host.closeExpanded());
            window.on('show', () => { this.expandedIdleTimer = this.clearTimer(this.expandedIdleTimer); });
            window.on('hide', () => {
                this.scheduleExpandedDispose();
                if (process.platform !== 'win32') return;
                // Let Windows finish processing popup deactivation first.
                setImmediate(() => {
                    if (this.quitting || this.expanded !== window || window.isDestroyed() || window.isVisible()
                        || this.host.presentationState.interactionActive) return;
                    refreshWidgetInput(this.widget, () => this.widgetFrame);
                });
            });
            window.once('closed', () => {
                this.expandedIdleTimer = this.clearTimer(this.expandedIdleTimer);
                if (this.expanded === window) this.expanded = null;
            });
            void window.loadFile(this.html('expanded')).then(() => {
                if (!window.isDestroyed() && this.expanded === window && this.host.snapshot.state.expandedFace !== null) { window.show(); window.focus(); }
            }).catch(error => this.host.reportError(error));
        } else { this.expanded.setBounds(bounds); this.expanded.show(); this.expanded.focus(); }
    }
    private syncSummonShortcut(enabled: boolean): void {
        if (!app.isReady() || this.summonShortcutEnabled === enabled) return;
        this.summonShortcutEnabled = enabled;
        if (!enabled) {
            if (this.registeredSummonShortcut) {
                globalShortcut.unregister(this.registeredSummonShortcut);
                this.registeredSummonShortcut = null;
                this.updateTray();
            }
            return;
        }
        if (this.registeredSummonShortcut) return;
        for (const accelerator of ['Control+Alt+Space', 'Alt+Shift+Space'] as const) {
            try {
                if (globalShortcut.register(accelerator, () => this.summonOrToggleCube())) {
                    this.registeredSummonShortcut = accelerator;
                    this.updateTray();
                    return;
                }
            } catch { /* Try fallback accelerator. */ }
        }
    }
    private summonShortcutStatus(): SummonShortcutStatus | undefined {
        if (this.registeredSummonShortcut === 'Control+Alt+Space') return 'Ctrl+Alt+Space';
        if (this.registeredSummonShortcut) return this.registeredSummonShortcut;
        if (this.summonShortcutEnabled === undefined) return undefined;
        return this.summonShortcutEnabled ? 'unavailable' : 'disabled';
    }
    private summonOrToggleCube(): void {
        if (!this.host || this.quitting) return;
        const config = this.host.snapshot.state.configuration;
        const visible = this.host.snapshot.state.visible && !this.wasCollapsed;
        const nearPointer = Boolean(config.summonNearPointer);
        if (visible) {
            if (nearPointer) {
                const cursor = screen.getCursorScreenPoint(), frame = this.host.geometry.restingFrame;
                const dist = Math.hypot(cursor.x - (frame.x + frame.width / 2), cursor.y - (frame.y + frame.height / 2));
                if (dist > 120) {
                    this.setMascotEdgePeek(null); this.presentation.reveal(); this.wasCollapsed = false; this.edgeWindow?.hide(); this.host.setPresentationHidden(false);
                    void this.host.summonNear(cursor).catch(error => this.host.reportError(error));
                    return;
                }
            }
            this.toggleWidget();
        } else if (nearPointer) {
            this.setMascotEdgePeek(null); this.presentation.reveal(); this.wasCollapsed = false; this.edgeWindow?.hide(); this.host.setPresentationHidden(false);
            void this.host.summonNear(screen.getCursorScreenPoint()).catch(error => this.host.reportError(error));
        } else {
            this.revealManually();
        }
    }
    private toggleWidget(): void {
        if (this.host.snapshot.state.visible) { this.setMascotEdgePeek(null); this.wasCollapsed = false; this.host.setVisible(false); this.hideEdgeWindow(); } else this.revealManually();
    }
    private scheduleDisplayInputRefresh(delayMs = 400): void {
        if (this.quitting || !this.displayInputService) return;
        if (this.displayInputRefreshTimer) clearTimeout(this.displayInputRefreshTimer);
        this.displayInputRefreshTimer = setTimeout(() => {
            this.displayInputRefreshTimer = null;
            if (!this.quitting) void this.displayInputService?.refreshSnapshot();
        }, delayMs);
    }
    private notifyDisplayInputBalloon(content: string): void {
        if (process.platform === 'win32' && this.tray && !this.tray.isDestroyed()) {
            this.tray.displayBalloon({ iconType: 'warning', title: 'T-Cube · 显示器输入源', content });
        }
    }
    private async switchDisplayInputFromTray(identity: string, targetCode: number, portLabel: string): Promise<void> {
        if (!this.displayInputService || this.quitting) return;
        try {
            const result = await this.displayInputService.switchCode(identity, targetCode);
            this.displayInput?.notifyDisplaysChanged();
            if (result.status === 'not-applied') {
                this.notifyDisplayInputBalloon(`显示器未切换至「${portLabel}」，请检查连接或使用实体菜单。`);
            } else if (result.status === 'sent-unconfirmed') {
                this.notifyDisplayInputBalloon(`已发送切换至「${portLabel}」的指令，但未收到回读确认，请查看画面。`);
            }
        } catch (error) {
            this.displayInput?.notifyDisplaysChanged();
            const text = error instanceof Error ? error.message : String(error);
            if (/cancelled/i.test(text)) return;
            if (/already in progress/i.test(text)) {
                this.notifyDisplayInputBalloon('正在执行其他显示器切换操作，请稍后再试。');
            } else if (/may have been sent/i.test(text)) {
                this.notifyDisplayInputBalloon('显示器状态已变化，指令可能已发送，请查看画面。');
            } else if (/not calibrated|Current source/i.test(text)) {
                this.notifyDisplayInputBalloon('当前输入源未匹配已校准代码，请先刷新或校准。');
            } else {
                this.notifyDisplayInputBalloon(`切换至「${portLabel}」失败，请刷新或打开校准窗口检查。`);
            }
        }
    }
    private updateTray(): void {
        const run = (operation: () => unknown) => () => { Promise.resolve().then(operation).catch(error => this.host.reportError(error)); };
        const placements: [string, Placement][] = [['左上角', 'topLeft'], ['右上角', 'topRight'], ['左下角', 'bottomLeft'], ['右下角', 'bottomRight'], ['正中央', 'center']];
        if (!this.tray || !this.host) return;
        const state = this.host.snapshot.state;
        this.trayScale = state.configuration.scale;
        const historyEnabled = Boolean(this.office?.clipboardHistory.state.isEnabled);
        const displayInputItems = this.displayInputService
            ? buildDisplayInputTrayItems(this.displayInputService.getSnapshot(), {
                switchCode: (identity, targetCode, portLabel) => { void this.switchDisplayInputFromTray(identity, targetCode, portLabel); },
                refresh: () => { void this.displayInputService?.refreshSnapshot(); },
                openPanel: () => { if (this.tray) this.displayInput?.show(this.tray); },
            })
            : [];
        // Display input builders terminate their section with a separator.
        // Keep calibration with its ports even when no monitor was detected.
        if (displayInputItems.at(-1)?.type === 'separator') displayInputItems.pop();
        this.tray.setContextMenu(Menu.buildFromTemplate([
            { label: state.visible ? '隐藏立方体' : '显示立方体', accelerator: this.registeredSummonShortcut ?? undefined,
                registerAccelerator: false, click: () => this.toggleWidget() },
            { label: '快捷位置', submenu: placements.map(([label, placement]) => ({ label, click: run(() => this.host.place(placement)) })) },
            { label: '立方体尺寸', submenu: [0.65, 0.85, 1, 1.25, 1.6].map(scale => ({
                label: `${Math.round(scale * 100)}%`, type: 'checkbox', checked: state.configuration.scale === scale,
                click: run(async () => {
                    try { await this.host.applyConfiguration({ ...this.host.snapshot.state.configuration, scale }); }
                    finally { if (this.trayScale === state.configuration.scale) this.updateTray(); }
                }),
            })) },
            { type: 'separator' },
            { label: '常用内容…', accelerator: 'Ctrl+Shift+Space', registerAccelerator: false, click: run(() => this.office?.showLibrary()) },
            { label: historyEnabled ? '剪贴板历史…' : '剪贴板历史…（已暂停）', click: run(() => this.office?.showClipboardHistory()) },
            { label: historyEnabled ? '暂停剪贴板记录' : '恢复剪贴板记录', click: run(() => this.office?.clipboardHistory.setEnabled(!historyEnabled)) },
            { label: '每周汇总…', click: run(() => this.office?.showWeeklyDigest()) },
            { type: 'separator' },
            ...displayInputItems,
            { label: '显示器亮度与校准…', click: () => { if (this.tray) this.displayInput?.show(this.tray); } },
            { type: 'separator' },
            { label: '设置…', click: () => this.showSettings() },
            { label: '退出 T-Cube', click: () => app.quit() },
        ]));
    }
    dispose(): void { this.settingsIdleTimer = this.clearTimer(this.settingsIdleTimer); this.expandedIdleTimer = this.clearTimer(this.expandedIdleTimer); this.edgeIdleTimer = this.clearTimer(this.edgeIdleTimer); this.releaseGuideTimer = this.clearTimer(this.releaseGuideTimer); if (this.mascotSyncTimer) { clearInterval(this.mascotSyncTimer); this.mascotSyncTimer = null; } this.destroyMascotWindow(); this.applicationCatalog?.releaseCache(); if (this.registeredSummonShortcut) { globalShortcut.unregister(this.registeredSummonShortcut); this.registeredSummonShortcut = null; } if (this.displayInputRefreshTimer) { clearTimeout(this.displayInputRefreshTimer); this.displayInputRefreshTimer = null; } this.displayInputUnsubscribe?.(); this.displayInputUnsubscribe = null; powerMonitor.removeListener('suspend', this.handleSystemSuspend); powerMonitor.removeListener('resume', this.handleSystemResume); this.controlInput?.dispose(); this.controlInput = undefined; this.displayInput?.dispose(); this.displayInput = null; this.displayInputService = null; this.presentation.reset(); this.edgeWindow?.destroy(); this.edgeWindow = null; this.office?.dispose(); this.host?.dispose(); if (this.timer) clearTimeout(this.timer); this.timer = null; this.tray?.destroy(); this.tray = null; }
}
