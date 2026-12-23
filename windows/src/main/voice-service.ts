import type { Configuration } from '../shared/contracts';
import type {
    VoiceClipboardPrediction,
    VoiceCommandAction,
    VoiceHUDPhase,
    VoiceHUDState,
    VoiceModelState,
} from '../shared/voice';
import {
    buildVoiceCommandContext,
    matchLocalVoiceCommand,
    predictClipboardVoiceSuggestions,
    voiceActionSummaryLabel,
    VoiceSpeechEndDetector,
} from '../core/voice-command';
import type { AIAssistantService } from './ai-service';
import type { VoiceASREngine } from './voice-asr-engine';
import type { VoiceModelManager } from './voice-model-manager';

export interface VoiceServiceOptions {
    ai: AIAssistantService;
    modelManager: VoiceModelManager;
    asrEngine: VoiceASREngine;
    getConfiguration: () => Configuration;
    readClipboardText: () => Promise<string>;
    onExecuteAction: (action: VoiceCommandAction) => Promise<void> | void;
    onOpenAISettings: () => void;
    onHUDStateChanged?: (state: VoiceHUDState) => void;
    onShowHUD?: (hasPrediction: boolean) => Promise<void> | void;
    onHideHUD?: () => void;
    registerHotKeys?: (onConfirm: () => void, onCancel: () => void) => () => void;
    endDetector?: VoiceSpeechEndDetector;
    nowMs?: () => number;
    autoDismissMs?: number;
}

export class VoiceCommandService {
    private readonly endDetectorTemplate: VoiceSpeechEndDetector;
    private endDetector: VoiceSpeechEndDetector;
    private readonly nowMs: () => number;
    private readonly autoDismissMs: number;

    private sessionId = 0;
    private phase: VoiceHUDPhase = { kind: 'idle' };
    private clipboardPrediction: VoiceClipboardPrediction | null = null;
    private currentTranscript = '';
    private pauseTimer: NodeJS.Timeout | null = null;
    private dismissTimer: NodeJS.Timeout | null = null;
    private unregisterHotKeys: (() => void) | null = null;
    private hudVisible = false;

    constructor(private readonly options: VoiceServiceOptions) {
        this.endDetectorTemplate = options.endDetector ?? new VoiceSpeechEndDetector();
        this.endDetector = new VoiceSpeechEndDetector({
            quietCommitDelayMs: this.endDetectorTemplate.quietCommitDelayMs,
            stagnantCommitDelayMs: this.endDetectorTemplate.stagnantCommitDelayMs,
            speechLevelThreshold: this.endDetectorTemplate.speechLevelThreshold,
            initialSilenceTimeoutMs: this.endDetectorTemplate.initialSilenceTimeoutMs,
        });
        this.nowMs = options.nowMs ?? (() => Date.now());
        this.autoDismissMs = options.autoDismissMs ?? 1450;
    }

    get isActive(): boolean {
        return this.phase.kind === 'listening'
            || this.phase.kind === 'routing'
            || this.phase.kind === 'downloadingModel'
            || this.phase.kind === 'modelRequired';
    }

    get isVisible(): boolean {
        return this.hudVisible;
    }

    getHUDState(): VoiceHUDState {
        return {
            sessionId: this.sessionId,
            phase: this.phase,
            autoSubmitEnabled: this.options.ai.getState().settings.voiceAutoSubmitEnabled,
            clipboardPrediction: this.clipboardPrediction,
            modelState: this.options.modelManager.getState(),
        };
    }

    handleModelStateChanged(modelState: VoiceModelState): void {
        if (!this.hudVisible) return;
        if (modelState.status === 'downloading') {
            const total = Math.max(1, modelState.totalBytes);
            const progress = Math.min(1, Math.max(0, modelState.downloadedBytes / total));
            const mbDone = (modelState.downloadedBytes / (1024 * 1024)).toFixed(1);
            const mbTotal = (total / (1024 * 1024)).toFixed(0);
            this.phase = {
                kind: 'downloadingModel',
                progress,
                detail: `正在下载离线语音模型 ${mbDone} / ${mbTotal} MB…`,
            };
            this.emitState();
            return;
        }
        if (this.phase.kind === 'downloadingModel' && modelState.status === 'error') {
            this.phase = { kind: 'error', message: modelState.error || '离线语音模型下载失败。' };
            this.emitState();
            return;
        }
        this.emitState();
    }

