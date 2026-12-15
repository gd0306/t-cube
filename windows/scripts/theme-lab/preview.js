import * as T from 'three';
import {
    createBodyGeometry,
    createFaceGeometry,
    DISPLAY_TILT,
    ICON_RECTS,
    pickSurfacePoint,
    TEXTURE_SIZE,
} from '../../src/core/geometry';
import { animationCadence } from '../../src/core/render-policy';
import { applyScrollRotation, DragRotation } from '../../src/core/rotation';
import { FACES } from '../../src/shared/contracts';
import {
    COLLECTIBLE_AWAKENING_DURATION,
    COLLECTIBLE_MAX_ENVELOPE,
    CollectibleShell,
    LAB_THEMES,
} from './lab-material';

const $ = (id) => document.getElementById(id);
const canvas = $('cube');
const pressed = (id) => $(id).ariaPressed === 'true';
const toggle = (id) => { $(id).ariaPressed = String(!pressed(id)); };

function sampleIcons() {
    const tile = document.createElement('canvas');
    tile.width = tile.height = 512;
    const ctx = tile.getContext('2d');
    const symbols = ['>_', '✦', '♫', '✓'];
    const colors = ['#223450', '#406eee', '#e63d6a', '#079873'];
    ICON_RECTS.forEach(({ x, y, width, height }, i) => {
        ctx.save();
        ctx.scale(tile.width / TEXTURE_SIZE, tile.height / TEXTURE_SIZE);
        ctx.translate(x + width / 2, y + height / 2);
        ctx.fillStyle = colors[i];
        ctx.strokeStyle = '#ffffffcc';
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.roundRect(-width / 2, -height / 2, width, height, 50);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#fff';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';
        ctx.font = i ? 'bold 145px system-ui' : 'bold 112px monospace';
        ctx.fillText(symbols[i], 0, 0);
        ctx.restore();
    });
    const texture = new T.CanvasTexture(tile);
    texture.colorSpace = T.SRGBColorSpace;
    return texture;
}

