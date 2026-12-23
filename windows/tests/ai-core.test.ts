import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    AI_PROVIDER_PRESETS,
    CLIPBOARD_CATEGORIES,
    makeDefaultAIProfile,
    type AIProviderProfile,
    type WeeklyDigestRecord,
} from '../src/shared/ai-assistant';
import {
    AIPromptBuilder,
    ClipboardArchive,
    WeeklyDigestPlanner,
    buildAIRequest,
    currentWeekRange,
    decodeAIResponse,
    extractJSON,
    isSensitiveSnippet,
    isSensitiveText,
    previousWeekRange,
    validateAIProfile,
} from '../src/core/ai-core';
import {
    AICredentialsStore,
    AISettingsStore,
    ClipboardArchiveStore,
    WeeklyDigestStore,
    type SecretCipher,
} from '../src/core/ai-stores';
import { ClipboardHistory } from '../src/core/clipboard-history';
import { validateSnippetLibrary } from '../src/core/snippet-library';
import { BUILT_IN_ACTIONS, builtInActionTarget } from '../src/shared/shortcut-targets';

test('all 10 provider presets produce valid profiles and URL validation enforces security bounds', () => {
    assert.equal(AI_PROVIDER_PRESETS.length, 10);
    for (const preset of AI_PROVIDER_PRESETS) {
        const profile = makeDefaultAIProfile(preset.id);
        if (preset.id === 'custom') {
            assert.equal(profile.baseURL, '');
            assert.equal(profile.model, '');
            assert.equal(profile.requiresAPIKey, true);
        } else {
            validateAIProfile(profile);
            if (preset.id === 'ollama') {
                assert.equal(profile.requiresAPIKey, false);
                assert.equal(profile.baseURL, 'http://localhost:11434/v1');
            } else {
                assert.equal(profile.requiresAPIKey, true);
                assert.ok(profile.baseURL.startsWith('https://'));
            }
        }
    }

    assert.throws(() => validateAIProfile({
        ...makeDefaultAIProfile('custom'),
        name: 'Unsafe',
        baseURL: 'http://example.com/v1',
        model: 'gpt-4o-mini',
    }));
    assert.throws(() => validateAIProfile({
        ...makeDefaultAIProfile('custom'),
        name: 'WithQuery',
        baseURL: 'https://api.example.com/v1?foo=bar',
        model: 'gpt-4o-mini',
    }));
    validateAIProfile({
        ...makeDefaultAIProfile('custom'),
        name: 'Loopback',
        baseURL: 'http://127.0.0.1:11434/v1///',
        model: 'qwen2.5:7b',
        requiresAPIKey: false,
    });
});

test('sensitive text filter detects secrets across plain text and snippets', () => {
    const secrets = [
        '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA...',
        'sk-proj-1234567890abcdef1234567890',
        'sk-ant-api03-abcdef1234567890abcdef',
        'ghp_1234567890abcdefghij1234567890abcd',
        'github_pat_11AAAAAA0123456789abcdef_0123456789abcdef',
        'AKIAIOSFODNN7EXAMPLE',
        'AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGqe3',
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
    ];
    for (const s of secrets) assert.equal(isSensitiveText(s), true, `Expected sensitive: ${s.slice(0, 20)}`);
    for (const ok of ['普通中文会议纪要', 'https://github.com/gd0306/t-cube', 'npm test', 'sk-short']) {
        assert.equal(isSensitiveText(ok), false);
    }
    assert.equal(isSensitiveSnippet({
        id: '11111111-1111-4111-8111-111111111111',
        title: 'Prod',
        group: '',
        body: 'note',
        fields: [{ id: '22222222-2222-4222-8222-222222222222', label: 'token', value: 'ghp_1234567890abcdefghij1234567890abcd' }],
        isFavorite: false,
    }), true);
});

