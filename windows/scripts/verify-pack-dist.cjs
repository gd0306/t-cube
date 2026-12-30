'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { resolveDistribution, verifyArtifactDigests, verifyBuildArtifact } = require('./build-paths.cjs');

function copyMatchedFiles(winRoot, destAppDir, cfg) {
    const local = createRequire(path.join(winRoot, 'package.json'));
    local('app-builder-lib');
    const { getMainFileMatchers } = local('app-builder-lib/out/fileMatcher');
    const packager = {
        info: {
            projectDir: winRoot,
            buildResourcesDir: path.resolve(winRoot, cfg.directories.buildResources),
            config: cfg,
            debugLogger: { isEnabled: false },
        },
    };
    const matchers = getMainFileMatchers(
        winRoot,
        destAppDir,
        value => value,
        cfg.win,
        packager,
        path.resolve(winRoot, cfg.directories.output),
        false,
    );

    const copied = [];
    for (const matcher of matchers) {
        const filter = matcher.createFilter();
        const walk = currentDir => {
            if (!fs.existsSync(currentDir)) return;
            for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
                if (entry.name === 'node_modules' || entry.name === 'release' || entry.name === '.git') continue;
                const src = path.join(currentDir, entry.name);
                const stat = fs.lstatSync(src);
                if (stat.isDirectory()) {
                    walk(src);
                } else if (filter(src, stat)) {
                    const rel = path.relative(matcher.from, src);
                    const target = path.join(matcher.to, rel);
                    fs.mkdirSync(path.dirname(target), { recursive: true });
                    fs.copyFileSync(src, target);
                    copied.push(path.relative(destAppDir, target).replace(/\\/g, '/'));
                }
            }
        };
        walk(matcher.from);
    }
    return copied;
}

async function verifyPackagedEntryAndChannel(winRoot, distribution, requestedOutDir) {
    const channel = resolveDistribution(distribution);
    const artifact = verifyBuildArtifact(winRoot, channel, requestedOutDir);

    const prevDist = process.env.TCUBE_DISTRIBUTION;
    const prevOut = process.env.TCUBE_OUT_DIR;
    const cfgPath = path.join(winRoot, 'electron-builder.config.cjs');
    let cfg;
    try {
        process.env.TCUBE_DISTRIBUTION = channel;
        if (requestedOutDir === undefined) delete process.env.TCUBE_OUT_DIR;
        else process.env.TCUBE_OUT_DIR = requestedOutDir;
        delete require.cache[require.resolve(cfgPath)];
        cfg = require(cfgPath);
    } finally {
        if (prevDist === undefined) delete process.env.TCUBE_DISTRIBUTION;
        else process.env.TCUBE_DISTRIBUTION = prevDist;
        if (prevOut === undefined) delete process.env.TCUBE_OUT_DIR;
        else process.env.TCUBE_OUT_DIR = prevOut;
        delete require.cache[require.resolve(cfgPath)];
    }

    const tempResources = fs.mkdtempSync(path.join(os.tmpdir(), `tcube-pack-verify-${channel}-`));
    try {
        const destApp = path.join(tempResources, 'app');
        fs.mkdirSync(destApp, { recursive: true });
        const copied = copyMatchedFiles(winRoot, destApp, cfg);

        const pkgJson = JSON.parse(fs.readFileSync(path.join(destApp, 'package.json'), 'utf8'));
        const mergedMetadata = { ...pkgJson, ...(cfg.extraMetadata || {}) };
        if (mergedMetadata.tcubeDistribution !== channel) {
            throw new Error(`extraMetadata.tcubeDistribution mismatch: ${String(mergedMetadata.tcubeDistribution)}`);
        }

        const local = createRequire(path.join(winRoot, 'package.json'));
        const { PlatformPackager } = local('app-builder-lib/out/platformPackager');
        await PlatformPackager.prototype.checkFileInPackage.call(
            { info: { appDir: winRoot } },
            tempResources,
            mergedMetadata.main,
            'Application entry file',
            cfg.asar,
            false,
        );

        // Verify in-package build-meta.json lives under resources/app/dist/build-meta.json and matches channel
        const packagedMetaPath = path.join(destApp, 'dist', 'build-meta.json');
        if (!fs.existsSync(packagedMetaPath)) {
            throw new Error('Missing packaged resources/app/dist/build-meta.json');
        }
        const packagedMeta = JSON.parse(fs.readFileSync(packagedMetaPath, 'utf8'));
        if (packagedMeta.distribution !== channel) {
            throw new Error(
                `Packaged resources/app/dist/build-meta.json channel mismatch: expected '${channel}', got '${packagedMeta.distribution}'`,
            );
        }
        if (channel === 'official' && copied.some(f => f.endsWith('.map'))) {
            throw new Error('Packaged official resources/app contains .map files');
        }
        verifyArtifactDigests(path.join(destApp, 'dist'), packagedMeta, channel);

        return {
            ok: true,
            distribution: channel,
            main: mergedMetadata.main,
            sourceDistDir: artifact.resolved.relative,
            packagedFileCount: copied.length,
            features: packagedMeta.features,
            extensionRendererModules: packagedMeta.extensionRendererModules || [],
        };
    } finally {
        fs.rmSync(tempResources, { recursive: true, force: true });
    }
}

// electron-builder beforePack hook entrypoint
async function beforePack(context) {
    const winRoot = context?.packager?.info?.projectDir || path.resolve(__dirname, '..');
    const channel = resolveDistribution(
        context?.packager?.config?.extraMetadata?.tcubeDistribution || process.env.TCUBE_DISTRIBUTION,
    );
    verifyBuildArtifact(winRoot, channel, process.env.TCUBE_OUT_DIR);
}

beforePack.verifyPackagedEntryAndChannel = verifyPackagedEntryAndChannel;
module.exports = beforePack;

if (require.main === module) {
    const winRoot = path.resolve(__dirname, '..');
    const channel = resolveDistribution(process.env.TCUBE_DISTRIBUTION);
    verifyPackagedEntryAndChannel(winRoot, channel, process.env.TCUBE_OUT_DIR)
        .then(result => {
            console.log(JSON.stringify(result));
        })
        .catch(error => {
            console.error(error instanceof Error ? error.message : String(error));
            process.exit(1);
        });
}
