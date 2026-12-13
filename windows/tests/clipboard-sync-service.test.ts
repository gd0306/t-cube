import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
    CLIPBOARD_SYNC_LIMITS,
    DEFAULT_CLIPBOARD_SYNC_RELAY_URL,
    type ClipboardSyncSettings,
    type ClipboardSyncState,
} from '../src/shared/clipboard-sync';
import {
    deriveSyncKeys,
    openSyncPayload,
    sealPlaintextBytes,
    sealSyncPayload,
    type ClipboardSyncWirePayload,
} from '../src/core/clipboard-sync-core';
import {
    ClipboardSyncSecretStore,
    ClipboardSyncSettingsStore,
} from '../src/core/clipboard-sync-stores';
import { ClipboardArchiveStore, type SecretCipher } from '../src/core/ai-stores';
import { ClipboardHistoryRecorder } from '../src/main/clipboard-history';
import {
    ClipboardSyncError,
    ClipboardSyncService,
    NodeFetchClipboardSyncTransport,
    type ClipboardSyncHealthResponse,
    type ClipboardSyncPollItem,
    type ClipboardSyncPollResponse,
    type ClipboardSyncPushResponse,
    type ClipboardSyncTransport,
} from '../src/main/clipboard-sync-service';
import { SENSITIVE_CONFIRM_PREFIX } from '../src/main/ai-service';
import { FEATURE_ROLES, registerFeatureIPC, type FeatureIPC } from '../src/main/feature-ipc';
import { FEATURE_CHANNELS as C } from '../src/shared/feature-channels';
import type { WindowRole } from '../src/main/ipc';

const SAMPLE_KEY_1 = 'tcube-7k9m2x-p4q8n3-v6w2r9-b5c8t4';
const SAMPLE_KEY_2 = 'tcube-9x2m7k-n3q8p4-r9w2v6-t4c8b5';

const fakeCipher: SecretCipher = {
    encrypt: plain => `ENC:${Buffer.from(plain, 'utf8').toString('base64')}`,
    decrypt: encoded => {
        if (!encoded.startsWith('ENC:')) throw new Error('decrypt failed');
        return Buffer.from(encoded.slice(4), 'base64').toString('utf8');
    },
};

function makeFakeClipboard() {
    let seq = 1;
    let currentText: string | null = null;
    const writtenTexts: string[] = [];
    return {
        get currentText() {
            return currentText;
        },
        writtenTexts,
        simulateLocalCopy(text: string) {
            seq += 1;
            currentText = text;
        },
        applyFromApp(text: string) {
            seq += 1;
            currentText = text;
            writtenTexts.push(text);
        },
        reader: {
            sequence: () => seq,
            read: async () => currentText,
        },
    };
}

function makeEncryptedPollItem(params: {
    syncKey: string;
    seq: number;
    messageId?: string;
    deviceId: string;
    deviceName: string;
    text: string;
    sentAt?: number;
}): ClipboardSyncPollItem {
    const messageId = params.messageId ?? crypto.randomUUID();
    const sentAt = params.sentAt ?? Date.now();
    const payload: ClipboardSyncWirePayload = {
        v: 1,
        messageId,
        deviceId: params.deviceId,
        deviceName: params.deviceName,
        text: params.text,
        sentAt,
    };
    return {
        seq: params.seq,
        messageId,
        ciphertext: sealSyncPayload(payload, params.syncKey),
        createdAt: sentAt,
    };
}

class MockTransport implements ClipboardSyncTransport {
    healthCalls: string[] = [];
    pushCalls: Array<{
        baseURL: string;
        roomId: string;
        authToken: string;
        messageId: string;
        ciphertext: string;
    }> = [];
    pollCalls: Array<{
        baseURL: string;
        roomId: string;
        authToken: string;
        since: number | null;
        epoch: string | null;
        waitSeconds: number;
    }> = [];

    healthHandler: (baseURL: string, signal?: AbortSignal) => Promise<ClipboardSyncHealthResponse>;
    pushHandler: (
        params: {
            baseURL: string;
            roomId: string;
            authToken: string;
            messageId: string;
            ciphertext: string;
            signal?: AbortSignal;
        },
    ) => Promise<ClipboardSyncPushResponse>;
    pollHandler: (
        params: {
            baseURL: string;
            roomId: string;
            authToken: string;
            since: number | null;
            epoch: string | null;
            waitSeconds: number;
            signal?: AbortSignal;
        },
    ) => Promise<ClipboardSyncPollResponse>;

    constructor(handlers?: {
        healthHandler?: MockTransport['healthHandler'];
        pushHandler?: MockTransport['pushHandler'];
        pollHandler?: MockTransport['pollHandler'];
    }) {
        this.healthHandler = handlers?.healthHandler ?? (async () => ({ ok: true, version: 1 }));
        this.pushHandler =
            handlers?.pushHandler ??
            (async () => ({ ok: true, seq: 1, epoch: 'epoch-1', serverTime: Date.now() }));
        this.pollHandler =
            handlers?.pollHandler ??
            (async params => ({
                ok: true,
                epoch: params.epoch ?? 'epoch-1',
                reset: false,
                latestSeq: params.since ?? 0,
                items: [],
            }));
    }

    async health(baseURL: string, options?: { signal?: AbortSignal }): Promise<ClipboardSyncHealthResponse> {
        this.healthCalls.push(baseURL);
        return this.healthHandler(baseURL, options?.signal);
    }

    async push(params: {
        baseURL: string;
        roomId: string;
        authToken: string;
        messageId: string;
        ciphertext: string;
        signal?: AbortSignal;
    }): Promise<ClipboardSyncPushResponse> {
        this.pushCalls.push({
            baseURL: params.baseURL,
            roomId: params.roomId,
            authToken: params.authToken,
            messageId: params.messageId,
            ciphertext: params.ciphertext,
        });
        return this.pushHandler(params);
    }

    async poll(params: {
        baseURL: string;
        roomId: string;
        authToken: string;
        since: number | null;
        epoch: string | null;
        waitSeconds: number;
        signal?: AbortSignal;
    }): Promise<ClipboardSyncPollResponse> {
        this.pollCalls.push({
            baseURL: params.baseURL,
            roomId: params.roomId,
            authToken: params.authToken,
            since: params.since,
            epoch: params.epoch,
            waitSeconds: params.waitSeconds,
        });
        return this.pollHandler(params);
    }
}

function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
    if (predicate()) return Promise.resolve();
    const deadline = Date.now() + timeoutMs;
    return new Promise((resolve, reject) => {
        const check = () => {
            if (predicate()) return resolve();
            if (Date.now() >= deadline) return reject(new Error('waitUntil timed out'));
            setTimeout(check, 10);
        };
        setTimeout(check, 10);
    });
}

