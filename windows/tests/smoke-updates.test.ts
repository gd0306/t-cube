import assert from 'node:assert/strict';
import test from 'node:test';
import { verifySmokeUpdates } from '../scripts/smoke-updates';
import { LifecycleController } from '../src/main/lifecycle';
import type { LifecycleState } from '../src/shared/maintenance';

for (const packaged of [false, true]) {
    test('Windows smoke checks the running channel, packaged=' + packaged, async () => {
        const controller = new LifecycleController({
            platform: 'win32', packaged, publishers: [], officialUpdatesEnabled: false, version: '1',
            getLogin: () => true, setLogin: () => {}, readAutomaticUpdates: async () => true,
            writeAutomaticUpdates: async () => {}, updater: () => assert.fail('No update source'),
            confirmInstall: async () => false, confirmDownload: async () => false, openReleasePage: async () => {},
        });
        const community = await controller.getLifecycleState();
        const official: LifecycleState = { ...community, updateMode: 'in-app', checksSupported: packaged,
            automaticUpdates: packaged, updatesEnabled: packaged };
        assert.deepEqual(verifySmokeUpdates('community', packaged, community),
            { label: '自动检查已签名更新（默认关闭）', enabled: false });
        assert.deepEqual(verifySmokeUpdates('official', packaged, official),
            { label: '自动检查新版本（应用内更新）', enabled: packaged });
        assert.throws(() => verifySmokeUpdates('community', packaged, official));
        assert.throws(() => verifySmokeUpdates('official', packaged, community));
        assert.throws(() => verifySmokeUpdates(undefined, packaged, community));
        assert.throws(() => verifySmokeUpdates('community', packaged, { ...community, updatesEnabled: true }));
    });
}
