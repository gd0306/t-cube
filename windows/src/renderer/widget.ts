import { animationCadence } from '../core/render-policy';
import { ThemeTransition } from '../core/theme-transition';
import * as THREE from 'three';
import {
    createBodyGeometry,
    createFaceGeometry,
    ICON_RECTS,
    WEBSITE_TITLE_RECTS,
    TEXTURE_SIZE,
    pickCube,
    pickSurfacePoint,
} from '../core/geometry';
import { SlimeMotion } from '../core/slime';
import { SlimeShell } from '../core/slime-geometry';
import { applyScrollRotation, DragRotation, IdleRotation, PrismMotion } from '../core/rotation';
import { FACES, type Appearance, type CollectibleThemeId, type Face, type Snapshot } from '../shared/contracts';
import { drawWebsiteGlobe, fitWebsiteTitle, padTransparentRGB, subscribe, wheelDelta } from './util';
import { gestureHit } from './state';
import { createGlassMaterial, updateGlassMaterial } from './glass';
import { OpticalTransition } from './optical-transition';
import { CollectibleShell } from './collectible';

const scene = new THREE.Scene(),
    cube = new THREE.Group();
scene.add(cube);
const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
camera.position.z = 3.45;
const renderer = new THREE.WebGLRenderer({
    alpha: true,
    antialias: true,
    premultipliedAlpha: true,
    powerPreference: 'low-power',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setClearColor(0, 0);
const gl = renderer.getContext() as WebGL2RenderingContext;
const FRAME_FENCE_TIMEOUT_MS = 2000;
let pendingFrame: WebGLSync | null = null;
let frameSubmittedAt = 0;
let resizePending = true;
document.body.prepend(renderer.domElement);
renderer.domElement.setAttribute('role', 'img');
renderer.domElement.setAttribute('aria-label', 'T-Cube');
const idle = new IdleRotation(),
    dragRotation = new DragRotation(),
    motion = new PrismMotion();
cube.quaternion.copy(idle.orientation);
const body = createBodyGeometry();
let slimeShell: SlimeShell | undefined;
let slime = new SlimeMotion();
let physicalMaterial: Appearance['material'] = 'glass';
const contactRay = new THREE.Raycaster();
const contactNdc = new THREE.Vector2();
const hitRay = new THREE.Raycaster();
const hitNdc = new THREE.Vector2();
const glass = new THREE.Mesh(body, createGlassMaterial());
glass.name = 'glass-shell';
cube.add(glass);
const pearl = new THREE.Mesh(
    body,
    new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, opacity: 0.25 * 0.55 }),
);
cube.add(pearl);
const chroma = new THREE.Mesh(
    body,
    new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, opacity: 0.25 }),
);
cube.add(chroma);
const energy = new THREE.Mesh(
    new THREE.SphereGeometry(0.26, 32, 16),
    new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, opacity: 0.025 }),
);
cube.add(energy);
const themeTransition = new ThemeTransition();
const opticalLayers = [
    { mesh: pearl, layer: 'pearl', blend: new OpticalTransition(pearl.material) },
    { mesh: chroma, layer: 'chroma', blend: new OpticalTransition(chroma.material) },
    { mesh: energy, layer: 'energy', blend: new OpticalTransition(energy.material) },
] as const;
for (const { mesh, layer } of opticalLayers) mesh.name = `optical-${layer}`;
const faceMaterials = new Map<Face, THREE.MeshBasicMaterial>();
const faceMeshes = new Map<Face, THREE.Mesh>();
const faceKeys = new Map<Face, string>();
for (const face of FACES) {
    const material = new THREE.MeshBasicMaterial({
        transparent: true,
        depthWrite: false,
        alphaTest: 0.005,
    });
    const mesh = new THREE.Mesh(createFaceGeometry(face), material);
    mesh.renderOrder = 10;
    mesh.visible = false;
    faceMaterials.set(face, material);
    faceMeshes.set(face, mesh);
    cube.add(mesh);
}
const opticalColorA = new THREE.Color();
const opticalColorB = new THREE.Color();
const opticalScratch = new THREE.Color();
const opticalWhite = new THREE.Color(0xffffff);
const opticalWarm = new THREE.Color().setRGB(1, 0.83, 0.67);
let atlasCanvas: HTMLCanvasElement | null = null;
let collectible: CollectibleShell | undefined;
let collectibleActiveTime = 0;
let lastCollectibleTheme: CollectibleThemeId | null = null;
let lastCollectibleStartedAt = -1;
let failedCollectibleKey: string | null = null;
let verifiedCollectibleKey: string | null = null;
let webglContextLost = false;
let snapshot: Snapshot | undefined,
    appearanceKey = '',
    iconKey = '',
    last = 0,
    timer = 0;
