import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { build } from 'esbuild';
import { collectibleSpec } from '../src/core/collectible-catalog';
import { createBodyGeometry, DISPLAY_TILT } from '../src/core/geometry';
import { animationCadence, type RenderActivity } from '../src/core/render-policy';
import { COLLECTIBLE_THEME_IDS, type CollectibleThemeId } from '../src/shared/collectibles';

const windowsRoot = fileURLToPath(new URL('..', import.meta.url));

test('CollectibleShell builds 4-layer hierarchy, explicit renderOrder, and exact 5-tier visibility', async () => {
    const { COLLECTIBLE_MAX_ENVELOPE, CollectibleShell } = await import('../src/renderer/collectible');
    assert.equal(COLLECTIBLE_MAX_ENVELOPE, 0.92);

    const body = createBodyGeometry();
    const shell = new CollectibleShell(body);
    try {
        assert.deepEqual(
            shell.root.children.map(child => child.name),
            ['outer-halo', 'inner-core', 'energy-shell', 'orbital-rings', 'floating-wings', 'floating-particles'],
        );

        const outerHalo = shell.root.getObjectByName('outer-halo')!;
        const innerCore = shell.root.getObjectByName('inner-core')!;
        const energyShell = shell.root.getObjectByName('energy-shell')!;
        const orbitalRings = shell.root.getObjectByName('orbital-rings')!;
        const floatingWings = shell.root.getObjectByName('floating-wings')!;
        const floatingParticles = shell.root.getObjectByName('floating-particles')!;

        assert.equal(outerHalo.renderOrder, 1);
        assert.equal(innerCore.renderOrder, 2);
        assert.equal(energyShell.renderOrder, 3);
        assert.equal(orbitalRings.renderOrder, 4);
        assert.equal(floatingWings.renderOrder, 4);
        assert.equal(floatingParticles.renderOrder, 4);

        const energyFront = shell.root.getObjectByName('energy-shell-front') as THREE.Mesh;
        assert.ok(energyFront);
        assert.equal(energyFront.renderOrder, 3);
        const frontMat = energyFront.material as THREE.ShaderMaterial;
        assert.equal(frontMat.transparent, true);
        assert.equal(frontMat.depthWrite, false);

        const haloMesh = outerHalo.getObjectByName('outer-halo-disc') as THREE.Mesh | undefined ?? (outerHalo as THREE.Mesh);
        const haloMat = haloMesh.material as THREE.Material;
        assert.equal(haloMat.transparent, true);
        assert.equal(haloMat.depthWrite, false);
        assert.equal(haloMat.blending, THREE.AdditiveBlending);

        const cam = new THREE.Quaternion();
        for (const theme of COLLECTIBLE_THEME_IDS) {
            shell.update({ theme, startedAt: 0, isPreview: false }, false, false, 0, null, cam);
            assert.equal(energyShell.visible, true);

            const fusionOcta = shell.root.getObjectByName('fusion-octahedron')!;
            const fusionHalo = shell.root.getObjectByName('fusion-heat-halo')!;
            const arcPlasma = shell.root.getObjectByName('arc-plasma-core')!;
            const arcHoopA = shell.root.getObjectByName('arc-hoop-a')!;
            const arcHoopB = shell.root.getObjectByName('arc-hoop-b')!;
            const prismPoly = shell.root.getObjectByName('prism-polyhedron')!;
            const prismFlare = shell.root.getObjectByName('prism-flare')!;
            const spSingularity = shell.root.getObjectByName('sp-singularity')!;
            const spLensing = shell.root.getObjectByName('sp-lensing-ring')!;
            const spAccretion = shell.root.getObjectByName('sp-accretion-disk')!;
            const ringPrimary = shell.root.getObjectByName('ring-primary')!;
            const ringSecondary = shell.root.getObjectByName('ring-secondary')!;
            const particlesSSR = shell.root.getObjectByName('particles-ssr') as THREE.Points;
            const particlesUR = shell.root.getObjectByName('particles-ur') as THREE.Points;
            const particlesSP = shell.root.getObjectByName('particles-sp') as THREE.Points;

            switch (collectibleSpec(theme).rarity) {
                case 'R':
                    assert.equal(outerHalo.visible, false);
                    assert.equal(innerCore.visible, false);
                    assert.equal(orbitalRings.visible, false);
                    assert.equal(floatingWings.visible, false);
                    assert.equal(floatingParticles.visible, false);
                    break;
                case 'SR':
                    assert.equal(outerHalo.visible, false);
                    assert.equal(innerCore.visible, true);
                    assert.equal(fusionHalo.visible, true);
                    assert.ok(fusionOcta.visible || prismPoly.visible || arcPlasma.visible);
                    assert.equal(spSingularity.visible, false);
                    assert.equal(orbitalRings.visible, false);
                    assert.equal(floatingWings.visible, false);
                    assert.equal(floatingParticles.visible, false);
                    break;
                case 'SSR':
                    assert.equal(outerHalo.visible, true);
                    assert.equal(innerCore.visible, true);
                    assert.ok(arcPlasma.visible || prismPoly.visible);
                    assert.equal(fusionOcta.visible, false);
                    assert.equal(orbitalRings.visible, true);
                    assert.equal(ringPrimary.visible, true);
                    assert.equal(ringSecondary.visible, false);
                    assert.equal(floatingWings.visible, false);
                    assert.equal(floatingParticles.visible, true);
                    assert.equal(particlesSSR.visible, true);
                    assert.equal(particlesUR.visible, false);
                    assert.equal(particlesSP.visible, false);
                    assert.ok(particlesSSR.geometry.getAttribute('position').count >= 18);
                    assert.ok(particlesSSR.geometry.getAttribute('position').count <= 24);
                    break;
                case 'UR':
                    assert.equal(outerHalo.visible, true);
                    assert.equal(innerCore.visible, true);
                    assert.equal(prismPoly.visible, true);
                    assert.equal(prismFlare.visible, true);
                    assert.equal(orbitalRings.visible, true);
                    assert.equal(ringPrimary.visible, true);
                    assert.equal(ringSecondary.visible, true);
                    assert.equal(floatingWings.visible, false);
                    assert.equal(floatingParticles.visible, true);
                    assert.equal(particlesSSR.visible, false);
                    assert.equal(particlesUR.visible, true);
                    assert.equal(particlesSP.visible, false);
                    assert.ok(particlesUR.geometry.getAttribute('position').count >= 36);
                    assert.ok(particlesUR.geometry.getAttribute('position').count <= 48);
                    break;
                case 'SP':
                    assert.equal(outerHalo.visible, true);
                    assert.equal(innerCore.visible, true);
                    assert.equal(spSingularity.visible, true);
                    assert.equal(spLensing.visible, true);
                    assert.equal(spAccretion.visible, true);
                    assert.equal(orbitalRings.visible, true);
                    assert.equal(ringPrimary.visible, true);
                    assert.equal(ringSecondary.visible, true);
                    assert.equal(floatingWings.visible, true);
                    for (let i = 0; i < 4; i++) {
                        assert.equal(shell.root.getObjectByName(`wing-${i}`)?.visible, true);
                    }
                    assert.equal(floatingParticles.visible, true);
                    assert.equal(particlesSSR.visible, false);
                    assert.equal(particlesUR.visible, false);
                    assert.equal(particlesSP.visible, true);
                    assert.ok(particlesSP.geometry.getAttribute('position').count >= 60);
                    assert.ok(particlesSP.geometry.getAttribute('position').count <= 80);
                    break;
            }
        }
    } finally {
        shell.dispose();
        body.dispose();
    }
});

