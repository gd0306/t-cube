import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { defaultConfiguration } from '../src/core/configuration';
import { validateAISettings } from '../src/core/ai-core';
import { AICredentialsStore, AISettingsStore, ClipboardArchiveStore, WeeklyDigestStore } from '../src/core/ai-stores';
import {
    buildVoiceCommandContext,
    matchLocalVoiceCommand,
    predictClipboardVoiceSuggestions,
    VoiceCommandPromptBuilder,
    VoiceHoldGesture,
    voiceHUDPanelBounds,
    VoiceSpeechEndDetector,
} from '../src/core/voice-command';
import { ConfigurationStore } from '../src/core/store';
import { ContentLibraryService } from '../src/main/content-library';
import { SnippetStore } from '../src/core/snippet-store';
import { ClipboardHistoryRecorder } from '../src/main/clipboard-history';
import { AIAssistantService, type AIChatTransport } from '../src/main/ai-service';
import { LauncherHost } from '../src/main/application';
import { SherpaOnlineASREngine, type VoiceASREngine } from '../src/main/voice-asr-engine';
import { VOICE_MODEL_SPEC, VoiceModelManager, type VoiceModelPaths } from '../src/main/voice-model-manager';
import { VoiceCommandService } from '../src/main/voice-service';
import type { Configuration } from '../src/shared/contracts';
import type { VoiceCommandAction } from '../src/shared/voice';

function makeTestConfig(): Configuration {
    const config = defaultConfiguration();
    config.groups.right.name = '运维面';
    config.groups.back.name = '沟通面';
    config.groups.front.slots[0] = { id: 'app-1', kind: 'application', name: 'VS Code', path: 'C:\\VSCode.exe' };
    config.groups.front.slots[1] = { id: 'web-1', kind: 'website', name: 'GitHub', path: 'https://github.com' };
    return config;
}

class MockASREngine implements VoiceASREngine {
    runtimeOk = true;
    partialText = '';
    finalText = '';
    startedCount = 0;
    cancelledCount = 0;
    finishedCount = 0;
    receivedChunks = 0;

    isRuntimeAvailable(): boolean { return this.runtimeOk; }
    startSession(_paths: VoiceModelPaths): void { this.startedCount += 1; }
    acceptAudio(_samples: Float32Array, _sampleRate: number): string {
        this.receivedChunks += 1;
        return this.partialText;
    }
    finishSession(): string {
        this.finishedCount += 1;
        return this.finalText;
    }
    cancelSession(): void { this.cancelledCount += 1; }
    dispose(): void {}
}

class SequenceTransport implements AIChatTransport {
    calls = 0;
    constructor(private readonly replies: string[]) {}
    async send(profile: { model: string }) {
        const text = this.replies[Math.min(this.calls, this.replies.length - 1)] ?? '';
        this.calls += 1;
        return { text, model: profile.model };
    }
}

async function seedInstalledModel(manager: VoiceModelManager): Promise<void> {
    await mkdir(manager.modelDirectory, { recursive: true });
    for (const file of VOICE_MODEL_SPEC.files) {
        await writeFile(path.join(manager.modelDirectory, file.name), Buffer.alloc(2048, 7));
    }
}

test('VoiceHoldGesture and VoiceSpeechEndDetector handle hold/drag/click and pause boundaries', () => {
    const hold = new VoiceHoldGesture(420, 5);
    assert.equal(hold.beginPress({ x: 10, y: 10 }, false), null);

    const clickToken = hold.beginPress({ x: 10, y: 10 }, true)!;
    assert.equal(hold.endPress(), false);
    assert.equal(hold.activateIfArmed(clickToken), false);

    const dragToken = hold.beginPress({ x: 10, y: 10 }, true)!;
    assert.equal(hold.pointerMoved({ x: 12, y: 12 }), false);
    assert.equal(hold.pointerMoved({ x: 18, y: 10 }), true);
    assert.equal(hold.activateIfArmed(dragToken), false);

    const holdToken = hold.beginPress({ x: 50, y: 50 }, true)!;
    assert.equal(hold.activateIfArmed(holdToken), true);
    assert.equal(hold.endPress(), true);

    const detector = new VoiceSpeechEndDetector({
        quietCommitDelayMs: 1100,
        stagnantCommitDelayMs: 1800,
        speechLevelThreshold: 0.08,
        initialSilenceTimeoutMs: 10_000,
    });
    detector.reset(0);
    assert.deepEqual(detector.evaluate(2000), { kind: 'waiting' });
    assert.deepEqual(detector.evaluate(10_000), { kind: 'idleTimeout' });

    detector.reset(10_000);
    detector.recordTranscript('打开运维面', 10_400);
    detector.recordAudioLevel(0.25, 10_400);
    assert.deepEqual(detector.evaluate(10_600), { kind: 'waiting' });
    const mid = detector.evaluate(11_000);
    assert.equal(mid.kind, 'countdown');
    detector.recordAudioLevel(0.22, 11_200);
    assert.deepEqual(detector.evaluate(11_400), { kind: 'waiting' });
    assert.deepEqual(detector.evaluate(12_350), { kind: 'commit' });
});

