import { ClipboardImageProcessor } from './clipboard-image';
import type { HistoryImage } from '../core/clipboard-history';
import { ClipboardHistoryRecorder, clipboardHistoryOperations, type ClipboardHistoryReader } from './clipboard-history';
import { readHistoryClipboardContent } from './history-clipboard-reader';
import { clipboardHistoryFormatsAllowed, clipboardHistoryImageFormatsAllowed } from '../native/clipboard-history';
import {app,BrowserWindow,clipboard,dialog,globalShortcut,ipcMain,safeStorage,screen,ClipboardItem} from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { open, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {LauncherHost} from './application';
import type {WindowRole} from './ipc';
import {SnippetStore} from '../core/snippet-store';
import {encodeSnippetLibrary, SNIPPET_LIMITS, validateSnippetText} from '../core/snippet-library';
import {ContentLibraryService} from './content-library';
import {capturePasteTarget,pasteToTarget,clipboardSequenceNumber,type PasteTarget} from '../native/paste-target';
import {MaintenanceService} from './maintenance';
import {createLifecycleService,type LifecycleService} from './lifecycle';
import {PerformanceStore} from './performance';
import {FEATURE_CHANNELS as C} from '../shared/feature-channels';
import {registerFeatureIPC} from './feature-ipc';
import type {SnippetField,TextSnippet} from '../shared/productivity';
import {FACES,type Face,type Rect} from '../shared/contracts';
import {AIAssistantService} from './ai-service';
import {AI_LIMITS} from '../core/ai-core';
import {cubeAIActionPanelBounds} from '../core/cube-ai-layout';
import {VOICE_HUD_DEFAULT_SIZE, VOICE_HUD_EXPANDED_SIZE, voiceHUDPanelBounds} from '../core/voice-command';
import {AICredentialsStore,AISettingsStore,ClipboardArchiveStore,WeeklyDigestStore,type SecretCipher} from '../core/ai-stores';
import {ClipboardSyncSecretStore,ClipboardSyncSettingsStore} from '../core/clipboard-sync-stores';
import {ClipboardSyncService} from './clipboard-sync-service';
import {SherpaOnlineASREngine} from './voice-asr-engine';
import {VoiceModelManager} from './voice-model-manager';
import {VoiceCommandService} from './voice-service';
import {latestReleaseGuide, pendingReleaseGuide, ReleaseGuideStateStore} from '../core/release-guide';
import type {ClipboardSyncSettings,ClipboardSyncState} from '../shared/clipboard-sync';
import type {CubeAIActionTarget} from '../shared/shortcut-targets';
import type {VoiceCommandAction, VoiceModelState} from '../shared/voice';
import type {ReleaseGuideAction, ReleaseGuideEntry} from '../shared/release-guide';
import type {AIAssistantState,AICustomTextAction,AIProviderProfile,CubeAIActionOpenPayload,CubeAITemplateDraftInput,RunAITextActionRequest,RunDirectAITextActionRequest,SaveAIProfileRequest,TestAIConnectionRequest,WeeklyDigestSchedule} from '../shared/ai-assistant';
const record=(value:unknown):Record<string,unknown>=>{if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid request');return value as Record<string,unknown>;};
const string=(value:unknown,max=128):string=>{if(typeof value!=='string'||!value.length||value.length>max)throw new Error('Invalid text');return value;};
const optionalString=(value:unknown,max=128):string=>{if(typeof value!=='string'||value.length>max)throw new Error('Invalid text');return value;};
const boolean=(value:unknown):boolean=>{if(typeof value!=='boolean')throw new Error('Invalid preference');return value;};
const QUICK_IDLE_DISPOSE_MS = 120_000;
const CUBE_AI_IDLE_DISPOSE_MS = 45_000;
const VOICE_IDLE_DISPOSE_MS = 60_000;

export interface OfficeOptions {whenLauncherOperationsIdle:()=>Promise<void>;host:LauncherHost;directory:string;rendererPath:string;createLibraryWindow:()=>BrowserWindow;createQuickWindow:()=>BrowserWindow;createCubeAIWindow?:()=>BrowserWindow;createVoiceWindow?:()=>BrowserWindow;createReleaseGuideWindow?:()=>BrowserWindow;role:(id:number)=>WindowRole|null;historyChanged?:()=>void;historyReader?:ClipboardHistoryReader;openAISettings?:()=>void;broadcastAIState?:(state:AIAssistantState)=>void;broadcastClipboardSyncState?:(state:ClipboardSyncState)=>void;broadcastVoiceModelState?:(state:VoiceModelState)=>void;onExecuteVoiceAction?:(action:VoiceCommandAction)=>Promise<void>|void}
export class OfficeServices {
    libraryWindow:BrowserWindow|null=null;
    quickWindow:BrowserWindow|null=null;
    cubeAIWindow:BrowserWindow|null=null;
    voiceWindow:BrowserWindow|null=null;
    releaseGuideWindow:BrowserWindow|null=null;
    private quickLoad:Promise<void>|null=null;
    private cubeAILoad:Promise<void>|null=null;
    private voiceLoad:Promise<void>|null=null;
    private releaseGuideLoad:Promise<void>|null=null;
    private activeReleaseGuide:ReleaseGuideEntry|null=null;
    private releaseGuideDismissCallback:(() => void)|null=null;
    private releaseGuideClosingExplicitly=false;
    private quickIdleTimer: NodeJS.Timeout | null = null;
    private cubeAIIdleTimer: NodeJS.Timeout | null = null;
    private voiceIdleTimer: NodeJS.Timeout | null = null;
    private libraryDirtyWhileHidden = false;
    private quickGeneration=0;
    private cubeAIGeneration=0;
    private cubeRequest?: AbortController;
    private manualDigest?: AbortController;

    private beginCubeRequest(): AbortSignal {
        this.cubeRequest?.abort();
        this.cubeRequest = new AbortController();
        return this.cubeRequest.signal;
    }
    private quickTarget: PasteTarget | null = null;
    private cubeAITarget: PasteTarget | null = null;
    get isCubeAIVisible(): boolean { return Boolean(this.cubeAIWindow && !this.cubeAIWindow.isDestroyed() && this.cubeAIWindow.isVisible()); }
    get isVoiceVisible(): boolean { return Boolean(this.voiceWindow && !this.voiceWindow.isDestroyed() && this.voiceWindow.isVisible()) || this.voice.isActive; }
    get isReleaseGuideVisible(): boolean { return Boolean(this.releaseGuideWindow && !this.releaseGuideWindow.isDestroyed() && this.releaseGuideWindow.isVisible()); }
    readonly clipboardHistory: ClipboardHistoryRecorder;
    private readonly imageProcessor: ClipboardImageProcessor;
    readonly library:ContentLibraryService;
    readonly ai:AIAssistantService;
    readonly voiceModelManager:VoiceModelManager;
    readonly voice:VoiceCommandService;
    readonly releaseGuideStore:ReleaseGuideStateStore;
    readonly clipboardSync:ClipboardSyncService;
    readonly maintenance:MaintenanceService;
    readonly performance:PerformanceStore;
    lifecycle!:LifecycleService;
    private target:PasteTarget|null=null;
    private restoreGate=false;
    private quitting=false;
    setQuitting(value:boolean){this.quitting=value;}
    private load:Promise<void>|null=null;
    private pasteGeneration=0;
    private shortcutRegistered=false;
    private pending = new Set<Promise<unknown>>();
    private sendToWindow(window: BrowserWindow | null, channel: string, ...args: unknown[]): void {
        if (window && !window.isDestroyed()) {
            window.webContents.send(channel, ...args);
        }
    }
    private sendIfVisible(window: BrowserWindow | null, channel: string, ...args: unknown[]): void {
        if (window && !window.isDestroyed() && window.isVisible()) {
            window.webContents.send(channel, ...args);
        }
    }
    private clearQuickIdleTimer(): void {
        if (this.quickIdleTimer) { clearTimeout(this.quickIdleTimer); this.quickIdleTimer = null; }
    }
    private scheduleQuickDispose(): void {
        this.clearQuickIdleTimer();
        const window = this.quickWindow;
        if (!window || window.isDestroyed() || window.isVisible() || this.quitting) return;
        this.quickIdleTimer = setTimeout(() => {
            this.quickIdleTimer = null;
            if (this.quickWindow === window && !window.isDestroyed() && !window.isVisible() && !this.quitting) {
                window.destroy();
            }
        }, QUICK_IDLE_DISPOSE_MS);
        this.quickIdleTimer.unref();
    }
    private clearCubeAIIdleTimer(): void {
        if (this.cubeAIIdleTimer) { clearTimeout(this.cubeAIIdleTimer); this.cubeAIIdleTimer = null; }
    }
    private scheduleCubeAIDispose(): void {
        this.clearCubeAIIdleTimer();
        const window = this.cubeAIWindow;
        if (!window || window.isDestroyed() || window.isVisible() || this.quitting) return;
        this.cubeAIIdleTimer = setTimeout(() => {
            this.cubeAIIdleTimer = null;
            if (this.cubeAIWindow === window && !window.isDestroyed() && !window.isVisible() && !this.quitting) {
                window.destroy();
            }
        }, CUBE_AI_IDLE_DISPOSE_MS);
        this.cubeAIIdleTimer.unref();
    }
    private clearVoiceIdleTimer(): void {
        if (this.voiceIdleTimer) { clearTimeout(this.voiceIdleTimer); this.voiceIdleTimer = null; }
    }
    private scheduleVoiceDispose(): void {
        this.clearVoiceIdleTimer();
        const window = this.voiceWindow;
        if (!window || window.isDestroyed() || window.isVisible() || this.quitting) return;
        this.voiceIdleTimer = setTimeout(() => {
            this.voiceIdleTimer = null;
            if (this.voiceWindow === window && !window.isDestroyed() && !window.isVisible() && !this.quitting) {
                window.destroy();
            }
        }, VOICE_IDLE_DISPOSE_MS);
        this.voiceIdleTimer.unref();
    }
    warmClipboardQuick(): void {
        if (this.quitting || this.isRestoring) return;
        if (this.quickWindow && !this.quickWindow.isDestroyed()) {
            this.clearQuickIdleTimer();
            return;
        }
        void this.prepareClipboardQuick().catch(() => {});
    }
    async whenIdle():Promise<void>{while(this.pending.size)await Promise.allSettled([...this.pending]);await this.clipboardHistory.whenArchiveIdle();await this.clipboardSync.whenIdle();}
    handleSystemSuspend():void{this.clipboardSync.handleSleep();}
    handleSystemResume():void{this.clipboardSync.handleWake();}
    get isRestoring(){return this.quitting||this.restoreGate||this.maintenance.isRestoring;}
    constructor(private readonly options:OfficeOptions){
        this.imageProcessor = new ClipboardImageProcessor(path.dirname(options.rendererPath));
        this.clipboardHistory = new ClipboardHistoryRecorder(options.historyReader ?? {
            sequence: clipboardSequenceNumber,
            read: async isCurrent => {
                const allowed = () => isCurrent() && clipboardHistoryFormatsAllowed();
                if (!allowed()) return null;
                if (!clipboardHistoryImageFormatsAllowed()) return {skippedImage:'已跳过图片：原生图片源超过尺寸或内存上限。'};
                if (!allowed()) return null;
                const items = await clipboard.read();
                if (!allowed()) return null;
                return readHistoryClipboardContent(items, allowed, bytes => this.imageProcessor.normalize(bytes, allowed));
            },
        }, state => {
            if (!state.isEnabled || (!state.entries.length && !state.images?.length)) this.imageProcessor.cancel();
            this.sendIfVisible(this.libraryWindow, C.clipboardHistoryChanged, state);
            this.sendIfVisible(this.quickWindow, C.clipboardHistoryChanged, state);
            this.options.historyChanged?.();
        });
        const configurationPath=path.join(options.directory,'configuration.json'),libraryPath=path.join(options.directory,'content-library.json');
        this.library=new ContentLibraryService(new SnippetStore(libraryPath));
        const cipher: SecretCipher | null = safeStorage.isEncryptionAvailable()
            ? {
                encrypt: plain => safeStorage.encryptString(plain).toString('base64'),
                decrypt: encoded => safeStorage.decryptString(Buffer.from(encoded, 'base64')),
            }
            : null;
        this.ai = new AIAssistantService({
            settingsStore: new AISettingsStore(path.join(options.directory, 'ai-settings.json')),
            credentialsStore: new AICredentialsStore(path.join(options.directory, 'ai-credentials.json'), cipher),
            archiveStore: new ClipboardArchiveStore(path.join(options.directory, 'clipboard-archive.json')),
            digestStore: new WeeklyDigestStore(path.join(options.directory, 'weekly-digests.json')),
            clipboardHistory: this.clipboardHistory,
            library: this.library,
            onStateChanged: state => {
                this.sendIfVisible(this.libraryWindow, C.aiStateChanged, state);
                this.sendIfVisible(this.quickWindow, C.aiStateChanged, state);
                this.sendIfVisible(this.cubeAIWindow, C.aiStateChanged, state);
                this.options.broadcastAIState?.(state);
            },
            onLibraryChanged: () => {
                if (this.libraryWindow && !this.libraryWindow.isDestroyed()) {
                    if (this.libraryWindow.isVisible()) this.libraryWindow.webContents.send(C.libraryChanged);
                    else this.libraryDirtyWhileHidden = true;
                }
            },
        });
        const asrEngine = new SherpaOnlineASREngine();
        this.voiceModelManager = new VoiceModelManager({
            baseDirectory: options.directory,
            runtimeAvailable: () => asrEngine.isRuntimeAvailable(),
            onStateChanged: state => {
                this.voice.handleModelStateChanged(state);
                this.options.broadcastVoiceModelState?.(state);
                this.sendIfVisible(this.voiceWindow, C.voiceModelStateChanged, state);
            },
        });
        this.releaseGuideStore = new ReleaseGuideStateStore(path.join(options.directory, 'release-guide-state.json'));
        this.voice = new VoiceCommandService({
            ai: this.ai,
            modelManager: this.voiceModelManager,
            asrEngine,
            getConfiguration: () => this.options.host.snapshot.state.configuration,
            readClipboardText: async () => (await this.readCubeAIClipboardSnapshot()).text,
            onExecuteAction: action => this.options.onExecuteVoiceAction?.(action),
            onOpenAISettings: () => this.openAISettings(),
            onHUDStateChanged: state => {
                this.sendToWindow(this.voiceWindow, C.voiceHUDStateChanged, state);
            },
            onShowHUD: hasPrediction => this.showVoiceHUD(hasPrediction),
            onHideHUD: () => this.hideVoiceHUD(),
            registerHotKeys: (onConfirm, onCancel) => this.registerVoiceHotKeys(onConfirm, onCancel),
        });
        this.clipboardSync = new ClipboardSyncService({
            settingsStore: new ClipboardSyncSettingsStore(path.join(options.directory, 'clipboard-sync-settings.json')),
            secretStore: new ClipboardSyncSecretStore(path.join(options.directory, 'clipboard-sync-secret.json'), cipher),
            clipboardHistory: this.clipboardHistory,
            applyToClipboard: async text => {
                await clipboard.writeText(text);
            },
            onStateChanged: state => {
                this.sendIfVisible(this.libraryWindow, C.clipboardSyncStateChanged, state);
                this.sendIfVisible(this.quickWindow, C.clipboardSyncStateChanged, state);
                this.options.broadcastClipboardSyncState?.(state);
            },
        });
        this.performance=new PerformanceStore(path.join(options.directory,'performance-preferences.json'));
        this.maintenance=new MaintenanceService({configurationPath,libraryPath,getConfiguration:()=>options.host.snapshot.state.configuration,
            afterRestore:async configuration=>{await options.host.applyImportedConfiguration(configuration);await this.library.reload();this.sendToWindow(this.libraryWindow, C.libraryChanged);},
            repairLauncher:async request=>{
                const item=options.host.snapshot.state.configuration.groups[request.face].slots[request.slot];if(!item)throw new Error('入口已变更');
                if(item.kind==='website'||item.kind==='systemSettings')throw new Error('请在应用分组中重新选择网站或系统设置。');
                const result=await dialog.showOpenDialog({title:`重新选择「${item.name}」`,properties:[item.kind==='folder'?'openDirectory':'openFile'],filters:item.kind==='application'?[{name:'应用程序或快捷方式',extensions:['exe','lnk']}]:undefined});
                if(!result.canceled&&result.filePaths[0])await options.host.repairLauncher(request,result.filePaths[0],item.id);
            }});
    }
    async start(){
        this.lifecycle=await createLifecycleService();
        try{this.options.host.setIdlePowerSaving((await this.performance.load()).idlePowerSaving);}catch(error){this.options.host.reportError(error);}
        this.shortcutRegistered=globalShortcut.register('CommandOrControl+Shift+Space',()=>{void this.showLibrary().catch(error=>this.options.host.reportError(error));});
        if(!this.shortcutRegistered)this.options.host.reportError('常用内容快捷键已被占用，可从托盘或立方体打开。');
        this.registerIPC();
        await this.ai.start();
        this.clipboardHistory.setEnabled(true);
        await this.clipboardSync.start();
        await this.prepareClipboardQuick().catch(error=>this.options.host.reportError(error));
    }
    async showLibrary(text?:string){
        if(text!==undefined)validateSnippetText(text);
        this.pasteGeneration++;
        if(!this.libraryWindow?.isVisible())this.target=capturePasteTarget();
        if(!this.libraryWindow || this.libraryWindow.isDestroyed()){
            this.libraryWindow=this.options.createLibraryWindow();
            this.libraryWindow.once('closed',()=>{this.libraryWindow=null;this.load=null;this.libraryDirtyWhileHidden=false;});
            this.libraryWindow.on('show',()=>{
                this.sendToWindow(this.libraryWindow, C.clipboardHistoryChanged, this.clipboardHistory.state);
                this.sendToWindow(this.libraryWindow, C.aiStateChanged, this.ai.getState());
                this.sendToWindow(this.libraryWindow, C.clipboardSyncStateChanged, this.clipboardSync.getState());
                if (this.libraryDirtyWhileHidden) {
                    this.libraryDirtyWhileHidden = false;
                    this.sendToWindow(this.libraryWindow, C.libraryChanged);
                }
            });
            this.load=this.libraryWindow.loadFile(this.options.rendererPath);
            this.libraryWindow.webContents.on('before-input-event',(_event,input)=>{if(input.type==='keyDown'&&input.key==='Escape')this.libraryWindow?.hide();});
        }
        await this.load;
        const window=this.libraryWindow;
        if (!window || window.isDestroyed()) return;
        const display=screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea,point=screen.getCursorScreenPoint(),bounds=window.getBounds();
        window.setPosition(Math.round(Math.max(display.x,Math.min(point.x-bounds.width/2,display.x+display.width-bounds.width))),Math.round(Math.max(display.y,Math.min(point.y-bounds.height/2,display.y+display.height-bounds.height))));
        window.show();window.focus();
        if(text!==undefined)window.webContents.send(C.libraryCapture,text);
    }
    async showClipboardHistory() {
        await this.showLibrary();
        this.sendToWindow(this.libraryWindow, C.showClipboardHistoryMode);
    }
    async showWeeklyDigest() {
        await this.showLibrary();
        this.sendToWindow(this.libraryWindow, C.showWeeklyDigestMode);
    }
    async showLibraryWithAI(text: string) {
        validateSnippetText(text);
        this.dismissClipboardQuick();
        await this.showLibrary();
        this.sendToWindow(this.libraryWindow, C.libraryAICapture, text);
    }
    openAISettings() {
        this.dismissClipboardQuick();
        this.dismissCubeAI();
        this.libraryWindow?.hide();
        this.options.openAISettings?.();
    }
    private copiedSyncKeyHash?: string;

    private async readCubeAIClipboardSnapshot(): Promise<{ text: string; truncated: boolean }> {
        const sequence = clipboardSequenceNumber();
        const empty = { text: '', truncated: false };
        if (sequence === null || !clipboardHistoryFormatsAllowed()) return empty;
        const raw = await clipboard.readText();
        if (sequence !== clipboardSequenceNumber() || !clipboardHistoryFormatsAllowed()) return empty;
        if (this.copiedSyncKeyHash && createHash('sha256').update(raw).digest('hex') === this.copiedSyncKeyHash) return empty;
        if (raw.length > AI_LIMITS.maxCubeSourceChars) {
            return { text: raw.slice(0, AI_LIMITS.maxCubeSourceChars), truncated: true };
        }
        return { text: raw, truncated: false };
    }
    private prepareCubeAIWindow(): Promise<void> {
        this.clearCubeAIIdleTimer();
        if (this.cubeAIWindow && !this.cubeAIWindow.isDestroyed()) return this.cubeAILoad!;
        if (!this.options.createCubeAIWindow) throw new Error('Cube AI window factory is unavailable.');
        const window = this.options.createCubeAIWindow();
        this.cubeAIWindow = window;
        window.on('show', () => this.clearCubeAIIdleTimer());
        window.on('hide', () => this.scheduleCubeAIDispose());
        window.once('closed', () => {
            this.clearCubeAIIdleTimer();
            if (this.cubeAIWindow === window) {
                this.cubeAIWindow = null;
                this.cubeAILoad = null;
            }
        });
        this.cubeAILoad = window.loadFile(path.join(path.dirname(this.options.rendererPath), 'cube-ai.html')).catch(error => {
            if (!window.isDestroyed()) window.destroy();
            throw error;
        });
        return this.cubeAILoad;
    }
    async showCubeAIAction(target: CubeAIActionTarget | null, slotTitle: string, anchorFrame: Rect, adHocInstruction?: string): Promise<void> {
        if (this.isRestoring) return;
        this.cubeRequest?.abort();
        const generation = ++this.cubeAIGeneration;
        this.pasteGeneration++;
        const capturedTarget = this.isCubeAIVisible ? this.cubeAITarget : capturePasteTarget();
        await this.prepareCubeAIWindow();
        if (generation !== this.cubeAIGeneration || this.isRestoring || !this.cubeAIWindow || this.cubeAIWindow.isDestroyed()) return;
        const window = this.cubeAIWindow;
        const display = screen.getDisplayMatching(anchorFrame);
        const bounds = cubeAIActionPanelBounds(anchorFrame, display.workArea, { width: 420, height: 460 });
        window.setBounds(bounds);
        const clip = this.ai.getState().isConfigured
            ? await this.readCubeAIClipboardSnapshot() : { text: '', truncated: false };
        const lib = await this.library.get().catch(() => ({ version: 1 as const, items: [] }));
        if (generation !== this.cubeAIGeneration || this.isRestoring || window.isDestroyed()) return;
        const existingGroups = [...new Set(lib.items.map(item => item.group).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
        const payload: CubeAIActionOpenPayload = {
            target,
            ...(adHocInstruction ? { adHocInstruction } : {}),
            slotTitle: slotTitle || target?.name || '语音指令',
            sourceText: clip.text,
            truncated: clip.truncated,
            aiState: this.ai.getState(),
            existingGroups,
        };
        this.cubeAITarget = capturedTarget;
        window.show();
        window.webContents.send(C.cubeAIActionOpened, payload);
        window.focus();
    }
    private prepareVoiceWindow(): Promise<void> {
        this.clearVoiceIdleTimer();
        if (this.voiceWindow && !this.voiceWindow.isDestroyed()) return this.voiceLoad!;
        if (!this.options.createVoiceWindow) throw new Error('Voice window factory is unavailable.');
        const window = this.options.createVoiceWindow();
        this.voiceWindow = window;
        window.on('show', () => this.clearVoiceIdleTimer());
        window.on('hide', () => this.scheduleVoiceDispose());
        window.once('closed', () => {
            this.clearVoiceIdleTimer();
            if (this.voiceWindow === window) {
                this.voiceWindow = null;
                this.voiceLoad = null;
            }
        });
        this.voiceLoad = window.loadFile(path.join(path.dirname(this.options.rendererPath), 'voice.html')).catch(error => {
            if (!window.isDestroyed()) window.destroy();
            throw error;
        });
        return this.voiceLoad;
    }
    private async showVoiceHUD(hasPrediction: boolean): Promise<void> {
        if (this.isRestoring) return;
        await this.prepareVoiceWindow();
        if (this.isRestoring || !this.voiceWindow || this.voiceWindow.isDestroyed()) return;
        const anchor = this.options.host.geometry.restingFrame;
        const display = screen.getDisplayMatching(anchor);
        const size = hasPrediction ? VOICE_HUD_EXPANDED_SIZE : VOICE_HUD_DEFAULT_SIZE;
        const bounds = voiceHUDPanelBounds(anchor, display.workArea, size);
        this.voiceWindow.setBounds(bounds);
        this.voiceWindow.show();
        this.voiceWindow.focus();
        this.voiceWindow.webContents.send(C.voiceHUDStateChanged, this.voice.getHUDState());
    }
    private hideVoiceHUD(): void {
        if (this.voiceWindow && !this.voiceWindow.isDestroyed()) {
            this.voiceWindow.hide();
        }
    }
    focusVoiceHUD(): void {
        if (this.voiceWindow && !this.voiceWindow.isDestroyed() && this.voiceWindow.isVisible()) {
            this.voiceWindow.focus();
        }
    }
    private prepareReleaseGuideWindow(): Promise<void> {
        if (this.releaseGuideWindow && !this.releaseGuideWindow.isDestroyed()) return this.releaseGuideLoad!;
        if (!this.options.createReleaseGuideWindow) throw new Error('Release guide window factory is unavailable.');
        const window = this.options.createReleaseGuideWindow();
        this.releaseGuideWindow = window;
        window.once('closed', () => {
            const wasExplicit = this.releaseGuideClosingExplicitly;
            this.releaseGuideClosingExplicitly = false;
            const entry = this.activeReleaseGuide;
            const onDismiss = this.releaseGuideDismissCallback;
            this.releaseGuideDismissCallback = null;
            if (this.releaseGuideWindow === window) {
                this.releaseGuideWindow = null;
                this.releaseGuideLoad = null;
            }
            if (!wasExplicit && entry && !this.quitting) {
                void this.releaseGuideStore.saveLastSeenVersion(entry.version).catch(() => {});
                onDismiss?.();
            }
        });
        this.releaseGuideLoad = window.loadFile(path.join(path.dirname(this.options.rendererPath), 'release-guide.html')).catch(error => {
            if (!window.isDestroyed()) window.destroy();
            throw error;
        });
        return this.releaseGuideLoad;
    }
    private async presentReleaseGuideEntry(entry: ReleaseGuideEntry, onDismiss?: () => void): Promise<boolean> {
        if (this.isRestoring || this.quitting || !this.options.createReleaseGuideWindow) return false;
        this.activeReleaseGuide = entry;
        this.releaseGuideDismissCallback = onDismiss ?? null;
        await this.prepareReleaseGuideWindow();
        const window = this.releaseGuideWindow;
        if (!window || window.isDestroyed() || this.quitting) return false;
        const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
        const width = Math.min(520, area.width - 24);
        const height = Math.min(420, area.height - 24);
        window.setBounds({
            x: Math.round(area.x + (area.width - width) / 2),
            y: Math.round(area.y + (area.height - height) / 2),
            width,
            height,
        });
        window.show();
        window.focus();
        window.webContents.send(C.releaseGuideOpened, entry);
        return true;
    }
    async presentReleaseGuideIfNeeded(appVersion: string, onDismiss?: () => void): Promise<boolean> {
        const lastSeen = await this.releaseGuideStore.loadLastSeenVersion();
        const entry = pendingReleaseGuide(appVersion, lastSeen);
        if (!entry) return false;
        return this.presentReleaseGuideEntry(entry, onDismiss);
    }
    async showReleaseGuide(appVersion: string): Promise<boolean> {
        const entry = latestReleaseGuide(appVersion);
        if (!entry) return false;
        return this.presentReleaseGuideEntry(entry);
    }
    private async completeReleaseGuide(version: string): Promise<void> {
        const resolved = version || this.activeReleaseGuide?.version;
        if (resolved) {
            await this.releaseGuideStore.saveLastSeenVersion(resolved).catch(() => {});
        }
        const onDismiss = this.releaseGuideDismissCallback;
        this.releaseGuideDismissCallback = null;
        this.releaseGuideClosingExplicitly = true;
        if (this.releaseGuideWindow && !this.releaseGuideWindow.isDestroyed()) {
            this.releaseGuideWindow.close();
        } else {
            this.releaseGuideClosingExplicitly = false;
        }
        onDismiss?.();
    }
    private async triggerReleaseGuideAction(version: string, action: ReleaseGuideAction): Promise<void> {
        const resolved = version || this.activeReleaseGuide?.version;
        if (resolved) {
            await this.releaseGuideStore.saveLastSeenVersion(resolved).catch(() => {});
        }
        this.releaseGuideDismissCallback = null;
        this.releaseGuideClosingExplicitly = true;
        if (this.releaseGuideWindow && !this.releaseGuideWindow.isDestroyed()) {
            this.releaseGuideWindow.close();
        } else {
            this.releaseGuideClosingExplicitly = false;
        }
        if (action === 'openAISettings') {
            this.openAISettings();
        }
    }
    private registerVoiceHotKeys(onConfirm: () => void, onCancel: () => void): () => void {
        const registered: string[] = [];
        for (const key of ['Return', 'numenter']) {
            try {
                if (globalShortcut.register(key, onConfirm)) registered.push(key);
            } catch {
                // ignore platform shortcut unavailability
            }
        }
        try {
            if (globalShortcut.register('Escape', onCancel)) registered.push('Escape');
        } catch {
            // ignore
        }
        return () => {
            for (const key of registered) {
                try { globalShortcut.unregister(key); } catch { /* ignore */ }
            }
        };
    }
    dismissCubeAI(): void {
        this.cubeRequest?.abort();
        this.cubeAIGeneration++;
        this.cubeAITarget = null;
        if (this.cubeAIWindow && !this.cubeAIWindow.isDestroyed()) this.cubeAIWindow.hide();
    }
    private parseCubeAIDraftInput(value: unknown, requireTitle: boolean): CubeAITemplateDraftInput {
        const req = record(value);
        const title = requireTitle ? string(req.title, SNIPPET_LIMITS.title) : optionalString(req.title, SNIPPET_LIMITS.title);
        const group = optionalString(req.group, SNIPPET_LIMITS.group);
        const body = optionalString(req.body, SNIPPET_LIMITS.text);
        if (body) validateSnippetText(body);
        const isTemplate = boolean(req.isTemplate);
        if (!Array.isArray(req.fields) || req.fields.length > SNIPPET_LIMITS.fields) throw new Error('Invalid snippet fields');
        const fields: SnippetField[] = req.fields.map(item => {
            const f = record(item);
            const id = typeof f.id === 'string' && f.id.length > 0 && f.id.length <= 64 ? f.id : randomUUID();
            const label = optionalString(f.label, SNIPPET_LIMITS.label);
            const val = optionalString(f.value, SNIPPET_LIMITS.text);
            if (val) validateSnippetText(val);
            return { id, label, value: val };
        });
        return { title, group, body, fields, isTemplate };
    }
    private async useCubeAIText(value: unknown): Promise<{ status: 'copied' | 'pasted' | 'copied-fallback'; message?: string }> {
        const req = record(value);
        const text = string(req.text, 262144);
        const paste = boolean(req.paste);
        validateSnippetText(text);
        const invocation = this.cubeAIGeneration;
        const generation = ++this.pasteGeneration;
        const target = this.cubeAITarget;
        await this.clipboardHistory.performOwnWrite(() => clipboard.writeText(text), text);
        if (!paste) return { status: 'copied' };
        const sequence = clipboardSequenceNumber();
        const window = this.cubeAIWindow;
        if (window && !window.isDestroyed()) window.hide();
        const canPaste = () => generation === this.pasteGeneration && invocation === this.cubeAIGeneration
            && !this.isRestoring && sequence !== null && clipboardSequenceNumber() === sequence;
        const completed = canPaste() && await pasteToTarget(target, canPaste);
        if (!completed) {
            if (window && !window.isDestroyed() && invocation === this.cubeAIGeneration) {
                window.show();
                window.focus();
            }
            return { status: 'copied-fallback', message: '已复制到剪贴板。原输入位置不可用，请手动 Ctrl+V 粘贴。' };
        }
        return { status: 'pasted' };
    }
    private prepareClipboardQuick(): Promise<void> {
        this.clearQuickIdleTimer();
        if(this.quickWindow && !this.quickWindow.isDestroyed())return this.quickLoad!;
        const window=this.options.createQuickWindow();
        this.quickWindow=window;
        window.on('show', () => this.clearQuickIdleTimer());
        window.on('hide', () => this.scheduleQuickDispose());
        window.once('closed',()=>{
            this.clearQuickIdleTimer();
            if(this.quickWindow===window){this.quickWindow=null;this.quickLoad=null;}
        });
        window.on('blur',()=>this.dismissClipboardQuick());
        this.quickLoad=window.loadFile(path.join(path.dirname(this.options.rendererPath),'clipboard-quick.html')).then(() => {
            if (!window.isDestroyed() && !window.isVisible()) this.scheduleQuickDispose();
        }).catch(error=>{
            if(!window.isDestroyed())window.destroy();throw error;
        });
        return this.quickLoad;
    }
    async showClipboardQuick() {
        if(this.isRestoring)return;
        const generation=++this.quickGeneration;
        this.pasteGeneration++;
        const target = this.quickWindow?.isFocused() ? this.quickTarget : capturePasteTarget();
        await this.prepareClipboardQuick();
        if(generation!==this.quickGeneration||this.isRestoring||!this.quickWindow||this.quickWindow.isDestroyed())return;
        this.clearQuickIdleTimer();
        const window=this.quickWindow,point=screen.getCursorScreenPoint(),area=screen.getDisplayNearestPoint(point).workArea;
        const width=Math.min(380,area.width),height=Math.min(520,area.height);
        window.setBounds({x:Math.round(Math.max(area.x,Math.min(point.x+12,area.x+area.width-width))),y:Math.round(Math.max(area.y,Math.min(point.y+12,area.y+area.height-height))),width,height});
        window.webContents.send(C.clipboardQuickShown);
        window.webContents.send(C.clipboardHistoryChanged,this.clipboardHistory.state);
        window.webContents.send(C.aiStateChanged,this.ai.getState());
        window.webContents.send(C.clipboardSyncStateChanged,this.clipboardSync.getState());
        this.quickTarget = target;
        window.show();window.focus();
    }
    private dismissClipboardQuick(){this.quickGeneration++;this.quickTarget=null;if(this.quickWindow && !this.quickWindow.isDestroyed())this.quickWindow.hide();this.scheduleQuickDispose();}
    private writeHistoryImage(image: HistoryImage) {
        return this.clipboardHistory.performOwnWrite(() => clipboard.write([new ClipboardItem({'image/png': new Blob([Uint8Array.from(image.png)], {type: 'image/png'})})]));
    }
    private async use(value:unknown){
        const request=record(value),text=string(request.text,262144),paste=boolean(request.paste);validateSnippetText(text);
        const generation=++this.pasteGeneration;
        await this.clipboardHistory.performOwnWrite(() => clipboard.writeText(text), text);
        return this.finishPaste(paste, generation);
    }
    private async useImage(image: HistoryImage, paste: boolean) {
        const generation = ++this.pasteGeneration;
        await this.writeHistoryImage(image);
        return this.finishPaste(paste, generation);
    }
    private async finishPaste(paste: boolean, generation: number) {
        const sequence = clipboardSequenceNumber();
        if (!paste) return {status: '已复制。'};
        this.libraryWindow?.hide();
        const completed = await pasteToTarget(this.target, () => generation === this.pasteGeneration && sequence !== null && clipboardSequenceNumber() === sequence);
        if (!completed) { this.libraryWindow?.show(); this.libraryWindow?.focus(); }
        return {status: completed ? '已粘贴到原输入位置。' : '已复制。原输入位置不可用，请手动粘贴；可先点中目标输入框，再用快捷键呼出。'};
    }
    private async pasteQuickEntry(value: unknown): Promise<{ status: string }> {
        const window = this.quickWindow, target = this.quickTarget;
        if (!window?.isFocused()) throw new Error('快捷面板已失去焦点。');
        const id = string(value, 36);
        const image = this.clipboardHistory.image(id);
        const invocation = this.quickGeneration, generation = ++this.pasteGeneration;
        if (image) await this.writeHistoryImage(image);
        else {
            const text = this.clipboardHistory.text(id);
            await this.clipboardHistory.performOwnWrite(() => clipboard.writeText(text), text);
        }
        const sequence = clipboardSequenceNumber();
        const canPaste = () => generation === this.pasteGeneration && !this.isRestoring && !window.isDestroyed()
            && sequence !== null && clipboardSequenceNumber() === sequence;
        // The Windows controller restores and verifies the captured window and
        // child focus. Its foreground transition naturally blurs this panel.
        const completed = invocation === this.quickGeneration && this.quickWindow === window && canPaste() && window.isFocused()
            && await pasteToTarget(target, canPaste);
        if (completed && invocation === this.quickGeneration) this.dismissClipboardQuick();
        return { status: completed ? '已粘贴到原输入位置。' : '已复制。无法粘贴到原输入位置，请手动粘贴。' };
    }
    private async useQuickText(value: unknown): Promise<{ status: string }> {
        const request = record(value);
        const text = string(request.text, 262144);
        const paste = boolean(request.paste);
        validateSnippetText(text);
        const window = this.quickWindow, target = this.quickTarget;
        const invocation = this.quickGeneration, generation = ++this.pasteGeneration;
        await this.clipboardHistory.performOwnWrite(() => clipboard.writeText(text), text);
        if (!paste) {
            if (invocation === this.quickGeneration) this.dismissClipboardQuick();
            return { status: '已复制。' };
        }
        if (!window?.isFocused()) return { status: '已复制。无法粘贴到原输入位置，请手动粘贴。' };
        const sequence = clipboardSequenceNumber();
        const canPaste = () => generation === this.pasteGeneration && !this.isRestoring && !window.isDestroyed()
            && sequence !== null && clipboardSequenceNumber() === sequence;
        const completed = invocation === this.quickGeneration && this.quickWindow === window && canPaste() && window.isFocused()
            && await pasteToTarget(target, canPaste);
        if (completed && invocation === this.quickGeneration) this.dismissClipboardQuick();
        return { status: completed ? '已粘贴到原输入位置。' : '已复制。无法粘贴到原输入位置，请手动粘贴。' };
    }
    private registerIPC(){
        const historyOperations=clipboardHistoryOperations(this.clipboardHistory, request => this.use(request), (image, paste) => this.useImage(image, paste), (image, current) => this.imageProcessor.preview(image, current));
        const operations:Record<string,(value:unknown,role:WindowRole)=>unknown>={
            ...historyOperations,
            copyClipboardQuickEntry: async value=>{
                const generation=this.quickGeneration;
                if (typeof value === 'string') await historyOperations.useClipboardHistoryEntry({id:value,paste:false});
                else {
                    const request=record(value);
                    if(Object.keys(request).some(key=>!['id','action','sourceText','editedText'].includes(key)))throw new Error('Invalid quick processing request');
                    await historyOperations.useClipboardHistoryText({...request,paste:false});
                }
                if(generation===this.quickGeneration)this.dismissClipboardQuick();
            },
            pasteClipboardQuickEntry: value=>this.pasteQuickEntry(value),
            dismissClipboardQuick: value=>{if(value!==undefined)throw new Error('Invalid quick history request');this.pasteGeneration++;this.dismissClipboardQuick();},
            saveClipboardHistoryImage: async value => {
                const selectedId = string(value, 64);
                const image = this.clipboardHistory.image(selectedId);
                if (!image) throw new Error('图片记录已删除或过期。');
                const result = await dialog.showSaveDialog({ title: '另存为 PNG 图片', defaultPath: `T-Cube-Clipboard-${image.width}x${image.height}.png`, filters: [{ name: 'PNG 图片', extensions: ['png'] }] });
                if (result.canceled || !result.filePath) return { status: '已取消保存。' };
                await writeFile(result.filePath, image.png);
                return { status: '已保存 PNG 图片。' };
            },
            showClipboardHistory: value => { if (value !== undefined) throw new Error('Invalid history request'); return this.showClipboardHistory(); },
            showLibrary:value=>this.showLibrary(value===undefined?undefined:string(value,262144)),getLibrary:()=>this.library.get(),
            saveSnippet:value=>this.library.save(value as TextSnippet),deleteSnippet:value=>this.library.delete(string(value)),
            moveSnippet:value=>{const v=record(value);return this.library.move({id:string(v.id),neighborId:string(v.neighborId)});},
            useSnippetText:value=>this.use(value),captureClipboard:async()=>{const text=await clipboard.readText();validateSnippetText(text);return text;},
            exportContentLibrary: async value => {
                if (value !== undefined) throw new Error('Invalid export request');
                const current = await this.library.get();
                const result = await dialog.showSaveDialog({ title: '导出常用内容库', defaultPath: 'T-Cube-content-library.json', filters: [{ name: 'T-Cube 内容库', extensions: ['json'] }] });
                if (result.canceled || !result.filePath) return { status: '已取消导出。' };
                await writeFile(result.filePath, encodeSnippetLibrary(current), 'utf8');
                return { status: `已导出 ${current.items.length} 条常用内容。` };
            },
            importContentLibrary: async value => {
                if (value !== 'merge' && value !== 'replace') throw new Error('Invalid import mode');
                const result = await dialog.showOpenDialog({ title: value === 'merge' ? '合并导入常用内容库' : '替换导入常用内容库', properties: ['openFile'], filters: [{ name: 'T-Cube 内容库', extensions: ['json'] }] });
                if (result.canceled || !result.filePaths[0]) return { library: await this.library.get(), status: '已取消导入。' };
                const file = await open(result.filePaths[0], 'r');
                let raw: Buffer;
                try {
                    const stat = await file.stat();
                    if (!stat.isFile()) throw new Error('请选择普通的内容库文件。');
                    const { size } = stat;
                    if (size > SNIPPET_LIMITS.payload) throw new Error('跨平台内容库文件不能超过 8 MiB。');
                    raw = Buffer.alloc(size + 1);
                    let total = 0;
                    while (total < raw.length) {
                        const { bytesRead } = await file.read(raw, total, raw.length - total, total);
                        if (bytesRead === 0) break;
                        total += bytesRead;
                    }
                    if (total !== size) throw new Error('内容库文件在读取时发生变化，请重新选择。');
                    raw = raw.subarray(0, total);
                } finally {
                    await file.close();
                }
                const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
                const imported = await this.library.importLibrary(parsed, value);
                this.sendToWindow(this.libraryWindow, C.libraryChanged);
                return { library: imported.library, status: value === 'replace' ? `已替换为 ${imported.added} 条常用内容。` : `已合并导入：新增 ${imported.added} 条，跳过重复 ${imported.skipped} 条。` };
            },
            getMaintenanceState:()=>this.maintenance.getMaintenanceState(),exportBackup:()=>this.maintenance.exportBackup(),
            previewImportBackup:value=>this.maintenance.previewImportBackup(value===undefined?undefined:string(value)),
            confirmImportBackup:async value=>{
                const token=string(value);if(this.options.host.snapshot.state.interactionActive)throw new Error('请先松开立方体，再恢复备份。');
                this.restoreGate=true;
                try{await this.options.whenLauncherOperationsIdle();await this.options.host.whenIdle({includeLaunches:false});return await this.maintenance.confirmImportBackup(token);}finally{this.restoreGate=false;}
            },createBackup:()=>this.maintenance.createBackup(),deleteBackup:value=>this.maintenance.deleteBackup(string(value, 100)),repairLauncher:value=>{const v=record(value);if(!FACES.includes(v.face as Face)||!Number.isInteger(v.slot)||(v.slot as number)<0||(v.slot as number)>3)throw new Error('Invalid launcher');return this.maintenance.repairLauncher({face:v.face as Face,slot:v.slot as number});},revealBackups:()=>this.maintenance.revealBackups(),
            getLifecycleState:()=>this.lifecycle.getLifecycleState(),setLoginEnabled:value=>this.lifecycle.setLoginEnabled(boolean(value)),setAutomaticUpdates:value=>this.lifecycle.setAutomaticUpdates(boolean(value)),checkForUpdates:()=>this.lifecycle.checkForUpdates(),installUpdate:()=>this.lifecycle.installUpdate(),openReleasePage:()=>this.lifecycle.openReleasePage(),
            getPerformanceSettings:()=>this.performance.load(),setPerformanceSettings:async value=>{const enabled=boolean(value);await this.performance.save(enabled);this.options.host.setIdlePowerSaving(enabled);},
            getAIState:()=>this.ai.getState(),
            saveAIProfile:value=>{
                const req = record(value);
                const newAPIKey = req.newAPIKey === undefined ? undefined : string(req.newAPIKey, 4096);
                if (newAPIKey?.includes('\0')) throw new Error('Invalid API key');
                return this.ai.saveProfile({
                    profile: record(req.profile) as unknown as AIProviderProfile,
                    activate: req.activate === true,
                    ...(newAPIKey !== undefined ? { newAPIKey } : {}),
                    ...(typeof req.clearAPIKey === 'boolean' ? { clearAPIKey: req.clearAPIKey } : {}),
                } as SaveAIProfileRequest);
            },
            deleteAIProfile:value=>this.ai.deleteProfile(string(value, 64)),
            setActiveAIProfile:value=>this.ai.setActiveProfile(string(value, 64)),
            testAIConnection:value=>{
                const req = record(value);
                const draftAPIKey = req.draftAPIKey === undefined ? undefined : string(req.draftAPIKey, 4096);
                if (draftAPIKey?.includes('\0')) throw new Error('Invalid API key');
                return this.ai.testConnection({
                    profile: record(req.profile) as unknown as AIProviderProfile,
                    ...(draftAPIKey !== undefined ? { draftAPIKey } : {}),
                    ...(typeof req.clearAPIKey === 'boolean' ? { clearAPIKey: req.clearAPIKey } : {}),
                } as TestAIConnectionRequest);
            },
            setClipboardArchiveEnabled:value=>{
                const req = record(value);
                return this.ai.setClipboardArchiveEnabled({
                    enabled: boolean(req.enabled),
                    clearExistingArchive: boolean(req.clearExistingArchive),
                });
            },
            clearClipboardArchive:()=>this.ai.clearClipboardArchive(),
            setAutoCategorizeEnabled:value=>this.ai.setAutoCategorizeEnabled(boolean(value)),
            updateWeeklyDigestSchedule:value=>this.ai.updateWeeklyDigestSchedule(record(value) as unknown as WeeklyDigestSchedule),
            saveAICustomAction:value=>this.ai.saveCustomAction(record(value) as unknown as AICustomTextAction),
            deleteAICustomAction:value=>this.ai.deleteCustomAction(string(value, 64)),
            categorizeClipboardEntries:()=>this.ai.categorizeClipboardEntries(),
            setClipboardEntryCategory:value=>{
                const req = record(value);
                const category = req.category === null ? null : string(req.category, 32);
                this.ai.setClipboardEntryCategory({ id: string(req.id, 64), category });
            },
            suggestSnippetGroups:value=>this.ai.suggestSnippetGroups(boolean(value)),
            applySnippetGroups:value=>{
                const req = record(value);
                const updates: Record<string, string> = {};
                for (const [k, v] of Object.entries(req)) {
                    updates[string(k, 64)] = string(v, 64);
                }
                return this.ai.applySnippetGroups(updates);
            },
            generateStructuredSnippet:(value,role)=>{
                const req = record(value);
                return this.ai.generateStructuredSnippet({
                    text: string(req.text, 262144),
                    ...(typeof req.confirmedSensitive === 'boolean' ? { confirmedSensitive: req.confirmedSensitive } : {}),
                }, role === 'cube-ai' ? this.beginCubeRequest() : undefined);
            },
            runAITextAction:value=>{
                const req = record(value);
                return this.ai.runAITextAction({
                    id: string(req.id, 64),
                    ...(typeof req.builtInAction === 'string' ? { builtInAction: req.builtInAction as RunAITextActionRequest['builtInAction'] } : {}),
                    ...(typeof req.customActionId === 'string' ? { customActionId: req.customActionId } : {}),
                    ...(typeof req.confirmedSensitive === 'boolean' ? { confirmedSensitive: req.confirmedSensitive } : {}),
                });
            },
            runDirectAITextAction:value=>{
                const req = record(value);
                return this.ai.runDirectAITextAction({
                    text: string(req.text, 262144),
                    ...(typeof req.builtInAction === 'string' ? { builtInAction: req.builtInAction as RunDirectAITextActionRequest['builtInAction'] } : {}),
                    ...(typeof req.customActionId === 'string' ? { customActionId: req.customActionId } : {}),
                    ...(typeof req.adHocInstruction === 'string' ? { adHocInstruction: req.adHocInstruction.slice(0, 600) } : {}),
                    ...(typeof req.confirmedSensitive === 'boolean' ? { confirmedSensitive: req.confirmedSensitive } : {}),
                }, this.beginCubeRequest());
            },
            cancelCubeAIRequest:()=>this.cubeRequest?.abort(),
            readCubeAIClipboard:value=>{
                if (value !== undefined) throw new Error('Invalid clipboard request');
                return this.readCubeAIClipboardSnapshot();
            },
            useCubeAIText:value=>this.useCubeAIText(value),
            dismissCubeAI:value=>{
                if (value !== undefined) throw new Error('Invalid dismiss request');
                this.pasteGeneration++;
                this.dismissCubeAI();
            },
            saveCubeAITemplate:async value=>{
                const draft = this.parseCubeAIDraftInput(value, true);
                const snippet: TextSnippet = {
                    id: randomUUID(),
                    title: draft.title.trim(),
                    group: draft.group.trim(),
                    body: draft.body,
                    fields: draft.fields,
                    isFavorite: false,
                    isTemplate: draft.isTemplate,
                    updatedAt: new Date().toISOString(),
                };
                await this.library.save(snippet);
                this.sendToWindow(this.libraryWindow, C.libraryChanged);
                this.dismissCubeAI();
            },
            openCubeAIDraftInLibrary:async value=>{
                const draft = this.parseCubeAIDraftInput(value, false);
                this.dismissCubeAI();
                await this.showLibrary();
                this.sendToWindow(this.libraryWindow, C.libraryDraft, draft);
            },
            previewWeeklyDigest:value=>{
                const req = record(value);
                return this.ai.previewWeeklyDigest({
                    target: string(req.target, 32),
                    includeSnippetOverview: boolean(req.includeSnippetOverview),
                });
            },
            cancelWeeklyDigest:()=>this.manualDigest?.abort(),
            generateWeeklyDigest:value=>{
                const req = record(value);
                const previewID = string(req.previewID, 64);
                if (!/^[a-f0-9]{64}$/.test(previewID)) throw new Error('请先预览汇总。');
                this.manualDigest?.abort();
                this.manualDigest = new AbortController();
                return this.ai.generateWeeklyDigest({
                    target: string(req.target, 32),
                    includeSnippetOverview: boolean(req.includeSnippetOverview),
                    previewID,
                }, this.manualDigest.signal);
            },
            deleteWeeklyDigest:value=>this.ai.deleteWeeklyDigest(string(value, 64)),
            exportWeeklyDigest:async value=>{
                const digest = this.ai.getDigestById(string(value, 64));
                if (!digest) throw new Error('周报记录不存在或已删除。');
                const result = await dialog.showSaveDialog({
                    title: '导出每周汇总（Markdown）',
                    defaultPath: `T-Cube-Weekly-${digest.weekKey}.md`,
                    filters: [{ name: 'Markdown 文档', extensions: ['md'] }],
                });
                if (result.canceled || !result.filePath) return { status: '已取消导出。' };
                const header = `# T-Cube 每周汇总（${digest.weekKey}）\n\n> 生成模型：${digest.profileName}（${digest.model}）\n> 涵盖剪贴板 ${digest.clipboardItemCount} 条 · 常用内容 ${digest.snippetItemCount} 条\n\n`;
                await writeFile(result.filePath, `${header}${digest.summaryMarkdown}\n`, 'utf8');
                return { status: `已导出 ${path.basename(result.filePath)}。` };
            },
            dismissWeeklyReminder:()=>this.ai.dismissWeeklyReminder(),
            showWeeklyDigest:value=>{ if (value !== undefined) throw new Error('Invalid digest request'); return this.showWeeklyDigest(); },
            openAISettings:value=>{ if (value !== undefined) throw new Error('Invalid settings request'); this.openAISettings(); },
            showLibraryWithAI:value=>this.showLibraryWithAI(string(value, 262144)),
            useClipboardQuickText:value=>this.useQuickText(value),
            getClipboardSyncState:value=>{ if (value !== undefined) throw new Error('Invalid sync state request'); return this.clipboardSync.getState(); },
            saveClipboardSyncSettings:value=>{
                const req = record(value);
                if (Object.keys(req).some(k => k !== 'settings' && k !== 'newSyncKey' && k !== 'clearSyncKey')) {
                    throw new Error('Invalid clipboard sync settings request');
                }
                const settings = record(req.settings);
                const newSyncKey = req.newSyncKey === undefined ? undefined : optionalString(req.newSyncKey, 512);
                if (newSyncKey?.includes('\0')) throw new Error('Invalid sync key');
                if (req.clearSyncKey !== undefined && typeof req.clearSyncKey !== 'boolean') {
                    throw new Error('Invalid clipboard sync settings request');
                }
                return this.clipboardSync.saveSettings({
                    settings: settings as unknown as ClipboardSyncSettings,
                    ...(newSyncKey !== undefined ? { newSyncKey } : {}),
                    ...(typeof req.clearSyncKey === 'boolean' ? { clearSyncKey: req.clearSyncKey } : {}),
                });
            },
            clearClipboardSyncSecret:value=>{ if (value !== undefined) throw new Error('Invalid sync secret request'); return this.clipboardSync.clearSecret(); },
            generateClipboardSyncKey:value=>{ if (value !== undefined) throw new Error('Invalid sync key request'); return this.clipboardSync.generateDraftKey(); },
            copyClipboardSyncDraftKey:async value=>{
                const key = string(value, 512).trim();
                this.copiedSyncKeyHash = createHash('sha256').update(key).digest('hex');
                await this.clipboardSync.copyDraftKey(key);
            },
            testClipboardSyncConnection:value=>{
                if (value !== undefined && typeof value !== 'string') throw new Error('Invalid connection test request');
                if (typeof value === 'string' && value.length > 1024) throw new Error('Invalid server URL');
                return this.clipboardSync.testConnection(value);
            },
            pushClipboardEntryToSync:value=>{
                const req = record(value);
                if (Object.keys(req).some(k => k !== 'id' && k !== 'confirmedSensitive')) {
                    throw new Error('Invalid sync push request');
                }
                const id = string(req.id, 64);
                if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
                    throw new Error('Invalid history ID');
                }
                if (req.confirmedSensitive !== undefined && typeof req.confirmedSensitive !== 'boolean') {
                    throw new Error('Invalid sync push request');
                }
                return this.clipboardSync.pushEntry({
                    id,
                    ...(typeof req.confirmedSensitive === 'boolean' ? { confirmedSensitive: req.confirmedSensitive } : {}),
                });
            },
            getVoiceModelState: () => this.voiceModelManager.refresh(),
            downloadVoiceModel: (_value, role) => role === 'voice' ? this.voice.downloadModelFromHUD() : this.voiceModelManager.download(),
            cancelVoiceModelDownload: () => this.voiceModelManager.cancelDownload(),
            importVoiceModelDirectory: async () => {
                const picked = await dialog.showOpenDialog({
                    title: '选择已下载的语音模型文件夹',
                    properties: ['openDirectory'],
                });
                if (picked.canceled || !picked.filePaths[0]) return this.voiceModelManager.getState();
                return this.voiceModelManager.importFromDirectory(picked.filePaths[0]);
            },
            deleteVoiceModel: () => this.voiceModelManager.deleteModel(),
            setVoiceControlEnabled: value => this.ai.setVoiceControlEnabled(boolean(value)),
            setVoiceAutoSubmitEnabled: value => this.ai.setVoiceAutoSubmitEnabled(boolean(value)),
            getVoiceHUDState: () => this.voice.getHUDState(),
            pushVoiceAudioChunk: value => {
                const req = record(value);
                const sessionId = typeof req.sessionId === 'number' && Number.isInteger(req.sessionId) ? req.sessionId : -1;
                const sampleRate = typeof req.sampleRate === 'number' && req.sampleRate >= 8000 && req.sampleRate <= 48000 ? req.sampleRate : 16000;
                const level = typeof req.level === 'number' ? req.level : 0;
                const rawSamples = req.samples;
                let samples: Float32Array;
                if (rawSamples instanceof Float32Array) {
                    samples = rawSamples;
                } else if (ArrayBuffer.isView(rawSamples)) {
                    samples = new Float32Array(rawSamples.buffer, rawSamples.byteOffset, Math.floor(rawSamples.byteLength / 4));
                } else if (Array.isArray(rawSamples)) {
                    samples = Float32Array.from(rawSamples as number[]);
                } else {
                    throw new Error('Invalid audio chunk');
                }
                if (samples.length > 96_000) throw new Error('Audio chunk too large');
                this.voice.pushAudioChunk({ sessionId, samples, sampleRate, level });
            },
            finishVoiceListening: value => this.voice.finishListening(typeof value === 'number' ? value : undefined),
            cancelVoiceListening: value => this.voice.cancelListening(typeof value === 'number' ? value : undefined),
            reportVoiceCaptureError: value => {
                const req = record(value);
                const sessionId = typeof req.sessionId === 'number' ? req.sessionId : -1;
                const message = typeof req.message === 'string' ? req.message.slice(0, 300) : '麦克风采集失败。';
                this.voice.reportCaptureError(sessionId, message);
            },
            executeVoiceSuggestion: value => this.voice.executeSuggestion(string(value, 200)),
            openVoiceAISettings: () => this.voice.openAISettings(),
            getReleaseGuide: () => this.activeReleaseGuide ?? latestReleaseGuide(app.getVersion()),
            showReleaseGuide: () => this.showReleaseGuide(app.getVersion()),
            completeReleaseGuide: value => this.completeReleaseGuide(string(value, 32)),
            triggerReleaseGuideAction: value => {
                const req = record(value);
                const version = string(req.version, 32);
                if (req.action !== 'openAISettings') throw new Error('Invalid release guide action');
                return this.triggerReleaseGuideAction(version, req.action);
            },
        };
        const tracked = Object.fromEntries(Object.entries(operations).map(([name,operation]) => [name,(value:unknown,role:WindowRole) => {
            const pending = Promise.resolve().then(() => operation(value, role));
            this.pending.add(pending);
            void pending.then(() => this.pending.delete(pending), () => this.pending.delete(pending));
            return pending;
        }]));
        registerFeatureIPC(ipcMain, this.options.role, tracked, () => this.isRestoring,
            error => this.options.host.reportError(error), () => this.isCubeAIVisible);
    }
    dispose(){this.clearQuickIdleTimer();this.clearCubeAIIdleTimer();this.clearVoiceIdleTimer();this.voice.dispose();this.cubeRequest?.abort();this.manualDigest?.abort();this.quickGeneration++;this.cubeAIGeneration++;this.releaseGuideDismissCallback=null;this.releaseGuideClosingExplicitly=true;this.quickWindow?.destroy();this.quickWindow=null;this.cubeAIWindow?.destroy();this.cubeAIWindow=null;this.voiceWindow?.destroy();this.voiceWindow=null;this.releaseGuideWindow?.destroy();this.releaseGuideWindow=null;this.imageProcessor.dispose();this.clipboardSync.dispose();this.ai.dispose();this.clipboardHistory.dispose();this.pasteGeneration++;if(this.shortcutRegistered)globalShortcut.unregister('CommandOrControl+Shift+Space');this.lifecycle?.dispose();}
}