test('all owned vertices, rings, wings, and particle extents stay strictly <= 0.92 without clamping', async () => {
    const { COLLECTIBLE_MAX_ENVELOPE, CollectibleShell } = await import('../src/renderer/collectible');
    const body = createBodyGeometry();
    let clockMs = 10_000;
    const shell = new CollectibleShell(body, { nowMs: () => clockMs });
    const cube = new THREE.Group();
    cube.quaternion.copy(DISPLAY_TILT);
    cube.add(shell.root);

    const measureTrueMaxRadius = (): number => {
        cube.updateMatrixWorld(true);
        const invCube = cube.matrixWorld.clone().invert();
        const v = new THREE.Vector3();
        let maxR = 0;
        const visit = (obj: THREE.Object3D) => {
            if (!obj.visible) return;
            if (obj instanceof THREE.Mesh || obj instanceof THREE.Points) {
                const toCube = invCube.clone().multiply(obj.matrixWorld);
                const pos = obj.geometry.getAttribute('position');
                const sizes = obj instanceof THREE.Points ? obj.geometry.getAttribute('aSize') : undefined;
                const scaleFactor = Math.max(obj.scale.x, obj.scale.y, obj.scale.z)
                    * (obj.parent ? Math.max(obj.parent.scale.x, obj.parent.scale.y, obj.parent.scale.z) : 1);
                for (let i = 0; i < pos.count; i++) {
                    v.fromBufferAttribute(pos, i).applyMatrix4(toCube);
                    const spriteExtent = sizes ? (sizes.getX(i) * 0.5 * Math.SQRT2 * scaleFactor) : 0;
                    maxR = Math.max(maxR, v.length() + spriteExtent);
                }
            }
            for (const child of obj.children) visit(child);
        };
        visit(shell.root);
        return maxR;
    };

    try {
        const phasesMs = [0, 500, 950, 1500, 2100, 2800, 3400];
        const times = [0, 0.714, 1.9, 3.2];
        const cam = new THREE.Quaternion();

        for (const theme of COLLECTIBLE_THEME_IDS) {
            for (const elapsedMs of phasesMs) {
                for (const activeTime of times) {
                    clockMs = 10_000 + elapsedMs;
                    shell.update(
                        { theme, startedAt: 10_000, isPreview: false },
                        false,
                        false,
                        activeTime,
                        null,
                        cam,
                    );
                    const reported = shell.envelopeRadius(theme);
                    const measured = measureTrueMaxRadius();
                    assert.ok(
                        reported > 0.5 && reported <= COLLECTIBLE_MAX_ENVELOPE,
                        `${theme} at ${elapsedMs}ms / t=${activeTime}: reported ${reported} must be in (0.5, ${COLLECTIBLE_MAX_ENVELOPE}]`,
                    );
                    assert.ok(
                        measured > 0.5 && measured <= COLLECTIBLE_MAX_ENVELOPE,
                        `${theme} at ${elapsedMs}ms / t=${activeTime}: measured ${measured} exceeded ${COLLECTIBLE_MAX_ENVELOPE}`,
                    );
                    assert.ok(
                        Math.abs(reported - measured) < 1e-4,
                        `${theme}: envelopeRadius (${reported}) must reflect true un-clamped vertex max (${measured})`,
                    );
                }
            }
        }
    } finally {
        shell.dispose();
        body.dispose();
    }
});

