import type { VoiceClipboardPrediction, VoiceHUDState } from '../shared/voice';

const TARGET_SAMPLE_RATE = 16_000;
const CHUNK_SAMPLES = 1600; // 100ms @ 16kHz
const BAR_MULTIPLIERS = [0.45, 0.8, 1.0, 0.72, 0.5];

const app = document.getElementById('app') as HTMLElement;

let state: VoiceHUDState | null = null;
let captureSessionId: number | null = null;
let mediaStream: MediaStream | null = null;
let audioContext: AudioContext | null = null;
let processorNode: ScriptProcessorNode | null = null;
let sourceNode: MediaStreamAudioSourceNode | null = null;
let muteGain: GainNode | null = null;
let pendingBuffer: number[] = [];

function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
    if (fromRate === toRate || fromRate <= 0) return input;
    const ratio = fromRate / toRate;
    const outputLength = Math.max(1, Math.round(input.length / ratio));
    const output = new Float32Array(outputLength);
    for (let i = 0; i < outputLength; i++) {
        const srcIndex = i * ratio;
        const low = Math.floor(srcIndex);
        const high = Math.min(input.length - 1, low + 1);
        const frac = srcIndex - low;
        output[i] = input[low] * (1 - frac) + input[high] * frac;
    }
    return output;
}

function computeNormalizedRMS(samples: Float32Array): number {
    if (!samples.length) return 0;
    let sum = 0;
    for (let i = 0; i < samples.length; i++) {
        const s = samples[i];
        sum += s * s;
    }
    const rms = Math.sqrt(sum / samples.length);
    return Math.min(1, Math.max(0, (rms - 0.006) * 5.2));
}

async function startMicrophoneCapture(sessionId: number): Promise<void> {
    if (captureSessionId === sessionId) return;
    stopMicrophoneCapture();
    captureSessionId = sessionId;
    pendingBuffer = [];

    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: {
                channelCount: 1,
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
            },
            video: false,
        });
        if (captureSessionId !== sessionId) {
            for (const track of stream.getTracks()) track.stop();
            return;
        }
        const ctx = new AudioContext();
        const source = ctx.createMediaStreamSource(stream);
        const processor = ctx.createScriptProcessor(2048, 1, 1);
        const gain = ctx.createGain();
        gain.gain.value = 0;

        processor.onaudioprocess = (event: AudioProcessingEvent) => {
            if (captureSessionId !== sessionId) return;
            const channel = event.inputBuffer.getChannelData(0);
            const resampled = resampleLinear(channel, ctx.sampleRate, TARGET_SAMPLE_RATE);
            for (let i = 0; i < resampled.length; i++) {
                pendingBuffer.push(resampled[i]);
            }
            if (pendingBuffer.length >= CHUNK_SAMPLES) {
                const chunk = Float32Array.from(pendingBuffer);
                pendingBuffer = [];
                const level = computeNormalizedRMS(chunk);
                void window.tcube.pushVoiceAudioChunk({
                    sessionId,
                    samples: chunk,
                    sampleRate: TARGET_SAMPLE_RATE,
                    level,
                }).catch(() => {});
            }
        };

        source.connect(processor);
        processor.connect(gain);
        gain.connect(ctx.destination);

        mediaStream = stream;
        audioContext = ctx;
        sourceNode = source;
        processorNode = processor;
        muteGain = gain;
    } catch (error) {
        if (captureSessionId !== sessionId) return;
        stopMicrophoneCapture();
        const raw = error instanceof Error ? error.message : String(error);
        const message = /denied|notallowed/i.test(raw)
            ? '未获得麦克风权限，请在 Windows「设置 → 隐私和安全性 → 麦克风」中允许 T-Cube。'
            : /notfound|devicenotfound/i.test(raw)
                ? '未检测到可用的麦克风输入设备。'
                : `无法启动麦克风：${raw}`;
        void window.tcube.reportVoiceCaptureError({ sessionId, message }).catch(() => {});
    }
}

