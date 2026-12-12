import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { makeDefaultAIProfile, type AIProviderProfile } from '../src/shared/ai-assistant';
import { AISettingsStore, AICredentialsStore, ClipboardArchiveStore, WeeklyDigestStore, type SecretCipher } from '../src/core/ai-stores';
import { SnippetStore } from '../src/core/snippet-store';
import { ClipboardHistoryRecorder } from '../src/main/clipboard-history';
import { ContentLibraryService } from '../src/main/content-library';
import { AIAssistantService, SENSITIVE_CONFIRM_PREFIX, type AIChatTransport } from '../src/main/ai-service';
import type { AIChatRequest, AIChatResponse } from '../src/core/ai-core';
import { FEATURE_ROLES, registerFeatureIPC } from '../src/main/feature-ipc';
import { FEATURE_CHANNELS as C } from '../src/shared/feature-channels';
import type { WindowRole } from '../src/main/ipc';

const fakeCipher: SecretCipher = {
    encrypt: plain => `ENC:${Buffer.from(plain, 'utf8').toString('base64')}`,
    decrypt: encoded => {
        if (!encoded.startsWith('ENC:')) throw new Error('decrypt failed');
        return Buffer.from(encoded.slice(4), 'base64').toString('utf8');
    },
};

function makeFakeReader() {
    let seq = 1;
    let nextValue: string | null = null;
    return {
        push(text: string) {
            seq++;
            nextValue = text;
        },
        reader: {
            sequence: () => seq,
            read: async () => nextValue,
        },
    };
}

async function makeHarness(options?: {
    transport?: AIChatTransport;
    historyChanged?: () => void;
    now?: () => number;
    corruptCreds?: boolean;
}) {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-ai-svc-'));
    const settingsStore = new AISettingsStore(path.join(dir, 'ai-settings.json'));
    const credsPath = path.join(dir, 'ai-credentials.json');
    if (options?.corruptCreds) {
        await writeFile(credsPath, '{corrupt', 'utf8');
    }
    const credentialsStore = new AICredentialsStore(credsPath, fakeCipher);
    const archiveStore = new ClipboardArchiveStore(path.join(dir, 'clipboard-archive.json'));
    const digestStore = new WeeklyDigestStore(path.join(dir, 'weekly-digests.json'));
    const library = new ContentLibraryService(new SnippetStore(path.join(dir, 'content-library.json')));
    const fake = makeFakeReader();
    const recorder = new ClipboardHistoryRecorder(fake.reader, options?.historyChanged ?? (() => {}), () => () => {});
    recorder.setEnabled(true);
    await recorder.poll(); // Establish baseline sequence

    const sent: Array<{ profile: AIProviderProfile; apiKey?: string; request: AIChatRequest }> = [];
    const transport: AIChatTransport = options?.transport ?? {
        async send(profile, apiKey, request): Promise<AIChatResponse> {
            sent.push({ profile, apiKey, request });
            return { text: 'OK', model: profile.model };
        },
    };

    const service = new AIAssistantService({
        settingsStore,
        credentialsStore,
        archiveStore,
        digestStore,
        clipboardHistory: recorder,
        library,
        transport,
        now: options?.now,
        scheduleInterval: () => () => {},
    });
    await service.start();

    return {
        dir,
        settingsStore,
        credentialsStore,
        archiveStore,
        digestStore,
        library,
        recorder,
        fake,
        service,
        sent,
        cleanup: async () => {
            service.dispose();
            recorder.dispose();
            await recorder.whenArchiveIdle();
            await rm(dir, { recursive: true, force: true });
        },
    };
}