function makeAbortAwareWait(signal?: AbortSignal): Promise<ClipboardSyncPollResponse> {
    return new Promise((_resolve, reject) => {
        if (signal?.aborted) {
            return reject(new ClipboardSyncError('cancelled', '同步操作已取消。'));
        }
        signal?.addEventListener(
            'abort',
            () => reject(new ClipboardSyncError('cancelled', '同步操作已取消。')),
            { once: true },
        );
    });
}

async function makeHarness(options?: {
    transport?: MockTransport;
    now?: () => number;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    backoffScheduleMs?: number[];
    pushRetryDelayMs?: number;
    corruptSettings?: boolean;
    corruptSecret?: boolean;
    startHistory?: boolean;
    withArchive?: boolean;
}) {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-sync-svc-'));
    const settingsPath = path.join(dir, 'clipboard-sync-settings.json');
    const secretPath = path.join(dir, 'clipboard-sync-secret.json');
    if (options?.corruptSettings) await writeFile(settingsPath, '{broken-json', 'utf8');
    if (options?.corruptSecret) await writeFile(secretPath, '{"version":999}', 'utf8');

    const settingsStore = new ClipboardSyncSettingsStore(settingsPath);
    const secretStore = new ClipboardSyncSecretStore(secretPath, fakeCipher);
    const fake = makeFakeClipboard();
    const recorder = new ClipboardHistoryRecorder(fake.reader, () => {}, () => () => {});
    if (options?.withArchive) {
        await recorder.attachArchive(new ClipboardArchiveStore(path.join(dir, 'clipboard-archive.json')), true);
    }
    if (options?.startHistory ?? true) {
        recorder.setEnabled(true);
        await recorder.poll(); // Establish initial baseline sequence.
    }

    const transport = options?.transport ?? new MockTransport();
    const states: ClipboardSyncState[] = [];
    const service = new ClipboardSyncService({
        settingsStore,
        secretStore,
        clipboardHistory: recorder,
        applyToClipboard: async text => {
            fake.applyFromApp(text);
        },
        transport,
        now: options?.now,
        sleep: options?.sleep,
        backoffScheduleMs: options?.backoffScheduleMs ?? [10, 20, 40, 80, 160],
        pushRetryDelayMs: options?.pushRetryDelayMs ?? 10,
        onStateChanged: state => states.push(state),
    });
    await service.start();

    return {
        dir,
        settingsPath,
        secretPath,
        settingsStore,
        secretStore,
        fake,
        recorder,
        transport,
        service,
        states,
        cleanup: async () => {
            service.dispose();
            recorder.dispose();
            await rm(dir, { recursive: true, force: true });
        },
    };
}

test('local text pushes encrypted payload, skips sensitive/oversized text, supports manual confirm, and preserves AI listener', async () => {
    let pollEntered = false;
    const transport = new MockTransport({
        pollHandler: async params => {
            if (!pollEntered) {
                pollEntered = true;
                return { ok: true, epoch: 'e1', reset: false, latestSeq: 0, items: [] };
            }
            return makeAbortAwareWait(params.signal);
        },
    });

    const h = await makeHarness({ transport });
    try {
        // Legacy single-slot listener (used by AIAssistantService) must continue firing alongside sync.
        const legacyCaptured: string[] = [];
        h.recorder.setNewTextListener(entry => legacyCaptured.push(entry.text));

        const initial = h.service.getState();
        const nextSettings: ClipboardSyncSettings = {
            ...initial.settings,
            enabled: true,
            deviceName: 'Office-Win',
            skipSensitiveText: true,
        };
        const saved = await h.service.saveSettings({ settings: nextSettings, newSyncKey: SAMPLE_KEY_1 });
        assert.equal(saved.hasSyncKey, true);
        assert.equal(saved.keyMask, '••••c8t4');

        // Local copy triggers encrypted outbound push AND legacy listener.
        h.fake.simulateLocalCopy('hello from windows');
        await h.recorder.poll();
        await h.service.waitForIdleOutbound();

        assert.deepEqual(legacyCaptured, ['hello from windows']);
        assert.equal(transport.pushCalls.length, 1);
        const expectedKeys = deriveSyncKeys(SAMPLE_KEY_1);
        assert.equal(transport.pushCalls[0].roomId, expectedKeys.roomId);
        assert.equal(transport.pushCalls[0].authToken, expectedKeys.authToken);
        const opened = openSyncPayload(transport.pushCalls[0].ciphertext, SAMPLE_KEY_1);
        assert.equal(opened.text, 'hello from windows');
        assert.equal(opened.deviceId, saved.settings.deviceId);
        assert.equal(opened.deviceName, 'Office-Win');

        // Blank & oversized (> 64 KiB) skipped silently.
        h.fake.simulateLocalCopy('  \n\t ');
        await h.recorder.poll();
        h.fake.simulateLocalCopy('x'.repeat(CLIPBOARD_SYNC_LIMITS.maxTextBytes + 1));
        await h.recorder.poll();
        await h.service.waitForIdleOutbound();
        assert.equal(transport.pushCalls.length, 1);

        // Sensitive text (sk-... and PEM key) skipped automatically and updates statusHint.
        const apiSecret = 'sk-proj-1234567890abcdef1234567890';
        h.fake.simulateLocalCopy(apiSecret);
        await h.recorder.poll();
        await h.service.waitForIdleOutbound();
        assert.equal(transport.pushCalls.length, 1);
        assert.match(h.service.getState().statusHint ?? '', /敏感/);

        const entryId = h.recorder.state.entries[0].id;
        assert.equal(h.recorder.state.entries[0].text, apiSecret);

        // Manual push without confirmedSensitive throws SENSITIVE_CONFIRM_REQUIRED:...
        await assert.rejects(
            () => h.service.pushEntry({ id: entryId, confirmedSensitive: false }),
            error => error instanceof Error && error.message.startsWith(SENSITIVE_CONFIRM_PREFIX),
        );
        assert.equal(transport.pushCalls.length, 1);

        // Manual push with confirmedSensitive: true succeeds.
        await h.service.pushEntry({ id: entryId, confirmedSensitive: true });
        assert.equal(transport.pushCalls.length, 2);
        assert.equal(openSyncPayload(transport.pushCalls[1].ciphertext, SAMPLE_KEY_1).text, apiSecret);
        assert.deepEqual(legacyCaptured, ['hello from windows', apiSecret]);
    } finally {
        await h.cleanup();
    }
});