test('validateAISettings preserves backward compatibility for legacy JSON without voice fields', () => {
    const validated = validateAISettings({
        version: 1,
        profiles: [],
        clipboardArchiveEnabled: false,
        autoCategorizeEnabled: false,
        weeklyDigestSchedule: { mode: 'reminder', weekday: 1, hour: 20 },
        customTextActions: [],
    });
    assert.equal(validated.voiceControlEnabled, true);
    assert.equal(validated.voiceAutoSubmitEnabled, false);
});

test('local matcher, prompt builder, clipboard predictor, and HUD layout match macOS behavior', () => {
    const config = makeTestConfig();
    const customId = 'custom-ja-01';
    const context = buildVoiceCommandContext(config, [
        { id: customId, title: '翻译日语', instruction: '翻译为日语' },
    ]);

    assert.deepEqual(matchLocalVoiceCommand('打开运维面', context), { kind: 'expandFace', face: 'right' });
    assert.deepEqual(matchLocalVoiceCommand('打开剪切板', context), { kind: 'builtInAction', action: 'clipboardHistory' });
    assert.deepEqual(matchLocalVoiceCommand('打开中英互译', context)?.kind, 'aiAction');
    assert.deepEqual(matchLocalVoiceCommand('翻译日语', context)?.kind, 'aiAction');
    assert.deepEqual(matchLocalVoiceCommand('打开GitHub', context), { kind: 'launchSlot', face: 'front', slot: 1, itemName: 'GitHub' });
    assert.equal(matchLocalVoiceCommand('帮我把刚才复制的内容改成正式英文邮件', context), null);

    const prompt = VoiceCommandPromptBuilder.routeRequest('改成英文邮件', context);
    assert.equal(prompt.expectJSON, true);
    assert.ok(prompt.systemPrompt.includes('运维面'));
    assert.deepEqual(
        VoiceCommandPromptBuilder.parseRouteResponse('{"kind":"adHocClipboardAI","title":"改写英文邮件","instruction":"改为正式英文邮件"}', context),
        { kind: 'adHocClipboardAI', title: '改写英文邮件', instruction: '改为正式英文邮件' },
    );
    assert.throws(() => VoiceCommandPromptBuilder.parseRouteResponse('{"kind":"launchSlot","face":"front","slot":3}', context));

    const logPred = predictClipboardVoiceSuggestions('2026-12-23 18:10:01 ERROR HTTP 502 Bad Gateway\nTraceback: timeout');
    assert.equal(logPred?.categoryBadge, '日志 / 报错');
    assert.equal(logPred?.suggestions[0].action.kind, 'aiAction');

    const secretPred = predictClipboardVoiceSuggestions('OPENAI_API_KEY=sk-1234567890abcdef1234567890abcdef');
    assert.equal(secretPred?.isSensitive, true);
    assert.equal(secretPred?.previewText, null);

    const bounds = voiceHUDPanelBounds({ x: 500, y: 400, width: 164, height: 164 }, { x: 0, y: 0, width: 1920, height: 1080 });
    assert.ok(bounds.y + bounds.height <= 400);
});