    async beginSession(): Promise<void> {
        if (!this.options.ai.getState().settings.voiceControlEnabled) return;
        this.clearTimers();
        this.releaseHotKeys();
        this.options.asrEngine.cancelSession();

        const id = ++this.sessionId;
        this.currentTranscript = '';
        this.clipboardPrediction = null;
        this.endDetector = new VoiceSpeechEndDetector({
            quietCommitDelayMs: this.endDetectorTemplate.quietCommitDelayMs,
            stagnantCommitDelayMs: this.endDetectorTemplate.stagnantCommitDelayMs,
            speechLevelThreshold: this.endDetectorTemplate.speechLevelThreshold,
            initialSilenceTimeoutMs: this.endDetectorTemplate.initialSilenceTimeoutMs,
        });
        this.endDetector.reset(this.nowMs());

        try {
            const clip = await this.options.readClipboardText();
            if (id !== this.sessionId) return;
            this.clipboardPrediction = predictClipboardVoiceSuggestions(clip);
        } catch {
            this.clipboardPrediction = null;
        }

        const modelState = await this.options.modelManager.refresh();
        if (id !== this.sessionId) return;

        if (!modelState.runtimeAvailable) {
            this.hudVisible = true;
            this.phase = { kind: 'error', message: '离线语音引擎运行时未就绪，请重新安装 T-Cube。' };
            await this.options.onShowHUD?.(Boolean(this.clipboardPrediction));
            this.emitState();
            return;
        }

        const paths = await this.options.modelManager.resolveInstalledPaths();
        if (id !== this.sessionId) return;

        if (!paths) {
            this.hudVisible = true;
            this.phase = modelState.status === 'downloading'
                ? {
                    kind: 'downloadingModel',
                    progress: modelState.totalBytes > 0 ? modelState.downloadedBytes / modelState.totalBytes : 0,
                    detail: '正在下载离线语音模型…',
                }
                : {
                    kind: 'modelRequired',
                    message: `首次使用语音控制需下载中英双语离线模型（约 ${modelState.estimatedSizeMB} MB，下载后全程本地离线运行）。`,
                };
            this.installHotKeys(id);
            await this.options.onShowHUD?.(Boolean(this.clipboardPrediction));
            this.emitState();
            return;
        }

        await this.startListeningWithPaths(id, paths);
    }

    async downloadModelFromHUD(): Promise<VoiceModelState> {
        const id = this.sessionId;
        const result = await this.options.modelManager.download();
        if (result.status === 'installed' && this.hudVisible && id === this.sessionId) {
            const paths = await this.options.modelManager.resolveInstalledPaths();
            if (paths && id === this.sessionId) {
                await this.startListeningWithPaths(id, paths);
            }
        }
        return result;
    }

    pushAudioChunk(payload: { sessionId: number; samples: Float32Array; sampleRate: number; level: number }): void {
        if (payload.sessionId !== this.sessionId || this.phase.kind !== 'listening') return;
        const now = this.nowMs();
        const clampedLevel = Math.min(1, Math.max(0, Number.isFinite(payload.level) ? payload.level : 0));
        this.endDetector.recordAudioLevel(clampedLevel, now);

        let transcript = this.currentTranscript;
        try {
            transcript = this.options.asrEngine.acceptAudio(payload.samples, payload.sampleRate);
        } catch (error) {
            this.reportCaptureError(payload.sessionId, error instanceof Error ? error.message : String(error));
            return;
        }

        const changed = transcript !== this.currentTranscript;
        if (changed) {
            this.currentTranscript = transcript;
            this.endDetector.recordTranscript(transcript, now);
        }

        const nextProgress = changed || clampedLevel >= this.endDetector.speechLevelThreshold
            ? 0
            : this.phase.autoCommitProgress;
        this.phase = {
            kind: 'listening',
            transcript: this.currentTranscript,
            audioLevel: clampedLevel,
            autoCommitProgress: nextProgress,
        };
        this.emitState();
    }