test('multi-protocol codec handles OpenAI, Anthropic, Gemini thinking parts and CRLF fences', () => {
    const deepseek = makeDefaultAIProfile('deepseek');
    deepseek.baseURL = 'https://api.deepseek.com/v1///';
    const openaiReq = buildAIRequest(deepseek, 'sk-1234', AIPromptBuilder.connectionTestRequest());
    assert.equal(openaiReq.url, 'https://api.deepseek.com/v1/chat/completions');
    assert.equal(openaiReq.headers['Authorization'], 'Bearer sk-1234');
    assert.equal(JSON.parse(openaiReq.body).max_tokens, undefined);

    const ollama = makeDefaultAIProfile('ollama');
    const ollamaReq = buildAIRequest(ollama, undefined, AIPromptBuilder.connectionTestRequest());
    assert.equal(ollamaReq.headers['Authorization'], undefined);

    const claude = makeDefaultAIProfile('anthropic');
    const claudeReq = buildAIRequest(claude, 'sk-ant-key', AIPromptBuilder.connectionTestRequest());
    assert.equal(claudeReq.url, 'https://api.anthropic.com/v1/messages');
    assert.equal(claudeReq.headers['x-api-key'], 'sk-ant-key');
    assert.equal(claudeReq.headers['anthropic-version'], '2023-06-01');
    assert.ok(JSON.parse(claudeReq.body).max_tokens >= 1024);

    const gemini: AIProviderProfile = { ...makeDefaultAIProfile('gemini'), model: 'gemini-4-hydrogen' };
    const geminiReq = buildAIRequest(gemini, 'gemini-key', AIPromptBuilder.connectionTestRequest());
    assert.equal(geminiReq.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent');
    assert.ok(!geminiReq.url.includes('gemini-key'));
    assert.equal(geminiReq.headers['x-goog-api-key'], 'gemini-key');
    assert.equal(JSON.parse(geminiReq.body).generationConfig, undefined);

    const thinkingResp = decodeAIResponse('gemini', 200, JSON.stringify({
        candidates: [{
            content: {
                role: 'model',
                parts: [
                    { thought: true, text: 'Internal reasoning...' },
                    { text: 'OK' },
                ],
            },
            finishReason: 'STOP',
        }],
    }), 'gemini-4-hydrogen');
    assert.equal(thinkingResp.text, 'OK');

    assert.throws(() => decodeAIResponse('gemini', 200, JSON.stringify({
        candidates: [{ content: { role: 'model' }, finishReason: 'MAX_TOKENS' }],
    }), 'gemini-4-hydrogen'), /MAX_TOKENS/);

    assert.throws(() => decodeAIResponse('openAICompatible', 401, '', 'm'), /401\/403/);
    assert.throws(() => decodeAIResponse('openAICompatible', 429, '', 'm'), /429/);

    const crlfWrapped = '说明 [前缀]\r\n```json\r\n[{"id":"1","category":"开发与代码"}]\r\n```\r\n';
    assert.equal(extractJSON(crlfWrapped), '[{"id":"1","category":"开发与代码"}]');
});

test('clipboard archive enforces 7-day retention, 500 cap with pins, and secret removal on edit', () => {
    const base = 1_800_000_000_000;
    const archive = new ClipboardArchive();
    assert.equal(archive.record({ id: 'old', text: '八天前', capturedAt: base - 8 * 86_400_000 }), true);
    assert.equal(archive.record({ id: 'new', text: '两天前', capturedAt: base - 2 * 86_400_000 }), true);
    archive.pruneExpired(base);
    assert.deepEqual(archive.snapshot().map(e => e.id), ['new']);

    assert.equal(archive.record({ text: 'sk-proj-1234567890abcdef1234567890', capturedAt: base }), false);
    assert.equal(archive.setCategory('new', CLIPBOARD_CATEGORIES[0], 'ai', base), true);
    assert.equal(archive.updateText('new', '更新后普通文本'), true);
    assert.equal(archive.snapshot()[0].category, undefined);
    assert.equal(archive.updateText('new', 'ghp_1234567890abcdefghij1234567890abcd'), false);
    assert.equal(archive.snapshot().length, 0);

    archive.record({ id: 'pinned-1', text: '置顶项', capturedAt: base - 10_000, isPinned: true });
    for (let i = 0; i < 510; i++) archive.record({ text: `条目 ${i}`, capturedAt: base + i });
    assert.equal(archive.snapshot().length, 500);
    assert.ok(archive.snapshot().some(e => e.id === 'pinned-1' && e.isPinned));

    const history = new ClipboardHistory();
    history.restoreArchived(archive.snapshot());
    assert.equal(history.snapshot().length, 100);
    assert.equal(history.snapshot()[0].id, 'pinned-1');
});

test('weekly digest planner budgets context, skips secrets, and handles cross-week scheduling', () => {
    const sun2030 = new Date(2026, 11, 6, 20, 30, 0).getTime(); // 2026-12-06 Sunday
    const curWeek = currentWeekRange(sun2030);
    const prevWeek = previousWeekRange(sun2030);
    assert.ok(prevWeek.end < curWeek.start);

    const schedule = { mode: 'reminder' as const, weekday: 1, hour: 20 };
    const hitSun = WeeklyDigestPlanner.scheduledTargetWeek(schedule, new Set(), () => true, sun2030);
    assert.equal(hitSun?.weekKey, curWeek.weekKey);

    const mon1000 = new Date(2026, 11, 7, 10, 0, 0).getTime();
    const catchUp = WeeklyDigestPlanner.scheduledTargetWeek(schedule, new Set(), () => true, mon1000);
    assert.equal(catchUp?.weekKey, curWeek.weekKey);

    const noRepeat = WeeklyDigestPlanner.scheduledTargetWeek(
        { ...schedule, lastTriggeredWeekKey: curWeek.weekKey },
        new Set(),
        () => true,
        mon1000,
    );
    assert.equal(noRepeat, null);

    const bundle = WeeklyDigestPlanner.buildSourceBundle({
        week: curWeek,
        sessionEntries: [
            { id: '1', text: '重复文本', copiedAt: sun2030 - 3600_000, category: '沟通与文档' },
            { id: '2', text: 'sk-proj-1234567890abcdef1234567890', copiedAt: sun2030 - 3600_000 },
        ],
        archivedEntries: [
            { id: '3', text: '重复文本', capturedAt: sun2030 - 7200_000, isPinned: false },
        ],
        snippets: [
            { id: '11111111-1111-4111-8111-111111111111', title: '本周模板', group: '工作', body: '正文', fields: [], isFavorite: false, updatedAt: new Date(sun2030 - 1000).toISOString() },
        ],
    });
    assert.equal(bundle.skippedSensitiveCount, 1);
    assert.equal(bundle.clipboardItemCount, 1);
    assert.equal(bundle.snippetItemCount, 1);
});

test('stores encrypt credentials via cipher, cap digests at 52, refuse corrupt writes, and support updatedAt + weeklyDigest action', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tcube-ai-stores-'));
    try {
        const cipher: SecretCipher = {
            encrypt: raw => Buffer.from(`enc:${raw}`, 'utf8').toString('base64'),
            decrypt: encoded => {
                const decoded = Buffer.from(encoded, 'base64').toString('utf8');
                if (!decoded.startsWith('enc:')) throw new Error('bad cipher');
                return decoded.slice(4);
            },
        };
        const credPath = join(dir, 'ai-credentials.json');
        const credStore = new AICredentialsStore(credPath, cipher);
        const profile = makeDefaultAIProfile('deepseek');
        await credStore.setAPIKey(profile.id, 'sk-win-secret-9876');
        const rawFile = await readFile(credPath, 'utf8');
        assert.ok(!rawFile.includes('sk-win-secret-9876'));
        assert.equal(await credStore.getAPIKey(profile.id), 'sk-win-secret-9876');
        assert.equal(await credStore.getMaskedKey(profile.id), '••••9876');

        const settingsStore = new AISettingsStore(join(dir, 'ai-settings.json'));
        await settingsStore.save({
            version: 1,
            activeProfileID: profile.id,
            profiles: [profile],
            clipboardArchiveEnabled: true,
            autoCategorizeEnabled: false,
            weeklyDigestSchedule: { mode: 'reminder', weekday: 1, hour: 20 },
            customTextActions: [],
            voiceControlEnabled: true,
            voiceAutoSubmitEnabled: false,
        });
        assert.equal((await settingsStore.load()).profiles.length, 1);

        const archiveStore = new ClipboardArchiveStore(join(dir, 'clipboard-archive.json'));
        const arc = new ClipboardArchive();
        arc.record({ text: 'hello', capturedAt: Date.now() });
        await archiveStore.save(arc.snapshot());
        assert.equal((await archiveStore.load()).length, 1);

        const digestStore = new WeeklyDigestStore(join(dir, 'weekly-digests.json'));
        for (let i = 0; i < 55; i++) {
            const rec: WeeklyDigestRecord = {
                id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
                weekKey: `2026-W${String(i + 1).padStart(2, '0')}`,
                weekStart: 1_700_000_000_000 + i * 7 * 86_400_000,
                weekEnd: 1_700_000_000_000 + (i + 1) * 7 * 86_400_000 - 1000,
                generatedAt: Date.now() + i,
                profileName: 'DeepSeek',
                model: 'deepseek-chat',
                clipboardItemCount: i,
                snippetItemCount: 0,
                skippedSensitiveCount: 0,
                summaryMarkdown: `## 本周概览\n第 ${i} 周`,
            };
            await digestStore.upsert(rec);
        }
        assert.equal((await digestStore.load()).length, 52);

        // Corrupt file protection
        await writeFile(credPath, '{broken');
        await assert.rejects(credStore.setAPIKey(profile.id, 'sk-next'));

        // Snippet updatedAt backward compat & weeklyDigest built-in action
        const validated = validateSnippetLibrary({
            version: 1,
            items: [{
                id: '11111111-1111-4111-8111-111111111111',
                title: 'With Timestamp',
                group: 'Work',
                body: 'hello',
                fields: [],
                isFavorite: false,
                updatedAt: '2026-12-06T12:00:00.000Z',
            }],
        });
        assert.equal(validated.items[0].updatedAt, '2026-12-06T12:00:00.000Z');
        assert.ok(BUILT_IN_ACTIONS.some(a => a.id === 'weeklyDigest'));
        assert.equal(builtInActionTarget('weeklyDigest').name, '每周汇总');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('sync keys, snippet metadata and group hints are protected', () => {
    const secret = 'tcube-123abc-de4567-123abc-abcd12';
    assert.ok(isSensitiveText(secret));
    const item = { id: 'one', body: 'safe', title: 'note', group: '', fields: [], isFavorite: false };
    assert.ok(isSensitiveSnippet({ ...item, title: secret }));
    assert.ok(isSensitiveSnippet({ ...item, group: secret }));
    assert.ok(isSensitiveSnippet({ ...item, fields: [{ id: 'two', label: secret, value: 'safe' }] }));
    assert.ok(!AIPromptBuilder.structuredSnippetRequest('safe', [secret]).systemPrompt.includes(secret));
    assert.ok(!AIPromptBuilder.snippetGroupRequest([item], [secret]).systemPrompt.includes(secret));
});
