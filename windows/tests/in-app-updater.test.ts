import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import http from 'node:http';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    PINNED_UPDATE_PUBLIC_KEY_B64,
    isNewerReleaseVersion,
    verifySignedUpdateManifest,
} from '../src/core/update-manifest';
import {
    SignedInAppUpdaterController,
    buildWindowsSilentInstallerLaunchSpec,
    isPerUserWindowsInstallDir,
} from '../src/main/in-app-updater';

function makeKeyPair() {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const spki = publicKey.export({ format: 'der', type: 'spki' });
    const rawPubB64 = Buffer.from(spki.subarray(spki.length - 32)).toString('base64');
    return { privateKey, rawPubB64 };
}

function makeSignedManifest(
    version: string,
    baseUrl: string,
    macBytes: Buffer,
    winBytes: Buffer,
    privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
): Buffer {
    const macName = `T-Cube-${version}-macos-arm64.dmg`;
    const winName = `T-Cube-${version}-windows-x64-setup.exe`;
    const payload = JSON.stringify({
        assets: {
            macos: {
                name: macName,
                sha256: createHash('sha256').update(macBytes).digest('hex'),
                size: macBytes.byteLength,
                url: `${baseUrl}${version}/${macName}`,
            },
            windows: {
                name: winName,
                sha256: createHash('sha256').update(winBytes).digest('hex'),
                size: winBytes.byteLength,
                url: `${baseUrl}${version}/${winName}`,
            },
        },
        publishedAt: '2026-12-21T06:00:00Z',
        schema: 1,
        version,
    });
    const sig = sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64');
    return Buffer.from(JSON.stringify({ payload, signature: sig }), 'utf8');
}

test('pinned Ed25519 public key is 32 bytes and version comparison works', () => {
    assert.equal(Buffer.from(PINNED_UPDATE_PUBLIC_KEY_B64, 'base64').byteLength, 32);
    assert.equal(isNewerReleaseVersion('0.29.0', '0.28.0'), true);
    assert.equal(isNewerReleaseVersion('0.28.0', '0.28.0'), false);
    assert.equal(isNewerReleaseVersion('0.27.9', '0.28.0'), false);
});

test('verifySignedUpdateManifest accepts valid signature and rejects tampering or wrong host', () => {
    const { privateKey, rawPubB64 } = makeKeyPair();
    const other = makeKeyPair();
    const base = 'https://download.gd306.cn/t-cube/';
    const raw = makeSignedManifest('0.29.0', base, Buffer.from('mac'), Buffer.from('win'), privateKey);

    const parsed = verifySignedUpdateManifest(raw, rawPubB64, base);
    assert.equal(parsed.version, '0.29.0');
    assert.equal(parsed.windows.name, 'T-Cube-0.29.0-windows-x64-setup.exe');

    assert.throws(() => verifySignedUpdateManifest(raw, other.rawPubB64, base), /Ed25519/);
    const tampered = Buffer.from(raw.toString('utf8').replace('0.29.0', '0.29.1'), 'utf8');
    assert.throws(() => verifySignedUpdateManifest(tampered, rawPubB64, base), /Ed25519/);

    const evilRaw = makeSignedManifest('0.29.0', 'https://evil.example/t-cube/', Buffer.from('mac'), Buffer.from('win'), privateKey);
    assert.throws(() => verifySignedUpdateManifest(evilRaw, rawPubB64, base), /元数据校验失败/);
});

