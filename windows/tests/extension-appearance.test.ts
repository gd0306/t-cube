import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultConfiguration, normalizeConfiguration, resolveAppearance } from '../src/core/configuration';
import { animationCadence } from '../src/core/render-policy';

test('unknown extension selection keeps the imported classic palette and scale', () => {
    const original = defaultConfiguration();
    const imported = normalizeConfiguration({ ...original, scale: 1.25, equippedThemeId: 'external-theme' });
    assert.equal(imported.scale, 1.25);
    assert.deepEqual(resolveAppearance(imported, 0).appearance, original.appearance);
});

test('extra render activity observes hiding and power-saving precedence', () => {
    const idle = { visible: true, documentVisible: true, hovered: false, interacting: false,
        reducedMotion: false, autoRotates: false, idlePowerSaving: false,
        slimeActive: false, settling: false, glow: 0 };
    assert.equal(animationCadence(idle), 0);
    assert.equal(animationCadence({ ...idle, extensionContinuous: true }), 15);
    assert.equal(animationCadence({ ...idle, extensionAwakening: true }), 30);
    assert.equal(animationCadence({ ...idle, extensionContinuous: true, idlePowerSaving: true }), 0);
    assert.equal(animationCadence({ ...idle, extensionAwakening: true, visible: false }), 0);
});
