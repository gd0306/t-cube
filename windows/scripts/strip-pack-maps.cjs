'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Work only on the unpacked copy. Keep line boundaries and token separation.
module.exports = async function stripPackMaps({ appOutDir }) {
    const root = path.join(appOutDir, 'resources', 'app');
    for (const relative of fs.readdirSync(root, { recursive: true })) {
        const file = path.join(root, relative);
        const stat = fs.lstatSync(file);
        if (stat.isSymbolicLink()) throw new Error('Unexpected packaged link: ' + relative);
        if (!stat.isFile()) continue;
        if (/\.map$/i.test(relative)) {
            fs.unlinkSync(file);
            continue;
        }
        if (!/\.(?:[cm]?js|css|html)$/i.test(relative)) continue;
        const source = fs.readFileSync(file, 'utf8');
        const clean = source
            .replace(/\/\*[@#]\s*sourceMappingURL\s*=[\s\S]*?\*\//gi, ' ')
            .replace(/\/\/[@#][ \t]*sourceMappingURL[ \t]*=[^\r\n]*/gi, '');
        if (clean !== source) fs.writeFileSync(file, clean);
    }
};
