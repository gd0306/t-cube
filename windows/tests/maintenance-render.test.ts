import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { defaultConfiguration } from '../src/core/configuration';

// Keep the actual settings subscription, page renderer and button handlers under test.
class View {
    children: View[] = [];
    textContent = '';
    dataset: Record<string, string> = {};
    disabled = false;
    onclick?: () => void;
    append(...nodes: View[]) { this.children.push(...nodes); }
    replaceChildren(...nodes: View[]) { this.children = nodes; }
    setAttribute() {}
    addEventListener() {}
    all(): View[] { return [this, ...this.children.flatMap(node => node.all())]; }
    querySelector(selector: string) {
        return selector === '[data-backup-busy]' ? this.all().find(node => node.hasAttribute('data-backup-busy')) : null;
    }
    hasAttribute(name: string) { return name === 'data-backup-busy' && 'backupBusy' in this.dataset; }
    click(label: string) {
        const button = this.all().find(node => node.textContent === label && node.onclick);
        assert.ok(button, label);
        if (!button.disabled) button.onclick!();
    }
}

test('restore keeps the confirmation view through state broadcasts, rejects competing clicks and recovers after errors', async t => {
    const content = new View();
    const initial = { configuration: defaultConfiguration() };
    let broadcast!: (state: typeof initial) => void;
    let restoring = false, reads = 0, attempts = 0;
    let finish!: () => void;
    const restored = new Promise<void>(resolve => { finish = resolve; });
    const bridge = {
        onSelectSettingsPage: (select: (page: string) => void) => select('maintenance'),
        onState: (listener: typeof broadcast) => { broadcast = listener; },
        onIcons() {}, onError() {}, onAIStateChanged() {},
        getAIState: async () => ({ settings: { customTextActions: [] } }),
        getSnapshot: async () => ({ state: initial, icons: {} }),
        getMaintenanceState: async () => {
            reads++;
            if (restoring) throw new Error('restore lock');
            return { backups: [], broken: [] };
        },
        previewImportBackup: async () => ({ token: 'selected', launcherCount: 1, contentCount: 0, name: 'backup' }),
        confirmImportBackup: async (token: string) => {
            assert.equal(token, 'selected');
            if (++attempts === 1) throw new Error('restore failed');
            restoring = true;
            broadcast({ configuration: { ...initial.configuration, scale: 1.1 } });
            await restored;
            restoring = false;
            return { status: 'restored' };
        },
    };
    const dom = {
        body: new View(), createElement: () => new View(), querySelectorAll: () => [],
        querySelector: (selector: string) => selector === '#content' ? content : selector === '.gacha-modal-backdrop' ? null : new View(),
    };
    Object.assign(globalThis, { document: dom, window: { tcube: bridge, addEventListener() {} } });
    t.after(() => {
        finish();
        Reflect.deleteProperty(globalThis, 'document');
        Reflect.deleteProperty(globalThis, 'window');
    });
    await import('../src/renderer/settings');
    await settle();
    assert.equal(reads, 1);
    content.click('导入备份…');
    await settle();
    content.click('确认替换并自动备份');
    await settle();
    assert.ok(content.all().some(node => node.textContent === 'restore failed'));
    content.click('确认替换并自动备份');
    assert.equal(attempts, 2);
    assert.equal(reads, 1, 'state notification must not query the locked host');
    content.click('重新扫描');
    assert.equal(reads, 1, 'ignore other actions while the host is restoring');
    finish();
    await settle();
    assert.ok(content.all().some(node => node.textContent === 'restored'));
    assert.equal(reads, 2, 'refresh exactly once on success');
    broadcast({ configuration: { ...initial.configuration, scale: 0.9 } });
    assert.equal(reads, 3, 'allow normal updates after completion');
});