test('awakening return value, reducedMotion skip, arcOverdrive-only contact, and 0 Hz animationCadence', async () => {
    const { CollectibleShell } = await import('../src/renderer/collectible');
    const body = createBodyGeometry();
    let clockMs = 50_000;
    const shell = new CollectibleShell(body, { nowMs: () => clockMs });
    const cam = new THREE.Quaternion();

    try {
        const started = { theme: 'eventHorizon' as CollectibleThemeId, startedAt: 50_000, isPreview: true };

        assert.equal(shell.update(started, false, false, 0.1, null, cam), true);
        clockMs = 51_700;
        assert.equal(shell.update(started, false, false, 1.7, null, cam), true);
        clockMs = 53_399;
        assert.equal(shell.update(started, false, false, 3.399, null, cam), true);
        clockMs = 53_400;
        assert.equal(shell.update(started, false, false, 0, null, cam), false);

        // Startup pre-equipped presentation (startedAt: 0) is already settled.
        assert.equal(shell.update({ theme: 'astralPrism', startedAt: 0, isPreview: false }, false, false, 0, null, cam), false);

        // Reduced motion skips awakening immediately even when startedAt == clockMs.
        clockMs = 60_000;
        assert.equal(
            shell.update({ theme: 'eventHorizon', startedAt: 60_000, isPreview: false }, false, true, 1.2, null, cam),
            false,
        );

        // Contact ray affects only arcOverdrive.
        const energyFront = shell.root.getObjectByName('energy-shell-front') as THREE.Mesh;
        const uniforms = (energyFront.material as THREE.ShaderMaterial).uniforms;
        const contactPt = new THREE.Vector3(0.2, 0.1, 0.5);

        shell.update({ theme: 'arcOverdrive', startedAt: 0, isPreview: false }, true, false, 0.5, contactPt, cam);
        assert.equal(uniforms.uContactActive.value, 1);
        assert.equal(uniforms.uHovered.value, 1);

        shell.update({ theme: 'eventHorizon', startedAt: 0, isPreview: false }, true, false, 0.5, contactPt, cam);
        assert.equal(uniforms.uContactActive.value, 0);

        // animationCadence wakes at 30 Hz during awakening and drops strictly to 0 Hz when idle.
        const baseIdle: RenderActivity = {
            visible: true,
            documentVisible: true,
            hovered: false,
            interacting: false,
            reducedMotion: false,
            autoRotates: true,
            idlePowerSaving: true,
            slimeActive: false,
            settling: false,
            glow: 0,
            collectibleAwakening: false,
        };
        assert.equal(animationCadence({ ...baseIdle, collectibleAwakening: true }), 30);
        assert.equal(animationCadence({ ...baseIdle, collectibleAwakening: false }), 0);
        assert.equal(animationCadence({ ...baseIdle, collectibleAwakening: true, reducedMotion: true }), 0);
        assert.equal(animationCadence({ ...baseIdle, collectibleAwakening: false, idlePowerSaving: false, autoRotates: false }), 0);
        assert.equal(animationCadence({ ...baseIdle, collectibleContinuous: true, idlePowerSaving: false, autoRotates: false }), 15);
        assert.equal(animationCadence({ ...baseIdle, collectibleContinuous: true, idlePowerSaving: false, hovered: true }), 30);
        assert.equal(animationCadence({ ...baseIdle, collectibleContinuous: true, idlePowerSaving: false, reducedMotion: true }), 0);
        assert.equal(animationCadence({ ...baseIdle, collectibleContinuous: false, idlePowerSaving: true, hovered: true }), 30);
        assert.equal(animationCadence({ ...baseIdle, collectibleContinuous: false, idlePowerSaving: true, hovered: false }), 0);
    } finally {
        shell.dispose();
        body.dispose();
    }
});

