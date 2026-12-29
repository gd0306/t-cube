import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
    COMMUNITY_APP_IDENTITY,
    OFFICIAL_APP_IDENTITY,
    resolveAppIdentity,
    resolveUserDataDirectory,
    isAllowedExtensionIpcChannel,
    isSafeExtensionRendererModule,
    HOST_API_VERSION,
    EXTENSION_API_VERSION,
    validateExtensionManifest,
    ExtensionHostRegistry,
    type HostExtensionModule,
    type ExtensionManifest,
} from '../src/shared/extension-host';
import { defaultConfiguration, normalizeConfiguration } from '../src/core/configuration';
import { ConfigurationStore } from '../src/core/store';
import { AICredentialsStore, type SecretCipher } from '../src/core/ai-stores';
import { ClipboardSyncSecretStore } from '../src/core/clipboard-sync-stores';
import { CHANNELS, registerIPC, type WindowRole } from '../src/main/ipc';
import { LauncherHost } from '../src/main/application';
import { LifecycleController } from '../src/main/lifecycle';

const testCipher: SecretCipher = {
    encrypt: plain => Buffer.from(plain, 'utf8').toString('base64'),
    decrypt: encoded => Buffer.from(encoded, 'base64').toString('utf8'),
};

test('community and official identities isolate appId, executableName, dataDir, loginItem, packaging, and updates', async () => {
    assert.equal(COMMUNITY_APP_IDENTITY.distribution, 'community');
    assert.equal(COMMUNITY_APP_IDENTITY.appName, 'T-Cube Community');
    assert.equal(COMMUNITY_APP_IDENTITY.appId, 'local.tcube.launcher.windows.community');
    assert.equal(COMMUNITY_APP_IDENTITY.executableName, 'T-Cube-Community');
    assert.equal(COMMUNITY_APP_IDENTITY.dataDirName, 'T-Cube-Community');
    assert.equal(COMMUNITY_APP_IDENTITY.loginItemName, 'electron.app.T-Cube-Community');
    assert.equal(COMMUNITY_APP_IDENTITY.officialUpdatesEnabled, false);
    assert.deepEqual(COMMUNITY_APP_IDENTITY.requiredFeatures, []);

    assert.equal(OFFICIAL_APP_IDENTITY.distribution, 'official');
    assert.equal(OFFICIAL_APP_IDENTITY.appName, 'T-Cube');
    assert.equal(OFFICIAL_APP_IDENTITY.appId, 'local.tcube.launcher.windows');
    assert.equal(OFFICIAL_APP_IDENTITY.executableName, 'T-Cube');
    assert.equal(OFFICIAL_APP_IDENTITY.dataDirName, 'T-Cube');
    assert.equal(OFFICIAL_APP_IDENTITY.loginItemName, 'electron.app.T-Cube');
    assert.equal(OFFICIAL_APP_IDENTITY.officialUpdatesEnabled, true);
    assert.deepEqual(OFFICIAL_APP_IDENTITY.requiredFeatures, ['collectibles', 'mascots']);

    assert.equal(resolveAppIdentity('community').appId, COMMUNITY_APP_IDENTITY.appId);
    assert.equal(resolveAppIdentity('official').appId, OFFICIAL_APP_IDENTITY.appId);

    const appData = 'C:\\Users\\Test\\AppData\\Roaming';
    const communityDataDir = resolveUserDataDirectory('win32', appData, undefined, COMMUNITY_APP_IDENTITY);
    const officialDataDir = resolveUserDataDirectory('win32', appData, undefined, OFFICIAL_APP_IDENTITY);
    assert.notEqual(communityDataDir, officialDataDir);
    assert.equal(communityDataDir, 'C:\\Users\\Test\\AppData\\Roaming\\T-Cube-Community');
    assert.equal(officialDataDir, 'C:\\Users\\Test\\AppData\\Roaming\\T-Cube');

    // Verify electron-builder.config.cjs isolates packaging outputs & uses schema-valid NSIS wrapper includes
    const require = createRequire(import.meta.url);
    const configPath = path.resolve(process.cwd(), 'electron-builder.config.cjs');
    const prevDist = process.env.TCUBE_DISTRIBUTION;
    try {
        delete process.env.TCUBE_DISTRIBUTION;
        delete require.cache[require.resolve(configPath)];
        const communityCfg = require(configPath);
        assert.equal(communityCfg.appId, 'local.tcube.launcher.windows.community');
        assert.equal(communityCfg.productName, 'T-Cube Community');
        assert.equal(communityCfg.executableName, 'T-Cube-Community');
        assert.equal(communityCfg.publish, null);
        assert.equal(communityCfg.directories.output, 'release/community');
        assert.equal(communityCfg.nsis.include, 'assets/installer-community.nsh');
        assert.equal(communityCfg.nsis.defines, undefined);
        assert.equal(communityCfg.beforePack, './scripts/verify-pack-dist.cjs');
        assert.deepEqual(communityCfg.files, [{ from: 'dist', to: 'dist', filter: ['**/*'] }, 'package.json']);

        process.env.TCUBE_DISTRIBUTION = 'official';
        delete require.cache[require.resolve(configPath)];
        assert.throws(() => require(configPath), /Private assembly required/);

        // Mixing channels or passing unsafe TCUBE_OUT_DIR MUST fail at config load and before any rm()
        const { resolveChannelOutDir } = require(path.resolve(process.cwd(), 'scripts/build-paths.cjs'));
        for (const badDir of ['dist', '..', '../outside', '/', 'src', 'assets', '/tmp/tcube-escape']) {
            assert.throws(() => resolveChannelOutDir(process.cwd(), 'official', badDir), /Refusing TCUBE_OUT_DIR/i);
        }
        for (const badDir of ['dist-official', '..', '/', 'src', 'tests']) {
            assert.throws(() => resolveChannelOutDir(process.cwd(), 'community', badDir), /Refusing TCUBE_OUT_DIR/i);
        }
        process.env.TCUBE_DISTRIBUTION = 'official';
        process.env.TCUBE_OUT_DIR = 'dist';
        delete require.cache[require.resolve(configPath)];
        assert.throws(() => require(configPath), /Refusing TCUBE_OUT_DIR/i);
        delete process.env.TCUBE_OUT_DIR;
    } finally {
        if (prevDist === undefined) delete process.env.TCUBE_DISTRIBUTION;
        else process.env.TCUBE_DISTRIBUTION = prevDist;
        delete require.cache[require.resolve(configPath)];
    }

    const commNsh = await readFile(path.resolve(process.cwd(), 'assets/installer-community.nsh'), 'utf8');
    assert.match(commNsh, /!define TCUBE_PRODUCT_NAME "T-Cube Community"/);
    assert.match(commNsh, /!define TCUBE_DATA_DIR "T-Cube-Community"/);
    assert.match(commNsh, /!define TCUBE_LOGIN_ITEM "electron\.app\.T-Cube-Community"/);
    assert.ok(commNsh.includes('!include "${BUILD_RESOURCES_DIR}\\installer.nsh"'));
    assert.ok(!commNsh.includes('/installer.nsh'));

    // Cross-channel artifact tamper & all 4 single-file entry mix cases MUST fail beforePack & post-mapping verification
    const {
        channelBanner,
        computeFileSha256,
        verifyBuildArtifact,
    } = require(path.resolve(process.cwd(), 'scripts/build-paths.cjs'));
    const beforePack = require(path.resolve(process.cwd(), 'scripts/verify-pack-dist.cjs'));
    const tamperRoot = await mkdtemp(path.join(tmpdir(), 'tcube-tamper-dist-'));
    try {
        await writeFile(
            path.join(tamperRoot, 'package.json'),
            JSON.stringify({ name: 't-cube-windows', version: '0.31.2', main: 'dist/main.cjs' }),
        );
        // A directory junction works without Windows Developer Mode.
        const { cp, symlink } = await import('node:fs/promises');
        await symlink(path.resolve('node_modules'), path.join(tamperRoot, 'node_modules'),
            process.platform === 'win32' ? 'junction' : 'dir');
        for (const item of ['electron-builder.config.cjs', 'scripts', 'assets']) {
            await cp(path.resolve(item), path.join(tamperRoot, item), { recursive: true });
        }

        const seedDist = async (channel: 'community' | 'official') => {
            const dir = path.join(tamperRoot, channel === 'official' ? 'dist-official' : 'dist');
            await mkdir(path.join(dir, 'renderer'), { recursive: true });
            const banner = channelBanner(channel);
            await writeFile(path.join(dir, 'main.cjs'), `${banner}\nmodule.exports = "${channel}-main";\n`);
            await writeFile(path.join(dir, 'preload.cjs'), `${banner}\nmodule.exports = "${channel}-preload";\n`);
            await writeFile(path.join(dir, 'renderer', 'settings.js'), `export const ch = "${channel}";\n`);
            const extMods: string[] = [];
            const fileDigests: Record<string, string> = {
                'main.cjs': computeFileSha256(path.join(dir, 'main.cjs')),
                'preload.cjs': computeFileSha256(path.join(dir, 'preload.cjs')),
                'renderer/settings.js': computeFileSha256(path.join(dir, 'renderer', 'settings.js')),
            };
            if (channel === 'official') {
                await writeFile(path.join(dir, 'renderer', 'sample-extension.js'), 'export function mountExtensionSection(){}\n');
                extMods.push('sample-extension.js');
                fileDigests['renderer/sample-extension.js'] = computeFileSha256(path.join(dir, 'renderer', 'sample-extension.js'));
            }
            await writeFile(
                path.join(dir, 'build-meta.json'),
                JSON.stringify({
                    schemaVersion: 1,
                    distribution: channel,
                    platform: 'windows',
                    hostApiVersion: 1,
                    extensionApiVersion: 1,
                    features: channel === 'official' ? ['collectibles', 'mascots'] : [],
                    sourcemap: channel === 'community',
                    entry: 'main.cjs',
                    extensionRendererModules: extMods,
                    fileDigests,
                }),
            );
            return dir;
        };

        const commDir = await seedDist('community');
        const offDir = await seedDist('official');

        // Clean builds pass both beforePack and post-mapping entry verification
        for (const channel of ['community', 'official'] as const) {
            await beforePack({ packager: { info: { projectDir: tamperRoot }, config: { extraMetadata: { tcubeDistribution: channel } } } });
            if (channel === 'official') {
                await assert.rejects(() => beforePack.verifyPackagedEntryAndChannel(tamperRoot, channel),
                    /Private assembly required/);
                continue;
            }
            const verified = await beforePack.verifyPackagedEntryAndChannel(tamperRoot, channel);
            assert.equal(verified.ok, true);
            assert.equal(verified.distribution, channel);
            assert.equal(verified.main, 'dist/main.cjs');
        }

        // All 4 single-file cross-channel swaps (main.cjs and preload.cjs in both directions) MUST fail BOTH checks
        const pairs: Array<['community' | 'official', string, string, 'main.cjs' | 'preload.cjs' | 'build-meta.json']> = [
            ['community', commDir, offDir, 'build-meta.json'],
            ['community', commDir, offDir, 'main.cjs'],
            ['community', commDir, offDir, 'preload.cjs'],
            ['official', offDir, commDir, 'build-meta.json'],
            ['official', offDir, commDir, 'main.cjs'],
            ['official', offDir, commDir, 'preload.cjs'],
        ];
        for (const [channel, targetDir, sourceDir, fileName] of pairs) {
            const targetPath = path.join(targetDir, fileName);
            const original = await readFile(targetPath);
            try {
                await writeFile(targetPath, await readFile(path.join(sourceDir, fileName)));
                assert.throws(() => verifyBuildArtifact(tamperRoot, channel), /mismatch|channel/i);
                await assert.rejects(
                    () => beforePack({ packager: { info: { projectDir: tamperRoot }, config: { extraMetadata: { tcubeDistribution: channel } } } }),
                    /mismatch|channel/i,
                );
                await assert.rejects(
                    () => beforePack.verifyPackagedEntryAndChannel(tamperRoot, channel),
                    /mismatch|channel/i,
                );
            } finally {
                await writeFile(targetPath, original);
            }
            // Restored artifact passes again
            if (channel === 'official') {
                await assert.rejects(() => beforePack.verifyPackagedEntryAndChannel(tamperRoot, channel),
                    /Private assembly required/);
                continue;
            }
            const restored = await beforePack.verifyPackagedEntryAndChannel(tamperRoot, channel);
            assert.equal(restored.ok, true);
        }

        // Tampering renderer/sample-extension.js in official dist MUST fail digest check
        const sampleExtPath = path.join(offDir, 'renderer', 'sample-extension.js');
        const origExt = await readFile(sampleExtPath);
        try {
            await writeFile(sampleExtPath, '// tampered\n');
            assert.throws(() => verifyBuildArtifact(tamperRoot, 'official'), /digest mismatch/i);
        } finally {
            await writeFile(sampleExtPath, origExt);
        }
    } finally {
        await rm(tamperRoot, { recursive: true, force: true });
    }
});

