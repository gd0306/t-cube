import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ClipboardHistory } from '../src/core/clipboard-history';
import { ConfigurationArchiveStore } from '../src/core/configuration-archive';
import { defaultConfiguration, moveTargetToFace, normalizeConfiguration, renameTarget } from '../src/core/configuration';
import { ControlHoldGesture } from '../src/core/control-hold';
import { SNIPPET_LIMITS } from '../src/core/snippet-library';
import { SnippetStore } from '../src/core/snippet-store';
import { ConfigurationStore } from '../src/core/store';
import { LauncherHost } from '../src/main/application';
import { ContentLibraryService } from '../src/main/content-library';
import { IconCache } from '../src/main/icons';
import { validateTarget } from '../src/main/targets';
import { BUILT_IN_ACTIONS, type BuiltInActionId } from '../src/shared/shortcut-targets';

test('quick clipboard CSS fills window edge-to-edge without outer white border padding', async () => {
    const css = await readFile(path.resolve('src/renderer/clipboard-quick.css'), 'utf8');
    assert.match(css, /html,body\{[^}]*padding:0/);
    assert.match(css, /\.quick-panel\{[^}]*height:100%/);
    assert.match(css, /\.quick-search\{/);
});

test('built-in actions validate, render distinct SVG icons, and dispatch through LauncherHost', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-win-parity-'));
    try {
        const store = new ConfigurationStore(path.join(dir, 'configuration.json'));
        await store.load();
        const actions: BuiltInActionId[] = [];
        const opened: string[] = [];
        const host = new LauncherHost(store, {
            platform: 'win32',
            cursor: () => ({ x: 180, y: 180 }),
            input: () => ({ available: true, controlHeld: false, primaryDown: false, secondaryDown: false }),
            screens: () => [{ x: 0, y: 0, width: 1920, height: 1080 }],
            setFrame: () => {},
            setVisible: () => {},
            openPath: async p => { opened.push(p); return ''; },
            openExternal: async u => { opened.push(u); },
            runAction: async id => { actions.push(id); },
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
        await host.addURLTarget({ face: 'front', slot: 0, kind: 'action', actionId: 'clipboardHistory' });
        await host.addURLTarget({ face: 'front', slot: 1, kind: 'action', actionId: 'hideCube' });
        await host.addURLTarget({ face: 'front', slot: 2, kind: 'website', name: 'Docs', url: 'https://example.invalid/' });
        const icons = await new IconCache().forConfiguration(host.snapshot.state.configuration);
        const item0 = host.snapshot.state.configuration.groups.front.slots[0]!;
        const item1 = host.snapshot.state.configuration.groups.front.slots[1]!;
        assert.equal(BUILT_IN_ACTIONS.length, 4);
        assert.match(icons[item0.id], /^data:image\/svg\+xml/);
        assert.notEqual(icons[item0.id], icons[item1.id]);

        // launchFace launches non-hideCube items in order and skips hideCube
        const launched = await host.launchFace('front');
        assert.equal(launched, 2);
        assert.deepEqual(actions, ['clipboardHistory']);
        assert.deepEqual(opened, ['https://example.invalid/']);

        // Single launch of hideCube still dispatches normally
        await host.launch({ face: 'front', slot: 1 });
        assert.deepEqual(actions, ['clipboardHistory', 'hideCube']);

        // hoverPointer works for non-website targets too (remove website and check!)
        await host.removeTarget({ face: 'front', slot: 2 });
        const config = host.snapshot.state.configuration;
        config.hover.isEnabled = true;
        config.hover.delaySeconds = 0;
        await host.applyConfiguration(config);
        host.poll(1);
        assert.ok(host.snapshot.state.hoverPointer !== null);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('renameTarget and moveTargetToFace preserve items and reject full destinations', () => {
    let config = defaultConfiguration();
    config.groups.front.slots[0] = { id: 'a', path: 'https://example.com', name: 'Old', kind: 'website' };
    config = renameTarget(config, 'front', 0, 'New Name');
    assert.equal(config.groups.front.slots[0]?.name, 'New Name');

    config = moveTargetToFace(config, 'front', 0, 'right');
    assert.equal(config.groups.front.slots[0], null);
    assert.equal(config.groups.right.slots[0]?.name, 'New Name');

    // Fill back face and ensure moveTargetToFace rejects cleanly
    for (let i = 0; i < 4; i++) {
        config.groups.back.slots[i] = { id: `b${i}`, path: `https://example.com/${i}`, name: `B${i}`, kind: 'website' };
    }
    assert.throws(() => moveTargetToFace(config, 'right', 0, 'back'), /目标面已满/);

    // Optional summon/controlHold fields normalize cleanly
    const normalized = normalizeConfiguration({ ...config, summonShortcutEnabled: false, summonNearPointer: true, controlHoldDuration: 1.5 });
    assert.equal(normalized.summonShortcutEnabled, false);
    assert.equal(normalized.summonNearPointer, true);
    assert.equal(normalized.controlHoldDuration, 1.5);
});

test('ControlHoldGesture respects configurable duration', () => {
    const gesture = new ControlHoldGesture();
    gesture.setDurationSeconds(1.5);
    assert.equal(gesture.update({ available: true, controlHeld: false, interrupted: false }, 0), false);
    assert.equal(gesture.update({ available: true, controlHeld: true, interrupted: false }, 100), false);
    assert.equal(gesture.update({ available: true, controlHeld: true, interrupted: false }, 1100), false);
    assert.equal(gesture.update({ available: true, controlHeld: true, interrupted: false }, 1600), true);
});

test('ClipboardHistory pinning sorts pinned entries first and protects them from LRU eviction', () => {
    const history = new ClipboardHistory();
    history.add('first');
    const pinnedId = history.snapshot()[0].id;
    assert.equal(history.togglePin(pinnedId), true);
    for (let i = 0; i < 105; i++) history.add(`item-${i}`);
    const snap = history.snapshot();
    assert.equal(snap.length, 100);
    assert.equal(snap[0].id, pinnedId);
    assert.equal(snap[0].pinned, true);
    assert.equal(history.togglePin(pinnedId), false);
    assert.equal(history.snapshot().find(e => e.id === pinnedId)?.pinned, undefined);
});

test('ContentLibraryService merge preserves local entries and rekeys colliding field IDs', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-win-lib-'));
    try {
        const service = new ContentLibraryService(new SnippetStore(path.join(dir, 'content-library.json')));
        const field = { id: '00000000-0000-4000-8000-000000000010', label: 'Field', value: 'Value' };
        const local = { id: '00000000-0000-4000-8000-00000000000a', title: 'Local', group: 'Work', body: 'Hello', fields: [field], isFavorite: false };
        await service.save(local);
        const incoming = {
            version: 1,
            items: [
                { ...local, id: local.id.toUpperCase(), title: 'Older export', fields: [] },
                { id: '00000000-0000-4000-8000-000000000002', title: 'Imported', group: 'New', body: 'World', fields: [field], isFavorite: false },
            ],
        };
        const merged = await service.importLibrary(incoming, 'merge');
        assert.equal(merged.added, 1);
        assert.equal(merged.skipped, 1);
        assert.equal(merged.library.items.length, 2);
        assert.deepEqual(merged.library.items[0], local);
        assert.notEqual(merged.library.items[1].fields[0].id, field.id);
        assert.equal(merged.library.items[1].fields[0].value, field.value);

        const replaced = await service.importLibrary({ version: 1, items: [incoming.items[1]] }, 'replace');
        assert.equal(replaced.added, 1);
        assert.equal(replaced.library.items.length, 1);
        assert.equal(replaced.library.items[0].title, 'Imported');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('restore keeps its recovery snapshot even after clock rollback', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-win-restore-clock-'));
    try {
        const config = path.join(dir, 'configuration.json'), library = path.join(dir, 'content-library.json');
        const store = new ConfigurationArchiveStore(config, library);
        const entry = { id: '00000000-0000-4000-8000-000000000001', title: 'Original', group: '', body: 'Original', fields: [], isFavorite: false };
        await new SnippetStore(library).save({ version: 1, items: [entry] });
        const archived = await store.currentArchive();
        await mkdir(store.backupsPath);
        for (let index = 0; index < ConfigurationArchiveStore.defaultRetentionLimit; index++) {
            const suffix = String(index).padStart(8, '0');
            await writeFile(path.join(store.backupsPath, `T-Cube-2099-01-01T00-00-00.000Z-${suffix}.json`), JSON.stringify(archived));
        }
        const manualPath = path.join(store.backupsPath, 'manual.json');
        await store.export(manualPath);
        const incoming = { ...archived, contentLibrary: { version: 1 as const, items: [] } };

        const failing = new ConfigurationArchiveStore(config, library, { beforeWrite: async target => {
            if (target === library) throw new Error('fake error');
        }});
        await assert.rejects(failing.restore(incoming), /fake error/);
        assert.deepEqual((await new SnippetStore(library).load()).items, [entry]);
        assert.equal((await store.backups()).length, ConfigurationArchiveStore.defaultRetentionLimit + 2);

        const backup = await store.restore(incoming);
        assert.deepEqual(JSON.parse(await readFile(backup, 'utf8')).contentLibrary.items, [entry]);
        assert.deepEqual((await new SnippetStore(library).load()).items, []);
        const manualBackup = await store.makeBackup();
        assert.deepEqual(JSON.parse(await readFile(manualBackup, 'utf8')).contentLibrary.items, []);
        assert.ok((await store.backups()).includes(manualPath));
        assert.equal((await store.backups()).length, ConfigurationArchiveStore.defaultRetentionLimit + 1);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the Windows store reopens a compact portable library at the file limit', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-win-max-library-'));
    try {
        const store = new SnippetStore(path.join(dir, 'content-library.json'));
        const library = { version: 1 as const, items: Array.from({ length: 32 }, (_, index) => ({
            id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, title: `Item ${index}`,
            group: '', body: 'a'.repeat(250_000), fields: [], isFavorite: false,
        })) };
        let remaining = SNIPPET_LIMITS.payload - Buffer.byteLength(JSON.stringify(library));
        for (const item of library.items) {
            const fill = Math.min(SNIPPET_LIMITS.text - item.body.length, remaining);
            item.body += 'a'.repeat(fill);
            remaining -= fill;
        }
        assert.equal(remaining, 0);
        await store.save(library);
        assert.equal((await readFile(store.filePath)).byteLength, SNIPPET_LIMITS.payload);
        assert.equal((await new SnippetStore(store.filePath).load()).items.length, library.items.length);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('ConfigurationArchiveStore enforces rolling 10-backup retention and path-confined deletion', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-win-bak-'));
    try {
        const store = new ConfigurationArchiveStore(path.join(dir, 'configuration.json'), path.join(dir, 'content-library.json'));
        for (let i = 0; i < 12; i++) await store.makeBackup();
        const backups = await store.backups();
        assert.equal(backups.length, 10);

        await store.deleteBackup(backups[0]);
        assert.equal((await store.backups()).length, 9);

        const outside = path.join(dir, 'outside.json');
        await writeFile(outside, '{}', 'utf8');
        await assert.rejects(store.deleteBackup(outside), /本地备份目录/);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('ConfigurationArchiveStore pruning preserves manual exports placed in Backups folder', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-win-manual-bak-'));
    try {
        const store = new ConfigurationArchiveStore(path.join(dir, 'configuration.json'), path.join(dir, 'content-library.json'));
        await mkdir(store.backupsPath, { recursive: true });
        const manualOlderName = path.join(store.backupsPath, '2020-manual-export.json');
        const manualDefaultName = path.join(store.backupsPath, 'T-Cube-backup.json');
        await store.export(manualOlderName);
        await store.export(manualDefaultName);

        for (let i = 0; i < 12; i++) await store.makeBackup();

        const all = await store.backups();
        const names = all.map(filePath => path.basename(filePath));
        assert.ok(names.includes('2020-manual-export.json'));
        assert.ok(names.includes('T-Cube-backup.json'));
        assert.equal(all.length, ConfigurationArchiveStore.defaultRetentionLimit + 2);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('expanded face uses static per-tile labels without reflowing hover caption bar', async () => {
    const html = await readFile(path.resolve('src/renderer/expanded.html'), 'utf8');
    const css = await readFile(path.resolve('src/renderer/expanded.css'), 'utf8');
    const ts = await readFile(path.resolve('src/renderer/expanded.ts'), 'utf8');
    assert.doesNotMatch(html, /hover-caption/);
    assert.doesNotMatch(css, /\.hover-caption/);
    assert.match(css, /\.item-label\s*\{/);
    assert.match(ts, /renderedKey/);
    assert.match(ts, /item-label/);
});

test('settings group slots collapse target pickers into a compact dropdown menu', async () => {
    const ts = await readFile(path.resolve('src/renderer/settings.ts'), 'utf8');
    const css = await readFile(path.resolve('src/renderer/settings.css'), 'utf8');
    assert.match(ts, /function openSlotMenu\(/);
    assert.match(ts, /slot-menu-trigger/);
    assert.match(ts, /role',\s*'menuitem'/);
    assert.match(css, /\.slot-menu\s*\{/);
});