async function start() {
    const renderer = new T.WebGLRenderer({
        canvas,
        alpha: true,
        antialias: true,
        premultipliedAlpha: true,
        powerPreference: 'low-power',
    });
    renderer.setClearColor(0, 0);

    const camera = new T.PerspectiveCamera(32, 1, 0.1, 100);
    camera.position.z = 3.45;

    const scene = new T.Scene();
    const cube = new T.Group();
    scene.add(cube);
    cube.quaternion.copy(DISPLAY_TILT);

    const body = createBodyGeometry();
    const shell = new CollectibleShell(body);
    cube.add(shell.root);

    const iconMaterial = new T.MeshBasicMaterial({
        map: sampleIcons(),
        transparent: true,
        depthWrite: false,
        alphaTest: 0.005,
    });
    const icons = new T.Group();
    for (const face of FACES) {
        const mesh = new T.Mesh(createFaceGeometry(face), iconMaterial);
        mesh.renderOrder = 10;
        icons.add(mesh);
    }
    cube.add(icons);
    icons.visible = false;

    const accentForTheme = (item, light) => (light ? item.lightInk : item.accent);

    // Render 5 static thumbnails once with the shared renderer.
    renderer.setSize(192, 192, false);
    const tiles = LAB_THEMES.map((item, i) => {
        shell.update({ theme: item.id, startedAt: 0, isPreview: false }, false, false, 0, null, camera.quaternion);
        renderer.render(scene, camera);
        const button = document.createElement('button');
        button.className = 'tile';
        button.type = 'button';
        button.dataset.theme = item.id;
        const image = new Image();
        image.src = canvas.toDataURL();
        image.alt = '';
        const label = document.createElement('b');
        const tier = document.createElement('small');
        label.textContent = item.displayName;
        tier.textContent = item.rarity;
        button.append(image, label, tier);
        button.onclick = () => select(i);
        $('catalog').append(button);
        return button;
    });

    let index = 4; // Start showcasing SP 视界奇点
    let awakeningStartedAt = 0;
    let activeTime = 0;
    let timer = 0;
    let lastTickMs = 0;
    let pointerHovered = false;
    let dragging = false;
    let turn = null;
    let turnStartedMs = 0;
    let contact = null;
    const pointer = new T.Vector2();
    const raycaster = new T.Raycaster();
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    $('motion').ariaPressed = String(motion.matches);

    const isReduced = () => pressed('motion');
    const isHovered = () => pressed('icons') || pointerHovered;

    function syncPlayButton(awakening) {
        if (isReduced()) {
            $('play').textContent = '查看静态姿态';
            return;
        }
        $('play').textContent = awakening ? '停止觉醒' : '重播觉醒';
    }

    function syncTelemetry(phase, cadence) {
        const item = LAB_THEMES[index];
        const env = shell.envelopeRadius(item.id);
        canvas.dataset.theme = item.id;
        canvas.dataset.phase = phase.toFixed(3);
        canvas.dataset.cadence = String(cadence);
        canvas.dataset.active = String(cadence > 0);
        canvas.dataset.icons = String(icons.visible);
        canvas.dataset.frame = String(renderer.info.render.frame);
        canvas.dataset.textures = String(renderer.info.memory.textures);
        canvas.dataset.meshes = String(renderer.info.memory.geometries);
        canvas.dataset.envelope = env.toFixed(4);
        $('telemetry').textContent =
            `cadence: ${cadence} Hz · phase: ${phase.toFixed(2)} · rMax: ${env.toFixed(4)} / ${COLLECTIBLE_MAX_ENVELOPE} · geo: ${renderer.info.memory.geometries} · tex: ${renderer.info.memory.textures}`;
    }

    function clearLoop() {
        if (timer) {
            clearTimeout(timer);
            timer = 0;
        }
        lastTickMs = 0;
    }

    function renderFrame(dt = 0) {
        if (document.hidden) {
            clearLoop();
            syncTelemetry(1, 0);
            syncPlayButton(false);
            return;
        }

        const item = LAB_THEMES[index];
        const reduced = isReduced();
        const hovered = isHovered();
        icons.visible = hovered;

        const size = Math.max(1, Math.round(canvas.getBoundingClientRect().width * Math.min(devicePixelRatio, 2)));
        if (canvas.width !== size || canvas.height !== size) {
            renderer.setSize(size, size, false);
        }

        if (turn) {
            const u = Math.min(1, Math.max(0, performance.now() - turnStartedMs) / 420);
            const eased = u * u * (3 - 2 * u);
            cube.quaternion.slerpQuaternions(turn.from, turn.to, eased);
            if (u >= 1) turn = null;
        }

        const wantsAnimation = !reduced && (pointerHovered || dragging || Boolean(turn));
        const candidateTime = reduced ? 0 : activeTime + dt;
        const activeContact = item.id === 'arcOverdrive' && pointerHovered && !reduced ? contact : null;

        let awakening = shell.update(
            { theme: item.id, startedAt: awakeningStartedAt, isPreview: false },
            hovered,
            reduced,
            candidateTime,
            activeContact,
            camera.quaternion,
        );

        if (awakening || wantsAnimation) {
            activeTime = candidateTime;
        } else {
            if (candidateTime !== 0 || activeContact !== null) {
                shell.update(
                    { theme: item.id, startedAt: awakeningStartedAt, isPreview: false },
                    hovered,
                    reduced,
                    0,
                    null,
                    camera.quaternion,
                );
            }
            activeTime = 0;
        }

        const phase = !reduced && awakeningStartedAt > 0
            ? Math.min(1, Math.max(0, (Date.now() - awakeningStartedAt) / (COLLECTIBLE_AWAKENING_DURATION * 1000)))
            : 1;
        if (!awakening) awakeningStartedAt = 0;

        renderer.render(scene, camera);

        const cadence = animationCadence({
            visible: true,
            documentVisible: !document.hidden,
            hovered: pointerHovered,
            interacting: dragging || Boolean(turn),
            reducedMotion: reduced,
            autoRotates: false,
            idlePowerSaving: true,
            slimeActive: false,
            settling: false,
            glow: 0,
            collectibleAwakening: awakening,
        });

        syncPlayButton(awakening);
        syncTelemetry(phase, cadence);

        clearLoop();
        if (cadence > 0) {
            lastTickMs = performance.now();
            timer = window.setTimeout(tick, 1000 / cadence);
        }
    }

    function tick() {
        timer = 0;
        const now = performance.now();
        const dt = lastTickMs ? Math.min((now - lastTickMs) / 1000, 0.1) : 0;
        renderFrame(dt);
    }

    function scheduleTick() {
        if (!timer && !document.hidden) {
            lastTickMs = performance.now();
            timer = window.setTimeout(tick, 1000 / 30);
        }
    }

    function stopAwakening() {
        clearLoop();
        awakeningStartedAt = 0;
        activeTime = 0;
        turn = null;
    }

    function replayAwakening() {
        stopAwakening();
        if (!isReduced()) {
            awakeningStartedAt = Date.now();
        }
        renderFrame(0);
    }

    function triggerAwakeningToggle() {
        if (awakeningStartedAt > 0) {
            stopAwakening();
            renderFrame(0);
        } else {
            replayAwakening();
        }
    }

    function select(i, { replay = false } = {}) {
        index = i;
        stopAwakening();
        const item = LAB_THEMES[index];
        const light = document.documentElement.classList.contains('light');
        const ink = accentForTheme(item, light);
        document.documentElement.style.setProperty('--accent', item.accent);
        document.documentElement.style.setProperty('--ink', ink);
        $('grade').style.color = ink;
        $('grade').textContent = item.rarity;
        $('number').textContent = item.numberLabel;
        $('name').textContent = item.displayName;
        $('english').textContent = item.englishName;
        $('desc').textContent = item.summary;
        $('layers').textContent = item.detail;
        tiles.forEach((button, k) => {
            button.ariaPressed = String(i === k);
            button.lastChild.style.color = accentForTheme(LAB_THEMES[k], light);
        });
        if (replay && !isReduced()) {
            awakeningStartedAt = Date.now();
        }
        renderFrame(0);
    }

    $('light').onclick = () => {
        const light = document.documentElement.classList.toggle('light');
        $('light').textContent = light ? '深色背景' : '浅色背景';
        select(index);
    };
    $('play').onclick = () => triggerAwakeningToggle();
    $('reset').onclick = () => {
        stopAwakening();
        cube.quaternion.copy(DISPLAY_TILT);
        renderFrame(0);
    };
    $('icons').onclick = () => {
        toggle('icons');
        renderFrame(0);
    };
    $('small').onclick = () => {
        toggle('small');
        canvas.parentElement.classList.toggle('mini', pressed('small'));
        renderFrame(0);
    };
    $('motion').onclick = () => {
        toggle('motion');
        stopAwakening();
        renderFrame(0);
    };
    motion.onchange = () => {
        $('motion').ariaPressed = String(motion.matches);
        stopAwakening();
        renderFrame(0);
    };

    function rotateStep(x, y) {
        contact = null;
        if (isReduced()) {
            cube.quaternion.copy(applyScrollRotation(cube.quaternion, x, y, false));
            renderFrame(0);
            return;
        }
        turn = { from: cube.quaternion.clone(), to: applyScrollRotation(turn?.to ?? cube.quaternion, x, y, false) };
        turnStartedMs = performance.now();
        renderFrame(0);
    }

    let dragOrigin = null;
    const drag = new DragRotation();
    canvas.onpointerleave = () => {
        pointerHovered = false;
        contact = null;
        if (!dragging) renderFrame(0);
    };
    canvas.onpointerdown = (event) => {
        if (!event.isPrimary || event.button !== 0) return;
        turn = null;
        dragging = true;
        canvas.setPointerCapture(event.pointerId);
        dragOrigin = { x: event.clientX, y: event.clientY };
        drag.apply({ id: event.pointerId, x: 0, y: 0 }, cube.quaternion);
    };
    canvas.onpointermove = (event) => {
        if (!event.isPrimary) return;
        if (!dragOrigin) {
            if (event.pointerType !== 'mouse') return;
            const rect = canvas.getBoundingClientRect();
            pointer.set(
                (2 * (event.clientX - rect.left)) / rect.width - 1,
                1 - (2 * (event.clientY - rect.top)) / rect.height,
            );
            raycaster.setFromCamera(pointer, camera);
            contact = pickSurfacePoint(raycaster.ray, cube.quaternion);
            const wasHovered = pointerHovered;
            pointerHovered = Boolean(contact) || true;
            if (!wasHovered) scheduleTick();
            renderFrame(0);
            return;
        }
        const x = event.clientX - dragOrigin.x;
        const y = event.clientY - dragOrigin.y;
        cube.quaternion.copy(drag.apply({ id: event.pointerId, x, y }, cube.quaternion));
        renderFrame(0);
    };
    canvas.onpointerup = (event) => {
        if (dragOrigin && Math.hypot(event.clientX - dragOrigin.x, event.clientY - dragOrigin.y) < 4) {
            triggerAwakeningToggle();
        }
    };
    canvas.onlostpointercapture = () => {
        drag.apply(null, cube.quaternion);
        dragOrigin = null;
        dragging = false;
        renderFrame(0);
    };
    canvas.onwheel = (event) => {
        if (event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        const dx = event.shiftKey ? event.deltaY : event.deltaX;
        if (Math.abs(dx) > Math.abs(event.deltaY) || event.shiftKey) rotateStep(dx, 0);
        else rotateStep(0, event.deltaY);
    };
    window.onkeydown = (event) => {
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const arrows = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
        if (arrows[event.key]) rotateStep(...arrows[event.key]);
        else if (/^[1-5]$/.test(event.key)) select(Number(event.key) - 1);
        else if (event.code === 'Space' && event.target.tagName !== 'BUTTON') triggerAwakeningToggle();
        else return;
        event.preventDefault();
    };
    document.onvisibilitychange = () => {
        pointerHovered = false;
        contact = null;
        if (document.hidden) clearLoop();
        renderFrame(0);
    };
    new ResizeObserver(() => renderFrame(0)).observe(canvas);
    select(index);

    window.addEventListener('pagehide', (event) => {
        clearLoop();
        if (event.persisted) return;
        shell.dispose();
        body.dispose();
        for (const child of icons.children) child.geometry?.dispose();
        iconMaterial.map.dispose();
        iconMaterial.dispose();
        renderer.dispose();
    });
}

start().catch((error) => {
    $('hint').textContent = '预览需要启用 WebGL 2。';
    console.error(error);
});
