import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LoginStartupController, LoginPreferenceStore, type LoginItemAdapter } from '../src/main/login-startup';

function fixture(saved: boolean | null = null, blocked = false) {
    let preference = saved, registered = blocked, enabled = false;
    const changes: boolean[] = [];
    const adapter: LoginItemAdapter = { get: () => ({ registered, enabled, blocked }), set: value => { changes.push(value); registered = value; enabled = value; } };
    const store = { read: async () => preference, write: async (value: boolean) => { preference = value; } };
    return { adapter, store, changes, get preference() { return preference; } };
}
test('new install enables once and a persisted opt-out never re-enables on a later launch', async () => {
    const h = fixture(); const first = new LoginStartupController(h.adapter, h.store);
    await Promise.all([first.start(), first.start()]); assert.equal(first.enabled, true); assert.equal(h.preference, true); assert.deepEqual(h.changes, [true]);
    await first.setEnabled(false); assert.equal(first.enabled, false); assert.equal(h.preference, false);
    await new LoginStartupController(h.adapter, h.store).start(); assert.deepEqual(h.changes, [true, false]);
});
test('system-disabled items and already initialized preferences never get an automatic enable write', async () => {
    for (const saved of [null, true, false]) {
        const h = fixture(saved, true), controller = new LoginStartupController(h.adapter, h.store);
        await controller.start(); assert.equal(controller.enabled, false); assert.deepEqual(h.changes, []);
        await assert.rejects(controller.setEnabled(true), /系统/); assert.deepEqual(h.changes, []); assert.match(controller.status, /系统/);
    }
});
test('an OS registration failure is visible and is not retried at every startup', async () => {
    const h = fixture(); let calls = 0;
    h.adapter.set = () => { calls++; throw Error('owned OS denied'); };
    const controller = new LoginStartupController(h.adapter, h.store);
    await controller.start(); assert.equal(controller.enabled, false); assert.match(controller.status, /owned OS denied/);
    await new LoginStartupController(h.adapter, h.store).start(); assert.equal(calls, 1);
});
test('unreadable preferences never touch login items and corrupt bytes are preserved', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tcube-login-')), file = join(directory, 'login-startup.json');
    try {
        const store = new LoginPreferenceStore(file); assert.equal(await store.read(), null);
        await store.write(false); assert.equal(await new LoginPreferenceStore(file).read(), false);
        await writeFile(file, '{broken'); const corrupt = new LoginPreferenceStore(file), h = fixture();
        const controller = new LoginStartupController(h.adapter, corrupt); await controller.start();
        assert.deepEqual(h.changes, []); assert.match(controller.status, /设置/);
        await assert.rejects(controller.setEnabled(true)); assert.equal(await readFile(file, 'utf8'), '{broken');
    } finally { await rm(directory, { recursive: true, force: true }); }
});

test('interactive installer does not start or wait for Electron to render or save its options', async () => {
    const script = await readFile('assets/installer.nsh', 'utf8');
    const finish = script.slice(script.indexOf('!macro customFinishPage'));
    assert.doesNotMatch(finish, /ExecWait|tcube-installer-login|nsExec::/i);
    assert.match(finish, /MUI_FINISHPAGE_SHOWREADME_FUNCTION TCubeLaunchNow/);
    assert.match(finish, /!define TCUBE_PRODUCT_NAME "T-Cube Community"/);
    assert.match(finish, /!define TCUBE_DATA_DIR "T-Cube-Community"/);
    assert.match(finish, /!define TCUBE_LOGIN_ITEM "electron\.app\.T-Cube-Community"/);
    assert.match(finish, /开机自启 \$\{TCUBE_PRODUCT_NAME\}/);
    assert.match(finish, /立即启动 \$\{TCUBE_PRODUCT_NAME\}/);
    assert.doesNotMatch(finish.split('Function TCubeLaunchNow')[0], /ExecShell|^\s*Exec\s/m);
    assert.match(finish, /Function TCubeLaunchNow[\s\S]*ExecShellAsUser/);
    assert.match(finish, /WriteRegStr HKCU/);
    assert.match(finish, /DeleteRegValue HKCU/);
    assert.doesNotMatch(finish, /(?:WriteReg\w+|DeleteRegValue).*TCUBE_APPROVED/);
});

test('installer first-run marker preserves both choices without another registration request', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tcube-installer-'));
    try {
        const script = await readFile('assets/installer.nsh', 'utf8');
        const template = /FileWrite \$7 '([^']+)'/.exec(script)?.[1];
        assert.ok(template);
        for (const enabled of [false, true]) {
            const file = join(directory, 'login-startup.json');
            await writeFile(file, template.replace('$5', String(enabled)), 'ascii');
            const h = fixture();
            const store = new LoginPreferenceStore(file);
            const login = new LoginStartupController(h.adapter, store);
            await login.start();
            assert.equal(await store.read(), enabled);
            assert.deepEqual(h.changes, []);
        }
    } finally { await rm(directory, { recursive: true, force: true }); }
});

test('uninstall clears only its own matching Run entry and preserves upgrades', async () => {
    const script = await readFile('assets/installer.nsh', 'utf8');
    const uninstall = script.split('!macro customUnInstall')[1]?.split('!macroend')[0];
    assert.ok(uninstall);
    assert.ok(uninstall.includes('${IfNot} ${isUpdated}'));
    assert.ok(uninstall.includes('ReadRegStr $0 HKCU'));
    assert.ok(uninstall.includes('$INSTDIR\\${APP_EXECUTABLE_FILENAME}'));
    assert.equal(uninstall.match(/DeleteRegValue/g)?.length, 1);
    assert.ok(uninstall.includes('DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "${TCUBE_LOGIN_ITEM}"'));
    assert.doesNotMatch(uninstall, /StartupApproved|DeleteRegKey|RMDir/);
});
