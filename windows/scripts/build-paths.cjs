'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const EXPECTED_HOST_API_VERSION = 1;
const EXPECTED_EXTENSION_API_VERSION = 1;
const REQUIRED_OFFICIAL_WINDOWS_FEATURES = Object.freeze(['collectibles', 'mascots']);
const ALLOWED_CHANNEL_OUT_DIRS = Object.freeze({
    community: 'dist',
    official: 'dist-official',
});
const PROTECTED_DIRS = new Set(['', '.', '..', 'src', 'assets', 'tests', 'scripts', 'node_modules', 'release']);

function resolveDistribution(raw) {
    const value = (raw === undefined || raw === null || String(raw).trim() === '')
        ? 'community'
        : String(raw).trim();
    if (value !== 'community' && value !== 'official') {
        throw new Error(`Unsupported TCUBE_DISTRIBUTION: ${value}`);
    }
    return value;
}

function resolveChannelOutDir(winRoot, distribution, requestedOutDir) {
    const channel = resolveDistribution(distribution);
    const resolvedRoot = path.resolve(winRoot);
    const expectedRelative = ALLOWED_CHANNEL_OUT_DIRS[channel];
    const expectedAbsolute = path.resolve(resolvedRoot, expectedRelative);

    if (requestedOutDir !== undefined && requestedOutDir !== null && String(requestedOutDir).trim() !== '') {
        const raw = String(requestedOutDir).trim();
        if (path.isAbsolute(raw)) {
            const candidateAbs = path.resolve(raw);
            if (candidateAbs !== expectedAbsolute) {
                throw new Error(
                    `Refusing TCUBE_OUT_DIR='${raw}' for channel '${channel}': must resolve strictly to '${expectedRelative}' (${expectedAbsolute}).`,
                );
            }
        } else {
            const normalized = path.posix.normalize(raw.replace(/\\/g, '/')).replace(/\/+$/, '');
            if (
                PROTECTED_DIRS.has(normalized) ||
                normalized.startsWith('../') ||
                normalized.includes('/../') ||
                normalized !== expectedRelative
            ) {
                throw new Error(
                    `Refusing TCUBE_OUT_DIR='${raw}' for channel '${channel}': only '${expectedRelative}' is allowed.`,
                );
            }
        }
    }

    // Final invariant guard before any destructive rm or packaging
    if (
        path.dirname(expectedAbsolute) !== resolvedRoot ||
        path.basename(expectedAbsolute) !== expectedRelative
    ) {
        throw new Error(`Unsafe output directory boundary: ${expectedAbsolute}`);
    }

    return {
        distribution: channel,
        relative: expectedRelative,
        absolute: expectedAbsolute,
    };
}

function listFilesRecursiveSync(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...listFilesRecursiveSync(full));
        else out.push(full);
    }
    return out;
}