test('inbound poll writes remote entries with sourceDeviceName, writes clipboard via performOwnWrite, and never echoes back', async () => {
    let nowMs = 1_765_296_000_000;
    let pollStep = 0;
    let delivered = false;
    let releaseThirdPoll!: () => void;
    const thirdPollGate = new Promise<void>(resolve => {
        releaseThirdPoll = resolve;
    });
    const item1 = makeEncryptedPollItem({
        syncKey: SAMPLE_KEY_1,
        seq: 11,
        deviceId: 'mac-uuid-1111',
        deviceName: 'MacBook.local',
        text: 'first remote text',
        sentAt: nowMs - 1000,
    });
    const item2 = makeEncryptedPollItem({
        syncKey: SAMPLE_KEY_1,
        seq: 12,
        deviceId: 'mac-uuid-1111',
        deviceName: 'MacBook.local',
        text: 'latest remote text',
        sentAt: nowMs,
    });
    const quietItem = makeEncryptedPollItem({
        syncKey: SAMPLE_KEY_1,
        seq: 13,
        deviceId: 'mac-uuid-1111',
        deviceName: 'MacBook',
        text: 'silent remote entry',
        sentAt: nowMs + 2000,
    });

    let fourthDelivered = false;
    const transport = new MockTransport({
        pollHandler: async params => {
            pollStep += 1;
            if (pollStep === 1) {
                assert.equal(params.since, null);
                assert.equal(params.epoch, null);
                return { ok: true, epoch: 'ep1', reset: false, latestSeq: 10, items: [] };
            }
            if (pollStep === 2) {
                assert.equal(params.since, 10);
                assert.equal(params.epoch, 'ep1');
                return { ok: true, epoch: 'ep1', reset: false, latestSeq: 12, items: [item1, item2] };
            }
            if (pollStep === 3) {
                delivered = true;
                await thirdPollGate;
                return { ok: true, epoch: 'ep1', reset: false, latestSeq: 13, items: [quietItem] };
            }
            fourthDelivered = true;
            return makeAbortAwareWait(params.signal);
        },
    });

    const h = await makeHarness({ transport, now: () => nowMs, withArchive: true });
    try {
        const draft: ClipboardSyncSettings = {
            ...h.service.getState().settings,
            enabled: true,
            autoApplyToClipboard: true,
        };
        await h.service.saveSettings({ settings: draft, newSyncKey: SAMPLE_KEY_1 });
        await waitUntil(() => delivered && h.recorder.state.entries.length === 2);

        assert.deepEqual(
            h.recorder.state.entries.map(e => ({ text: e.text, source: e.sourceDeviceName })),
            [
                { text: 'latest remote text', source: 'MacBook' },
                { text: 'first remote text', source: 'MacBook' },
            ],
        );
        // Only the latest item in the batch is written to system clipboard via performOwnWrite.
        assert.deepEqual(h.fake.writtenTexts, ['latest remote text']);
        assert.equal(h.fake.currentText, 'latest remote text');

        // Archive also preserves sourceDeviceName for non-sensitive remote entries.
        const archived = h.recorder.getArchivedEntries(nowMs);
        assert.equal(archived.length, 2);
        assert.equal(archived[0].sourceDeviceName, 'MacBook');

        // Subsequent clipboard recorder poll must NOT echo the applied text back to the relay.
        await h.recorder.poll();
        // Even if another external copy writes the identical text within the 3s guard, do not echo.
        nowMs += 1000;
        h.fake.simulateLocalCopy('latest remote text');
        await h.recorder.poll();
        await h.service.waitForIdleOutbound();
        assert.equal(transport.pushCalls.length, 0);

        // Distinct local copy pushes normally.
        nowMs += 500;
        h.fake.simulateLocalCopy('genuine local windows copy');
        await h.recorder.poll();
        await h.service.waitForIdleOutbound();
        assert.equal(transport.pushCalls.length, 1);
        assert.equal(openSyncPayload(transport.pushCalls[0].ciphertext, SAMPLE_KEY_1).text, 'genuine local windows copy');

        // When autoApplyToClipboard === false (toggled live without dropping poll), remote items record without touching system clipboard.
        await h.service.saveSettings({
            settings: { ...h.service.getState().settings, autoApplyToClipboard: false },
        });
        releaseThirdPoll();
        await waitUntil(() => fourthDelivered && h.recorder.state.entries.some(e => e.text === 'silent remote entry'));
        assert.equal(h.fake.currentText, 'genuine local windows copy');
        assert.deepEqual(h.fake.writtenTexts, ['latest remote text']);
    } finally {
        releaseThirdPoll();
        await h.cleanup();
    }
});

test('same deviceName with different deviceId receives while own deviceId is ignored, and epoch reset deduplicates messageIds', async () => {
    let pollStep = 0;
    let settled = false;
    const sharedMsgId = '550e8400-e29b-41d4-a716-446655440001';
    let ownDeviceId = '';

    const transport = new MockTransport({
        pollHandler: async params => {
            pollStep += 1;
            if (pollStep === 1) {
                return { ok: true, epoch: 'e1', reset: false, latestSeq: 5, items: [] };
            }
            if (pollStep === 2) {
                const peerSameName = makeEncryptedPollItem({
                    syncKey: SAMPLE_KEY_1,
                    seq: 6,
                    messageId: sharedMsgId,
                    deviceId: 'other-work-uuid',
                    deviceName: 'Work',
                    text: 'from peer named Work',
                });
                const ownEcho = makeEncryptedPollItem({
                    syncKey: SAMPLE_KEY_1,
                    seq: 7,
                    deviceId: ownDeviceId,
                    deviceName: 'Work',
                    text: 'echo from self uuid',
                });
                return {
                    ok: true,
                    epoch: 'e1',
                    reset: false,
                    latestSeq: 7,
                    items: [peerSameName, ownEcho],
                };
            }
            if (pollStep === 3) {
                assert.equal(params.since, 7);
                assert.equal(params.epoch, 'e1');
                const dupAfterReset = makeEncryptedPollItem({
                    syncKey: SAMPLE_KEY_1,
                    seq: 1,
                    messageId: sharedMsgId,
                    deviceId: 'other-work-uuid',
                    deviceName: 'Work',
                    text: 'duplicate after reset should be deduped',
                });
                const freshMsgId = crypto.randomUUID();
                const freshAfterReset: ClipboardSyncPollItem = {
                    seq: 2,
                    messageId: freshMsgId,
                    ciphertext: sealPlaintextBytes(
                        Buffer.from(
                            JSON.stringify({
                                v: 1,
                                messageId: freshMsgId,
                                deviceId: 'other-work-uuid',
                                deviceName: 'A'.repeat(45),
                                text: 'fresh item in new epoch',
                                sentAt: Date.now(),
                            }),
                            'utf8',
                        ),
                        SAMPLE_KEY_1,
                    ),
                    createdAt: Date.now(),
                };
                return {
                    ok: true,
                    epoch: 'e2',
                    reset: true,
                    latestSeq: 2,
                    items: [dupAfterReset, freshAfterReset],
                };
            }
            assert.equal(params.since, 2);
            assert.equal(params.epoch, 'e2');
            settled = true;
            return makeAbortAwareWait(params.signal);
        },
    });

    const h = await makeHarness({ transport });
    try {
        const current = h.service.getState().settings;
        ownDeviceId = current.deviceId;
        await h.service.saveSettings({
            settings: { ...current, enabled: true, deviceName: 'Work' },
            newSyncKey: SAMPLE_KEY_1,
        });

        await waitUntil(() => settled && h.recorder.state.entries.length === 2);
        const entries = h.recorder.state.entries;
        assert.deepEqual(
            entries.map(e => e.text),
            ['fresh item in new epoch', 'from peer named Work'],
        );
        assert.equal(entries[0].sourceDeviceName, 'A'.repeat(CLIPBOARD_SYNC_LIMITS.maxDeviceNameLength));
        assert.equal(entries[1].sourceDeviceName, 'Work');
        assert.equal(entries.some(e => e.text === 'echo from self uuid'), false);
        assert.equal(entries.some(e => e.text === 'duplicate after reset should be deduped'), false);
    } finally {
        await h.cleanup();
    }
});