test('SignedInAppUpdaterController downloads verified Windows installer and launches silent upgrade', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tcube-win-updater-'));
    const { privateKey, rawPubB64 } = makeKeyPair();
    const fakeInstaller = Buffer.from('T-Cube-Windows-NSIS-Installer-Binary-Payload-0.29.0');
    let serveCorrupt = false;
    let baseUrl = '';

    const server = http.createServer((req, res) => {
        if (req.url === '/t-cube/update-manifest.json') {
            const manifest = makeSignedManifest('0.29.0', baseUrl, Buffer.from('dmg'), fakeInstaller, privateKey);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(manifest);
            return;
        }
        if (req.url === '/t-cube/0.29.0/T-Cube-0.29.0-windows-x64-setup.exe') {
            res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
            res.end(serveCorrupt ? Buffer.from('CORRUPTED-PAYLOAD') : fakeInstaller);
            return;
        }
        res.writeHead(404);
        res.end();
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    baseUrl = `http://127.0.0.1:${addr.port}/t-cube/`;

    const launched: Array<{ installerPath: string; executablePath: string; pid: number }> = [];
    let quitCount = 0;

    try {
        // 1. Corrupt download must fail SHA-256 verification and never launch installer.
        serveCorrupt = true;
        const corruptController = new SignedInAppUpdaterController({
            platform: 'win32',
            packaged: true,
            version: '0.28.0',
            userDataDir: dir,
            executablePath: 'C:\\Apps\\T-Cube\\T-Cube.exe',
            manifestUrl: `${baseUrl}update-manifest.json`,
            allowedDownloadBaseUrl: baseUrl,
            publicKeyB64: rawPubB64,
            getLogin: () => true,
            setLogin: () => {},
            confirmDownload: async () => true,
            confirmInstall: async () => true,
            openUrl: async () => {},
            quitApp: () => { quitCount++; },
            launchInstaller: async (installerPath, executablePath, pid) => {
                launched.push({ installerPath, executablePath, pid });
            },
        });
        const badState = await corruptController.checkForUpdates();
        assert.equal(badState.updateReady, false);
        assert.equal(launched.length, 0);
        assert.equal(quitCount, 0);
        assert.match(badState.status, /校验失败/);
        corruptController.dispose();

        // 2. Valid download passes Ed25519 + SHA-256 and triggers silent installer + quit.
        serveCorrupt = false;
        const okController = new SignedInAppUpdaterController({
            platform: 'win32',
            packaged: true,
            version: '0.28.0',
            userDataDir: dir,
            executablePath: 'C:\\Apps\\T-Cube\\T-Cube.exe',
            manifestUrl: `${baseUrl}update-manifest.json`,
            allowedDownloadBaseUrl: baseUrl,
            publicKeyB64: rawPubB64,
            getLogin: () => true,
            setLogin: () => {},
            confirmDownload: async () => true,
            confirmInstall: async () => true,
            openUrl: async () => {},
            quitApp: () => { quitCount++; },
            launchInstaller: async (installerPath, executablePath, pid) => {
                launched.push({ installerPath, executablePath, pid });
            },
        });
        const goodState = await okController.checkForUpdates();
        assert.equal(goodState.updateReady, true);
        assert.equal(goodState.latestVersion, '0.29.0');
        assert.equal(launched.length, 1);
        assert.equal(launched[0].executablePath, 'C:\\Apps\\T-Cube\\T-Cube.exe');
        assert.equal(quitCount, 1);
        okController.dispose();
    } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
        await rm(dir, { recursive: true, force: true });
    }
});