test('validateExtensionManifest and registry reject missing features, bad versions, and cross-distribution manifests', () => {
    const validCommunity: ExtensionManifest = {
        hostApiVersion: HOST_API_VERSION,
        extensionApiVersion: EXTENSION_API_VERSION,
        distribution: 'community',
        platform: 'windows',
        features: [],
    };
    assert.doesNotThrow(() => validateExtensionManifest(validCommunity, []));

    const validOfficial: ExtensionManifest = {
        hostApiVersion: HOST_API_VERSION,
        extensionApiVersion: EXTENSION_API_VERSION,
        distribution: 'official',
        platform: 'windows',
        features: ['collectibles', 'mascots'],
    };
    assert.doesNotThrow(() => validateExtensionManifest(validOfficial, ['collectibles', 'mascots']));

    // Official Windows registry MUST reject both a community manifest AND a macOS platform manifest
    const officialRegistry = new ExtensionHostRegistry(OFFICIAL_APP_IDENTITY);
    assert.throws(
        () => officialRegistry.validateManifest(validCommunity),
        /distribution mismatch/i,
    );
    officialRegistry.register({
        id: 'collectibles-only',
        feature: 'collectibles',
        apiVersion: EXTENSION_API_VERSION,
        settingsSections: [],
        ipcChannels: [],
        isRenderLayerActive: () => true,
        onPause: () => undefined,
        onDispose: () => undefined,
    });
    assert.throws(
        () => officialRegistry.validateManifest({ ...validOfficial, platform: 'macos', features: ['collectibles'] }),
        /platform mismatch/i,
    );
    assert.throws(
        () => officialRegistry.validateManifest({ ...validOfficial, platform: 'windows', features: ['collectibles'] }),
        /missing required feature/i,
    );

    // Safe rendererModule whitelist
    assert.equal(isSafeExtensionRendererModule('sample-extension.js'), true);
    assert.equal(isSafeExtensionRendererModule('../evil.js'), false);
    assert.equal(isSafeExtensionRendererModule('https://evil.example/a.js'), false);
    assert.equal(isSafeExtensionRendererModule('sub/dir.js'), false);

    // Missing required feature in official build MUST throw
    assert.throws(
        () => validateExtensionManifest(validOfficial, ['collectibles']),
        /missing required feature/i,
    );

    // Host or extension API mismatch MUST throw
    assert.throws(
        () => validateExtensionManifest({ ...validOfficial, hostApiVersion: HOST_API_VERSION + 1 }, ['collectibles', 'mascots']),
        /hostApiVersion/i,
    );
    assert.throws(
        () => validateExtensionManifest({ ...validOfficial, extensionApiVersion: EXTENSION_API_VERSION + 1 }, ['collectibles', 'mascots']),
        /extensionApiVersion/i,
    );

    // Community build declaring private features MUST throw
    assert.throws(
        () => validateExtensionManifest({ ...validCommunity, features: ['mascots'] }, ['mascots']),
        /community/i,
    );
});