    reportCaptureError(sessionId: number, message: string): void {
        if (sessionId !== this.sessionId) return;
        this.clearTimers();
        this.releaseHotKeys();
        this.options.asrEngine.cancelSession();
        this.phase = { kind: 'error', message: message || '无法启动麦克风录音，请检查系统麦克风权限。' };
        this.emitState();
        this.scheduleAutoDismiss(3200);
    }

    async finishListening(sessionId = this.sessionId): Promise<void> {
        if (sessionId !== this.sessionId || this.phase.kind !== 'listening') return;
        this.clearTimers();
        this.releaseHotKeys();

        let finalized = '';
        try {
            finalized = this.options.asrEngine.finishSession();
        } catch {
            finalized = this.currentTranscript;
        }
        const transcript = (finalized || this.currentTranscript).trim();
        await this.routeAndExecute(transcript, sessionId);
    }

    cancelListening(sessionId?: number): void {
        if (sessionId !== undefined && sessionId !== this.sessionId) return;
        this.sessionId += 1;
        this.clearTimers();
        this.releaseHotKeys();
        this.options.asrEngine.cancelSession();
        this.currentTranscript = '';
        this.clipboardPrediction = null;
        this.phase = { kind: 'idle' };
        this.hudVisible = false;
        this.emitState();
        this.options.onHideHUD?.();
    }

    async executeSuggestion(suggestionId: string): Promise<void> {
        const suggestion = this.clipboardPrediction?.suggestions.find(item => item.id === suggestionId);
        if (!suggestion) return;
        const id = ++this.sessionId;
        this.clearTimers();
        this.releaseHotKeys();
        this.options.asrEngine.cancelSession();
        await this.completeWithAction(suggestion.action, suggestion.title, id);
    }

    openAISettings(): void {
        this.cancelListening();
        this.options.onOpenAISettings();
    }

    dispose(): void {
        this.cancelListening();
        this.options.asrEngine.dispose();
    }

    private async startListeningWithPaths(id: number, paths: import('./voice-model-manager').VoiceModelPaths): Promise<void> {
        try {
            this.options.asrEngine.startSession(paths);
        } catch (error) {
            this.hudVisible = true;
            this.phase = { kind: 'error', message: error instanceof Error ? error.message : String(error) };
            await this.options.onShowHUD?.(Boolean(this.clipboardPrediction));
            this.emitState();
            this.scheduleAutoDismiss(3200);
            return;
        }

        if (id !== this.sessionId) return;
        this.hudVisible = true;
        this.endDetector.reset(this.nowMs());
        this.phase = { kind: 'listening', transcript: '', audioLevel: 0.06, autoCommitProgress: 0 };
        this.installHotKeys(id);
        await this.options.onShowHUD?.(Boolean(this.clipboardPrediction));
        if (id !== this.sessionId) return;
        this.emitState();
        if (this.options.ai.getState().settings.voiceAutoSubmitEnabled) {
            this.startPauseMonitor(id);
        }
    }

    private startPauseMonitor(id: number): void {
        this.clearPauseTimer();
        this.pauseTimer = setInterval(() => {
            if (id !== this.sessionId || this.phase.kind !== 'listening') {
                this.clearPauseTimer();
                return;
            }
            const decision = this.endDetector.evaluate(this.nowMs());
            switch (decision.kind) {
                case 'waiting':
                    if (this.phase.autoCommitProgress > 0) {
                        this.phase = { ...this.phase, autoCommitProgress: 0 };
                        this.emitState();
                    }
                    break;
                case 'countdown':
                    this.phase = { ...this.phase, autoCommitProgress: decision.progress };
                    this.emitState();
                    break;
                case 'commit':
                    void this.finishListening(id);
                    break;
                case 'idleTimeout':
                    this.clearTimers();
                    this.releaseHotKeys();
                    this.options.asrEngine.cancelSession();
                    this.phase = { kind: 'error', message: '未检测到语音输入，已自动关闭。' };
                    this.emitState();
                    this.scheduleAutoDismiss(1800);
                    break;
            }
        }, 90);
        this.pauseTimer.unref?.();
    }