test('saveProfile stores encrypted key write-only, never leaks raw key in state, and rolls back on corrupt credentials', async () => {
    const h = await makeHarness();
    try {
        const profile = makeDefaultAIProfile('gemini', '00000000-0000-4000-8000-000000000001');
        const secret = 'AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGqe3';
        const state = await h.service.saveProfile({ profile, newAPIKey: secret });
        assert.equal(state.isConfigured, true);
        assert.equal(state.encryptionAvailable, true);
        assert.equal(state.keyMasks[profile.id], '••••Gqe3');
        assert.equal(JSON.stringify(state).includes(secret), false);

        const rawCreds = await readFile(h.credentialsStore.filePath, 'utf8');
        assert.equal(rawCreds.includes(secret), false);
        assert.equal(rawCreds.includes('ENC:'), true);

        const tested = await h.service.testConnection({ profile });
        assert.equal(tested.ok, true);
        assert.equal(h.sent[0].apiKey, secret);
    } finally {
        await h.cleanup();
    }

    const corrupt = await makeHarness({ corruptCreds: true });
    try {
        const initial = corrupt.service.getState();
        assert.ok(initial.credentialsLoadError);
        const profile = makeDefaultAIProfile('openai', '00000000-0000-4000-8000-000000000002');
        await assert.rejects(
            corrupt.service.saveProfile({ profile, newAPIKey: 'sk-123456789012345678901234' }),
        );
        // Settings must remain rolled back / unmutated
        assert.equal((await corrupt.settingsStore.load()).profiles.length, 0);
    } finally {
        await corrupt.cleanup();
    }
});

test('archive survives dispose() across restarts, clears on user clear(), and is NOT read for digest when disabled', async () => {
    const h = await makeHarness({
        transport: {
            async send(profile): Promise<AIChatResponse> {
                return { text: '## 本周概览\n测试周报', model: profile.model };
            },
        },
    });
    try {
        const profile = makeDefaultAIProfile('ollama', '00000000-0000-4000-8000-000000000003');
        await h.service.saveProfile({ profile });
        await h.service.setClipboardArchiveEnabled({ enabled: true, clearExistingArchive: false });

        h.fake.push('https://docs.example.com/guide');
        await h.recorder.poll();
        h.fake.push('sk-123456789012345678901234'); // sensitive, must not archive
        await h.recorder.poll();
        await h.recorder.whenArchiveIdle();

        const archived = await h.archiveStore.load();
        assert.equal(archived.length, 1);
        assert.equal(archived[0].text, 'https://docs.example.com/guide');

        // Simulate app quit (dispose clears memory only, preserves disk archive)
        h.service.dispose();
        h.recorder.dispose();
        assert.equal(h.recorder.state.entries.length, 0);
        assert.equal((await h.archiveStore.load()).length, 1);

        // Simulate restart with fresh recorder
        const fake2 = makeFakeReader();
        const recorder2 = new ClipboardHistoryRecorder(fake2.reader, () => {}, () => () => {});
        const service2 = new AIAssistantService({
            settingsStore: h.settingsStore,
            credentialsStore: h.credentialsStore,
            archiveStore: h.archiveStore,
            digestStore: h.digestStore,
            clipboardHistory: recorder2,
            library: h.library,
            transport: {
                async send(p): Promise<AIChatResponse> {
                    return { text: '## 本周概览\nok', model: p.model };
                },
            },
            scheduleInterval: () => () => {},
        });
        await service2.start();
        assert.equal(recorder2.state.entries.length, 1);
        assert.equal(recorder2.state.entries[0].text, 'https://docs.example.com/guide');

        // Disable archive while keeping disk file, clear memory, and verify digest does NOT read disk archive
        await service2.setClipboardArchiveEnabled({ enabled: false, clearExistingArchive: false });
        assert.equal((await h.archiveStore.load()).length, 1); // disk file retained
        recorder2.clear(); // memory cleared
        assert.equal(recorder2.state.entries.length, 0);
        await assert.rejects(
            service2.generateWeeklyDigest({ target: 'current', includeSnippetOverview: false }),
            /暂无可汇总/,
        );

        // Re-enable archive and verify explicit clear() wipes both memory and disk
        await service2.setClipboardArchiveEnabled({ enabled: true, clearExistingArchive: false });
        assert.equal(recorder2.state.entries.length, 1);
        recorder2.clear();
        await recorder2.whenArchiveIdle();
        assert.equal((await h.archiveStore.load()).length, 0);

        service2.dispose();
        recorder2.dispose();
    } finally {
        await h.cleanup();
    }
});