test('80 theme switches reuse pooled children with zero unbounded growth and dispose spares borrowed body geometry', async () => {
    const { CollectibleShell } = await import('../src/renderer/collectible');
    const body = createBodyGeometry();
    let bodyDisposed = 0;
    const origBodyDispose = body.dispose.bind(body);
    body.dispose = () => {
        bodyDisposed += 1;
        origBodyDispose();
    };

    const shell = new CollectibleShell(body);
    const cam = new THREE.Quaternion();

    const collectResources = () => {
        const objects = new Set<THREE.Object3D>();
        const geometries = new Set<THREE.BufferGeometry>();
        const materials = new Set<THREE.Material>();
        shell.root.traverse(obj => {
            objects.add(obj);
            if (obj instanceof THREE.Mesh || obj instanceof THREE.Points) {
                geometries.add(obj.geometry);
                const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
                mats.forEach(m => materials.add(m));
            }
        });
        return { objects, geometries, materials };
    };

    const baseline = collectResources();
    assert.ok(baseline.geometries.has(body));

    for (let i = 0; i < 80; i++) {
        const theme = COLLECTIBLE_THEME_IDS[i % COLLECTIBLE_THEME_IDS.length];
        shell.update(
            { theme, startedAt: 0, isPreview: false },
            i % 2 === 0,
            false,
            i * 0.05,
            theme === 'arcOverdrive' ? new THREE.Vector3(0.1, 0.2, 0.5) : null,
            cam,
        );
        const current = collectResources();
        assert.equal(current.objects.size, baseline.objects.size);
        assert.equal(current.geometries.size, baseline.geometries.size);
        assert.equal(current.materials.size, baseline.materials.size);
    }

    const disposedGeos = new Set<THREE.BufferGeometry>();
    const disposedMats = new Set<THREE.Material>();
    for (const geo of baseline.geometries) {
        if (geo === body) continue;
        const orig = geo.dispose.bind(geo);
        geo.dispose = () => {
            disposedGeos.add(geo);
            orig();
        };
    }
    for (const mat of baseline.materials) {
        const orig = mat.dispose.bind(mat);
        mat.dispose = () => {
            disposedMats.add(mat);
            orig();
        };
    }

    shell.dispose();
    assert.equal(bodyDisposed, 0, 'dispose() must NOT dispose borrowed body geometry');
    assert.equal(disposedGeos.size, baseline.geometries.size - 1, 'all owned geometries must be disposed');
    assert.equal(disposedMats.size, baseline.materials.size, 'all owned materials must be disposed');

    // Second dispose is safe and idempotent.
    shell.dispose();
    assert.equal(bodyDisposed, 0);
    origBodyDispose();
});