test('ExtensionHostRegistry enforces strict channel namespace, real IPC role checks, and lifecycle hooks', async () => {
    const emptyHost = new ExtensionHostRegistry(COMMUNITY_APP_IDENTITY);
    assert.deepEqual(emptyHost.loadedFeatures(), []);
    assert.deepEqual(emptyHost.settingsSections(), []);
    assert.deepEqual(emptyHost.whitelistedIpcChannels(), []);
    assert.equal(emptyHost.hasActiveRenderLayer(), false);

    assert.equal(isAllowedExtensionIpcChannel('ext:collectibles:sample-ping'), true);
    assert.equal(isAllowedExtensionIpcChannel('ext:mascots:sample-ping'), true);
    assert.equal(isAllowedExtensionIpcChannel('unregistered:fixture'), false);
    assert.equal(isAllowedExtensionIpcChannel('tcube:quit'), false);

    let launched = 0;
    let paused = 0;
    let disposed = 0;
    const sample: HostExtensionModule = {
        id: 'sample-collectibles',
        feature: 'collectibles',
        apiVersion: EXTENSION_API_VERSION,
        settingsSections: [{ id: 'sample-panel', title: 'Sample Private Section' }],
        ipcChannels: ['ext:collectibles:sample-ping'],
        ipcHandlers: [
            {
                channel: 'ext:collectibles:sample-ping',
                allowedRoles: ['settings'],
                validate: payload => {
                    if (!payload || typeof payload !== 'object' || typeof (payload as { probe?: unknown }).probe !== 'string') {
                        throw new Error('Invalid request');
                    }
                    return payload;
                },
                handle: payload => ({ ok: true, echo: (payload as { probe: string }).probe }),
            },
        ],
        isRenderLayerActive: () => true,
        onLaunch: () => { launched++; },
        onPause: () => { paused++; },
        onDispose: () => { disposed++; },
    };
    const sampleMascot: HostExtensionModule = {
        id: 'sample-mascots',
        feature: 'mascots',
        apiVersion: EXTENSION_API_VERSION,
        settingsSections: [{ id: 'sample-mascot', title: 'Sample Mascot Section' }],
        ipcChannels: ['ext:mascots:sample-ping'],
        isRenderLayerActive: () => false,
        onLaunch: () => { launched++; },
        onPause: () => { paused++; },
        onDispose: () => { disposed++; },
    };

    const officialHost = new ExtensionHostRegistry(OFFICIAL_APP_IDENTITY);
    officialHost.register(sample);
    officialHost.register(sampleMascot);
    assert.deepEqual(officialHost.loadedFeatures(), ['collectibles', 'mascots']);
    assert.equal(officialHost.settingsSections().length, 2);
    assert.deepEqual(officialHost.whitelistedIpcChannels(), ['ext:collectibles:sample-ping', 'ext:mascots:sample-ping']);
    assert.equal(officialHost.hasActiveRenderLayer(), true);

    // Rejects unregistered/arbitrary channel names and cross-feature spoofing
    assert.throws(() => {
        officialHost.register({
            ...sample,
            id: 'evil-unregistered',
            ipcChannels: ['unregistered:fixture'],
            ipcHandlers: [],
        });
    }, /Invalid extension IPC channel/i);
    assert.throws(() => {
        officialHost.register({
            ...sample,
            id: 'evil-cross-feature',
            ipcChannels: ['ext:mascots:spoof'],
            ipcHandlers: [],
        });
    }, /Invalid extension IPC channel/i);
    assert.throws(() => {
        officialHost.register({
            ...sample,
            id: 'evil-remote',
            ipcChannels: ['https://evil.example/script.js'],
            ipcHandlers: [],
        });
    }, /Invalid extension IPC channel/i);

    // Real registerIPC allow/deny verification
    const ipcMap = new Map<string, (event: { sender: { id: number; mainFrame: unknown }; senderFrame: unknown }, payload?: unknown) => Promise<unknown>>();
    const mockIpc = {
        handle(channel: string, handler: (event: { sender: { id: number; mainFrame: unknown }; senderFrame: unknown }, payload?: unknown) => Promise<unknown>) {
            ipcMap.set(channel, handler);
        },
    };
    const roleMap = new Map<number, WindowRole>([[1, 'settings'], [2, 'widget']]);
    const stubHost = { reportError: () => undefined } as unknown as LauncherHost;
    registerIPC(mockIpc, stubHost, sender => roleMap.get(sender.id) ?? null, undefined, () => false, officialHost);

    const frame = { id: 'main' };
    const settingsEvt = { sender: { id: 1, mainFrame: frame }, senderFrame: frame };
    const widgetEvt = { sender: { id: 2, mainFrame: frame }, senderFrame: frame };
    const subframeEvt = { sender: { id: 1, mainFrame: frame }, senderFrame: { id: 'sub' } };

    const sections = await ipcMap.get(CHANNELS.getExtensionSections)!(settingsEvt, undefined);
    assert.equal((sections as unknown[]).length, 2);
    assert.deepEqual(
        await ipcMap.get('ext:collectibles:sample-ping')!(settingsEvt, { probe: 'ok' }),
        { ok: true, echo: 'ok' },
    );
    await assert.rejects(() => ipcMap.get('ext:collectibles:sample-ping')!(widgetEvt, { probe: 'no' }), /Not authorized/);
    await assert.rejects(() => ipcMap.get('ext:collectibles:sample-ping')!(subframeEvt, { probe: 'no' }), /Not authorized/);
    await assert.rejects(() => ipcMap.get('ext:collectibles:sample-ping')!(settingsEvt, { bad: 1 }), /Invalid request/);

    officialHost.broadcastLaunch();
    officialHost.broadcastVisibilityChanged(false);
    officialHost.broadcastPowerSavingChanged(true);
    officialHost.disposeAll();
    assert.equal(launched, 2);
    assert.equal(paused, 4);
    assert.equal(disposed, 2);
});

