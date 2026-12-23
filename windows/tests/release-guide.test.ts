import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
    compareSemver,
    latestReleaseGuide,
    parseSemver,
    pendingReleaseGuide,
    RELEASE_GUIDE_CATALOG,
    ReleaseGuideStateStore,
} from '../src/core/release-guide';
import { FEATURE_ROLES } from '../src/main/feature-ipc';
import type { ReleaseGuideEntry } from '../src/shared/release-guide';

const SAMPLE_CATALOG: readonly ReleaseGuideEntry[] = [
    {
        version: '0.30.2',
        badge: '新功能向导',
        heading: '语音直达与剪贴板预测',
        pages: [
            {
                id: 'p1',
                icon: '🎙️',
                accentHex: '#2563EB',
                title: '语音直达',
                summary: '长按立方体说话。',
                tip: '试试说打开运维面',
            },
        ],
    },
    {
        version: '0.31.0',
        badge: '新功能向导',
        heading: '后续新功能',
        pages: [
            {
                id: 'p2',
                icon: '✨',
                accentHex: '#0D9488',
                title: '未来版本亮点',
                summary: '仅在 0.31.0 及以上出现。',
                tip: '提示',
            },
        ],
    },
];

test('parseSemver and compareSemver handle standard and v-prefixed versions', () => {
    assert.deepEqual(parseSemver('0.30.2'), [0, 30, 2]);
    assert.deepEqual(parseSemver('v1.2.10'), [1, 2, 10]);
    assert.equal(parseSemver('0.30.2-beta.1'), null);
    assert.equal(parseSemver('invalid'), null);
    assert.ok(compareSemver('0.30.2', '0.30.1') > 0);
    assert.ok(compareSemver('0.30.2', '0.30.10') < 0);
    assert.equal(compareSemver('0.30.2', 'v0.30.2'), 0);
});

test('latestReleaseGuide and pendingReleaseGuide show once per feature release and skip patch versions', () => {
    assert.equal(latestReleaseGuide('0.29.9', SAMPLE_CATALOG), null);
    assert.equal(latestReleaseGuide('0.30.2', SAMPLE_CATALOG)?.version, '0.30.2');
    assert.equal(latestReleaseGuide('0.30.5', SAMPLE_CATALOG)?.version, '0.30.2');
    assert.equal(latestReleaseGuide('0.31.0', SAMPLE_CATALOG)?.version, '0.31.0');

    // Fresh install or upgrade from older version -> shows 0.30.2
    assert.equal(pendingReleaseGuide('0.30.2', null, SAMPLE_CATALOG)?.version, '0.30.2');
    assert.equal(pendingReleaseGuide('0.30.2', '0.30.1', SAMPLE_CATALOG)?.version, '0.30.2');

    // Already seen 0.30.2 -> never repeats on 0.30.2 or bugfix patch 0.30.3
    assert.equal(pendingReleaseGuide('0.30.2', '0.30.2', SAMPLE_CATALOG), null);
    assert.equal(pendingReleaseGuide('0.30.3', '0.30.2', SAMPLE_CATALOG), null);

    // Upgrade to 0.31.0 -> shows 0.31.0 once
    assert.equal(pendingReleaseGuide('0.31.0', '0.30.2', SAMPLE_CATALOG)?.version, '0.31.0');
    assert.equal(pendingReleaseGuide('0.31.0', '0.31.0', SAMPLE_CATALOG), null);
});

test('default catalog ships 0.31.0 three-step voice guide with AI settings shortcut', () => {
    assert.ok(RELEASE_GUIDE_CATALOG.length >= 1);
    const guide = latestReleaseGuide('0.31.0');
    assert.ok(guide);
    assert.equal(guide.version, '0.31.0');
    assert.equal(guide.pages.length, 3);
    assert.equal(guide.pages[2]?.action, 'openAISettings');
});

test('ReleaseGuideStateStore persists lastSeenGuideVersion atomically and tolerates corrupt JSON', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tcube-release-guide-'));
    try {
        const filePath = path.join(dir, 'release-guide-state.json');
        const store = new ReleaseGuideStateStore(filePath);
        assert.equal(await store.loadLastSeenVersion(), null);

        await store.saveLastSeenVersion('0.30.2');
        assert.equal(await store.loadLastSeenVersion(), '0.30.2');

        await writeFile(filePath, '{corrupt', 'utf8');
        assert.equal(await store.loadLastSeenVersion(), null);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('FEATURE_ROLES isolates release-guide IPC permissions', () => {
    assert.deepEqual(FEATURE_ROLES.getReleaseGuide, ['release-guide', 'settings']);
    assert.deepEqual(FEATURE_ROLES.showReleaseGuide, ['settings']);
    assert.deepEqual(FEATURE_ROLES.completeReleaseGuide, ['release-guide']);
    assert.deepEqual(FEATURE_ROLES.triggerReleaseGuideAction, ['release-guide']);
});