test('per-theme energy shell shaders eliminate the 16-branch uber-shader and use a noise-free back shell', async () => {
    const { createEnergyShellBackMaterial, createEnergyShellMaterial } = await import('../src/renderer/collectible-shader');
    const backMat = createEnergyShellBackMaterial();
    try {
        assert.doesNotMatch(backMat.fragmentShader, /\bfbm3\s*\(/);
        assert.doesNotMatch(backMat.fragmentShader, /\bridgedFbm3\s*\(/);
        assert.doesNotMatch(backMat.fragmentShader, /\buTheme\b/);
    } finally {
        backMat.dispose();
    }

    for (const theme of COLLECTIBLE_THEME_IDS) {
        const frontMat = createEnergyShellMaterial(THREE.FrontSide, theme);
        try {
            assert.doesNotMatch(
                frontMat.fragmentShader,
                /\buTheme\b/,
                `${theme} front shader must compile as a single-theme shader without uTheme branching`,
            );
            const fbmCalls = (frontMat.fragmentShader.match(/\bfbm3\s*\(/g) ?? []).length;
            const ridgedCalls = (frontMat.fragmentShader.match(/\bridgedFbm3\s*\(/g) ?? []).length;
            // Subtract function declarations (each appears at most once as `float fbm3(` / `float ridgedFbm3(`).
            const fbmDecl = /\bfloat\s+fbm3\s*\(/.test(frontMat.fragmentShader) ? 1 : 0;
            const ridgedDecl = /\bfloat\s+ridgedFbm3\s*\(/.test(frontMat.fragmentShader) ? 1 : 0;
            const totalNoiseInvocations = (fbmCalls - fbmDecl) + (ridgedCalls - ridgedDecl);
            assert.ok(
                totalNoiseInvocations >= 1 && totalNoiseInvocations <= 2,
                `${theme} expected 1-2 3D noise calls per theme shader, got ${totalNoiseInvocations}`,
            );
        } finally {
            frontMat.dispose();
        }
    }
});

test('widget.ts integrates CollectibleShell with renderOrder 10 launcher icons, lazy creation, fallback, and 0 Hz idle freeze', async () => {
    const widgetSrc = await readFile(path.join(windowsRoot, 'src/renderer/widget.ts'), 'utf8');
    assert.match(widgetSrc, /mesh\.renderOrder\s*=\s*10/);
    assert.match(widgetSrc, /new CollectibleShell\(body\)/);
    assert.match(widgetSrc, /collectible\.dispose\(\)/);
    assert.match(widgetSrc, /arcOverdrive/);
    assert.match(widgetSrc, /collectibleAwakening/);
    assert.match(widgetSrc, /hasFailedShaderProgram/);
    assert.match(widgetSrc, /webglcontextlost/);
    assert.match(widgetSrc, /webglcontextrestored/);
    assert.match(widgetSrc, /falling back to classic glass/);
});

test('CollectibleShell shaders compile cleanly in headless Chromium WebGL2 with zero leaks', async t => {
    const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    if (!existsSync(chrome)) {
        t.skip('Google Chrome not found');
        return;
    }
    const { chromium } = await import('playwright');

    const built = await build({
        stdin: {
            contents: `
                import * as THREE from 'three';
                import { createBodyGeometry, createFaceGeometry, DISPLAY_TILT } from './src/core/geometry';
                import { FACES } from './src/shared/contracts';
                import { COLLECTIBLE_THEME_IDS } from './src/shared/collectibles';
                import { CollectibleShell } from './src/renderer/collectible';
                (window as any).__runCollectibleWebGLCheck = () => {
                    const canvas = document.createElement('canvas');
                    canvas.width = canvas.height = 256;
                    const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: 'low-power' });
                    renderer.setClearColor(0, 0);
                    const scene = new THREE.Scene();
                    const cube = new THREE.Group();
                    cube.quaternion.copy(DISPLAY_TILT);
                    scene.add(cube);
                    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
                    camera.position.z = 3.45;
                    const body = createBodyGeometry();
                    const faceMesh = new THREE.Mesh(createFaceGeometry('front'), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, opacity: 1 }));
                    faceMesh.renderOrder = 10;
                    cube.add(faceMesh);
                    const shell = new CollectibleShell(body);
                    cube.add(shell.root);

                    const results: any[] = [];
                    for (let i = 0; i < 80; i++) {
                        const theme = COLLECTIBLE_THEME_IDS[i % COLLECTIBLE_THEME_IDS.length];
                        shell.update({ theme, startedAt: Date.now() - 1200, isPreview: false }, i % 2 === 0, false, 0.7, new THREE.Vector3(0.1, 0.2, 0.5), camera.quaternion);
                        renderer.render(scene, camera);
                        if (i === COLLECTIBLE_THEME_IDS.length - 1) {
                            results.push({ mem5: { ...renderer.info.memory } });
                        }
                    }
                    const mem80 = { ...renderer.info.memory };
                    const runnable = renderer.info.programs?.every((p: any) => p.diagnostics?.runnable !== false) ?? true;
                    cube.remove(shell.root);
                    shell.dispose();
                    faceMesh.geometry.dispose();
                    (faceMesh.material as THREE.Material).dispose();
                    body.dispose();
                    const memAfterDispose = { ...renderer.info.memory };
                    renderer.dispose();
                    return { runnable, mem5: results[0].mem5, mem80, memAfterDispose };
                };
            `,
            resolveDir: windowsRoot,
            loader: 'ts',
        },
        bundle: true,
        write: false,
        platform: 'browser',
        format: 'iife',
    });

    const browser = await chromium.launch({ executablePath: chrome, headless: true });
    try {
        const page = await browser.newPage();
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.message));
        page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
        await page.setContent('<!doctype html><body></body>');
        await page.addScriptTag({ content: 'window.__name = (v) => v;' });
        await page.addScriptTag({ content: built.outputFiles[0].text });
        const result = await page.evaluate(() => (window as any).__runCollectibleWebGLCheck());
        assert.equal(result.runnable, true, 'All collectible WebGL2 programs must compile and link cleanly');
        assert.deepEqual(result.mem80, result.mem5, '80 theme switches must not allocate additional WebGL geometries or textures');
        assert.equal(result.memAfterDispose.geometries, 0, 'dispose() must free all geometries');
        assert.equal(result.memAfterDispose.textures, 0);
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
});