test('clipboard categorization, snippet grouping, sensitive confirm guard, and non-mutating AI text action work end-to-end', async () => {
    let lastUserPrompt = '';
    const h = await makeHarness({
        transport: {
            async send(profile, _key, req): Promise<AIChatResponse> {
                lastUserPrompt = req.userPrompt;
                if (req.systemPrompt.includes('剪贴板文本分类助手')) {
                    const match = req.userPrompt.match(/"id":"([^"]+)"/);
                    return { text: JSON.stringify([{ id: match![1], category: '开发与代码' }]), model: profile.model };
                }
                if (req.systemPrompt.includes('常用内容库整理助手')) {
                    const match = req.userPrompt.match(/"id":"([^"]+)"/);
                    return { text: JSON.stringify([{ id: match![1], group: '技术文档' }]), model: profile.model };
                }
                if (req.systemPrompt.includes('常用内容入库助手')) {
                    return { text: JSON.stringify({ title: '周会模板', group: '办公', body: '参会人：{{name}}', fields: [], isTemplate: true }), model: profile.model };
                }
                return { text: 'Translated output', model: profile.model };
            },
        },
    });
    try {
        const profile = makeDefaultAIProfile('ollama', '00000000-0000-4000-8000-000000000004');
        await h.service.saveProfile({ profile });

        h.fake.push('const x = 42;');
        await h.recorder.poll();
        h.fake.push('sk-123456789012345678901234');
        await h.recorder.poll();

        const catResult = await h.service.categorizeClipboardEntries();
        assert.equal(catResult.categorizedCount, 1);
        assert.equal(catResult.skippedSensitiveCount, 1);
        const codeEntry = h.recorder.state.entries.find(e => e.text === 'const x = 42;')!;
        const secretEntry = h.recorder.state.entries.find(e => e.text.startsWith('sk-'))!;
        assert.equal(codeEntry.category, '开发与代码');
        assert.equal(codeEntry.categorySource, 'ai');
        assert.equal(secretEntry.category, undefined);

        // AI text action never mutates original entry and guards sensitive text
        await assert.rejects(
            h.service.runAITextAction({ id: secretEntry.id, builtInAction: 'summarize' }),
            new RegExp(SENSITIVE_CONFIRM_PREFIX),
        );
        const actionOut = await h.service.runAITextAction({ id: codeEntry.id, builtInAction: 'translate' });
        assert.equal(actionOut.output, 'Translated output');
        assert.equal(h.recorder.text(codeEntry.id), 'const x = 42;');

        // Structured snippet capture
        await assert.rejects(
            h.service.generateStructuredSnippet({ text: 'sk-123456789012345678901234' }),
            new RegExp(SENSITIVE_CONFIRM_PREFIX),
        );
        const draft = await h.service.generateStructuredSnippet({ text: '周会模板 参会人张三' });
        assert.equal(draft.title, '周会模板');
        assert.equal(draft.isTemplate, true);

        // Snippet grouping skips sensitive snippets and applies updates with updatedAt
        await h.library.save({
            id: '00000000-0000-4000-8000-000000000010',
            title: 'API 规范',
            group: '',
            body: 'REST API design notes',
            fields: [],
            isFavorite: false,
        });
        await h.library.save({
            id: '00000000-0000-4000-8000-000000000011',
            title: '密钥记录',
            group: '',
            body: 'ghp_123456789012345678901234567890123456',
            fields: [],
            isFavorite: false,
        });
        const preview = await h.service.suggestSnippetGroups(true);
        assert.equal(preview.skippedSensitiveCount, 1);
        assert.equal(preview.suggestions.length, 1);
        assert.equal(preview.suggestions[0].suggestedGroup, '技术文档');
        assert.equal(lastUserPrompt.includes('ghp_'), false);

        const applied = await h.service.applySnippetGroups({
            '00000000-0000-4000-8000-000000000010': '技术文档',
        });
        assert.equal(applied.updated, 1);
        const updatedLib = await h.library.get();
        const updatedItem = updatedLib.items.find(i => i.id === '00000000-0000-4000-8000-000000000010')!;
        assert.equal(updatedItem.group, '技术文档');
        assert.ok(updatedItem.updatedAt);
    } finally {
        await h.cleanup();
    }
});

