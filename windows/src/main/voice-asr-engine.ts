import { createRequire } from 'node:module';
import type { VoiceModelPaths } from './voice-model-manager';

export interface VoiceASREngine {
    isRuntimeAvailable(): boolean;
    startSession(modelPaths: VoiceModelPaths): void;
    acceptAudio(samples: Float32Array, sampleRate: number): string;
    finishSession(): string;
    cancelSession(): void;
    dispose(): void;
}

interface SherpaOnlineStreamLike {
    acceptWaveform(obj: { samples: Float32Array; sampleRate: number }): void;
    inputFinished(): void;
}

interface SherpaOnlineRecognizerLike {
    createStream(): SherpaOnlineStreamLike;
    isReady(stream: SherpaOnlineStreamLike): boolean;
    decode(stream: SherpaOnlineStreamLike): void;
    getResult(stream: SherpaOnlineStreamLike): { text?: string };
}

interface SherpaModuleLike {
    OnlineRecognizer: new (config: Record<string, unknown>) => SherpaOnlineRecognizerLike;
}

const IDLE_RELEASE_MS = 180_000;
const TARGET_SAMPLE_RATE = 16_000;

function normalizeTranscript(raw: string | undefined): string {
    if (!raw) return '';
    // Clean extra spaces between CJK characters while keeping English word spacing intact.
    return raw
        .trim()
        .replace(/(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '')
        .replace(/\s{2,}/g, ' ');
}

function loadSherpaModule(): SherpaModuleLike | null {
    try {
        const localRequire = createRequire(typeof __filename === 'string' ? __filename : import.meta.url);
        const mod = localRequire('sherpa-onnx-node') as Partial<SherpaModuleLike>;
        if (typeof mod?.OnlineRecognizer === 'function') {
            return mod as SherpaModuleLike;
        }
        return null;
    } catch {
        return null;
    }
}

export class SherpaOnlineASREngine implements VoiceASREngine {
    private sherpa: SherpaModuleLike | null | undefined;
    private recognizer: SherpaOnlineRecognizerLike | null = null;
    private loadedModelKey = '';
    private stream: SherpaOnlineStreamLike | null = null;
    private latestTranscript = '';
    private idleTimer: NodeJS.Timeout | null = null;

    constructor(private readonly moduleLoader: () => SherpaModuleLike | null = loadSherpaModule) {}

    isRuntimeAvailable(): boolean {
        if (this.sherpa === undefined) {
            this.sherpa = this.moduleLoader();
        }
        return this.sherpa !== null;
    }

    startSession(modelPaths: VoiceModelPaths): void {
        this.clearIdleTimer();
        if (!this.isRuntimeAvailable() || !this.sherpa) {
            throw new Error('离线语音识别运行时（sherpa-onnx-node）不可用，请重新安装 T-Cube。');
        }
        const key = `${modelPaths.encoder}|${modelPaths.decoder}|${modelPaths.joiner}|${modelPaths.tokens}`;
        if (!this.recognizer || this.loadedModelKey !== key) {
            this.recognizer = new this.sherpa.OnlineRecognizer({
                featConfig: {
                    sampleRate: TARGET_SAMPLE_RATE,
                    featureDim: 80,
                },
                modelConfig: {
                    transducer: {
                        encoder: modelPaths.encoder,
                        decoder: modelPaths.decoder,
                        joiner: modelPaths.joiner,
                    },
                    tokens: modelPaths.tokens,
                    numThreads: 2,
                    provider: 'cpu',
                    debug: 0,
                },
                decodingMethod: 'greedy_search',
                maxActivePaths: 4,
                enableEndpoint: 0,
            });
            this.loadedModelKey = key;
        }
        this.stream = this.recognizer.createStream();
        this.latestTranscript = '';
    }

    acceptAudio(samples: Float32Array, sampleRate: number): string {
        if (!this.recognizer || !this.stream || samples.length === 0) {
            return this.latestTranscript;
        }
        // Copy into a plain JS-owned Float32Array so Electron's V8 external-buffer check never triggers.
        const owned = new Float32Array(samples.length);
        owned.set(samples);
        this.stream.acceptWaveform({ samples: owned, sampleRate: sampleRate || TARGET_SAMPLE_RATE });
        while (this.recognizer.isReady(this.stream)) {
            this.recognizer.decode(this.stream);
        }
        const result = this.recognizer.getResult(this.stream);
        const text = normalizeTranscript(result?.text);
        if (text) this.latestTranscript = text;
        return this.latestTranscript;
    }

    finishSession(): string {
        if (!this.recognizer || !this.stream) {
            const out = this.latestTranscript;
            this.latestTranscript = '';
            return out;
        }
        // Append 0.4s trailing silence so Zipformer flushes the final spoken syllable cleanly.
        const tailSilence = new Float32Array(Math.round(TARGET_SAMPLE_RATE * 0.4));
        this.stream.acceptWaveform({ samples: tailSilence, sampleRate: TARGET_SAMPLE_RATE });
        this.stream.inputFinished();
        while (this.recognizer.isReady(this.stream)) {
            this.recognizer.decode(this.stream);
        }
        const result = this.recognizer.getResult(this.stream);
        const finalText = normalizeTranscript(result?.text) || this.latestTranscript;
        this.stream = null;
        this.latestTranscript = '';
        this.scheduleIdleRelease();
        return finalText;
    }

    cancelSession(): void {
        this.stream = null;
        this.latestTranscript = '';
        this.scheduleIdleRelease();
    }

    dispose(): void {
        this.clearIdleTimer();
        this.stream = null;
        this.recognizer = null;
        this.loadedModelKey = '';
        this.latestTranscript = '';
    }

    private clearIdleTimer(): void {
        if (this.idleTimer) {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
        }
    }

    private scheduleIdleRelease(): void {
        this.clearIdleTimer();
        this.idleTimer = setTimeout(() => {
            this.idleTimer = null;
            if (!this.stream) {
                this.recognizer = null;
                this.loadedModelKey = '';
            }
        }, IDLE_RELEASE_MS);
        this.idleTimer.unref?.();
    }
}