test('Windows silent updater builds direct NSIS launch spec with zero shell scripts', () => {
    const env: NodeJS.ProcessEnv = {
        LOCALAPPDATA: 'C:\\Users\\张伟\\AppData\\Local',
        APPDATA: 'C:\\Users\\张伟\\AppData\\Roaming',
        USERPROFILE: 'C:\\Users\\张伟',
        ProgramFiles: 'C:\\Program Files',
        'ProgramFiles(x86)': 'C:\\Program Files (x86)',
        SystemRoot: 'C:\\Windows',
    };

    // 1. Standard per-user install without spaces: includes /currentuser and unquoted /D= last, no verbatim flag needed.
    const perUserSpec = buildWindowsSilentInstallerLaunchSpec(
        'C:\\Users\\张伟\\AppData\\Roaming\\T-Cube\\updates\\0.30.2\\T-Cube-0.30.2-windows-x64-setup.exe',
        'C:\\Users\\张伟\\AppData\\Local\\Programs\\T-Cube\\T-Cube.exe',
        env,
    );
    assert.equal(
        perUserSpec.command,
        'C:\\Users\\张伟\\AppData\\Roaming\\T-Cube\\updates\\0.30.2\\T-Cube-0.30.2-windows-x64-setup.exe',
    );
    assert.deepEqual(perUserSpec.args, [
        '--updated',
        '/S',
        '--force-run',
        '/currentuser',
        '/D=C:\\Users\\张伟\\AppData\\Local\\Programs\\T-Cube',
    ]);
    assert.equal(perUserSpec.windowsVerbatimArguments, false);
    assert.equal(perUserSpec.argv0, undefined);

    // 2. Per-user path WITH spaces: uses windowsVerbatimArguments + quoted argv0 so /D= stays unquoted for NSIS.
    const spacedEnv: NodeJS.ProcessEnv = {
        ...env,
        LOCALAPPDATA: 'C:\\Users\\Zhang Wei\\AppData\\Local',
        USERPROFILE: 'C:\\Users\\Zhang Wei',
    };
    const spacedSpec = buildWindowsSilentInstallerLaunchSpec(
        'C:\\Users\\Zhang Wei\\AppData\\Roaming\\T-Cube\\updates\\0.30.2\\T-Cube-0.30.2-windows-x64-setup.exe',
        'C:\\Users\\Zhang Wei\\AppData\\Local\\Programs\\T-Cube App\\T-Cube.exe',
        spacedEnv,
    );
    assert.equal(spacedSpec.windowsVerbatimArguments, true);
    assert.equal(
        spacedSpec.argv0,
        '"C:\\Users\\Zhang Wei\\AppData\\Roaming\\T-Cube\\updates\\0.30.2\\T-Cube-0.30.2-windows-x64-setup.exe"',
    );
    assert.deepEqual(spacedSpec.args, [
        '--updated',
        '/S',
        '--force-run',
        '/currentuser',
        '/D=C:\\Users\\Zhang Wei\\AppData\\Local\\Programs\\T-Cube App',
    ]);

    // 3. System-wide Program Files path: omits /currentuser so NSIS can elevate cleanly when required.
    assert.equal(isPerUserWindowsInstallDir('C:\\Program Files\\T-Cube', env), false);
    const machineSpec = buildWindowsSilentInstallerLaunchSpec(
        'C:\\Users\\张伟\\AppData\\Roaming\\T-Cube\\updates\\0.30.2\\T-Cube-0.30.2-windows-x64-setup.exe',
        'C:\\Program Files\\T-Cube\\T-Cube.exe',
        env,
    );
    assert.deepEqual(machineSpec.args, [
        '--updated',
        '/S',
        '--force-run',
        '/D=C:\\Program Files\\T-Cube',
    ]);
    assert.equal(machineSpec.windowsVerbatimArguments, true);
});

test('SignedInAppUpdaterController cleans up installed or older cached installers on startup', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tcube-win-updater-cleanup-'));
    const oldDir = join(dir, 'updates', '0.30.1');
    const sameDir = join(dir, 'updates', '0.30.2');
    const newerDir = join(dir, 'updates', '0.31.0');
    await mkdir(oldDir, { recursive: true });
    await mkdir(sameDir, { recursive: true });
    await mkdir(newerDir, { recursive: true });
    await writeFile(join(oldDir, 'old.exe'), 'old');
    await writeFile(join(sameDir, 'same.exe'), 'same');
    await writeFile(join(newerDir, 'newer.exe'), 'newer');

    const controller = new SignedInAppUpdaterController({
        platform: 'win32',
        packaged: true,
        version: '0.30.2',
        userDataDir: dir,
        executablePath: 'C:\\Apps\\T-Cube\\T-Cube.exe',
        getLogin: () => true,
        setLogin: () => {},
        confirmDownload: async () => false,
        confirmInstall: async () => false,
        openUrl: async () => {},
        quitApp: () => {},
    });

    try {
        await controller.start();
        // Give the fire-and-forget cleanup microtasks/I/O a moment to settle.
        await new Promise(resolve => setTimeout(resolve, 100));
        await assert.rejects(() => stat(oldDir));
        await assert.rejects(() => stat(sameDir));
        assert.ok((await stat(join(newerDir, 'newer.exe'))).isFile());
    } finally {
        controller.dispose();
        await rm(dir, { recursive: true, force: true });
    }
});