test('FEATURE_ROLES restricts AI settings mutations to settings window and quick paste to clipboard-quick', async () => {
    const handlers = new Map<string, (event: any, value?: unknown) => Promise<unknown>>();
    let role: WindowRole = 'library';
    const ops = Object.fromEntries(Object.keys(FEATURE_ROLES).map(name => [name, () => name]));
    registerFeatureIPC({ handle: (ch, fn) => handlers.set(ch, fn) }, () => role, ops, () => false, () => {});
    const frame = {}, event = { sender: { id: 1, mainFrame: frame }, senderFrame: frame };

    for (const ch of [C.saveAIProfile, C.deleteAIProfile, C.testAIConnection, C.setClipboardArchiveEnabled, C.clearClipboardArchive]) {
        await assert.rejects(handlers.get(ch)!(event), /Not authorized/);
    }
    await assert.rejects(handlers.get(C.useClipboardQuickText)!(event), /Not authorized/);
    assert.equal(await handlers.get(C.generateWeeklyDigest)!(event), 'generateWeeklyDigest');

    role = 'settings';
    assert.equal(await handlers.get(C.saveAIProfile)!(event), 'saveAIProfile');
    await assert.rejects(handlers.get(C.generateWeeklyDigest)!(event), /Not authorized/);

    role = 'clipboard-quick';
    assert.equal(await handlers.get(C.useClipboardQuickText)!(event), 'useClipboardQuickText');
    assert.equal(await handlers.get(C.runAITextAction)!(event), 'runAITextAction');
    await assert.rejects(handlers.get(C.saveAIProfile)!(event), /Not authorized/);
});

test('corrupt archive file is preserved on startup/clear and enabling archive does not desync settings', async () => {
    const h = await makeHarness();
    try {
        await writeFile(h.archiveStore.filePath, '{corrupt-archive', 'utf8');
        // Enabling archive while disk archive is corrupt must reject and leave settings false.
        await assert.rejects(
            h.service.setClipboardArchiveEnabled({ enabled: true, clearExistingArchive: false }),
        );
        assert.equal((await h.settingsStore.load()).clipboardArchiveEnabled, false);
        assert.equal(h.recorder.state.archiveEnabled, false);
        // Clearing session history must NOT delete the corrupt archive file on disk.
        h.recorder.clear();
        await h.recorder.whenArchiveIdle();
        assert.equal(await readFile(h.archiveStore.filePath, 'utf8'), '{corrupt-archive');
    } finally {
        await h.cleanup();
    }
});

test('validateAIProfile rejects prototype keys and trailing ?/# URLs, and concurrent settings mutations serialize cleanly', async () => {
    const { validateAIProfile, WeeklyDigestPlanner, currentWeekRange } = await import('../src/core/ai-core');
    assert.throws(() => validateAIProfile({ ...makeDefaultAIProfile('openai'), id: 'toString' }), /标识无效/);
    assert.throws(() => validateAIProfile({ ...makeDefaultAIProfile('openai'), id: '__proto__' }), /标识无效/);
    assert.throws(() => validateAIProfile({ ...makeDefaultAIProfile('openai'), baseURL: 'https://api.openai.com/v1?' }), /接口地址无效/);
    assert.throws(() => validateAIProfile({ ...makeDefaultAIProfile('openai'), baseURL: 'https://api.openai.com/v1#' }), /接口地址无效/);

    // Cross-platform updatedAt: ISO-8601 string and Swift Apple Reference Date seconds both match current week.
    const now = Date.parse('2026-12-06T12:00:00Z');
    const week = currentWeekRange(now);
    const appleRefSeconds = now / 1000 - 978_307_200;
    const bundle = WeeklyDigestPlanner.buildSourceBundle({
        week,
        sessionEntries: [],
        archivedEntries: [],
        snippets: [
            { id: '00000000-0000-4000-8000-0000000000a1', title: 'ISO Snippet', group: 'Work', body: 'Hello ISO', fields: [], isFavorite: false, updatedAt: '2026-12-06T10:00:00.000Z' },
            { id: '00000000-0000-4000-8000-0000000000a2', title: 'Mac Legacy RefDate', group: 'Work', body: 'Hello Mac', fields: [], isFavorite: false, updatedAt: appleRefSeconds },
        ],
    });
    assert.equal(bundle.snippetItemCount, 2);

    // Concurrent settings mutations must not clobber each other.
    const h = await makeHarness();
    try {
        const p1 = makeDefaultAIProfile('ollama', '00000000-0000-4000-8000-0000000000b1');
        const p2 = makeDefaultAIProfile('ollama', '00000000-0000-4000-8000-0000000000b2');
        await Promise.all([
            h.service.saveProfile({ profile: p1 }),
            h.service.saveProfile({ profile: p2 }),
            h.service.saveCustomAction({ id: 'act-1', title: '周报润色', instruction: '整理为周报要点' }),
        ]);
        const loaded = await h.settingsStore.load();
        assert.equal(loaded.profiles.length, 2);
        assert.equal(loaded.customTextActions.length, 1);
    } finally {
        await h.cleanup();
    }
});

