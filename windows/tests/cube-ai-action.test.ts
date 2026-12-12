import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { AI_LIMITS, type AIChatRequest, type AIChatResponse } from '../src/core/ai-core';
import { AICredentialsStore, AISettingsStore, ClipboardArchiveStore, WeeklyDigestStore, type SecretCipher } from '../src/core/ai-stores';
import { defaultConfiguration, replaceGroup } from '../src/core/configuration';
import { cubeAIActionPanelBounds } from '../src/core/cube-ai-layout';
import { SnippetStore } from '../src/core/snippet-store';
import { ConfigurationStore } from '../src/core/store';
import { AIAssistantService, SENSITIVE_CONFIRM_PREFIX, type AIChatTransport } from '../src/main/ai-service';
import { LauncherHost } from '../src/main/application';
import { ClipboardHistoryRecorder } from '../src/main/clipboard-history';
import { ContentLibraryService } from '../src/main/content-library';
import { FEATURE_ROLES } from '../src/main/feature-ipc';
import { IconCache } from '../src/main/icons';
import { validateTarget } from '../src/main/targets';
import { makeDefaultAIProfile, MAX_AI_CUSTOM_ACTIONS, type AIProviderProfile } from '../src/shared/ai-assistant';
import type { LauncherItem } from '../src/shared/contracts';
import {
    AI_ACTIONS,
    BUILT_IN_ACTIONS,
    AI_WORK_FACES,
    canonicalActionURI,
    customAIActionURI,
    isBatchLaunchableItem,
    matchAIActionTarget,
    type CubeAIActionTarget,
} from '../src/shared/shortcut-targets';

const fakeCipher: SecretCipher = {
    encrypt: plain => `ENC:${Buffer.from(plain, 'utf8').toString('base64')}`,
    decrypt: encoded => {
        if (!encoded.startsWith('ENC:')) throw new Error('decrypt failed');
        return Buffer.from(encoded.slice(4), 'base64').toString('utf8');
    },
};

function makeItem(name: string, itemPath: string, kind: LauncherItem['kind']): LauncherItem {
    return { id: crypto.randomUUID(), name, path: itemPath, kind };
}

test('AI action URI parsing, canonicalization, validation and batch-launch filtering', () => {
    assert.equal(BUILT_IN_ACTIONS.length, 4);
    assert.equal(AI_ACTIONS.length, 8);
    assert.deepEqual(AI_WORK_FACES.map(p => p.name), ['办公面', '运维面', '写作面', '沟通面']);

    for (const action of AI_ACTIONS) {
        const matched = matchAIActionTarget(action.uri);
        assert.ok(matched && matched.kind === 'builtIn');
        assert.equal(matched.actionId, action.id);
        assert.equal(matched.uri, action.uri);
        assert.equal(canonicalActionURI(action.uri), action.uri);
    }

    const customId = '11111111-2222-4333-8444-555555555555';
    const mixedCaseUri = `tcube-action:ai/custom/${customId.toUpperCase()}`;
    const canonicalCustom = customAIActionURI(customId);
    assert.equal(canonicalCustom, `tcube-action:ai/custom/${customId.toLowerCase()}`);
    assert.equal(canonicalActionURI(mixedCaseUri), canonicalCustom);
    const matchedCustom = matchAIActionTarget(mixedCaseUri);
    assert.ok(matchedCustom && matchedCustom.kind === 'custom');
    assert.equal(matchedCustom.customActionId, customId.toLowerCase());

    // Malformed / trailing garbage URIs must be rejected strictly
    for (const invalid of [
        'tcube-action:ai/translate/',
        'tcube-action:ai/translate?foo=1',
        'tcube-action:ai/translate#frag',
        'tcube-action:ai//translate',
        'tcube-action:ai/custom/',
        'tcube-action:ai/custom/has/slash',
        'tcube-action:ai/custom/bad id!',
        'tcube-action:ai/unknown',
        'https://example.com',
    ]) {
        assert.equal(matchAIActionTarget(invalid), null, `Expected rejection for ${invalid}`);
    }

    // Batch launch skips hideCube and all AI actions, while keeping websites and regular built-in actions
    const aiItem = makeItem('中英互译', 'tcube-action:ai/translate', 'action');
    const customAiItem = makeItem('群通报', canonicalCustom, 'action');
    const hideItem = makeItem('隐藏', 'tcube-action:hide-cube', 'action');
    const clipItem = makeItem('剪贴板历史', 'tcube-action:clipboard-history', 'action');
    const webItem = makeItem('Docs', 'https://example.invalid/', 'website');
    assert.equal(isBatchLaunchableItem(aiItem), false);
    assert.equal(isBatchLaunchableItem(customAiItem), false);
    assert.equal(isBatchLaunchableItem(hideItem), false);
    assert.equal(isBatchLaunchableItem(clipItem), true);
    assert.equal(isBatchLaunchableItem(webItem), true);
});