test('changing key, clearing secret, or disabling sync aborts in-flight poll and drops stale late responses', async () => {
    let phase = 0;
    let firstAborted = false;
    let resolveStalePoll!: (response: ClipboardSyncPollResponse) => void;
    let secondGenStarted = false;
    let inStaleWait = false;

    const transport = new MockTransport({
        pollHandler: async params => {
            if (phase === 0) {
                if (params.since === null) {
                    return { ok: true, epoch: 'e1', reset: false, latestSeq: 1, items: [] };
                }
                inStaleWait = true;
                params.signal?.addEventListener('abort', () => {
                    firstAborted = true;
                });
                return new Promise<ClipboardSyncPollResponse>(resolve => {
                    resolveStalePoll = resolve;
                });
            }
            assert.equal(params.since, null);
            assert.equal(params.epoch, null);
            secondGenStarted = true;
            return makeAbortAwareWait(params.signal);
        },
    });

    const h = await makeHarness({ transport });
    try {
        const draft: ClipboardSyncSettings = { ...h.service.getState().settings, enabled: true };
        await h.service.saveSettings({ settings: draft, newSyncKey: SAMPLE_KEY_1 });
        await waitUntil(() => inStaleWait);

        // Rotate key while generation 1 poll is in flight.
        phase = 1;
        await h.service.saveSettings({ settings: draft, newSyncKey: SAMPLE_KEY_2 });
        assert.equal(firstAborted, true);
        await waitUntil(() => secondGenStarted);

        // Force stale promise to resolve with messages encrypted under both keys: must be discarded!
        const stale1 = makeEncryptedPollItem({
            syncKey: SAMPLE_KEY_1,
            seq: 2,
            deviceId: 'peer-old',
            deviceName: 'OldPC',
            text: 'stale under key1',
        });
        const stale2 = makeEncryptedPollItem({
            syncKey: SAMPLE_KEY_2,
            seq: 3,
            deviceId: 'peer-old',
            deviceName: 'OldPC',
            text: 'stale under key2',
        });
        resolveStalePoll({
            ok: true,
            epoch: 'stale-epoch',
            reset: false,
            latestSeq: 99,
            items: [stale1, stale2],
        });
        await new Promise(resolve => setTimeout(resolve, 30));
        assert.deepEqual(h.recorder.state.entries, []);

        // Clearing secret transitions to needsKey and clears mask.
        const cleared = await h.service.clearSecret();
        assert.equal(cleared.hasSyncKey, false);
        assert.equal(cleared.keyMask, undefined);
        assert.equal(cleared.connectionState, 'needsKey');

        // Disabling sync transitions to disabled.
        const disabled = await h.service.saveSettings({
            settings: { ...cleared.settings, enabled: false },
        });
        assert.equal(disabled.connectionState, 'disabled');
    } finally {
        await h.cleanup();
    }
});

test('pausing clipboard history pauses outbound auto-push, keeps inbound autoApply, allows manual push, and clears notice on resume', async () => {
    let step = 0;
    let remoteDelivered = false;
    const remoteItem = makeEncryptedPollItem({
        syncKey: SAMPLE_KEY_1,
        seq: 2,
        deviceId: 'mac-peer',
        deviceName: 'MacBook',
        text: 'remote while paused',
    });

    const transport = new MockTransport({
        pollHandler: async params => {
            step += 1;
            if (step === 1) return { ok: true, epoch: 'e1', reset: false, latestSeq: 1, items: [] };
            if (step === 2) return { ok: true, epoch: 'e1', reset: false, latestSeq: 2, items: [remoteItem] };
            remoteDelivered = true;
            return makeAbortAwareWait(params.signal);
        },
    });

    const h = await makeHarness({ transport });
    try {
        h.fake.simulateLocalCopy('existing entry before pause');
        await h.recorder.poll();
        const existingId = h.recorder.state.entries[0].id;

        await h.service.saveSettings({
            settings: { ...h.service.getState().settings, enabled: true, autoApplyToClipboard: true },
            newSyncKey: SAMPLE_KEY_1,
        });
        await waitUntil(() => remoteDelivered && h.fake.currentText === 'remote while paused');
        assert.equal(h.recorder.state.entries.length, 2);

        // Pause history recording -> sync surfaces pause notice and stops auto-push.
        h.recorder.setEnabled(false);
        assert.equal(h.service.getState().isHistoryPaused, true);
        assert.match(h.service.getState().statusHint ?? '', /暂停/);

        // Even if a subsequent poll returns remote text while paused, autoApplyToClipboard still updates system clipboard
        // without inserting into paused history.
        step = 0;
        let secondRemoteDelivered = false;
        const remoteWhilePaused = makeEncryptedPollItem({
            syncKey: SAMPLE_KEY_1,
            seq: 3,
            deviceId: 'mac-peer',
            deviceName: 'MacBook',
            text: 'remote clipboard only while paused',
        });
        transport.pollHandler = async params => {
            step += 1;
            if (step === 1) return { ok: true, epoch: 'e1', reset: false, latestSeq: 2, items: [] };
            if (step === 2) return { ok: true, epoch: 'e1', reset: false, latestSeq: 3, items: [remoteWhilePaused] };
            secondRemoteDelivered = true;
            return makeAbortAwareWait(params.signal);
        };
        await h.service.saveSettings({
            settings: { ...h.service.getState().settings, customServerURL: 'http://127.0.0.1:8789' },
        });
        await waitUntil(() => secondRemoteDelivered && h.fake.currentText === 'remote clipboard only while paused');
        assert.equal(h.recorder.state.entries.some(e => e.text === 'remote clipboard only while paused'), false);

        // Manual push on an existing entry still works while history is paused.
        await h.service.pushEntry({ id: existingId });
        assert.equal(transport.pushCalls.length, 1);

        // Resuming history clears pause notice and re-enables auto-push.
        h.recorder.setEnabled(true);
        await h.recorder.poll(); // Baseline after resume.
        assert.equal(h.service.getState().isHistoryPaused, false);
        assert.equal(h.service.getState().statusHint, undefined);

        h.fake.simulateLocalCopy('copied after resume');
        await h.recorder.poll();
        await h.service.waitForIdleOutbound();
        assert.equal(transport.pushCalls.length, 2);
        assert.equal(openSyncPayload(transport.pushCalls[1].ciphertext, SAMPLE_KEY_1).text, 'copied after resume');
    } finally {
        await h.cleanup();
    }
});