test('changing a profile endpoint never reuses an existing secret and anonymous calls omit keys', async () => {
    const h = await makeHarness();
    try {
        const original = makeDefaultAIProfile('openai');
        await h.service.saveProfile({ profile: original, newAPIKey: 'test-original' });
        const profile = { ...original, baseURL: 'https://example.org/v1' };
        assert.equal((await h.service.testConnection({ profile })).ok, false);
        assert.equal(h.sent.length, 0);
        await assert.rejects(h.service.saveProfile({ profile }));
        await h.service.saveProfile({ profile, newAPIKey: 'test-new' });
        await h.service.testConnection({ profile });
        assert.equal(h.sent.at(-1)?.apiKey, 'test-new');
        profile.requiresAPIKey = false;
        await h.service.testConnection({ profile, draftAPIKey: 'ignored' });
        assert.equal(h.sent.at(-1)?.apiKey, undefined);
        await h.service.saveProfile({ profile });
        await h.service.runDirectAITextAction({ text: 'normal', builtInAction: 'translate' });
        assert.equal(h.sent.at(-1)?.apiKey, undefined);
    } finally { await h.cleanup(); }
});

test('batch AI omits incoming device text and preserves a manual category set while waiting', async () => {
    let override: (req: AIChatRequest) => string = () => '[]';
    const h = await makeHarness({ transport: {
        async send(profile, _, req) { return { model: profile.model, text: override(req) }; },
    } });
    try {
        await h.service.saveProfile({ profile: makeDefaultAIProfile('ollama') });
        await h.service.setClipboardArchiveEnabled({ enabled: true, clearExistingArchive: false });
        h.recorder.recordRemoteText('from-device', 'desk');
        h.fake.push('local-edit');
        await h.recorder.poll();
        const id = h.recorder.state.entries[0].id;
        override = req => {
            assert.ok(!req.userPrompt.includes('from-device'));
            assert.ok(req.userPrompt.includes('local-edit'));
            h.recorder.setCategory(id, '其他', 'manual');
            return JSON.stringify([{ id, category: '开发与代码' }]);
        };
        assert.equal((await h.service.categorizeClipboardEntries()).categorizedCount, 0);
        assert.equal(h.recorder.state.entries[0].categorySource, 'manual');
        for (const clearExistingArchive of [false, true]) {
            if (clearExistingArchive) await h.service.setClipboardArchiveEnabled({ enabled: false, clearExistingArchive });
            await h.service.generateWeeklyDigest({ target: 'current', includeSnippetOverview: false });
        }
    } finally { await h.cleanup(); }
});