test('replaceGroup swaps face atomically and cubeAIActionPanelBounds clamps within work area', () => {
    const initial = defaultConfiguration();
    const updated = replaceGroup(initial, 'right', '沟通面', [
        makeItem('中英互译', 'tcube-action:ai/translate', 'action'),
        makeItem('润色改写', 'tcube-action:ai/polish', 'action'),
        makeItem('提取待办', 'tcube-action:ai/extract-actions', 'action'),
        makeItem('整理成模板', 'tcube-action:ai/capture-template', 'action'),
    ]);
    assert.equal(updated.groups.right.name, '沟通面');
    assert.equal(updated.groups.right.slots.filter(Boolean).length, 4);
    assert.deepEqual(updated.groups.front, initial.groups.front);

    const workArea = { x: 0, y: 0, width: 1920, height: 1080 };
    const panelSize = { width: 420, height: 460 };

    // Left-side cube -> panel opens to the right
    const rightSide = cubeAIActionPanelBounds({ x: 200, y: 300, width: 164, height: 164 }, workArea, panelSize);
    assert.equal(rightSide.x, 200 + 164 + 12);
    assert.equal(rightSide.width, 420);
    assert.equal(rightSide.height, 460);

    // Right-edge cube -> panel flips to the left
    const flippedLeft = cubeAIActionPanelBounds({ x: 1700, y: 300, width: 164, height: 164 }, workArea, panelSize);
    assert.equal(flippedLeft.x, 1700 - 12 - 420);

    // Bottom-edge cube -> vertically clamped inside workArea
    const clampedBottom = cubeAIActionPanelBounds({ x: 200, y: 950, width: 164, height: 164 }, workArea, panelSize);
    assert.ok(clampedBottom.y + clampedBottom.height <= workArea.y + workArea.height - 12);
    assert.ok(clampedBottom.y >= workArea.y + 12);
});