function stopMicrophoneCapture(): void {
    captureSessionId = null;
    pendingBuffer = [];
    if (processorNode) {
        processorNode.onaudioprocess = null;
        try { processorNode.disconnect(); } catch { /* ignore */ }
        processorNode = null;
    }
    if (sourceNode) {
        try { sourceNode.disconnect(); } catch { /* ignore */ }
        sourceNode = null;
    }
    if (muteGain) {
        try { muteGain.disconnect(); } catch { /* ignore */ }
        muteGain = null;
    }
    if (audioContext) {
        void audioContext.close().catch(() => {});
        audioContext = null;
    }
    if (mediaStream) {
        for (const track of mediaStream.getTracks()) track.stop();
        mediaStream = null;
    }
}

function renderPrediction(prediction: VoiceClipboardPrediction): HTMLElement {
    const box = el('div', 'voice-prediction');
    const meta = el('div', prediction.isSensitive ? 'voice-prediction-meta sensitive' : 'voice-prediction-meta');
    meta.append(el('span', undefined, `剪贴板 · ${prediction.categoryBadge}`));
    if (prediction.previewText) {
        meta.append(el('span', 'voice-prediction-preview', prediction.previewText));
    } else if (prediction.isSensitive) {
        meta.append(el('span', 'voice-prediction-preview', '已隐藏原文，执行前会确认'));
    }

    const chips = el('div', 'voice-chips');
    for (const suggestion of prediction.suggestions) {
        const chip = el('button', 'voice-chip');
        chip.type = 'button';
        chip.title = `可直接说出“${suggestion.title}”或点击立即执行`;
        chip.append(el('span', 'voice-chip-badge', suggestion.icon), el('span', undefined, suggestion.title));
        chip.onclick = () => {
            stopMicrophoneCapture();
            void window.tcube.executeVoiceSuggestion(suggestion.id).catch(() => {});
        };
        chips.append(chip);
    }

    box.append(meta, chips);
    return box;
}

function renderHeader(title: string, dotClass: string, options?: { showClose?: boolean; audioLevel?: number }): HTMLElement {
    const header = el('div', 'voice-header');
    header.append(el('span', `voice-dot ${dotClass}`), el('span', 'voice-title', title));
    if (options?.audioLevel !== undefined) {
        const bars = el('div', 'voice-bars');
        const clamped = Math.min(1, Math.max(0.08, options.audioLevel));
        for (const factor of BAR_MULTIPLIERS) {
            const bar = el('span', 'voice-bar');
            bar.style.height = `${Math.round(5 + clamped * 13 * factor)}px`;
            bars.append(bar);
        }
        header.append(bars);
    }
    if (options?.showClose) {
        const closeBtn = el('button', 'voice-close', '×');
        closeBtn.type = 'button';
        closeBtn.setAttribute('aria-label', '关闭语音面板');
        closeBtn.onclick = () => {
            stopMicrophoneCapture();
            void window.tcube.cancelVoiceListening(state?.sessionId).catch(() => {});
        };
        header.append(closeBtn);
    }
    return header;
}