test('sleep/wake preserves cursor, backoff schedules 2->4->8->16->30s with Retry-After cap, and corrupt files are untouched', async () => {
    // 1. Corrupt settings & secret files are preserved untouched on disk.
    const corrupt = await makeHarness({ corruptSettings: true, corruptSecret: true });
    try {
        const state = corrupt.service.getState();
        assert.ok(state.settingsLoadError);
        assert.ok(state.secretLoadError);
        assert.equal(state.connectionState, 'error');
        await assert.rejects(() =>
            corrupt.service.saveSettings({
                settings: { ...state.settings, enabled: true },
                newSyncKey: SAMPLE_KEY_1,
            }),
        );
        assert.equal(await readFile(corrupt.settingsPath, 'utf8'), '{broken-json');
        assert.equal(await readFile(corrupt.secretPath, 'utf8'), '{"version":999}');
    } finally {
        await corrupt.cleanup();
    }

    // 2. Backoff + Retry-After + sleep/wake cursor preservation.
    const recordedSleeps: number[] = [];
    let pollAttempt = 0;
    let recovered = false;
    let wokePollSeen = false;

    const transport = new MockTransport({
        pollHandler: async params => {
            pollAttempt += 1;
            if (pollAttempt === 1) throw new ClipboardSyncError('serverError', 'HTTP 503', { retryable: true });
            if (pollAttempt === 2) throw new ClipboardSyncError('rateLimited', 'HTTP 429', { retryable: true, retryAfterSeconds: 7 });
            if (pollAttempt === 3) throw new ClipboardSyncError('rateLimited', 'HTTP 429', { retryable: true, retryAfterSeconds: 120 });
            if (pollAttempt === 4) {
                return { ok: true, epoch: 'ep-keep', reset: false, latestSeq: 42, items: [] };
            }
            if (pollAttempt === 5) {
                assert.equal(params.since, 42);
                assert.equal(params.epoch, 'ep-keep');
                recovered = true;
                return makeAbortAwareWait(params.signal);
            }
            if (pollAttempt === 6) {
                assert.equal(params.since, 42);
                assert.equal(params.epoch, 'ep-keep');
                return { ok: true, epoch: 'ep-keep', reset: false, latestSeq: 42, items: [] };
            }
            assert.equal(params.since, 42);
            assert.equal(params.epoch, 'ep-keep');
            wokePollSeen = true;
            return makeAbortAwareWait(params.signal);
        },
    });

    const h = await makeHarness({
        transport,
        backoffScheduleMs: [2000, 4000, 8000, 16000, 30000],
        sleep: async (ms, signal) => {
            if (signal?.aborted) throw new ClipboardSyncError('cancelled', '同步操作已取消。');
            recordedSleeps.push(ms);
        },
    });
    try {
        await h.service.saveSettings({
            settings: { ...h.service.getState().settings, enabled: true },
            newSyncKey: SAMPLE_KEY_1,
        });
        await waitUntil(() => recovered);
        assert.deepEqual(recordedSleeps, [2000, 7000, 60000]);
        assert.equal(h.service.getState().connectionState, 'connected');
        assert.equal(h.service.getState().lastError, undefined);

        h.service.handleSleep();
        assert.equal(h.service.getState().connectionState, 'sleeping');

        h.service.handleWake();
        await waitUntil(() => wokePollSeen);
        assert.equal(h.service.getState().connectionState, 'connected');
    } finally {
        await h.cleanup();
    }
});

test('copyDraftKey copies via performOwnWrite without recording to clipboard history or pushing', async () => {
    const transport = new MockTransport({
        pollHandler: async params => makeAbortAwareWait(params.signal),
    });
    const h = await makeHarness({ transport });
    try {
        await h.service.saveSettings({
            settings: { ...h.service.getState().settings, enabled: true },
            newSyncKey: SAMPLE_KEY_1,
        });

        const draftKey = h.service.generateDraftKey();
        await h.service.copyDraftKey(draftKey);
        await h.recorder.poll();
        await h.service.waitForIdleOutbound();

        assert.equal(h.fake.currentText, draftKey);
        assert.deepEqual(h.recorder.state.entries, []);
        assert.equal(transport.pushCalls.length, 0);

        await assert.rejects(() => h.service.copyDraftKey('short'), /同步密钥无效/);
    } finally {
        await h.cleanup();
    }
});

test('FEATURE_ROLES restricts sync settings mutations to settings and pushClipboardEntryToSync to library/clipboard-quick', async () => {
    const handlers = new Map<string, Parameters<FeatureIPC['handle']>[1]>();
    let role: WindowRole | null = 'library';
    const ops = Object.fromEntries(Object.keys(FEATURE_ROLES).map(name => [name, () => name]));
    registerFeatureIPC(
        { handle: (ch, fn) => handlers.set(ch, fn) },
        () => role,
        ops,
        () => false,
        () => {},
    );
    const frame = {};
    const event = { sender: { id: 1, mainFrame: frame }, senderFrame: frame };

    // Library: can read state & push entry, blocked from all settings mutations.
    assert.equal(await handlers.get(C.getClipboardSyncState)!(event), 'getClipboardSyncState');
    assert.equal(await handlers.get(C.pushClipboardEntryToSync)!(event), 'pushClipboardEntryToSync');
    for (const ch of [
        C.saveClipboardSyncSettings,
        C.clearClipboardSyncSecret,
        C.generateClipboardSyncKey,
        C.copyClipboardSyncDraftKey,
        C.testClipboardSyncConnection,
    ]) {
        await assert.rejects(handlers.get(ch)!(event), /Not authorized/);
    }

    // Clipboard-quick: same as library.
    role = 'clipboard-quick';
    assert.equal(await handlers.get(C.getClipboardSyncState)!(event), 'getClipboardSyncState');
    assert.equal(await handlers.get(C.pushClipboardEntryToSync)!(event), 'pushClipboardEntryToSync');
    await assert.rejects(handlers.get(C.saveClipboardSyncSettings)!(event), /Not authorized/);

    // Settings: can mutate sync settings & test connection & read state, blocked from pushClipboardEntryToSync.
    role = 'settings';
    assert.equal(await handlers.get(C.getClipboardSyncState)!(event), 'getClipboardSyncState');
    for (const [key, ch] of [
        ['saveClipboardSyncSettings', C.saveClipboardSyncSettings],
        ['clearClipboardSyncSecret', C.clearClipboardSyncSecret],
        ['generateClipboardSyncKey', C.generateClipboardSyncKey],
        ['copyClipboardSyncDraftKey', C.copyClipboardSyncDraftKey],
        ['testClipboardSyncConnection', C.testClipboardSyncConnection],
    ] as const) {
        assert.equal(await handlers.get(ch)!(event), key);
        await assert.rejects(handlers.get(ch)!({ ...event, senderFrame: {} }), /Not authorized/);
    }
    await assert.rejects(handlers.get(C.pushClipboardEntryToSync)!(event), /Not authorized/);

    // Other roles (widget, expanded, cube-ai) cannot access any sync channel.
    for (const unauthorizedRole of ['widget', 'expanded', 'cube-ai'] as const) {
        role = unauthorizedRole;
        await assert.rejects(handlers.get(C.getClipboardSyncState)!(event), /Not authorized/);
        await assert.rejects(handlers.get(C.saveClipboardSyncSettings)!(event), /Not authorized/);
        await assert.rejects(handlers.get(C.pushClipboardEntryToSync)!(event), /Not authorized/);
    }
});

