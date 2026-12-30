import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('afterPack removes dependency maps and line, inline and block directives from the packaged copy', async () => {
    const cfg = createRequire(import.meta.url)('../electron-builder.config.cjs');
    const appOutDir = await mkdtemp(path.join(tmpdir(), 'tcube-map-'));
    const pkg = path.join(appOutDir, 'resources/app/node_modules/pkg');
    try {
        await mkdir(pkg, { recursive: true });
        await writeFile(path.join(pkg, 'a.js.map'), '{}');
        await writeFile(path.join(pkg, 'a.js'), 'a();//# sourceMappingURL=a.js.map\r\n//@ sourceMappingURL = old.map\nb();');
        await writeFile(path.join(pkg, 'b.css'), 'b{}/*# sourceMappingURL=b.css.map */c{}/*@ sourceMappingURL=data:application/json,AA */');
        await cfg.afterPack({ appOutDir });
        assert.deepEqual((await readdir(pkg)).sort(), ['a.js', 'b.css']);
        assert.equal((await readFile(path.join(pkg, 'a.js'), 'utf8')).replace(/\s/g, ''), 'a();b();');
        assert.equal((await readFile(path.join(pkg, 'b.css'), 'utf8')).replace(/\s/g, ''), 'b{}c{}');
    } finally {
        await rm(appOutDir, { recursive: true, force: true });
    }
});