function optical(layer: 'pearl' | 'chroma' | 'energy', appearance: Appearance): THREE.DataTexture {
    const w = 512,
        h = 256,
        pixels = new Uint8Array(w * h * 4);
    opticalColorA.set(appearance.primaryHex).convertLinearToSRGB();
    opticalColorB.set(appearance.secondaryHex).convertLinearToSRGB();
    const gaussian = (v: number, center: number, width: number) =>
        Math.exp(-(((v - center) / width) ** 2));
    for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
            const u = x / w,
                v = 1 - y / (h - 1),
                wave = 0.5 + 0.5 * Math.cos(2 * Math.PI * u);
            let alpha: number;
            if (layer === 'pearl') {
                opticalScratch.setRGB(0.94, 0.98, 1);
                const soft = appearance.material === 'slime';
                alpha =
                    ((soft ? 0.68 : 0.2) * gaussian(v, 0.7 + 0.12 * Math.cos(2 * Math.PI * u), soft ? 0.045 : 0.055) +
                        (soft ? 0.10 : 0.035) * gaussian(v, 0.72, soft ? 0.20 : 0.22)) *
                    (0.35 + 0.65 * wave * wave);
            } else {
                const mix =
                    0.5 + 0.5 * Math.sin(2 * Math.PI * (u + (layer === 'chroma' ? 0.12 : 0)));
                opticalScratch.copy(opticalColorA).lerp(opticalColorB, mix);
                if (layer === 'energy') {
                    opticalScratch.lerp(opticalWhite, 0.35);
                    const first = 0.5 + 0.2 * Math.sin(4 * Math.PI * u),
                        second = 0.48 + 0.24 * Math.cos(2 * Math.PI * u + 0.8),
                        third = 0.52 + 0.18 * Math.sin(6 * Math.PI * u + 1.7);
                    alpha =
                        Math.min(
                            1,
                            0.72 *
                                (gaussian(v, first, 0.012) +
                                    gaussian(v, second, 0.014) +
                                    gaussian(v, third, 0.01)) +
                                0.06 * (gaussian(v, first, 0.045) + gaussian(v, second, 0.045)),
                        ) * gaussian(v, 0.5, 0.32);
                } else if (appearance.surfaceStyle === 'iridescent') {
                    opticalScratch.lerp(
                        opticalWarm,
                        0.46 * Math.max(0, Math.sin(2 * Math.PI * (u - 0.18))) ** 6,
                    );
                    alpha =
                        gaussian(v, 0.38 + 0.14 * Math.sin(2 * Math.PI * u), 0.2) *
                        (0.06 + 0.09 * wave ** 4);
                } else if (appearance.surfaceStyle === 'moonstone') {
                    opticalScratch.lerp(opticalWhite, 0.65);
                    alpha = gaussian(v, 0.52, 0.28) * (0.04 + 0.08 * wave);
                } else if (appearance.surfaceStyle === 'aurora') {
                    opticalScratch.lerp(opticalWhite, 0.15);
                    alpha =
                        gaussian(v, 0.45 + 0.15 * Math.sin(2 * Math.PI * u), 0.16) *
                        (0.07 + 0.12 * wave * wave);
                } else {
                    opticalScratch.lerp(opticalWhite, 0.2);
                    alpha = gaussian(v, 0.42, 0.24) * (0.025 + 0.055 * wave * wave);
                }
            }
            const i = (y * w + x) * 4;
            pixels[i] = opticalScratch.r * 255;
            pixels[i + 1] = opticalScratch.g * 255;
            pixels[i + 2] = opticalScratch.b * 255;
            pixels[i + 3] = alpha * 255;
        }
    const texture = new THREE.DataTexture(pixels, w, h, THREE.RGBAFormat);
    texture.wrapS = THREE.RepeatWrapping;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearFilter;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    return texture;
}
function updateAppearance(appearance: Appearance, immediate = false) {
    const key = JSON.stringify(appearance);
    if (key === appearanceKey) return;
    appearanceKey = key;
    if (appearance.material !== physicalMaterial) {
        physicalMaterial = appearance.material;
        slime = new SlimeMotion();
        if (physicalMaterial === 'slime') slimeShell ??= new SlimeShell(body);
        slimeShell?.reset();
        const geometry = physicalMaterial === 'slime' ? slimeShell!.geometry : body;
        for (const mesh of [glass, pearl, chroma]) mesh.geometry = geometry;
    }
    // Generate only the new endpoint maps. Animation frames change uniforms alone.
    const maps = opticalLayers.map(({ layer }) => optical(layer, appearance));
    const now = performance.now(), previousProgress = themeTransition.progress(now);
    themeTransition.retarget(appearance, now, immediate || snapshot!.state.reducedMotion);
    const targetEnergy = appearance.glowIntensity * (appearance.surfaceStyle === 'clear' ? 0 : appearance.surfaceStyle === 'moonstone' ? 0.1 : 0.2);
    for (const [index, { blend, layer }] of opticalLayers.entries())
        blend.retarget(maps[index], previousProgress, themeTransition.active(now),
            layer === 'pearl' ? 1 : layer === 'chroma' ? appearance.glowIntensity : targetEnergy);
}
let textureVersion = 0;
async function updateIcons(data: Snapshot, previousIcons?: Snapshot['icons']) {
    // subscribe retains the same icon payload until the next icons event.
    const key = JSON.stringify(data.state.configuration.groups);
    if (previousIcons === data.icons && key === iconKey) return;
    iconKey = key;
    const version = ++textureVersion;

    // Determine which faces actually changed, and release textures immediately for empty faces.
    const dirtyFaces: Face[] = [];
    const neededIconIds = new Set<string>();
    for (const face of FACES) {
        const slots = data.state.configuration.groups[face].slots;
        const hasAnyItem = slots.some(item => item !== null);
        const faceKey = hasAnyItem
            ? JSON.stringify(slots.map(item => (item ? [item.id, item.kind, item.name, data.icons[item.id] ?? null] : null)))
            : '';
        if (faceKey === (faceKeys.get(face) ?? '')) continue;
        if (!hasAnyItem) {
            faceKeys.set(face, '');
            const material = faceMaterials.get(face)!;
            material.map?.dispose();
            material.map = null;
            material.needsUpdate = true;
            faceMeshes.get(face)!.visible = false;
            continue;
        }
        dirtyFaces.push(face);
        for (const item of slots) {
            if (item && data.icons[item.id]) neededIconIds.add(item.id);
        }
    }

    if (!dirtyFaces.length) {
        requestUpdate();
        return;
    }

    const images = new Map<string, HTMLImageElement>();
    await Promise.all(
        [...neededIconIds].map(
            (id) =>
                new Promise<void>((resolve) => {
                    const url = data.icons[id];
                    if (!url) { resolve(); return; }
                    const image = new Image();
                    image.onload = () => {
                        images.set(id, image);
                        resolve();
                    };
                    image.onerror = () => resolve();
                    image.src = url;
                }),
        ),
    );
    if (version !== textureVersion) return;

    atlasCanvas ??= document.createElement('canvas');
    atlasCanvas.width = atlasCanvas.height = TEXTURE_SIZE;
    const ctx = atlasCanvas.getContext('2d')!;
    try {
        for (const face of dirtyFaces) {
            const slots = data.state.configuration.groups[face].slots;
            ctx.clearRect(0, 0, TEXTURE_SIZE, TEXTURE_SIZE);
            slots.forEach((item, i) => {
                const image = item && images.get(item.id);
                if (image) {
                    const r = ICON_RECTS[i];
                    ctx.drawImage(image, r.x, r.y, r.width, r.height);
                }
                if (item?.kind === 'website') {
                    const r = WEBSITE_TITLE_RECTS[i];
                    ctx.font = '600 54px system-ui';
                    const markSize = 42, gap = 12;
                    const title = fitWebsiteTitle(item.name, r.width - 24 - markSize - gap, text => ctx.measureText(text).width);
                    if (title) {
                        ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
                        ctx.beginPath(); ctx.roundRect(r.x, r.y, r.width, r.height, 20); ctx.fill();
                        ctx.fillStyle = 'white';
                        const contentWidth = markSize + gap + ctx.measureText(title).width;
                        const left = r.x + (r.width - contentWidth) / 2;
                        drawWebsiteGlobe(ctx, left, r.y + (r.height - markSize) / 2, markSize);
                        ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
                        ctx.fillText(title, left + markSize + gap, r.y + r.height / 2);
                    }
                }
            });
            const pixels = ctx.getImageData(0, 0, TEXTURE_SIZE, TEXTURE_SIZE);
            padTransparentRGB(pixels.data, TEXTURE_SIZE, TEXTURE_SIZE);
            // DataTexture preserves RGB in transparent texels, unlike a canvas upload.
            const texture = new THREE.DataTexture(
                pixels.data,
                TEXTURE_SIZE,
                TEXTURE_SIZE,
                THREE.RGBAFormat,
            );
            texture.flipY = true;
            texture.colorSpace = THREE.SRGBColorSpace;
            texture.magFilter = THREE.LinearFilter;
            texture.minFilter = THREE.LinearMipmapLinearFilter;
            texture.generateMipmaps = true;
            texture.needsUpdate = true;
            const material = faceMaterials.get(face)!;
            material.map?.dispose();
            material.map = texture;
            material.needsUpdate = true;
            faceMeshes.get(face)!.visible = true;
            faceKeys.set(
                face,
                JSON.stringify(slots.map(item => (item ? [item.id, item.kind, item.name, data.icons[item.id] ?? null] : null))),
            );
        }
    } finally {
        // Release the 4 MiB 2D backing store between icon updates.
        atlasCanvas.width = atlasCanvas.height = 1;
    }
    requestUpdate();
}
const metrics = { frames: 0, cadence: 0 };
function disposeCollectible() {
    if (collectible) {
        cube.remove(collectible.root);
        collectible.dispose();
        collectible = undefined;
    }
    collectibleActiveTime = 0;
    lastCollectibleTheme = null;
    lastCollectibleStartedAt = -1;
    glass.visible = pearl.visible = chroma.visible = true;
}
function collectibleStateKey(presentation: NonNullable<Snapshot['state']['collectible']>): string {
    return `${presentation.theme}:${presentation.startedAt}`;
}
function hasFailedShaderProgram(): boolean {
    const programs = renderer.info.programs as Array<{ diagnostics?: { runnable?: boolean } }> | null;
    return programs?.some(program => program.diagnostics?.runnable === false) ?? false;
}
function renderClassicCube(
    state: Snapshot['state'],
    dt: number,
    themeProgress: number,
    palette: ReturnType<ThemeTransition['sample']>,
) {
    disposeCollectible();
    if (physicalMaterial === 'slime') {
        // Use the same native DIP cursor/frame sample that drives hover zoom.
        // DOM enter/move events can be absent on an inactive transparent window.
        const pointer = state.pointer;
        if (pointer && state.hovered && !state.interactionActive && !state.reducedMotion
            && pointer.x >= 0 && pointer.y >= 0 && pointer.x <= 1 && pointer.y <= 1) {
            contactRay.setFromCamera(contactNdc.set(pointer.x * 2 - 1, 1 - pointer.y * 2), camera);
            slime.setContact(pickSurfacePoint(contactRay.ray, cube.quaternion));
        } else slime.setContact(null);
        const wasActive = slime.isActive;
        slime.step(dt || 1 / 30, state.reducedMotion);
        if (wasActive || slime.isActive || state.reducedMotion) slimeShell!.update(slime.deformation);
    }
    for (const { blend } of opticalLayers) blend.update(themeProgress);
    updateGlassMaterial(glass.material, state.displayedAppearance, motion.engagement, palette);
    pearl.material.map!.offset.x = -motion.phase;
    chroma.material.map!.offset.x = motion.phase;
    energy.material.map!.offset.x = motion.phase;
    const opacity = physicalMaterial === 'slime' ? 0.55 : 0.25;
    pearl.material.opacity = opacity * (0.55 + 0.2 * motion.engagement);
    chroma.material.opacity =
        opacity * 1.15 *
        (0.55 + 0.25 * motion.engagement) *
        (0.94 + 0.06 * Math.sin(motion.phase * 2 * Math.PI));
    energy.material.opacity =
        opacity *
        (1 - 0.86 * motion.engagement);
    energy.visible = palette.energy > 0;
}
function normalizedCollectiblePointer(state: Snapshot['state']): { x: number; y: number } | null {
    const candidate = state.pointer ?? state.hoverPointer;
    if (candidate && candidate.x >= 0 && candidate.y >= 0 && candidate.x <= 1 && candidate.y <= 1) {
        return candidate;
    }
    if (!hoverPoint) return null;
    const rect = renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = (hoverPoint.x - rect.left) / rect.width;
    const y = (hoverPoint.y - rect.top) / rect.height;
    return x >= 0 && y >= 0 && x <= 1 && y <= 1 ? { x, y } : null;
}
function render() {
    window.clearTimeout(timer);
    timer = 0;
    if (!snapshot?.state.visible || document.hidden || webglContextLost) {
        disposeCollectible();
        last = 0;
        return;
    }
    // A timer can outrun the GPU. Resizing a backed-up canvas can then block
    // the same thread that receives pointer events. Poll without waiting and
    // coalesce changes into the latest snapshot and window size.
    if (pendingFrame) {
        // Retire stale fences too, so a missing driver signal cannot permanently stop rendering.
        if (gl.clientWaitSync(pendingFrame, 0, 0) === gl.TIMEOUT_EXPIRED
            && performance.now() - frameSubmittedAt < FRAME_FENCE_TIMEOUT_MS) {
            timer = window.setTimeout(render, 16);
            return;
        }
        gl.deleteSync(pendingFrame);
        pendingFrame = null;
    }
    if (resizePending) {
        renderer.setSize(window.innerWidth, window.innerHeight, false);
        resizePending = false;
    }
    const now = performance.now(),
        dt = last ? Math.min((now - last) / 1000, 0.1) : 0;
    last = now;
    const state = snapshot.state,
        paused =
            state.hovered ||
            state.interactionActive ||
            state.reducedMotion ||
            !state.configuration.autoRotatesWhenIdle || (state.idlePowerSaving === true && !state.hovered);
    cube.quaternion.copy(idle.step(dt, paused));
    const phase = motion.phase;
    motion.step(dt, state.hovered, state.reducedMotion);
    if (state.idlePowerSaving === true && !state.hovered) motion.phase = phase;
    for (const material of faceMaterials.values()) material.opacity = state.hovered ? 1 : 0;
    let classicGlow = 0;
    let collectibleAwakening = false;
    let renderedCollectible = false;
    const presentation = state.collectible;
    const presentationKey = presentation ? collectibleStateKey(presentation) : null;
    if (presentation && presentationKey !== failedCollectibleKey) {
        try {
            glass.visible = pearl.visible = chroma.visible = energy.visible = false;
            motion.engagement = state.hovered ? 1 : 0;
            if (!collectible) {
                collectible = new CollectibleShell(body);
                cube.add(collectible.root);
            }
            if (presentation.theme !== lastCollectibleTheme || presentation.startedAt !== lastCollectibleStartedAt) {
                lastCollectibleTheme = presentation.theme;
                lastCollectibleStartedAt = presentation.startedAt;
                collectibleActiveTime = 0;
            }
            const wantsAnimation = !state.reducedMotion && (
                state.hovered
                || state.interactionActive
                || state.idlePowerSaving !== true
            );
            const candidateTime = state.reducedMotion ? 0 : (wantsAnimation ? collectibleActiveTime + dt : collectibleActiveTime);
            let contact: THREE.Vector3 | null = null;
            if (presentation.theme === 'arcOverdrive' && state.hovered && !state.interactionActive && !state.reducedMotion) {
                const p = normalizedCollectiblePointer(state);
                if (p) {
                    contactRay.setFromCamera(contactNdc.set(p.x * 2 - 1, 1 - p.y * 2), camera);
                    contact = pickSurfacePoint(contactRay.ray, cube.quaternion);
                }
            }
            collectibleAwakening = collectible.update(
                presentation,
                state.hovered,
                state.reducedMotion,
                candidateTime,
                contact,
                camera.quaternion,
            );
            if (collectibleAwakening) {
                collectibleActiveTime = state.reducedMotion ? 0 : (wantsAnimation ? candidateTime : collectibleActiveTime + dt);
            } else if (wantsAnimation) {
                collectibleActiveTime = candidateTime;
            } else if (contact !== null) {
                collectible.update(presentation, state.hovered, state.reducedMotion, collectibleActiveTime, null, camera.quaternion);
            }
            renderer.render(scene, camera);
            if (presentationKey !== verifiedCollectibleKey) {
                if (hasFailedShaderProgram()) {
                    throw new Error(`Collectible WebGL program failed for theme ${presentation.theme}`);
                }
                verifiedCollectibleKey = presentationKey;
            }
            renderedCollectible = true;
        } catch (error) {
            console.error('[widget] Collectible render failed, falling back to classic glass:', error);
            failedCollectibleKey = presentationKey;
            verifiedCollectibleKey = null;
            collectibleAwakening = false;
            updateAppearance(state.displayedAppearance, true);
        }
    }
    if (!renderedCollectible) {
        if (state.reducedMotion) themeTransition.finish();
        const palette = themeTransition.sample(now);
        classicGlow = palette.glow;
        renderClassicCube(state, dt, themeTransition.progress(now), palette);
        renderer.render(scene, camera);
    }
    pendingFrame = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    frameSubmittedAt = performance.now();
    updateWebsiteTooltip();
    metrics.frames++;
    const isCollectible = renderedCollectible;
    const cadence = animationCadence({visible: state.visible, documentVisible: !document.hidden,
        hovered: state.hovered, interacting: state.interactionActive, reducedMotion: state.reducedMotion,
        autoRotates: state.configuration.autoRotatesWhenIdle, idlePowerSaving: state.idlePowerSaving === true,
        slimeActive: !isCollectible && physicalMaterial === 'slime' && slime.isActive,
        settling: !isCollectible && Math.abs(motion.engagement - (state.hovered ? 1 : 0)) > 0.001,
        glow: classicGlow,
        themeTransition: !isCollectible && themeTransition.active(now),
        collectibleAwakening,
        collectibleContinuous: isCollectible && state.idlePowerSaving !== true});
    metrics.cadence = cadence;
    if (!cadence) last = 0;
    timer = cadence ? window.setTimeout(render, 1000 / cadence) : 0;
}
function requestUpdate() {
    if (!timer && snapshot?.state.visible && !document.hidden && !webglContextLost)
        timer = window.setTimeout(render, 1000 / 30);
}
export const controller = { metrics, scene, cube, camera, renderer, render, requestUpdate };
function releaseWidgetGeometry() {
    for (const mesh of faceMeshes.values()) mesh.geometry.dispose();
    body.dispose();
    slimeShell?.geometry.dispose();
    energy.geometry.dispose();
}
window.addEventListener('pagehide', () => {
    window.clearTimeout(timer);
    if (pendingFrame) gl.deleteSync(pendingFrame);
    pendingFrame = null;
    disposeCollectible();
    for (const { blend } of opticalLayers) blend.dispose();
    for (const material of faceMaterials.values()) {
        material.map?.dispose();
        material.dispose();
    }
    releaseWidgetGeometry();
    renderer.dispose();
});
function resize() {
    const w = window.innerWidth,
        h = window.innerHeight;
    resizePending = true;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    requestUpdate();
}
window.addEventListener('resize', resize);
document.addEventListener('visibilitychange', () => {
    if (document.hidden) disposeCollectible();
    requestUpdate();
});
renderer.domElement.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    webglContextLost = true;
    pendingFrame = null;
    window.clearTimeout(timer);
    timer = 0;
    last = 0;
    disposeCollectible();
    // Detach Three.js disposal listeners belonging to the lost context.
    // Keep the CPU geometry and pixels for re-upload when rendering resumes.
    releaseWidgetGeometry();
    for (const material of faceMaterials.values()) material.map?.dispose();
    for (const { mesh, blend } of opticalLayers) {
        const previous = blend.uniforms.previousMap.value;
        if (previous !== mesh.material.map) previous?.dispose();
        mesh.material.map?.dispose();
    }
});
renderer.domElement.addEventListener('webglcontextrestored', () => {
    webglContextLost = false;
    failedCollectibleKey = null;
    verifiedCollectibleKey = null;
    last = 0;
    requestUpdate();
});
resize();
function restingCollectible(state: Snapshot['state']): boolean {
    return !!state.collectible && collectibleStateKey(state.collectible) === verifiedCollectibleKey
        && state.visible && state.idlePowerSaving === true && !state.hovered && !state.interactionActive && !state.rotationDrag;
}
subscribe((data) => {
    const previous = snapshot;
    idle.orientation.copy(dragRotation.apply(data.state.rotationDrag, idle.orientation));
    cube.quaternion.copy(idle.orientation);
    snapshot = data;
    document.body.dataset.hovered = String(data.state.hovered);
    if (!data.state.collectible) {
        failedCollectibleKey = null;
        verifiedCollectibleKey = null;
    }
    if (!data.state.collectible || !data.state.visible || document.hidden) disposeCollectible();
    // Classic themes keep cycling in the host. Build optical maps only when glass is visible,
    // including the fallback after a shader failure, and resume on the latest palette.
    if (!data.state.collectible || collectibleStateKey(data.state.collectible) === failedCollectibleKey) {
        updateAppearance(data.state.displayedAppearance, !!previous?.state.collectible && !data.state.collectible);
    }
    void updateIcons(data, previous?.icons);
    if (collectible && previous && restingCollectible(previous.state) && restingCollectible(data.state)
        && previous.state.reducedMotion === data.state.reducedMotion) return;
    requestUpdate();
});
window.tcube.onError((message) => {
    const status = document.querySelector<HTMLElement>('#status')!;
    status.textContent = message;
    setTimeout(() => {
        if (status.textContent === message) status.textContent = '';
    }, 5000);
});
let active: { button: 0 | 2; id: Promise<number>; ended: boolean } | null = null;
let hoverPoint: { x: number; y: number } | null = null;
let tooltipKey = '';
function hitAtPoint(x: number, y: number, direct: boolean) {
    if (!snapshot) return null;
    const rect = renderer.domElement.getBoundingClientRect();
    hitRay.setFromCamera(hitNdc.set(
        ((x - rect.left) / rect.width) * 2 - 1,
        1 - ((y - rect.top) / rect.height) * 2), camera);
    return pickCube(hitRay.ray, cube.quaternion, direct, snapshot.state.configuration.groups);
}
const hoverTooltip = document.querySelector<HTMLElement>('#hover-tooltip');
function updateWebsiteTooltip() {
    if (!snapshot?.state.hovered) {
        if (tooltipKey === '') return;
        tooltipKey = '';
        if (renderer.domElement.title !== '') renderer.domElement.title = '';
        renderer.domElement.setAttribute('aria-label', 'T-Cube');
        if (hoverTooltip) {
            hoverTooltip.hidden = true;
            hoverTooltip.textContent = '';
        }
        return;
    }
    // Inactive transparent windows may not receive DOM pointermove. New hosts publish their
    // existing native cursor sample; only older hosts fall back to DOM coordinates.
    const native = snapshot.state.hoverPointer;
    const rect = renderer.domElement.getBoundingClientRect();
    const point = native === undefined ? hoverPoint : native
        ? { x: rect.left + native.x * rect.width, y: rect.top + native.y * rect.height } : null;
    // The cube pauses on hover. Reuse its hit until the pointer, pose, layout or item changes.
    const key = point
        ? [point.x, point.y, ...cube.quaternion.toArray(), innerWidth, innerHeight, textureVersion].join(':') : '';
    if (key === tooltipKey) return;
    tooltipKey = key;
    const hit = point ? hitAtPoint(point.x, point.y, true) : null;
    const item = hit?.slot !== null && hit ? snapshot?.state.configuration.groups[hit.face].slots[hit.slot] : null;
    const title = item ? item.name : '';
    if (renderer.domElement.title !== title) renderer.domElement.title = title;
    renderer.domElement.setAttribute('aria-label', title || 'T-Cube');
    if (hoverTooltip) {
        if (title && point) {
            hoverTooltip.textContent = title;
            hoverTooltip.hidden = false;
            const y = point.y > 46 ? Math.max(8, point.y - 36) : Math.min(innerHeight - 34, point.y + 20);
            hoverTooltip.style.top = `${Math.round(y)}px`;
        } else {
            hoverTooltip.hidden = true;
            hoverTooltip.textContent = '';
        }
    }
}
renderer.domElement.addEventListener('pointermove', event => {
    hoverPoint = { x: event.clientX, y: event.clientY };
    updateWebsiteTooltip();
});
renderer.domElement.addEventListener('pointerleave', () => { hoverPoint = null; updateWebsiteTooltip(); });
renderer.domElement.addEventListener('contextmenu', (event) => event.preventDefault());
renderer.domElement.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 && event.button !== 2) return;
    if (active && !snapshot?.state.interactionActive) active = null;
    if (active) return;
    event.preventDefault();
    renderer.domElement.setPointerCapture(event.pointerId);
    const button = event.button as 0 | 2;
    active = { button, id: window.tcube.beginPointer(button), ended: false };
});
function end(event: PointerEvent) {
    const gesture = active;
    if (!gesture || gesture.ended) return;
    gesture.ended = true;
    active = null;
    const hit = gestureHit(event.type, () => hitAtPoint(event.clientX, event.clientY,
        !snapshot?.state.configuration.expandsFacesOnClick));
    void gesture.id
        .then((gestureId) =>
            window.tcube.endPointer({
                gestureId,
                button: gesture.button,
                hit,
                cancelled: event.type !== 'pointerup',
            }),
        )
        .catch(console.error);
}
renderer.domElement.addEventListener('pointerup', end);
renderer.domElement.addEventListener('pointercancel', end);
renderer.domElement.addEventListener('lostpointercapture', end);
let lastMascotSpinSentAt = 0;
renderer.domElement.addEventListener(
    'wheel',
    (event) => {
        event.preventDefault();
        const delta = wheelDelta(event.deltaX, event.deltaY, event.shiftKey, event.deltaMode);
        idle.orientation.copy(
            applyScrollRotation(idle.orientation, delta.dx, delta.dy, delta.precise),
        );
        cube.quaternion.copy(idle.orientation);
        const now = performance.now();
        if (now - lastMascotSpinSentAt >= 120) {
            lastMascotSpinSentAt = now;
            void window.tcube.notifyMascotCubeSpin?.({ dx: delta.dx, dy: delta.dy })?.catch(() => undefined);
        }
        requestUpdate();
    },
    { passive: false },
);

renderer.domElement.addEventListener('pointerdown',()=>{renderer.domElement.classList.add('clicked');setTimeout(()=>renderer.domElement.classList.remove('clicked'),160);});
document.body.addEventListener('dragover',event=>{if(event.dataTransfer?.types.includes('text/plain'))event.preventDefault();});
document.body.addEventListener('drop',event=>{const text=event.dataTransfer?.getData('text/plain');if(text&&!event.dataTransfer?.files.length){event.preventDefault();void window.tcube.showLibrary(text).catch(console.error);}});
