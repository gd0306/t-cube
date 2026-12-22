import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { buildWindowsSilentInstallerLaunchSpec } from '../src/main/in-app-updater';

async function main(): Promise<void> {
    const installer = process.env.TCUBE_VERIFY_INSTALLER;
    const targetExe = process.env.TCUBE_VERIFY_TARGET_EXE;
    assert.ok(installer, 'TCUBE_VERIFY_INSTALLER must be set');
    assert.ok(targetExe, 'TCUBE_VERIFY_TARGET_EXE must be set');

    const spec = buildWindowsSilentInstallerLaunchSpec(installer, targetExe);
    assert.equal(spec.command, installer);
    assert.ok(spec.args.includes('--updated'), 'must pass --updated');
    assert.ok(spec.args.includes('/S'), 'must pass /S');
    assert.ok(spec.args.includes('--force-run'), 'must pass --force-run');
    assert.equal(spec.windowsVerbatimArguments, true, 'spaced /D= path must use windowsVerbatimArguments');
    assert.equal(spec.argv0, `"${installer}"`, 'quoted argv0 must wrap installer path');

    // Strip --force-run in CI so the test validates NSIS silent install + in-place upgrade without leaving a tray process behind.
    const testArgs = spec.args.filter(arg => arg !== '--force-run');

    const runOnce = () => new Promise<void>((resolve, reject) => {
        const child = spawn(spec.command, testArgs, {
            stdio: 'ignore',
            windowsHide: true,
            argv0: spec.argv0,
            windowsVerbatimArguments: spec.windowsVerbatimArguments,
        });
        child.once('error', reject);
        child.once('exit', code => {
            if (code === 0) resolve();
            else reject(new Error(`NSIS silent upgrade exited with code ${code}`));
        });
    });

    // First pass installs into the spaced /D= path; second pass exercises --updated in-place silent upgrade.
    await runOnce();
    await access(targetExe);
    await runOnce();
    await access(targetExe);
    console.log('Verified direct NSIS silent upgrade into spaced target directory:', targetExe);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