function render(): void {
    app.replaceChildren();
    if (!state || state.phase.kind === 'idle') return;
    const { phase, clipboardPrediction } = state;

    switch (phase.kind) {
        case 'listening': {
            app.append(renderHeader(
                phase.autoCommitProgress > 0 ? '即将自动执行…' : '正在聆听…',
                'listening',
                { audioLevel: phase.audioLevel },
            ));
            const transcript = el(
                'div',
                phase.transcript ? 'voice-transcript' : 'voice-transcript placeholder',
                phase.transcript || '请说出指令，如“打开运维面”“中英互译”“打开剪贴板”',
            );
            app.append(transcript);
            if (clipboardPrediction) {
                app.append(renderPrediction(clipboardPrediction));
            }
            if (phase.autoCommitProgress > 0) {
                const track = el('div', 'voice-progress');
                const fill = el('div', 'voice-progress-fill');
                fill.style.width = `${Math.round(phase.autoCommitProgress * 100)}%`;
                track.append(fill);
                app.append(track);
            }
            const footer = el('div', 'voice-footer');
            footer.append(el(
                'span',
                'voice-hint',
                state.autoSubmitEnabled ? '停顿约 2 秒自动执行 · 回车立即执行 · Esc 取消' : '说完直接按回车执行 · Esc 取消',
            ));
            const runBtn = el('button', 'voice-btn primary', '执行 ↩');
            runBtn.type = 'button';
            runBtn.onclick = () => {
                const sid = state?.sessionId ?? 0;
                stopMicrophoneCapture();
                void window.tcube.finishVoiceListening(sid).catch(() => {});
            };
            footer.append(runBtn);
            app.append(footer);
            break;
        }

        case 'modelRequired': {
            app.append(renderHeader('首次使用需下载离线语音模型', 'warn', { showClose: true }));
            app.append(el('div', 'voice-transcript placeholder', phase.message));
            if (clipboardPrediction) {
                app.append(renderPrediction(clipboardPrediction));
            }
            const footer = el('div', 'voice-footer');
            footer.append(el('span', 'voice-hint', '仅下载一次，之后全程本地离线识别'));
            const downloadBtn = el('button', 'voice-btn primary', '立即下载');
            downloadBtn.type = 'button';
            downloadBtn.onclick = () => {
                void window.tcube.downloadVoiceModel().catch(() => {});
            };
            footer.append(downloadBtn);
            app.append(footer);
            break;
        }

        case 'downloadingModel': {
            app.append(renderHeader('正在准备离线语音模型', '', { showClose: true }));
            app.append(el('div', 'voice-transcript placeholder', phase.detail));
            const track = el('div', 'voice-progress');
            const fill = el('div', 'voice-progress-fill');
            fill.style.width = `${Math.round(phase.progress * 100)}%`;
            track.append(fill);
            app.append(track);
            const footer = el('div', 'voice-footer');
            footer.append(el('span', 'voice-hint', `进度 ${Math.round(phase.progress * 100)}%，完成后自动开始收音`));
            const cancelBtn = el('button', 'voice-btn', '取消下载');
            cancelBtn.type = 'button';
            cancelBtn.onclick = () => {
                void window.tcube.cancelVoiceModelDownload().catch(() => {});
            };
            footer.append(cancelBtn);
            app.append(footer);
            break;
        }

        case 'routing': {
            app.append(renderHeader('AI 正在理解指令…', '', { showClose: true }));
            app.append(el('div', 'voice-transcript placeholder', `“${phase.transcript}”`));
            break;
        }

        case 'executed': {
            app.append(renderHeader(phase.summary, 'success'));
            app.append(el('div', 'voice-transcript placeholder', `“${phase.transcript}”`));
            break;
        }

        case 'needsAIConfig': {
            app.append(renderHeader('需要配置 AI 模型', 'warn', { showClose: true }));
            app.append(el('div', 'voice-transcript placeholder', `未本地匹配“${phase.transcript}”。配置 AI 模型后可理解自然语言并口述处理剪贴板。`));
            const footer = el('div', 'voice-footer');
            footer.append(el('span', 'voice-hint', '支持 OpenAI、DeepSeek、Gemini、Ollama 等'));
            const settingsBtn = el('button', 'voice-btn primary', '打开 AI 设置');
            settingsBtn.type = 'button';
            settingsBtn.onclick = () => {
                void window.tcube.openVoiceAISettings().catch(() => {});
            };
            footer.append(settingsBtn);
            app.append(footer);
            break;
        }

        case 'error': {
            app.append(renderHeader('未能执行指令', 'warn', { showClose: true }));
            app.append(el('div', 'voice-transcript placeholder', phase.message));
            break;
        }
    }
}

function applyState(next: VoiceHUDState): void {
    state = next;
    if (next.phase.kind === 'listening') {
        void startMicrophoneCapture(next.sessionId);
    } else {
        stopMicrophoneCapture();
    }
    render();
}

window.addEventListener('keydown', (event) => {
    if (!state) return;
    if (event.key === 'Escape') {
        event.preventDefault();
        stopMicrophoneCapture();
        void window.tcube.cancelVoiceListening(state.sessionId).catch(() => {});
        return;
    }
    if (event.key === 'Enter' && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
        if (state.phase.kind === 'listening') {
            event.preventDefault();
            stopMicrophoneCapture();
            void window.tcube.finishVoiceListening(state.sessionId).catch(() => {});
        }
    }
});

document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopMicrophoneCapture();
});
window.addEventListener('beforeunload', () => stopMicrophoneCapture());

window.tcube.onVoiceHUDStateChanged(applyState);
void window.tcube.getVoiceHUDState().then(applyState).catch(() => {});