test('NodeFetchClipboardSyncTransport enforces relay contract, rejects redirects, parses 429 Retry-After, and bounds response bytes', async () => {
    const fakeFetch: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        assert.equal(init?.redirect, 'error');
        assert.equal(init?.cache, 'no-store');
        const headers = new Headers(init?.headers);

        if (url.pathname === '/api/v1/health') {
            return new Response(JSON.stringify({ ok: true, version: 1 }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }
        if (url.pathname === '/api/v1/push') {
            assert.equal(init?.method, 'POST');
            assert.equal(headers.get('x-tcube-sync-room'), 'room-hex');
            assert.equal(headers.get('x-tcube-sync-auth'), 'auth-hex');
            const parsed = JSON.parse(String(init?.body)) as { messageId: string; ciphertext: string };
            assert.equal(parsed.messageId, 'msg-1');
            assert.equal(parsed.ciphertext, 'cipher-1');
            return new Response(JSON.stringify({ ok: true, seq: 3, epoch: 'ep-1', serverTime: 1765296000000 }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }
        if (url.pathname === '/api/v1/poll') {
            assert.equal(headers.get('x-tcube-sync-room'), 'room-hex');
            assert.equal(headers.get('x-tcube-sync-auth'), 'auth-hex');
            const since = url.searchParams.get('since');
            if (since === 'latest') {
                assert.equal(url.searchParams.has('epoch'), false);
                assert.equal(url.searchParams.get('wait'), '0');
                return new Response(JSON.stringify({ ok: false, error: 'forbidden' }), { status: 403 });
            }
            if (since === '429') {
                assert.equal(url.searchParams.get('epoch'), 'ep-1');
                assert.equal(url.searchParams.get('wait'), '25');
                return new Response(JSON.stringify({ ok: false, error: 'rate_limited' }), {
                    status: 429,
                    headers: { 'Retry-After': '7' },
                });
            }
            return new Response(JSON.stringify({ ok: true, epoch: 'ep-1', reset: false, latestSeq: 5, items: [] }), {
                status: 200,
            });
        }
        if (url.pathname === '/redir/v1/health') {
            throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
        }
        if (url.pathname === '/huge/v1/health') {
            const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(new Uint8Array(2 * 1024 * 1024));
                    controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1));
                    controller.close();
                },
            });
            return new Response(stream, { status: 200 });
        }
        return new Response('', { status: 404 });
    };

    const base = 'https://relay.example.test';
    const transport = new NodeFetchClipboardSyncTransport(fakeFetch);

    const health = await transport.health(`${base}/api`);
    assert.deepEqual(health, { ok: true, version: 1 });

    const pushed = await transport.push({
        baseURL: `${base}/api`,
        roomId: 'room-hex',
        authToken: 'auth-hex',
        messageId: 'msg-1',
        ciphertext: 'cipher-1',
    });
    assert.deepEqual(pushed, { ok: true, seq: 3, epoch: 'ep-1', serverTime: 1765296000000 });

    await assert.rejects(
        () =>
            transport.poll({
                baseURL: `${base}/api`,
                roomId: 'room-hex',
                authToken: 'auth-hex',
                since: null,
                epoch: null,
                waitSeconds: 0,
            }),
        err => err instanceof ClipboardSyncError && err.code === 'unauthorized',
    );

    await assert.rejects(
        () =>
            transport.poll({
                baseURL: `${base}/api`,
                roomId: 'room-hex',
                authToken: 'auth-hex',
                since: 429,
                epoch: 'ep-1',
                waitSeconds: 25,
            }),
        err => err instanceof ClipboardSyncError && err.code === 'rateLimited' && err.retryAfterSeconds === 7,
    );

    await assert.rejects(
        () => transport.health(`${base}/redir`),
        err => err instanceof ClipboardSyncError && /重定向/.test(err.message),
    );

    await assert.rejects(
        () => transport.health(`${base}/huge`),
        err => err instanceof ClipboardSyncError && err.code === 'invalidResponse',
    );
});

test('testConnection validates relay URLs, measures latency, and handles health failures without changing sync state', async () => {
    let nowMs = 1000;
    const transport = new MockTransport({
        healthHandler: async url => {
            if (url === 'https://bad-health.example.test') {
                return { ok: false, version: 1 };
            }
            nowMs += 42;
            return { ok: true, version: 1 };
        },
    });
    const h = await makeHarness({ transport, now: () => nowMs });
    try {
        // Default URL works even while sync is disabled.
        const defaultRes = await h.service.testConnection();
        assert.deepEqual(defaultRes, { ok: true, latencyMs: 42 });
        assert.equal(transport.healthCalls[0], DEFAULT_CLIPBOARD_SYNC_RELAY_URL);
        assert.equal(h.service.getState().connectionState, 'disabled');

        // Custom non-loopback HTTP URL rejects cleanly.
        const invalidRes = await h.service.testConnection('http://10.0.0.5:8789');
        assert.equal(invalidRes.ok, false);
        if (!invalidRes.ok) assert.match(invalidRes.error, /HTTPS/);

        // Unhealthy response returns ok: false.
        const badRes = await h.service.testConnection('https://bad-health.example.test');
        assert.equal(badRes.ok, false);
    } finally {
        await h.cleanup();
    }
});

