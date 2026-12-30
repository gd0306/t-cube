import { build } from 'esbuild';
import { access, cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const {
    EXPECTED_HOST_API_VERSION,
    EXPECTED_EXTENSION_API_VERSION,
    REQUIRED_OFFICIAL_WINDOWS_FEATURES,
    channelBanner,
    computeFileSha256,
    resolveDistribution,
    resolveChannelOutDir,
} = require('./build-paths.cjs');

const winRoot = path.resolve(import.meta.dirname, '..');
const distribution = resolveDistribution(process.env.TCUBE_DISTRIBUTION);
const sourcemap = process.env.TCUBE_SOURCEMAP === 'true';
const { relative: outDir, absolute: absOutDir } = resolveChannelOutDir(
    winRoot,
    distribution,
    process.env.TCUBE_OUT_DIR,
);
const mainEntry = process.env.TCUBE_ENTRY_MAIN?.trim() || 'src/main/index.ts';
const preloadEntry = process.env.TCUBE_ENTRY_PRELOAD?.trim() || 'src/preload/index.ts';
const extraRendererEntries = process.env.TCUBE_EXTRA_RENDERER_ENTRIES
    ? JSON.parse(process.env.TCUBE_EXTRA_RENDERER_ENTRIES)
    : {};

async function listFilesRecursive(dir) {
    const out = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...(await listFilesRecursive(full)));
        else out.push(full);
    }
    return out;
}

let declaredFeatures = [];
let extensionRendererModules = [];

if (distribution !== 'community' || process.env.TCUBE_ASSEMBLY_MANIFEST ||
    mainEntry !== 'src/main/index.ts' || preloadEntry !== 'src/preload/index.ts' ||
    Object.keys(extraRendererEntries).length) {
    throw new Error('Private assembly required');
} else {
    if (process.env.TCUBE_ENTRY_MAIN || process.env.TCUBE_ENTRY_PRELOAD || process.env.TCUBE_EXTRA_RENDERER_ENTRIES) {
        throw new Error('Community build refuses private entry point overrides.');
    }
}

const define = {
    __TCUBE_DISTRIBUTION__: JSON.stringify(distribution),
};

// Boundary invariant re-check immediately before recursive delete
if (path.dirname(absOutDir) !== winRoot || (path.basename(absOutDir) !== 'dist' && path.basename(absOutDir) !== 'dist-official')) {
    throw new Error(`Refusing destructive clean of unsafe path: ${absOutDir}`);
}
await rm(absOutDir, { recursive: true, force: true });
await mkdir(path.join(absOutDir, 'renderer'), { recursive: true });
await build({
    entryPoints: {
        main: mainEntry,
        preload: preloadEntry,
        'native-icons': 'src/native/icon-worker.ts',
        'image-processor-preload': 'src/preload/image-processor.ts',
        'edge-preload': 'src/preload/edge.ts',
        'display-input-preload': 'src/preload/display-input.ts',
        'display-input-worker': 'src/native/display-input-worker.ts',
    },
    outdir: absOutDir,
    outExtension: { '.js': '.cjs' },
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    external: ['electron', 'koffi', 'electron-updater', 'sherpa-onnx-node'],
    sourcemap,
    define,
    banner: { js: channelBanner(distribution) },
});
await build({
    entryPoints: {
        widget: 'src/renderer/widget.ts',
        settings: 'src/renderer/settings.ts',
        expanded: 'src/renderer/expanded.ts',
        library: 'src/renderer/library.ts',
        'clipboard-quick': 'src/renderer/clipboard-quick-entry.ts',
        'cube-ai': 'src/renderer/cube-ai.ts',
        voice: 'src/renderer/voice.ts',
        'release-guide': 'src/renderer/release-guide.ts',
        'image-processor': 'src/renderer/image-processor.ts',
        edge: 'src/renderer/edge.ts',
        'display-input': 'src/renderer/display-input.ts',
        ...extraRendererEntries,
    },
    outdir: path.join(absOutDir, 'renderer'),
    bundle: true,
    splitting: true,
    platform: 'browser',
    target: 'chrome140',
    format: 'esm',
    sourcemap,
    minify: true,
    define,
});
for (const name of ['widget', 'settings', 'expanded', 'library', 'cube-ai', 'voice', 'release-guide', 'image-processor', 'edge']) {
    await cp(`src/renderer/${name}.html`, path.join(absOutDir, 'renderer', `${name}.html`));
}
await cp('src/renderer', path.join(absOutDir, 'renderer'), { recursive: true, filter: name => !name.endsWith('.ts') });
await cp('assets', path.join(absOutDir, 'assets'), { recursive: true, filter: name => !name.endsWith('.nsh') });

const builtFiles = (await listFilesRecursive(absOutDir)).sort();
const fileDigests = {};
for (const file of builtFiles) {
    const rel = path.relative(absOutDir, file).replace(/\\/g, '/');
    fileDigests[rel] = computeFileSha256(file);
}

await writeFile(
    path.join(absOutDir, 'build-meta.json'),
    JSON.stringify(
        {
            schemaVersion: 1,
            distribution,
            platform: 'windows',
            hostApiVersion: EXPECTED_HOST_API_VERSION,
            extensionApiVersion: EXPECTED_EXTENSION_API_VERSION,
            features: declaredFeatures,
            sourcemap,
            entry: 'main.cjs',
            extensionRendererModules,
            fileDigests,
        },
        null,
        2,
    ) + '\n',
    'utf8',
);

if (distribution === 'official') {
    const files = await listFilesRecursive(absOutDir);
    const maps = files.filter(f => f.endsWith('.map'));
    if (maps.length > 0) {
        throw new Error(`Official build gate failed: found unexpected sourcemap files: ${maps.join(', ')}`);
    }
}

console.log(`Built local renderer, sandboxed preload and native host (${distribution}, outDir=${outDir}, sourcemap=${sourcemap}).`);