test('enabling an already due automatic digest completes outside the settings write queue', { timeout: 2500 }, async () => {
    const now = Date.now();
    const sunday = new Date(now);
    sunday.setDate(sunday.getDate() + (7 - sunday.getDay()) % 7);
    sunday.setHours(23, 59, 59, 999);
    const h = await makeHarness({ now: () => sunday.getTime() });
    try {
        await h.service.saveProfile({ profile: makeDefaultAIProfile('ollama') });
        for (const text of ['first', 'second']) {
            h.fake.push(text);
            await h.recorder.poll();
        }
        const small = await h.service.updateWeeklyDigestSchedule({ mode: 'autoGenerate', weekday: 6, hour: 0 });
        assert.equal(small.digests.length, 0);
        assert.equal(h.sent.length, 0);
        h.fake.push('third');
        await h.recorder.poll();
        const state = await h.service.updateWeeklyDigestSchedule({ mode: 'autoGenerate', weekday: 6, hour: 0 });
        assert.equal(state.digests.length, 1);
        assert.equal(state.digests[0].weekKey, state.settings.weeklyDigestSchedule.lastTriggeredWeekKey);
    } finally { await h.cleanup(); }
});

test('digest previews send nothing and are invalidated by new content or a different model', async () => {
    const h = await makeHarness();
    try {
        const first = makeDefaultAIProfile('ollama');
        const second = { ...makeDefaultAIProfile('ollama'), name: 'Second model' };
        await h.service.saveProfile({ profile: first });
        assert.equal((await h.service.saveProfile({ profile: second })).settings.activeProfileID, first.id);
        h.fake.push('example');
        await h.recorder.poll();
        const query = { target: 'current', includeSnippetOverview: false };
        const preview = await h.service.previewWeeklyDigest(query);
        assert.equal(preview.clipboardItemCount, 1);
        assert.ok(!JSON.stringify(preview).includes('example'));
        assert.equal((await h.service.saveProfile({ profile: second, activate: true })).settings.activeProfileID, second.id);
        await assert.rejects(h.service.generateWeeklyDigest({ ...query, previewID: preview.id }), /预览/);
        const refreshed = await h.service.previewWeeklyDigest(query);
        h.fake.push('another example');
        await h.recorder.poll();
        await assert.rejects(h.service.generateWeeklyDigest({ ...query, previewID: refreshed.id }), /预览/);
        assert.equal(h.sent.length, 0);
        const latest = await h.service.previewWeeklyDigest(query);
        assert.equal((await h.service.generateWeeklyDigest({ ...query, previewID: latest.id })).clipboardItemCount, 2);
        assert.equal(h.sent.length, 1);
    } finally { await h.cleanup(); }
});

test('cancelled manual generation cannot persist a late digest', async () => {
    const controller = new AbortController();
    let requests = 0;
    const h = await makeHarness({
        transport: {
            async send(profile, _key, _request, options) {
                requests++;
                assert.equal(options?.signal, controller.signal);
                controller.abort();
                return { text: 'late result', model: profile.model };
            },
        },
    });
    try {
        await h.service.saveProfile({ profile: makeDefaultAIProfile('ollama') });
        h.fake.push('test note');
        await h.recorder.poll();
        const request = { target: 'current', includeSnippetOverview: false };
        await assert.rejects(h.service.generateWeeklyDigest(request, controller.signal), /取消/);
        await assert.rejects(h.service.generateWeeklyDigest(request, controller.signal), /取消/);
        assert.equal(h.service.getState().digests.length, 0);
        assert.equal(requests, 1);
    } finally { await h.cleanup(); }
});

type AIHarness = Awaited<ReturnType<typeof makeHarness>>;

async function enableBatches(h: AIHarness) {
    await h.service.saveProfile({ profile: makeDefaultAIProfile('ollama') });
    await h.service.setClipboardArchiveEnabled({ enabled: true, clearExistingArchive: false });
    await h.service.setAutoCategorizeEnabled(true);
}

async function captureClips(h: AIHarness, label: string, count: number) {
    for (let i = 1; i <= count; i++) {
        h.fake.push(label + ' ' + i);
        await h.recorder.poll();
    }
}