    private async routeAndExecute(transcript: string, id: number): Promise<void> {
        if (id !== this.sessionId) return;
        if (!transcript) {
            this.phase = { kind: 'error', message: '未检测到语音内容，请长按左键唤起后说完按回车执行。' };
            this.emitState();
            this.scheduleAutoDismiss(2200);
            return;
        }

        const aiState = this.options.ai.getState();
        const context = buildVoiceCommandContext(this.options.getConfiguration(), aiState.settings.customTextActions);
        const localAction = matchLocalVoiceCommand(transcript, context);
        if (localAction) {
            await this.completeWithAction(localAction, transcript, id);
            return;
        }

        if (!aiState.isConfigured) {
            this.phase = { kind: 'needsAIConfig', transcript };
            this.emitState();
            return;
        }

        this.phase = { kind: 'routing', transcript };
        this.emitState();

        try {
            const action = await this.options.ai.routeVoiceCommand(transcript, context);
            if (id !== this.sessionId) return;
            await this.completeWithAction(action, transcript, id);
        } catch (error) {
            if (id !== this.sessionId) return;
            this.phase = { kind: 'error', message: error instanceof Error ? error.message : String(error) };
            this.emitState();
            this.scheduleAutoDismiss(3000);
        }
    }

    private async completeWithAction(action: VoiceCommandAction, transcript: string, id: number): Promise<void> {
        if (id !== this.sessionId) return;
        this.releaseHotKeys();
        if (action.kind === 'unsupported') {
            this.phase = { kind: 'error', message: action.reason };
            this.emitState();
            this.scheduleAutoDismiss(2600);
            return;
        }

        this.phase = {
            kind: 'executed',
            summary: voiceActionSummaryLabel(action),
            transcript,
        };
        this.emitState();
        await this.options.onExecuteAction(action);
        if (id !== this.sessionId) return;
        this.scheduleAutoDismiss(this.autoDismissMs);
    }

    private installHotKeys(id: number): void {
        this.releaseHotKeys();
        if (!this.options.registerHotKeys) return;
        this.unregisterHotKeys = this.options.registerHotKeys(
            () => {
                if (this.sessionId === id && this.phase.kind === 'listening') {
                    void this.finishListening(id);
                }
            },
            () => {
                if (this.sessionId === id) {
                    this.cancelListening(id);
                }
            },
        );
    }

    private releaseHotKeys(): void {
        if (this.unregisterHotKeys) {
            const release = this.unregisterHotKeys;
            this.unregisterHotKeys = null;
            release();
        }
    }

    private scheduleAutoDismiss(ms: number): void {
        this.clearDismissTimer();
        const id = this.sessionId;
        this.dismissTimer = setTimeout(() => {
            this.dismissTimer = null;
            if (id !== this.sessionId) return;
            this.phase = { kind: 'idle' };
            this.clipboardPrediction = null;
            this.hudVisible = false;
            this.emitState();
            this.options.onHideHUD?.();
        }, ms);
        this.dismissTimer.unref?.();
    }

    private clearPauseTimer(): void {
        if (this.pauseTimer) {
            clearInterval(this.pauseTimer);
            this.pauseTimer = null;
        }
    }

    private clearDismissTimer(): void {
        if (this.dismissTimer) {
            clearTimeout(this.dismissTimer);
            this.dismissTimer = null;
        }
    }

    private clearTimers(): void {
        this.clearPauseTimer();
        this.clearDismissTimer();
    }

    private emitState(): void {
        this.options.onHUDStateChanged?.(this.getHUDState());
    }
}
