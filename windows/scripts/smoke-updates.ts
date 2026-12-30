import assert from 'node:assert/strict';
import type { LifecycleState } from '../src/shared/maintenance';

export function verifySmokeUpdates(channel: unknown, installedWindows: boolean, state: LifecycleState) {
    assert.ok(channel === 'community' || channel === 'official', 'Invalid build-meta.json distribution');
    const official = channel === 'official';
    const enabled = official && installedWindows;
    assert.equal(state.updateMode, official ? 'in-app' : undefined);
    assert.equal(state.updatesEnabled, enabled);
    assert.equal(state.checksSupported, official ? enabled : undefined);
    assert.equal(state.automaticUpdates, enabled);
    assert.equal(state.updateReady, false);
    return {
        label: official ? '自动检查新版本（应用内更新）' : '自动检查已签名更新（默认关闭）',
        enabled,
    };
}