async function waitForBatch(done: () => boolean) {
    const deadline = Date.now() + 1500;
    while (!done() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(done(), 'automatic batch did not start');
}

test('one classification batch publishes one snapshot and saves the archive once', async () => {
    let snapshots = 0;
    const h = await makeHarness({
        historyChanged: () => { snapshots++; },
        transport: {
            async send(profile, _, req) {
                const items = [...req.userPrompt.matchAll(/"id":"([^"]+)"/g)].map(m => ({ id: m[1], category: '开发与代码' }));
                return { model: profile.model, text: JSON.stringify(items) };
            },
        },
    });
    try {
        await h.service.saveProfile({ profile: makeDefaultAIProfile('ollama') });
        await h.service.setClipboardArchiveEnabled({ enabled: true, clearExistingArchive: false });
        await captureClips(h, 'sample code change', 30);
        await h.recorder.whenArchiveIdle();
        snapshots = 0;
        let saves = 0;
        const save = h.archiveStore.save.bind(h.archiveStore);
        h.archiveStore.save = entries => { saves++; return save(entries); };
        assert.equal((await h.service.categorizeClipboardEntries()).categorizedCount, 30);
        await h.recorder.whenArchiveIdle();
        assert.equal((await h.archiveStore.load()).filter(item => item.categorySource === 'ai').length, 30);
        assert.deepEqual({ snapshots, saves }, { snapshots: 1, saves: 1 });
    } finally { await h.cleanup(); }
});

test('a busy foreground action holds automatic work, then a timeout releases the whole ready backlog', async () => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const sizes: number[] = [];
    let started = false;
    const h = await makeHarness({ transport: {
        async send(profile, _, request) {
            if (request.userPrompt.includes('foreground')) {
                started = true;
                await held;
                throw new Error('timeout');
            }
            sizes.push(request.userPrompt.match(/burst clip/g)?.length ?? 0);
            return { text: '[]', model: profile.model };
        },
    } });
    try {
        await enableBatches(h);
        const pending = assert.rejects(h.service.runDirectAITextAction({ text: 'foreground', builtInAction: 'translate' }), /timeout/);
        await waitForBatch(() => started);
        await captureClips(h, 'burst clip', 32);
        await h.recorder.whenArchiveIdle();
        assert.deepEqual(sizes, []);
        release();
        await pending;
        await waitForBatch(() => sizes.length >= 2);
        assert.deepEqual(sizes, [30, 2]);
    } finally { release(); await h.cleanup(); }
});

test('a short remainder drains after an automatic batch but later clips wait for a fresh trigger', async () => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const sizes: number[] = [];
    const h = await makeHarness({ transport: {
        async send(profile, _, request) {
            sizes.push(request.userPrompt.match(/sample clip/g)?.length ?? 0);
            if (sizes.length === 1) await held;
            return { text: '[]', model: profile.model };
        },
    } });
    try {
        await enableBatches(h);
        await captureClips(h, 'first sample clip', 5);
        await waitForBatch(() => sizes.length === 1);
        await captureClips(h, 'queued sample clip', 32);
        release();
        await waitForBatch(() => sizes.length >= 3);
        await captureClips(h, 'next sample clip', 1);
        await h.recorder.whenArchiveIdle();
        assert.deepEqual(sizes, [5, 30, 2]);
    } finally { release(); await h.cleanup(); }
});

test('disabling auto classification aborts the transport and discards any late result', async () => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let signal: AbortSignal | undefined;
    let sent = false;
    const h = await makeHarness({ transport: {
        async send(profile, _, request, options) {
            signal = options?.signal;
            sent = true;
            await held;
            const id = request.userPrompt.match(/"id":"([^"]+)"/)?.[1];
            return { text: JSON.stringify([{ id, category: '其他' }]), model: profile.model };
        },
    } });
    try {
        await enableBatches(h);
        await captureClips(h, 'abort sample', 5);
        await waitForBatch(() => sent);
        await h.service.setAutoCategorizeEnabled(false);
        release();
        await h.recorder.whenArchiveIdle();
        assert.equal(signal?.aborted, true);
        assert.ok(h.recorder.state.entries.every(item => !item.category));
    } finally { release(); await h.cleanup(); }
});