test('community LauncherHost and IPC disable extension channels and official updates with zero side effects', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tcube-win-community-p01-'));
    try {
        const officialDir = path.join(dir, 'T-Cube');
        const communityDir = path.join(dir, 'T-Cube-Community');
        await mkdir(officialDir, { recursive: true });
        await mkdir(communityDir, { recursive: true });
        const officialSentinel = path.join(officialDir, 'extension-state.json');
        const sentinelContent = '{"sentinel":"official-windows-untouched"}';
        await writeFile(officialSentinel, sentinelContent, 'utf8');

        const store = new ConfigurationStore(path.join(communityDir, 'configuration.json'));
        await store.load();
        const host = new LauncherHost(store, {
            platform: 'win32',
            cursor: () => ({ x: 0, y: 0 }),
            input: () => ({ available: true, controlHeld: false, primaryDown: false, secondaryDown: false }),
            screens: () => [{ x: 0, y: 0, width: 1920, height: 1080 }],
            setFrame: () => undefined,
            setVisible: () => undefined,
            openPath: async () => '',
            openExternal: async () => undefined,
            showSettings: () => undefined,
            showExpanded: () => undefined,
            closeExpanded: () => undefined,
            stateChanged: () => undefined,
            iconsChanged: () => undefined,
            error: () => undefined,
            validateTarget: async targetPath => ({ id: 'x', name: 'x', kind: 'file', path: targetPath }),
            chooseTarget: async () => [],
            quit: () => undefined,
            refreshIcons: async () => ({}),
        });


        const ipcMap = new Map<string, (event: { sender: { id: number; mainFrame: unknown }; senderFrame: unknown }, payload?: unknown) => Promise<unknown>>();
        registerIPC(
            { handle: (ch, fn) => { ipcMap.set(ch, fn); } },
            host,
            () => 'settings',
            undefined,
            () => false,
            new ExtensionHostRegistry(COMMUNITY_APP_IDENTITY),
        );
        const frame = { id: 'main' };
        const evt = { sender: { id: 1, mainFrame: frame }, senderFrame: frame };
        assert.deepEqual(await ipcMap.get(CHANNELS.getExtensionSections)!(evt, undefined), []);
        assert.equal([...ipcMap.keys()].some(key => key.startsWith("ext:")), false);
        assert.equal(await readFile(officialSentinel, 'utf8'), sentinelContent);
        await assert.rejects(readFile(path.join(communityDir, 'extension-state.json'), 'utf8'));

        // Community LifecycleController must never touch updater or enable automatic updates
        let updaterCalls = 0;
        const lifecycle = new LifecycleController({
            platform: 'win32',
            packaged: true,
            version: '0.21.0',
            publishers: ['Trusted Publisher'],
            officialUpdatesEnabled: false,
            getLogin: () => false,
            setLogin: () => undefined,
            readAutomaticUpdates: async () => true,
            writeAutomaticUpdates: async () => undefined,
            updater: () => {
                updaterCalls++;
                throw new Error('Must not be called in community');
            },
            confirmDownload: async () => false,
            confirmInstall: async () => false,
            openReleasePage: async () => undefined,
        });
        await lifecycle.start();
        const state = await lifecycle.checkForUpdates();
        assert.equal(state.updatesEnabled, false);
        assert.equal(state.automaticUpdates, false);
        assert.match(state.status, /开源基础版/);
        await assert.rejects(() => lifecycle.setAutomaticUpdates(true), /开源基础版/);
        assert.equal(updaterCalls, 0);
        lifecycle.dispose();
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('bidirectional dual-install orders keep configs, AI credentials, clipboard sync secrets, and official sentinels isolated', async () => {
    for (const order of ['official-then-community', 'community-then-official'] as const) {
        const appDataRoot = await mkdtemp(path.join(tmpdir(), `tcube-win-dual-${order}-`));
        try {
            const officialDir = resolveUserDataDirectory('win32', appDataRoot, undefined, OFFICIAL_APP_IDENTITY);
            const communityDir = resolveUserDataDirectory('win32', appDataRoot, undefined, COMMUNITY_APP_IDENTITY);
            assert.notEqual(officialDir, communityDir);

            const officialConfigStore = new ConfigurationStore(path.join(officialDir, 'configuration.json'));
            const communityConfigStore = new ConfigurationStore(path.join(communityDir, 'configuration.json'));
            const officialCreds = new AICredentialsStore(path.join(officialDir, 'ai-credentials.json'), testCipher);
            const communityCreds = new AICredentialsStore(path.join(communityDir, 'ai-credentials.json'), testCipher);
            const officialSync = new ClipboardSyncSecretStore(path.join(officialDir, 'clipboard-sync-secret.json'), testCipher);
            const communitySync = new ClipboardSyncSecretStore(path.join(communityDir, 'clipboard-sync-secret.json'), testCipher);
            const officialSentinel = path.join(officialDir, 'extension-state.json');
            const sentinelText = `{"sentinel":"${order}"}`;

            const officialSyncKey = `sync-official-key-0123456789-${order}`;
            const communitySyncKey = `sync-community-key-9876543210-${order}`;

            const seedOfficial = async () => {
                await mkdir(officialDir, { recursive: true });
                await officialConfigStore.load();
                await officialConfigStore.update(cfg => ({ ...cfg, scale: 1.25 }));
                await officialCreds.setAPIKey('profile-official', `sk-official-${order}`);
                await officialSync.setSyncKey(officialSyncKey);
                await writeFile(officialSentinel, sentinelText, 'utf8');
            };
            const seedCommunity = async () => {
                await mkdir(communityDir, { recursive: true });
                await communityConfigStore.load();
                await communityConfigStore.update(cfg => ({ ...cfg, scale: 0.85 }));
                await communityCreds.setAPIKey('profile-community', `sk-community-${order}`);
                await communitySync.setSyncKey(communitySyncKey);
            };

            if (order === 'official-then-community') {
                await seedOfficial();
                await seedCommunity();
            } else {
                await seedCommunity();
                await seedOfficial();
            }

            assert.equal(officialConfigStore.snapshot.scale, 1.25);
            assert.equal(communityConfigStore.snapshot.scale, 0.85);
            assert.equal(await officialCreds.getAPIKey('profile-official'), `sk-official-${order}`);
            assert.equal(await officialCreds.getAPIKey('profile-community'), undefined);
            assert.equal(await communityCreds.getAPIKey('profile-community'), `sk-community-${order}`);
            assert.equal(await communityCreds.getAPIKey('profile-official'), undefined);
            assert.equal(await officialSync.getSyncKey(), officialSyncKey);
            assert.equal(await communitySync.getSyncKey(), communitySyncKey);
            assert.equal(await readFile(officialSentinel, 'utf8'), sentinelText);

            // Manual import of official config (with mascotEnabled=false) into community:
            // preserves mascotEnabled losslessly, uses classic appearance, and never imports official secrets.
            const rawOfficial = JSON.parse(await readFile(path.join(officialDir, 'configuration.json'), 'utf8')) as Record<string, unknown>;
            const normalized = normalizeConfiguration({ ...defaultConfiguration(), ...rawOfficial, mascotEnabled: false });
            assert.equal(normalized.mascotEnabled, false);
            await communityConfigStore.update(() => normalized);
            const persisted = JSON.parse(await readFile(path.join(communityDir, 'configuration.json'), 'utf8')) as Record<string, unknown>;
            assert.equal(persisted.mascotEnabled, false);
            assert.equal(await communityCreds.getAPIKey('profile-official'), undefined);
            assert.equal(await communitySync.getSyncKey(), communitySyncKey);

            // Removing community data leaves official data intact
            await rm(communityDir, { recursive: true, force: true });
            assert.equal(await officialCreds.getAPIKey('profile-official'), `sk-official-${order}`);
            assert.equal(await officialSync.getSyncKey(), officialSyncKey);
            assert.equal(await readFile(officialSentinel, 'utf8'), sentinelText);
        } finally {
            await rm(appDataRoot, { recursive: true, force: true });
        }
    }
});

test('a clean community registry has no desktop work or IPC after every lifecycle signal', () => {
    const registry = new ExtensionHostRegistry(COMMUNITY_APP_IDENTITY);
    registry.broadcastLaunch();
    registry.broadcastVisibilityChanged(true);
    registry.broadcastPowerSavingChanged(false);
    registry.pauseAll();
    assert.deepEqual(registry.loadedFeatures(), []);
    assert.deepEqual(registry.whitelistedIpcChannels(), []);
    assert.deepEqual(registry.ipcHandlers(), []);
    assert.deepEqual(registry.settingsSections(), []);
    assert.equal(registry.hasActiveRenderLayer(), false);
    registry.disposeAll();
});
