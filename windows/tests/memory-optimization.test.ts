import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

test('Windows secondary windows release processes on close/idle and skip broadcasts while hidden', async () => {
    const desktopSrc = await readFile(path.resolve('src/main/desktop.ts'), 'utf8');
    const officeSrc = await readFile(path.resolve('src/main/office-services.ts'), 'utf8');

    // Only widget & clipboard-quick intercept close -> hide; settings/library/expanded/cube-ai actually close & destroy
    assert.match(desktopSrc, /if\s*\(role\s*===\s*'widget'\s*\|\|\s*role\s*===\s*'clipboard-quick'\)/);
    assert.match(desktopSrc, /paintWhenInitiallyHidden:\s*false/);
    assert.match(desktopSrc, /this\.applicationCatalog\?\.releaseCache\(\)/);
    assert.match(desktopSrc, /scheduleSettingsDispose\(\)/);
    assert.match(desktopSrc, /scheduleExpandedDispose\(\)/);
    assert.match(desktopSrc, /scheduleEdgeDispose\(\)/);

    // Hidden auxiliary windows do not receive high-frequency state/icon/clipboard broadcasts
    assert.match(desktopSrc, /window\s*&&\s*!window\.isDestroyed\(\)\s*&&\s*window\.isVisible\(\)/);
    assert.match(officeSrc, /private\s+sendIfVisible\(/);
    assert.match(officeSrc, /this\.sendIfVisible\(this\.libraryWindow,\s*C\.clipboardHistoryChanged/);
    assert.match(officeSrc, /this\.sendIfVisible\(this\.quickWindow,\s*C\.clipboardHistoryChanged/);
    assert.match(officeSrc, /scheduleQuickDispose\(\)/);
    assert.match(officeSrc, /scheduleCubeAIDispose\(\)/);
    assert.match(officeSrc, /warmClipboardQuick\(\)/);
});

test('Windows 3D widget skips textures for empty faces, reuses one shrinking atlas canvas, and requests low-power WebGL', async () => {
    const widgetSrc = await readFile(path.resolve('src/renderer/widget.ts'), 'utf8');

    assert.match(widgetSrc, /powerPreference:\s*'low-power'/);
    assert.match(widgetSrc, /const faceMeshes = new Map<Face, THREE\.Mesh>\(\)/);
    assert.match(widgetSrc, /if\s*\(!hasAnyItem\)\s*\{[\s\S]*?material\.map\?\.dispose\(\);[\s\S]*?material\.map = null;[\s\S]*?faceMeshes\.get\(face\)!\.visible = false;/);
    assert.match(widgetSrc, /atlasCanvas\.width = atlasCanvas\.height = 1;/);
    // optical() reuses scratch Color objects instead of allocating per-pixel inside the loop
    const opticalBody = widgetSrc.slice(widgetSrc.indexOf('function optical('), widgetSrc.indexOf('function updateAppearance('));
    assert.doesNotMatch(opticalBody, /new THREE\.Color\(/);
});