function computeFileSha256(filePath) {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function channelBanner(distribution) {
    return `/* TCUBE_BUILD_CHANNEL:${distribution} */`;
}

function verifyArtifactDigests(distDir, meta, expectedDistribution) {
    if (!meta.fileDigests || typeof meta.fileDigests !== 'object' || Array.isArray(meta.fileDigests)) {
        throw new Error(`Missing fileDigests map in ${path.join(distDir, 'build-meta.json')}`);
    }
    const digests = meta.fileDigests;
    const requiredKeys = [
        'main.cjs',
        'preload.cjs',
        'renderer/settings.js',
        ...(Array.isArray(meta.extensionRendererModules)
            ? meta.extensionRendererModules.map(mod => `renderer/${mod}`)
            : []),
    ];
    for (const key of requiredKeys) {
        if (typeof digests[key] !== 'string' || !/^[0-9a-f]{64}$/.test(digests[key])) {
            throw new Error(`Missing or invalid SHA-256 digest for required artifact '${key}'`);
        }
    }

    for (const [relPath, expectedHash] of Object.entries(digests)) {
        if (relPath.includes('..') || path.isAbsolute(relPath)) {
            throw new Error(`Unsafe relative path in fileDigests: ${relPath}`);
        }
        const fullPath = path.resolve(distDir, relPath);
        if (!fullPath.startsWith(path.resolve(distDir) + path.sep)) {
            throw new Error(`Path escape in fileDigests: ${relPath}`);
        }
        if (!fs.existsSync(fullPath)) {
            throw new Error(`Artifact listed in fileDigests is missing: ${relPath}`);
        }
        const actualHash = computeFileSha256(fullPath);
        if (actualHash !== expectedHash) {
            throw new Error(
                `Artifact digest mismatch for '${relPath}': expected ${expectedHash}, got ${actualHash}`,
            );
        }
    }

    // Ensure every payload file present in distDir is covered by fileDigests (no rogue dropped script)
    const allFiles = listFilesRecursiveSync(distDir);
    for (const file of allFiles) {
        if (file === path.join(distDir, 'build-meta.json')) continue;
        const rel = path.relative(distDir, file).replace(/\\/g, '/');
        if (!Object.prototype.hasOwnProperty.call(digests, rel)) {
            throw new Error(`Unrecorded artifact found in ${distDir}: ${rel}`);
        }
    }

    // Verify explicit channel banner in main.cjs and preload.cjs
    const expectedMarker = channelBanner(expectedDistribution);
    const forbiddenMarker = channelBanner(expectedDistribution === 'official' ? 'community' : 'official');
    for (const entryRel of ['main.cjs', 'preload.cjs']) {
        const content = fs.readFileSync(path.join(distDir, entryRel), 'utf8');
        if (!content.includes(expectedMarker) || content.includes(forbiddenMarker)) {
            throw new Error(
                `Entry '${entryRel}' channel banner does not match '${expectedDistribution}'`,
            );
        }
    }
}

function verifyBuildArtifact(winRoot, distribution, requestedOutDir) {
    const resolved = resolveChannelOutDir(winRoot, distribution, requestedOutDir);
    const outAbs = resolved.absolute;
    if (!fs.existsSync(outAbs) || !fs.statSync(outAbs).isDirectory()) {
        throw new Error(`Missing built output directory for '${resolved.distribution}': ${outAbs}`);
    }

    const metaPath = path.join(outAbs, 'build-meta.json');
    if (!fs.existsSync(metaPath)) {
        throw new Error(`Missing channel stamp build-meta.json in ${outAbs}`);
    }
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    if (meta.schemaVersion !== 1) {
        throw new Error(`Unsupported build-meta schemaVersion: ${String(meta.schemaVersion)}`);
    }
    if (meta.distribution !== resolved.distribution) {
        throw new Error(
            `Channel mismatch in ${metaPath}: expected '${resolved.distribution}', found '${String(meta.distribution)}'`,
        );
    }
    if (meta.platform !== 'windows') {
        throw new Error(`Platform mismatch in ${metaPath}: expected 'windows', found '${String(meta.platform)}'`);
    }
    if (meta.hostApiVersion !== EXPECTED_HOST_API_VERSION) {
        throw new Error(`hostApiVersion mismatch in ${metaPath}: ${String(meta.hostApiVersion)}`);
    }
    if (meta.extensionApiVersion !== EXPECTED_EXTENSION_API_VERSION) {
        throw new Error(`extensionApiVersion mismatch in ${metaPath}: ${String(meta.extensionApiVersion)}`);
    }
    if (meta.entry !== 'main.cjs') {
        throw new Error(`Unexpected entry in ${metaPath}: ${String(meta.entry)}`);
    }

    const mainFile = path.join(outAbs, 'main.cjs');
    const preloadFile = path.join(outAbs, 'preload.cjs');
    if (!fs.existsSync(mainFile)) throw new Error(`Missing main entry: ${mainFile}`);
    if (!fs.existsSync(preloadFile)) throw new Error(`Missing preload entry: ${preloadFile}`);

    const features = Array.isArray(meta.features) ? meta.features : [];
    const files = listFilesRecursiveSync(outAbs);
    const maps = files.filter(f => f.endsWith('.map'));

    if (resolved.distribution === 'official') {
        if (meta.sourcemap !== false) {
            throw new Error(`Official build-meta.json must declare sourcemap=false`);
        }
        if (maps.length > 0) {
            throw new Error(`Official output contains forbidden sourcemap files: ${maps.join(', ')}`);
        }
        for (const req of REQUIRED_OFFICIAL_WINDOWS_FEATURES) {
            if (!features.includes(req)) {
                throw new Error(`Official build-meta.json is missing required feature '${req}'`);
            }
        }
        const extModules = Array.isArray(meta.extensionRendererModules) ? meta.extensionRendererModules : [];
        if (extModules.length === 0) {
            throw new Error(`Official build-meta.json must declare at least one private renderer module`);
        }
        for (const modName of extModules) {
            const modPath = path.join(outAbs, 'renderer', modName);
            if (!fs.existsSync(modPath)) {
                throw new Error(`Missing declared official renderer module: ${modPath}`);
            }
        }
    } else {
        if (features.length > 0) {
            throw new Error(`Community build-meta.json must not declare private features: ${features.join(', ')}`);
        }
    }

    verifyArtifactDigests(outAbs, meta, resolved.distribution);

    return { resolved, meta, fileCount: files.length, mapCount: maps.length };
}

module.exports = {
    EXPECTED_HOST_API_VERSION,
    EXPECTED_EXTENSION_API_VERSION,
    REQUIRED_OFFICIAL_WINDOWS_FEATURES,
    ALLOWED_CHANNEL_OUT_DIRS,
    channelBanner,
    computeFileSha256,
    resolveDistribution,
    resolveChannelOutDir,
    verifyArtifactDigests,
    verifyBuildArtifact,
};