test('clearing the archive drops queued identifiers without deleting session history', async () => {
    const h = await makeHarness();
    try {
        await enableBatches(h);
        await captureClips(h, 'withdrawn', 4);
        await h.service.clearClipboardArchive();
        await captureClips(h, 'approved', 5);
        await waitForBatch(() => h.sent.length > 0);
        assert.equal(h.recorder.state.entries.length, 9);
        assert.doesNotMatch(h.sent[0].request.userPrompt, /withdrawn/);
        assert.match(h.sent[0].request.userPrompt, /approved 5/);
    } finally { await h.cleanup(); }
});

test('slow archive storage coalesces pending snapshots without losing edits or resurrecting cleared entries', async () => {
    for (const clear of [false, true]) {
        const h = await makeHarness();
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        try {
            await h.service.setClipboardArchiveEnabled({ enabled: true, clearExistingArchive: false });
            const save = h.archiveStore.save.bind(h.archiveStore);
            let saves = 0;
            h.archiveStore.save = async entries => {
                if (++saves === 1) await held;
                await save(entries);
            };
            await captureClips(h, 'original', 1);
            await waitForBatch(() => saves === 1);
            await captureClips(h, 'queued', 25);
            const latest = h.recorder.state.entries[0];
            h.recorder.edit(latest.id, 'edited sample');
            h.recorder.setCategory(latest.id, '其他', 'manual');
            const cleared = clear ? h.service.clearClipboardArchive() : undefined;
            await captureClips(h, 'new arrival', 1);
            release();
            await cleared;
            await h.recorder.whenArchiveIdle();
            const entries = await h.archiveStore.load();
            assert.equal(entries.length, clear ? 1 : 27);
            assert.ok(entries.some(item => item.text === 'new arrival 1'));
            if (!clear) assert.equal(entries.find(item => item.text === 'edited sample')?.categorySource, 'manual');
            assert.equal(saves, 2);
        } finally { release(); await h.cleanup(); }
    }
});

test('sensitive clips do not enqueue unchanged archive writes', async () => {
    const h = await makeHarness();
    try {
        await h.service.setClipboardArchiveEnabled({ enabled: true, clearExistingArchive: false });
        const save = h.archiveStore.save.bind(h.archiveStore);
        let saves = 0;
        h.archiveStore.save = entries => { saves++; return save(entries); };
        h.fake.push('sk-123456789012345678901234');
        await h.recorder.poll();
        await h.recorder.whenArchiveIdle();
        assert.equal(h.recorder.state.entries.length, 1);
        assert.deepEqual(await h.archiveStore.load(), []);
        assert.equal(saves, 0);
    } finally { await h.cleanup(); }
});

test('clearing history resets the automatic batch threshold', async () => {
    const h = await makeHarness();
    try {
        await enableBatches(h);
        await captureClips(h, 'previous', 4);
        h.recorder.clear();
        await captureClips(h, 'single', 1);
        await h.recorder.whenArchiveIdle();
        assert.equal(h.sent.length, 0);
        await captureClips(h, 'next', 4);
        await waitForBatch(() => h.sent.length === 1);
        assert.match(h.sent[0].request.userPrompt, /next 4/);
    } finally { await h.cleanup(); }
});

test('clips copied while archive opt-out is being saved never reach the model', async () => {
    const h = await makeHarness();
    try {
        await enableBatches(h);
        const save = h.settingsStore.save.bind(h.settingsStore);
        h.settingsStore.save = async settings => {
            if (!settings.clipboardArchiveEnabled) await captureClips(h, 'during opt-out', 6);
            await save(settings);
        };
        await h.service.setClipboardArchiveEnabled({ enabled: false, clearExistingArchive: false });
        await h.service.setClipboardArchiveEnabled({ enabled: true, clearExistingArchive: false });
        await h.service.setAutoCategorizeEnabled(true);
        await captureClips(h, 'after opt-in', 5);
        await waitForBatch(() => h.sent.some(s => s.request.userPrompt.includes('after opt-in')));
        assert.equal(h.sent.length, 1);
        assert.doesNotMatch(h.sent[0].request.userPrompt, /during opt-out/);
        assert.match(h.sent[0].request.userPrompt, /after opt-in 5/);
    } finally { await h.cleanup(); }
});
