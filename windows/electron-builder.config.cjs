'use strict';

const { resolveDistribution, resolveChannelOutDir } = require('./scripts/build-paths.cjs');

const distribution = resolveDistribution(process.env.TCUBE_DISTRIBUTION);
const outDir = resolveChannelOutDir(__dirname, distribution, process.env.TCUBE_OUT_DIR);

if (distribution !== 'community') throw new Error('Private assembly required');

const identity = {
    distribution: 'community',
    appId: 'local.tcube.launcher.windows.community',
    productName: 'T-Cube Community',
    executableName: 'T-Cube-Community',
    outputDir: 'release/community',
    distDir: outDir.relative,
    nsisInclude: 'assets/installer-community.nsh',
    artifactName: 'T-Cube-Community-${version}-windows-${arch}-setup.${ext}',
};

module.exports = {
    extraMetadata: {
        tcubeUpdatePublisher: null,
        tcubeDistribution: identity.distribution,
    },
    appId: identity.appId,
    productName: identity.productName,
    executableName: identity.executableName,
    directories: { output: identity.outputDir, buildResources: 'assets' },
    beforePack: './scripts/verify-pack-dist.cjs',
    afterPack: require('./scripts/strip-pack-maps.cjs'),
    files: [
        { from: identity.distDir, to: 'dist', filter: ['**/*'] },
        'package.json',
    ],
    // Worker threads and PowerShell discovery use actual filesystem paths.
    // Keeping the small bundled app unpacked preserves those native paths.
    asar: false,
    npmRebuild: false,
    win: {
        target: [{ target: 'nsis', arch: ['x64'] }],
        verifyUpdateCodeSignature: false,
        icon: 'assets/icon.ico',
        artifactName: identity.artifactName,
    },
    nsis: {
        oneClick: false,
        perMachine: false,
        allowElevation: false,
        allowToChangeInstallationDirectory: true,
        createDesktopShortcut: true,
        createStartMenuShortcut: true,
        deleteAppDataOnUninstall: false,
        runAfterFinish: false,
        include: identity.nsisInclude,
    },
    publish: null,
};
