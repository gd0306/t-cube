import type { Face } from './contracts';
import type { BuiltInActionId, CubeAIActionTarget } from './shortcut-targets';

export type VoiceCommandAction =
    | { kind: 'expandFace'; face: Face }
    | { kind: 'launchSlot'; face: Face; slot: number; itemName: string }
    | { kind: 'builtInAction'; action: BuiltInActionId | 'settings' }
    | { kind: 'aiAction'; target: CubeAIActionTarget; title: string }
    | { kind: 'adHocClipboardAI'; instruction: string; title: string }
    | { kind: 'unsupported'; reason: string };

export interface VoiceClipboardSuggestion {
    id: string;
    title: string;
    icon: string;
    action: VoiceCommandAction;
}

export interface VoiceClipboardPrediction {
    categoryBadge: string;
    previewText: string | null;
    isSensitive: boolean;
    suggestions: VoiceClipboardSuggestion[];
}

export type VoiceModelInstallStatus =
    | 'notInstalled'
    | 'downloading'
    | 'installed'
    | 'error';

export interface VoiceModelState {
    modelId: string;
    displayName: string;
    estimatedSizeMB: number;
    status: VoiceModelInstallStatus;
    downloadedBytes: number;
    totalBytes: number;
    currentFile?: string;
    installedSizeBytes: number;
    modelDirectory: string;
    runtimeAvailable: boolean;
    error?: string;
}

export type VoiceHUDPhase =
    | { kind: 'idle' }
    | { kind: 'modelRequired'; message: string }
    | { kind: 'downloadingModel'; progress: number; detail: string }
    | { kind: 'listening'; transcript: string; audioLevel: number; autoCommitProgress: number }
    | { kind: 'routing'; transcript: string }
    | { kind: 'executed'; summary: string; transcript: string }
    | { kind: 'needsAIConfig'; transcript: string }
    | { kind: 'error'; message: string };

export interface VoiceHUDState {
    sessionId: number;
    phase: VoiceHUDPhase;
    autoSubmitEnabled: boolean;
    clipboardPrediction: VoiceClipboardPrediction | null;
    modelState: VoiceModelState;
}

export interface VoiceBridge {
    getVoiceModelState(): Promise<VoiceModelState>;
    downloadVoiceModel(): Promise<VoiceModelState>;
    cancelVoiceModelDownload(): Promise<VoiceModelState>;
    importVoiceModelDirectory(): Promise<VoiceModelState>;
    deleteVoiceModel(): Promise<VoiceModelState>;
    setVoiceControlEnabled(enabled: boolean): Promise<import('./ai-assistant').AIAssistantState>;
    setVoiceAutoSubmitEnabled(enabled: boolean): Promise<import('./ai-assistant').AIAssistantState>;
    getVoiceHUDState(): Promise<VoiceHUDState>;
    pushVoiceAudioChunk(payload: { sessionId: number; samples: Float32Array; sampleRate: number; level: number }): Promise<void>;
    finishVoiceListening(sessionId: number): Promise<void>;
    cancelVoiceListening(sessionId?: number): Promise<void>;
    reportVoiceCaptureError(payload: { sessionId: number; message: string }): Promise<void>;
    executeVoiceSuggestion(suggestionId: string): Promise<void>;
    openVoiceAISettings(): Promise<void>;
    onVoiceHUDStateChanged(callback: (state: VoiceHUDState) => void): () => void;
    onVoiceModelStateChanged(callback: (state: VoiceModelState) => void): () => void;
}