test('inbound deduplication maintains a 200-item LRU and remains resilient when clipboard write throws', async () => {
    let step = 0;
    let done = false;
    const ids = Array.from({ length: 201 }, (_, i) => `550e8400-e29b-41d4-a716-${String(i).padStart(12, '0')}`);

    const transport = new MockTransport({
        pollHandler: async params => {
            step += 1;
            if (step === 1) return { ok: true, epoch: 'e1', reset: false, latestSeq: 0, items: [] };
            if (step === 2) {
                // Deliver 200 distinct message IDs in one batch.
                const batch = ids.slice(0, 200).map((id, idx) =>
                    makeEncryptedPollItem({
                        syncKey: SAMPLE_KEY_1,
                        seq: idx + 1,
                        messageId: id,
                        deviceId: 'peer-1',
                        deviceName: 'MacBook',
                        text: `item-${idx}`,
                    }),
                );
                return { ok: true, epoch: 'e1', reset: false, latestSeq: 200, items: batch };
            }
            if (step === 3) {
                // Deliver item #201 (evicts id[0]), re-send id[1] (must still be deduped), and re-send id[0] (evicted, accepted again).
                return {
                    ok: true,
                    epoch: 'e1',
                    reset: false,
                    latestSeq: 203,
                    items: [
                        makeEncryptedPollItem({
                            syncKey: SAMPLE_KEY_1,
                            seq: 201,
                            messageId: ids[200],
                            deviceId: 'peer-1',
                            deviceName: 'MacBook',
                            text: 'item-200',
                        }),
                        makeEncryptedPollItem({
                            syncKey: SAMPLE_KEY_1,
                            seq: 202,
                            messageId: ids[1],
                            deviceId: 'peer-1',
                            deviceName: 'MacBook',
                            text: 'dup-should-skip',
                        }),
                        makeEncryptedPollItem({
                            syncKey: SAMPLE_KEY_1,
                            seq: 203,
                            messageId: ids[0],
                            deviceId: 'peer-1',
                            deviceName: 'MacBook',
                            text: 'evicted-and-accepted',
                        }),
                    ],
                };
            }
            done = true;
            return makeAbortAwareWait(params.signal);
        },
    });

    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-sync-lru-'));
    const recorder = new ClipboardHistoryRecorder({ sequence: () => 1, read: async () => null }, () => {}, () => () => {});
    recorder.setEnabled(true);
    await recorder.poll();
    const service = new ClipboardSyncService({
        settingsStore: new ClipboardSyncSettingsStore(path.join(dir, 'settings.json')),
        secretStore: new ClipboardSyncSecretStore(path.join(dir, 'secret.json'), fakeCipher),
        clipboardHistory: recorder,
        applyToClipboard: async () => {
            throw new Error('Clipboard locked by another process');
        },
        transport,
        backoffScheduleMs: [10, 20],
    });
    try {
        await service.start();
        await service.saveSettings({
            settings: { ...service.getState().settings, enabled: true, autoApplyToClipboard: true },
            newSyncKey: SAMPLE_KEY_1,
        });
        await waitUntil(() => done);
        const texts = recorder.state.entries.map(e => e.text);
        assert.equal(texts.includes('item-200'), true);
        assert.equal(texts.includes('dup-should-skip'), false);
        assert.equal(texts.includes('evicted-and-accepted'), true);
        // Poll loop remained connected despite clipboard write throwing.
        assert.equal(service.getState().connectionState, 'connected');
    } finally {
        service.dispose();
        recorder.dispose();
        await rm(dir, { recursive: true, force: true });
    }
});

test('outbound auto-push retries once on transient 5xx error', async () => {
    let pushAttempts = 0;
    const transport = new MockTransport({
        pushHandler: async () => {
            pushAttempts += 1;
            if (pushAttempts === 1) {
                throw new ClipboardSyncError('serverError', 'HTTP 503', { retryable: true, statusCode: 503 });
            }
            return { ok: true, seq: 1, epoch: 'e1', serverTime: Date.now() };
        },
        pollHandler: async params => makeAbortAwareWait(params.signal),
    });

    const h = await makeHarness({ transport, pushRetryDelayMs: 5 });
    try {
        await h.service.saveSettings({
            settings: { ...h.service.getState().settings, enabled: true },
            newSyncKey: SAMPLE_KEY_1,
        });
        h.fake.simulateLocalCopy('retry me once');
        await h.recorder.poll();
        await h.service.waitForIdleOutbound();
        assert.equal(pushAttempts, 2);
        assert.equal(h.service.getState().lastError, undefined);
    } finally {
        await h.cleanup();
    }
});

test('clearSecret preserves settingsLoadError instead of masking lastError or connectionState', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-sync-clear-err-'));
    const settingsPath = path.join(dir, 'clipboard-sync-settings.json');
    const secretPath = path.join(dir, 'clipboard-sync-secret.json');
    await writeFile(settingsPath, '{corrupt-json', 'utf8');
    const secretStore = new ClipboardSyncSecretStore(secretPath, fakeCipher);
    await secretStore.setSyncKey(SAMPLE_KEY_1);

    const recorder = new ClipboardHistoryRecorder({ sequence: () => 1, read: async () => null }, () => {}, () => () => {});
    const service = new ClipboardSyncService({
        settingsStore: new ClipboardSyncSettingsStore(settingsPath),
        secretStore,
        clipboardHistory: recorder,
        applyToClipboard: async () => {},
        transport: new MockTransport(),
    });
    try {
        await service.start();
        const initial = service.getState();
        assert.ok(initial.settingsLoadError);
        assert.equal(initial.hasSyncKey, true);
        assert.equal(initial.connectionState, 'error');
        assert.equal(initial.lastError, initial.settingsLoadError);

        const afterClear = await service.clearSecret();
        assert.equal(afterClear.hasSyncKey, false);
        assert.equal(afterClear.settingsLoadError, initial.settingsLoadError);
        assert.equal(afterClear.lastError, initial.settingsLoadError);
        assert.equal(afterClear.connectionState, 'error');
    } finally {
        service.dispose();
        recorder.dispose();
        await rm(dir, { recursive: true, force: true });
    }
});

test('stale decryption failure statusHint clears on clean poll recovery and config/key changes', async () => {
    let step = 0;
    let phase = 0;
    let sawFirstFail = false;
    let sawRecovered = false;
    let sawSecondFail = false;
    let releaseGood!: () => void;
    const proceedToGood = new Promise<void>(resolve => {
        releaseGood = resolve;
    });
    let releaseSecondBad!: () => void;
    const proceedToSecondBad = new Promise<void>(resolve => {
        releaseSecondBad = resolve;
    });

    const badItem1 = makeEncryptedPollItem({
        syncKey: SAMPLE_KEY_2,
        seq: 2,
        deviceId: 'peer-wrong',
        deviceName: 'OtherPC',
        text: 'wrong key 1',
    });
    const goodItem = makeEncryptedPollItem({
        syncKey: SAMPLE_KEY_1,
        seq: 3,
        deviceId: 'peer-right',
        deviceName: 'ValidPC',
        text: 'clean recovery item',
    });
    const badItem2 = makeEncryptedPollItem({
        syncKey: SAMPLE_KEY_2,
        seq: 4,
        deviceId: 'peer-wrong',
        deviceName: 'OtherPC',
        text: 'wrong key 2',
    });

    const transport = new MockTransport({
        pollHandler: async params => {
            if (phase === 0) {
                step += 1;
                if (step === 1) return { ok: true, epoch: 'e1', reset: false, latestSeq: 1, items: [] };
                if (step === 2) return { ok: true, epoch: 'e1', reset: false, latestSeq: 2, items: [badItem1] };
                if (step === 3) {
                    sawFirstFail = true;
                    await proceedToGood;
                    return { ok: true, epoch: 'e1', reset: false, latestSeq: 3, items: [goodItem] };
                }
                if (step === 4) {
                    sawRecovered = true;
                    await proceedToSecondBad;
                    return { ok: true, epoch: 'e1', reset: false, latestSeq: 4, items: [badItem2] };
                }
                sawSecondFail = true;
                return makeAbortAwareWait(params.signal);
            }
            return makeAbortAwareWait(params.signal);
        },
    });

    const h = await makeHarness({ transport });
    try {
        await h.service.saveSettings({
            settings: { ...h.service.getState().settings, enabled: true },
            newSyncKey: SAMPLE_KEY_1,
        });

        await waitUntil(() => sawFirstFail && /解密/.test(h.service.getState().statusHint ?? ''));
        releaseGood();
        await waitUntil(() => sawRecovered && h.recorder.state.entries.some(e => e.text === 'clean recovery item'));
        assert.equal(h.service.getState().statusHint, undefined);

        releaseSecondBad();
        await waitUntil(() => sawSecondFail && /解密/.test(h.service.getState().statusHint ?? ''));
        phase = 1;
        const afterUrlChange = await h.service.saveSettings({
            settings: { ...h.service.getState().settings, customServerURL: 'http://127.0.0.1:8789' },
        });
        assert.equal(afterUrlChange.statusHint, undefined);
    } finally {
        releaseGood();
        releaseSecondBad();
        await h.cleanup();
    }
});