test('VoiceModelManager downloads with mirror fallback, imports local directories, and deletes cleanly', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tcube-voice-model-'));
    try {
        let failedOnce = false;
        const mockFetch = (async (input: string | URL) => {
            const url = String(input);
            if (url.startsWith('https://mirror-a.example/') && !failedOnce) {
                failedOnce = true;
                return new Response('boom', { status: 503 });
            }
            return new Response(new Uint8Array(2048).fill(9), { status: 200 });
        }) as unknown as typeof fetch;

        const manager = new VoiceModelManager({
            baseDirectory: dir,
            runtimeAvailable: () => true,
            fetchImpl: mockFetch,
            mirrors: ['https://mirror-a.example', 'https://mirror-b.example'],
            verifyChecksums: false,
        });
        assert.ok(VOICE_MODEL_SPEC.defaultMirrors[0].startsWith('https://download.gd306.cn/t-cube/voice-models/'));

        assert.equal((await manager.refresh()).status, 'notInstalled');
        const downloaded = await manager.download();
        assert.equal(downloaded.status, 'installed');
        assert.ok(await manager.resolveInstalledPaths());

        const deleted = await manager.deleteModel();
        assert.equal(deleted.status, 'notInstalled');
        assert.equal(await manager.resolveInstalledPaths(), null);

        // Import from local folder
        const localSource = path.join(dir, 'local-export');
        await mkdir(localSource, { recursive: true });
        for (const file of VOICE_MODEL_SPEC.files) {
            await writeFile(path.join(localSource, file.name), Buffer.alloc(2048, 3));
        }
        const imported = await manager.importFromDirectory(localSource);
        assert.equal(imported.status, 'installed');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('SherpaOnlineASREngine streams chunks, flushes tail silence, and loads real sherpa-onnx-node runtime', () => {
    let accepted = 0;
    let finished = false;
    const mockEngine = new SherpaOnlineASREngine(() => ({
        OnlineRecognizer: class {
            createStream() {
                return {
                    acceptWaveform() { accepted += 1; },
                    inputFinished() { finished = true; },
                };
            }
            isReady() { return false; }
            decode() {}
            getResult() { return { text: '打 开 运 维 面' }; }
        },
    }));

    assert.equal(mockEngine.isRuntimeAvailable(), true);
    mockEngine.startSession({
        directory: '/tmp',
        encoder: 'e.onnx',
        decoder: 'd.onnx',
        joiner: 'j.onnx',
        tokens: 't.txt',
    });
    assert.equal(mockEngine.acceptAudio(new Float32Array(1600), 16000), '打开运维面');
    assert.equal(mockEngine.finishSession(), '打开运维面');
    assert.equal(accepted, 2);
    assert.equal(finished, true);
    mockEngine.dispose();

    // Verify the installed sherpa-onnx-node package resolves on this host without crashing.
    const realEngine = new SherpaOnlineASREngine();
    assert.equal(typeof realEngine.isRuntimeAvailable(), 'boolean');
    realEngine.dispose();
});

test('VoiceCommandService coordinates model prompts, local commands, AI routing, clipboard suggestions, and hotkeys', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tcube-voice-service-'));
    try {
        const transport = new SequenceTransport([
            '{"kind":"adHocClipboardAI","title":"改写英文邮件","instruction":"将输入文本改写为礼貌英文邮件"}',
        ]);
        const history = new ClipboardHistoryRecorder({ sequence: () => 1, read: async () => null }, () => {});
        const library = new ContentLibraryService(new SnippetStore(path.join(dir, 'library.json')));
        const ai = new AIAssistantService({
            settingsStore: new AISettingsStore(path.join(dir, 'ai-settings.json')),
            credentialsStore: new AICredentialsStore(path.join(dir, 'ai-credentials.json'), null),
            archiveStore: new ClipboardArchiveStore(path.join(dir, 'archive.json')),
            digestStore: new WeeklyDigestStore(path.join(dir, 'digests.json')),
            clipboardHistory: history,
            library,
            transport,
        });
        await ai.start();
        await ai.saveProfile({
            profile: {
                id: 'p1',
                name: 'DeepSeek',
                preset: 'deepseek',
                protocolKind: 'openAICompatible',
                baseURL: 'https://api.deepseek.com/v1',
                model: 'deepseek-chat',
                requiresAPIKey: true,
                timeoutSeconds: 45,
            },
            newAPIKey: 'sk-voice-win-test-1234',
            activate: true,
        });

        const asr = new MockASREngine();
        const modelManager = new VoiceModelManager({
            baseDirectory: dir,
            runtimeAvailable: () => true,
            fetchImpl: (async () => new Response(new Uint8Array(2048).fill(5), { status: 200 })) as unknown as typeof fetch,
            mirrors: ['https://mirror.example'],
            verifyChecksums: false,
        });

        const executed: VoiceCommandAction[] = [];
        let hotKeysActive = 0;
        let triggerConfirm: (() => void) | null = null;
        let clipboardText = 'Please translate this paragraph into natural Chinese.';

        const service = new VoiceCommandService({
            ai,
            modelManager,
            asrEngine: asr,
            getConfiguration: makeTestConfig,
            readClipboardText: async () => clipboardText,
            onExecuteAction: action => { executed.push(action); },
            onOpenAISettings: () => {},
            registerHotKeys: (onConfirm) => {
                hotKeysActive += 1;
                triggerConfirm = onConfirm;
                return () => { hotKeysActive -= 1; };
            },
            autoDismissMs: 5000,
        });

        // 1. Model missing shows modelRequired while still offering clipboard prediction chips
        await service.beginSession();
        assert.equal(service.getHUDState().phase.kind, 'modelRequired');
        assert.equal(service.getHUDState().clipboardPrediction?.categoryBadge, '英文文本');
        assert.equal(hotKeysActive, 1);

        // Clicking a clipboard prediction suggestion executes immediately and releases hotkeys
        const suggestion = service.getHUDState().clipboardPrediction!.suggestions[0];
        await service.executeSuggestion(suggestion.id);
        assert.equal(executed.length, 1);
        assert.equal(executed[0].kind, 'aiAction');
        assert.equal(hotKeysActive, 0);

        // 2. After installing model, local command executes via Return hotkey without calling AI
        await seedInstalledModel(modelManager);
        asr.partialText = '打开运维面';
        asr.finalText = '打开运维面';
        await service.beginSession();
        assert.equal(service.getHUDState().phase.kind, 'listening');
        service.pushAudioChunk({ sessionId: service.getHUDState().sessionId, samples: new Float32Array(1600), sampleRate: 16000, level: 0.3 });
        assert.equal(hotKeysActive, 1);
        triggerConfirm!();
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.deepEqual(executed[1], { kind: 'expandFace', face: 'right' });
        assert.equal(transport.calls, 0);
        assert.equal(hotKeysActive, 0);

        // 3. Freeform clipboard speech routes through AI
        asr.partialText = '帮我把刚才复制的内容改成礼貌英文邮件';
        asr.finalText = '帮我把刚才复制的内容改成礼貌英文邮件';
        await service.beginSession();
        await service.finishListening(service.getHUDState().sessionId);
        assert.deepEqual(executed[2], {
            kind: 'adHocClipboardAI',
            title: '改写英文邮件',
            instruction: '将输入文本改写为礼貌英文邮件',
        });
        assert.equal(transport.calls, 1);

        service.dispose();
        ai.dispose();
        history.dispose();
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('LauncherHost activates voice hold on stationary primary hold without clicking or dragging', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tcube-host-voice-'));
    try {
        let now = 1000;
        let voiceStarted = 0;
        let voiceReleased = 0;
        let expandedCount = 0;
        const cursor = { x: 200, y: 200 };
        let primaryDown = true;

        const store = new ConfigurationStore(path.join(dir, 'configuration.json'));
        await store.load();
        const host = new LauncherHost(store, {
            platform: 'win32',
            cursor: () => ({ ...cursor }),
            input: () => ({ available: true, controlHeld: false, primaryDown, secondaryDown: false }),
            screens: () => [{ x: 0, y: 0, width: 1920, height: 1080 }],
            setFrame: () => {},
            setVisible: () => {},
            openPath: async () => '',
            openExternal: async () => {},
            showSettings: () => {},
            showExpanded: () => { expandedCount += 1; },
            closeExpanded: () => {},
            stateChanged: () => {},
            iconsChanged: () => {},
            error: () => {},
            validateTarget: async p => ({ id: '1', kind: 'file', name: 'f', path: p }),
            chooseTarget: async () => [],
            quit: () => {},
            refreshIcons: async () => ({}),
            nowMs: () => now,
            voiceHoldEnabled: () => true,
            voiceHoldDurationMs: 420,
            onVoiceHoldStart: () => { voiceStarted += 1; },
            onVoiceHoldRelease: () => { voiceReleased += 1; },
        });

        const gestureId = host.beginPointer(0);
        now += 200;
        host.poll(0.2, false);
        assert.equal(voiceStarted, 0);

        now += 250;
        host.poll(0.45, false);
        assert.equal(voiceStarted, 1);
        assert.equal(voiceReleased, 0);

        primaryDown = false;
        await host.endPointer({ gestureId, button: 0, hit: { face: 'front', slot: null } });
        host.poll(0.5, false);
        assert.equal(voiceReleased, 1);
        assert.equal(expandedCount, 0);

        host.dispose();
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
