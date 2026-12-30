import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEBSITE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'website');

function extractEmbeddedTranslations(appJs: string): Record<string, { zh: string; en: string }> {
    const marker = 'const translations = ';
    const idx = appJs.indexOf(marker);
    assert.ok(idx >= 0, 'app.js must define const translations = {...}');
    const after = appJs.slice(idx + marker.length);
    let depth = 0;
    let inString = false;
    let escape = false;
    let end = -1;
    for (let i = 0; i < after.length; i++) {
        const ch = after[i]!;
        if (inString) {
            if (escape) {
                escape = false;
            } else if (ch === '\\') {
                escape = true;
            } else if (ch === '"') {
                inString = false;
            }
            continue;
        }
        if (ch === '"') {
            inString = true;
        } else if (ch === '{') {
            depth++;
        } else if (ch === '}') {
            depth--;
            if (depth === 0) {
                end = i + 1;
                break;
            }
        }
    }
    assert.ok(end > 0, 'Failed to parse embedded translations object in app.js');
    return JSON.parse(after.slice(0, end)) as Record<string, { zh: string; en: string }>;
}

test('website copy.json and embedded app.js translations are strictly synchronized for both zh and en', (t) => {
    if (!existsSync(path.join(WEBSITE_DIR, 'copy.json'))) {
        t.skip('website directory is outside standalone windows-only staging tree');
        return;
    }
    const copy = JSON.parse(readFileSync(path.join(WEBSITE_DIR, 'copy.json'), 'utf8')) as Record<string, { zh: string; en: string }>;
    const appJs = readFileSync(path.join(WEBSITE_DIR, 'app.js'), 'utf8');
    const embedded = extractEmbeddedTranslations(appJs);

    assert.deepEqual(Object.keys(embedded).sort(), Object.keys(copy).sort(), 'Translation keys must match copy.json');
    for (const [key, entry] of Object.entries(copy)) {
        assert.equal(typeof entry.zh, 'string', `Missing zh string for ${key}`);
        assert.equal(typeof entry.en, 'string', `Missing en string for ${key}`);
        assert.ok(entry.zh.trim().length > 0, `Empty zh string for ${key}`);
        assert.ok(entry.en.trim().length > 0, `Empty en string for ${key}`);
        assert.deepEqual(embedded[key], entry, `Embedded app.js translation drifted for ${key}`);
    }

    const html = readFileSync(path.join(WEBSITE_DIR, 'index.html'), 'utf8');
    const htmlKeys = new Set<string>();
    for (const match of html.matchAll(/data-i18n="([^"]+)"/g)) {
        htmlKeys.add(match[1]!);
    }
    for (const key of htmlKeys) {
        assert.ok(key in embedded, `index.html data-i18n="${key}" is missing from app.js translations`);
    }

    // Verify critical published-release accuracy keys exist in both zh and en and are reflected in index.html
    for (const key of ['editionFaqQ', 'editionFaqA', 'collectionDraws', 'collectionSync', 't54']) {
        assert.ok(html.includes(copy[key]!.zh), `index.html default Chinese text out of sync for ${key}`);
        assert.notEqual(copy[key]!.en, copy[key]!.zh, `English translation for ${key} must not fall back to Chinese`);
    }
});
