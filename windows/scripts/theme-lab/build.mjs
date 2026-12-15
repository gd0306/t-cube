import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const dist = fileURLToPath(new URL('../../../.build/collectible-previews/windows/', import.meta.url));
const text = (name) => readFile(here + name, 'utf8');

const result = await build({
    absWorkingDir: here,
    entryPoints: ['preview.js'],
    bundle: true,
    minify: true,
    write: false,
    target: 'es2022',
});

const license = await text('../../node_modules/three/LICENSE');
const html = (await text('index.html'))
    .replace('<!-- THREE_LICENSE -->', () => `<!-- ${license} -->`)
    .replace('/* BUNDLE */', () => result.outputFiles[0].text.replaceAll('</script', '<\\/script'));

await mkdir(dist, { recursive: true });
await writeFile(dist + 'T-Cube-Materials.html', html);
console.log(dist + 'T-Cube-Materials.html');
