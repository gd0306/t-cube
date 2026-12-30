import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WINDOWS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('install.ps1 copies sherpa-onnx-node and Windows platform binaries alongside koffi and verifies external resolution', async () => {
    const script = await readFile(path.join(WINDOWS_DIR, 'scripts', 'install.ps1'), 'utf8');
    assert.match(script, /sherpa-onnx-node/, 'install.ps1 must copy sherpa-onnx-node');
    assert.match(script, /sherpa-onnx-win-\*/, 'install.ps1 must copy Windows sherpa-onnx platform runtime package');
    assert.match(script, /OnlineRecognizer/, 'install.ps1 must verify OnlineRecognizer from installed app tree');

    const pkg = JSON.parse(await readFile(path.join(WINDOWS_DIR, 'package.json'), 'utf8')) as {
        dependencies?: Record<string, string>;
    };
    const lock = JSON.parse(await readFile(path.join(WINDOWS_DIR, 'package-lock.json'), 'utf8')) as {
        packages?: Record<string, unknown>;
    };
    assert.ok(pkg.dependencies?.['sherpa-onnx-node'], 'package.json must declare sherpa-onnx-node');
    assert.ok(lock.packages?.['node_modules/sherpa-onnx-win-x64'], 'package-lock.json must lock sherpa-onnx-win-x64');

    // Stage an isolated external app directory outside the source tree and verify resolution of external modules.
    const stagedRoot = await mkdtemp(path.join(tmpdir(), 'tcube-install-runtime-'));
    try {
        const appDir = path.join(stagedRoot, 'resources', 'app');
        const distDir = path.join(appDir, 'dist');
        const modsDir = path.join(appDir, 'node_modules');
        await mkdir(distDir, { recursive: true });
        await mkdir(modsDir, { recursive: true });
        await writeFile(path.join(distDir, 'main.cjs'), 'module.exports = {};\n', 'utf8');
        await cp(path.join(WINDOWS_DIR, 'package.json'), path.join(appDir, 'package.json'));

        const srcModules = path.join(WINDOWS_DIR, 'node_modules');
        for (const pkgName of ['koffi', 'sherpa-onnx-node']) {
            const srcPkg = path.join(srcModules, pkgName);
            await cp(srcPkg, path.join(modsDir, pkgName), { recursive: true });
        }

        const realModsDir = await realpath(modsDir);
        const isolatedRequire = createRequire(path.join(distDir, 'main.cjs'));
        const koffiResolved = await realpath(isolatedRequire.resolve('koffi'));
        const sherpaResolved = await realpath(isolatedRequire.resolve('sherpa-onnx-node'));
        const koffiRel = path.relative(realModsDir, koffiResolved);
        const sherpaRel = path.relative(realModsDir, sherpaResolved);
        assert.ok(
            !koffiRel.startsWith('..') && !path.isAbsolute(koffiRel),
            `koffi must resolve inside staged install tree, got ${koffiResolved}`,
        );
        assert.ok(
            !sherpaRel.startsWith('..') && !path.isAbsolute(sherpaRel),
            `sherpa-onnx-node must resolve inside staged install tree, got ${sherpaResolved}`,
        );
    } finally {
        await rm(stagedRoot, { recursive: true, force: true });
    }
});