test('LauncherHost applies work face presets, pins custom AI actions, renders distinct SVGs, and skips AI slots in launchFace', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-cube-ai-host-'));
    try {
        const store = new ConfigurationStore(path.join(dir, 'configuration.json'));
        await store.load();
        const aiCalls: Array<{ target: CubeAIActionTarget; slotTitle: string }> = [];
        const openedExternal: string[] = [];
        const host = new LauncherHost(store, {
            platform: 'win32',
            cursor: () => ({ x: 180, y: 180 }),
            input: () => ({ available: true, controlHeld: false, primaryDown: false, secondaryDown: false }),
            screens: () => [{ x: 0, y: 0, width: 1920, height: 1080 }],
            setFrame: () => {},
            setVisible: () => {},
            openPath: async () => '',
            openExternal: async u => { openedExternal.push(u); },
            runAction: async () => {},
            runAIAction: async (target, slotTitle) => { aiCalls.push({ target, slotTitle }); },
            showSettings: () => {},
            showExpanded: () => {},
            closeExpanded: () => {},
            stateChanged: () => {},
            iconsChanged: () => {},
            error: () => {},
            validateTarget,
            chooseTarget: async () => [],
            quit: () => {},
            refreshIcons: config => new IconCache().forConfiguration(config),
        });

        const front = structuredClone(host.snapshot.state.configuration.groups.front);
        for (const preset of AI_WORK_FACES) {
            await host.applyWorkFace('back', preset.id);
            const group = host.snapshot.state.configuration.groups.back;
            assert.equal(group.name, preset.name);
            assert.equal(new Set(preset.actions).size, 4);
            assert.deepEqual(group.slots.map(s => s?.path), preset.actions.map(id => AI_ACTIONS.find(a => a.id === id)!.uri));
            assert.ok(group.slots.every(s => s && !isBatchLaunchableItem(s)));
            assert.deepEqual(host.snapshot.state.configuration.groups.front, front);
        }
        await assert.rejects(host.applyWorkFace('back', 'unknown' as never));
        assert.equal(host.snapshot.state.configuration.groups.back.name, '沟通面');

        // Pin custom AI action to an empty face
        const customUri = customAIActionURI('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
        await host.pinAIAction({ face: 'top', actionUri: customUri.toLowerCase(), name: '故障通报' });
        assert.equal(host.snapshot.state.configuration.groups.top.slots[0]?.path, customUri);
        assert.equal(host.snapshot.state.configuration.groups.top.slots[0]?.name, '故障通报');

        // Duplicate pin on same face must reject
        await assert.rejects(() => host.pinAIAction({ face: 'top', actionUri: customUri, name: '故障通报' }));

        // Full face must reject
        await assert.rejects(() => host.pinAIAction({ face: 'back', actionUri: customUri, name: '故障通报' }));

        // Distinct SVG icons for all 4 communication preset slots + custom AI action
        const icons = await new IconCache().forConfiguration(host.snapshot.state.configuration);
        const backIcons = host.snapshot.state.configuration.groups.back.slots.map(s => icons[s!.id]);
        assert.equal(new Set(backIcons).size, 4);
        for (const icon of backIcons) assert.ok(icon?.startsWith('data:image/svg+xml;charset=utf-8,'));
        const customSlot = host.snapshot.state.configuration.groups.top.slots[0]!;
        assert.ok(icons[customSlot.id]?.startsWith('data:image/svg+xml;charset=utf-8,'));

        // Clicking an AI slot dispatches to runAIAction with slotTitle
        await host.launch({ face: 'back', slot: 0 });
        await host.launch({ face: 'top', slot: 0 });
        assert.equal(aiCalls.length, 2);
        assert.equal(aiCalls[0].target.kind, 'builtIn');
        assert.equal(aiCalls[0].slotTitle, '中英互译');
        assert.equal(aiCalls[1].target.kind, 'custom');
        assert.equal(aiCalls[1].slotTitle, '故障通报');

        // launchFace skips AI slots and only launches non-AI websites/apps
        await host.addURLTarget({ face: 'top', slot: 1, kind: 'website', name: 'SiteA', url: 'https://example.invalid/a' });
        await host.addURLTarget({ face: 'top', slot: 2, kind: 'website', name: 'SiteB', url: 'https://example.invalid/b' });
        await host.launchFace('top');
        assert.equal(aiCalls.length, 2);
        assert.deepEqual(openedExternal, ['https://example.invalid/a', 'https://example.invalid/b']);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('AIAssistantService runDirectAITextAction enforces sensitive guard, 12k truncation, case-insensitive custom ID, and 20 custom action cap', async () => {
    assert.equal(AI_LIMITS.maxCustomActions, 20);
    assert.equal(MAX_AI_CUSTOM_ACTIONS, 20);

    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-cube-ai-svc-'));
    try {
        const sent: Array<{ profile: AIProviderProfile; request: AIChatRequest }> = [];
        const transport: AIChatTransport = {
            async send(profile, _apiKey, request): Promise<AIChatResponse> {
                sent.push({ profile, request });
                return { text: `OUT:${request.userPrompt.length}`, model: profile.model };
            },
        };
        const recorder = new ClipboardHistoryRecorder(
            { sequence: () => 1, read: async () => null },
            () => {},
            () => () => {},
        );
        const service = new AIAssistantService({
            settingsStore: new AISettingsStore(path.join(dir, 'ai-settings.json')),
            credentialsStore: new AICredentialsStore(path.join(dir, 'ai-credentials.json'), fakeCipher),
            archiveStore: new ClipboardArchiveStore(path.join(dir, 'clipboard-archive.json')),
            digestStore: new WeeklyDigestStore(path.join(dir, 'weekly-digests.json')),
            clipboardHistory: recorder,
            library: new ContentLibraryService(new SnippetStore(path.join(dir, 'content-library.json'))),
            transport,
            scheduleInterval: () => () => {},
        });
        await service.start();
        const profile = makeDefaultAIProfile('deepseek', '00000000-0000-4000-8000-000000000001');
        await service.saveProfile({ profile, newAPIKey: 'sk-test-secret-key' });

        // Sensitive text requires explicit confirmation
        await assert.rejects(
            () => service.runDirectAITextAction({ text: 'my token is ghp_1234567890abcdefghij1234567890abcd', builtInAction: 'translate' }),
            err => err instanceof Error && err.message.startsWith(SENSITIVE_CONFIRM_PREFIX),
        );
        const confirmed = await service.runDirectAITextAction({
            text: 'my token is ghp_1234567890abcdefghij1234567890abcd',
            builtInAction: 'translate',
            confirmedSensitive: true,
        });
        assert.ok(confirmed.output.startsWith('OUT:'));

        // Input longer than 12,000 chars is capped cleanly
        const huge = 'A'.repeat(20_000);
        await service.runDirectAITextAction({ text: huge, builtInAction: 'summarize' });
        const lastSent = sent[sent.length - 1];
        assert.ok(lastSent.request.userPrompt.length <= AI_LIMITS.maxCubeSourceChars + 500);

        // Save 20 custom actions (should succeed), 21st should fail
        const firstCustomId = '11111111-2222-4333-8444-000000000001';
        await service.saveCustomAction({ id: firstCustomId, title: '通报', instruction: '改成群通报' });
        for (let i = 2; i <= 20; i++) {
            await service.saveCustomAction({
                id: `11111111-2222-4333-8444-${String(i).padStart(12, '0')}`,
                title: `指令 ${i}`,
                instruction: `执行 ${i}`,
            });
        }
        await assert.rejects(() => service.saveCustomAction({
            id: '11111111-2222-4333-8444-000000000021',
            title: '超限',
            instruction: '不能保存',
        }));

        // Case-insensitive UUID match for custom action
        const customRes = await service.runDirectAITextAction({
            text: '服务恢复正常',
            customActionId: firstCustomId.toUpperCase(),
        });
        assert.ok(customRes.output.startsWith('OUT:'));

        // Missing custom action returns clear error
        await assert.rejects(
            () => service.runDirectAITextAction({ text: 'hello', customActionId: '99999999-9999-4999-8999-999999999999' }),
            /不存在或已删除/,
        );

        service.dispose();
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('FEATURE_ROLES authorizes cube-ai strictly to cube-ai operations and blocks settings mutations', () => {
    for (const op of [
        'readCubeAIClipboard',
        'runDirectAITextAction',
        'useCubeAIText',
        'dismissCubeAI',
        'saveCubeAITemplate',
        'openCubeAIDraftInLibrary',
    ] as const) {
        assert.deepEqual(FEATURE_ROLES[op], ['cube-ai']);
    }
    assert.ok(FEATURE_ROLES.generateStructuredSnippet?.includes('cube-ai'));
    assert.ok(FEATURE_ROLES.openAISettings?.includes('cube-ai'));
    assert.ok(FEATURE_ROLES.getAIState?.includes('cube-ai'));
    assert.equal(FEATURE_ROLES.saveAIProfile?.includes('cube-ai'), false);
    assert.equal(FEATURE_ROLES.deleteAIProfile?.includes('cube-ai'), false);
});

test('AI card uses free vertical space on a portrait secondary display and stays inside compact work areas', () => {
    const portrait = { x: -720, y: -180, width: 720, height: 1180 };
    for (const y of [-140, 800]) {
        const cube = { x: -442, y, width: 164, height: 164 };
        const card = cubeAIActionPanelBounds(cube, portrait);
        assert.ok(card.y + card.height <= cube.y || card.y >= cube.y + cube.height);
        assert.ok(card.y >= -180 && card.y + card.height <= 1000);
        assert.ok(card.x >= -720 && card.x + card.width <= 0);
        assert.equal(card.width, 420);
        assert.equal(card.height, 460);
    }
    const compact = { x: -320, y: -300, width: 320, height: 300 };
    const card = cubeAIActionPanelBounds({ x: -200, y: -100, width: 64, height: 64 }, compact);
    assert.ok(card.x >= -320 && card.x + card.width <= 0);
    assert.ok(card.y >= -300 && card.y + card.height <= 0);
});