test('disposed guards abort saveSettings and clearSecret without mutating state or starting polling', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-sync-dispose-guard-'));
    const settingsPath = path.join(dir, 'settings.json');
    const secretPath = path.join(dir, 'secret.json');

    let releaseSave!: () => void;
    let enteredSave = false;
    const realSettingsStore = new ClipboardSyncSettingsStore(settingsPath);
    const gatedSettingsStore = {
        load: () => realSettingsStore.load(),
        save: async (settings: ClipboardSyncSettings) => {
            enteredSave = true;
            await new Promise<void>(resolve => {
                releaseSave = resolve;
            });
            await realSettingsStore.save(settings);
        },
    } as unknown as ClipboardSyncSettingsStore;

    const secretStore = new ClipboardSyncSecretStore(secretPath, fakeCipher);
    const recorder = new ClipboardHistoryRecorder({ sequence: () => 1, read: async () => null }, () => {}, () => () => {});
    const transport = new MockTransport();
    const published: ClipboardSyncState[] = [];
    const service = new ClipboardSyncService({
        settingsStore: gatedSettingsStore,
        secretStore,
        clipboardHistory: recorder,
        applyToClipboard: async () => {},
        transport,
        onStateChanged: s => published.push(s),
    });

    try {
        await service.start();
        const publishedBefore = published.length;

        // 1. Dispose mid-flight during saveSettings store write
        const inFlightSave = service.saveSettings({
            settings: { ...service.getState().settings, enabled: true },
            newSyncKey: SAMPLE_KEY_1,
        });
        await waitUntil(() => enteredSave);
        service.dispose();
        releaseSave();

        await assert.rejects(
            () => inFlightSave,
            err => err instanceof ClipboardSyncError && err.code === 'cancelled',
        );
        assert.equal(published.length, publishedBefore);
        assert.equal(transport.pollCalls.length, 0);
        assert.equal(service.getState().connectionState, 'disabled');

        // 2. Calling saveSettings or clearSecret after dispose rejects immediately
        await assert.rejects(
            () => service.saveSettings({ settings: service.getState().settings }),
            err => err instanceof ClipboardSyncError && err.code === 'cancelled',
        );
        await assert.rejects(
            () => service.clearSecret(),
            err => err instanceof ClipboardSyncError && err.code === 'cancelled',
        );
    } finally {
        service.dispose();
        recorder.dispose();
        await rm(dir, { recursive: true, force: true });
    }
});

test('office-services guards window broadcasts with isDestroyed checks', async () => {
    const src = await readFile(path.resolve('src/main/office-services.ts'), 'utf8');
    assert.doesNotMatch(src, /this\.(libraryWindow|quickWindow)\?\.webContents\.send\(/);
    assert.match(src, /applyToClipboard:\s*async\s+text\s*=>\s*\{\s*await\s+clipboard\.writeText\(text\);/);
});

test('remote Mac entry keeps sourceDeviceName and triggers no duplicate or echo after auto-apply and click-copy with CRLF bounce', async () => {
    const remoteItem = makeEncryptedPollItem({
        syncKey: SAMPLE_KEY_1,
        seq: 1,
        deviceId: 'mac-peer',
        deviceName: 'MacBook Pro',
        text: 'hello from mac\nsecond line',
    });

    let pollCount = 0;
    let delivered = false;
    const transport = new MockTransport({
        pollHandler: async params => {
            pollCount += 1;
            if (pollCount === 1) return { ok: true, epoch: 'e1', reset: false, latestSeq: 0, items: [] };
            if (pollCount === 2) return { ok: true, epoch: 'e1', reset: false, latestSeq: 1, items: [remoteItem] };
            delivered = true;
            return makeAbortAwareWait(params.signal);
        },
    });

    const h = await makeHarness({ transport });
    try {
        await h.service.saveSettings({
            settings: { ...h.service.getState().settings, enabled: true, autoApplyToClipboard: true },
            newSyncKey: SAMPLE_KEY_1,
        });
        await waitUntil(() => delivered);

        assert.equal(h.recorder.state.entries.length, 1);
        const syncedEntry = h.recorder.state.entries[0];
        assert.equal(syncedEntry.sourceDeviceName, 'MacBook Pro');

        // Simulate Windows clipboard service bouncing sequence with CRLF after auto-apply.
        h.fake.simulateLocalCopy('hello from mac\r\nsecond line');
        await h.recorder.poll();
        await h.service.waitForIdleOutbound();

        assert.equal(h.recorder.state.entries.length, 1);
        assert.equal(h.recorder.state.entries[0].id, syncedEntry.id);
        assert.equal(h.recorder.state.entries[0].sourceDeviceName, 'MacBook Pro');
        assert.equal(transport.pushCalls.length, 0);

        // Simulate clicking the synced entry in Quick Panel / History to copy it, followed by OS sequence bounce.
        await h.recorder.performOwnWrite(async () => {
            h.fake.applyFromApp('hello from mac\r\nsecond line');
        }, syncedEntry.text);
        h.fake.simulateLocalCopy('hello from mac\r\nsecond line');
        await h.recorder.poll();
        await h.service.waitForIdleOutbound();

        assert.equal(h.recorder.state.entries.length, 1);
        assert.equal(h.recorder.state.entries[0].id, syncedEntry.id);
        assert.equal(h.recorder.state.entries[0].copiedAt, syncedEntry.copiedAt);
        assert.equal(h.recorder.state.entries[0].sourceDeviceName, 'MacBook Pro');
        assert.equal(transport.pushCalls.length, 0);
    } finally {
        await h.cleanup();
    }
});
