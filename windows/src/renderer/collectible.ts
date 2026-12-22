import {
    BufferGeometry,
    CircleGeometry,
    Color,
    Float32BufferAttribute,
    FrontSide,
    Group,
    Material,
    Matrix4,
    Mesh,
    MeshBasicMaterial,
    Object3D,
    Points,
    Quaternion,
    ShaderMaterial,
    SphereGeometry,
    Vector2,
    Vector3,
    type PerspectiveCamera,
    type WebGLRenderer,
} from 'three';
import { collectibleSpec } from '../core/collectible-catalog';
import { createBodyGeometry, DISPLAY_TILT } from '../core/geometry';
import type { CollectiblePresentation, CollectibleThemeId } from '../shared/collectibles';
import {
    createCoreFacetMaterial,
    createDiamondWingMaterial,
    createEnergyShellBackMaterial,
    createEnergyShellMaterial,
    createEnergyShellUniforms,
    createFlareBladeMaterial,
    createFlowRingMaterial,
    createInnerGlowMaterial,
    createOuterHaloMaterial,
    createParticlePointsMaterial,
    createSingularityMaterial,
    energyShellBackPalette,
} from './collectible-shader';

export const COLLECTIBLE_MAX_ENVELOPE = 0.92;
export const COLLECTIBLE_AWAKENING_DURATION = 3.4;

export interface CollectibleShellOptions {
    nowMs?: () => number;
}

const THEME_ORDINAL: Record<CollectibleThemeId, number> = {
    quantumFrost: 0,
    fusionCore: 1,
    arcOverdrive: 2,
    astralPrism: 3,
    eventHorizon: 4,
    emeraldVine: 5,
    sakuraMist: 6,
    abyssalTide: 7,
    amberHoney: 8,
    cloudMochi: 9,
    floraHeart: 10,
    coralPearl: 11,
    starlightPlush: 12,
    sylvanBloom: 13,
    leviathanSurge: 14,
    celestialSakura: 15,
    frostmoonRelic: 16,
    crimsonPhoenix: 17,
    solarisCrown: 18,
};

const UP_Y = new Vector3(0, 1, 0);
const DISPLAY_TILT_INV = DISPLAY_TILT.clone().invert();
const WING_ANGLES = [Math.PI * 0.24, Math.PI * 0.76, Math.PI * 1.24, Math.PI * 1.76] as const;
const WING_ANCHOR_BASE_RADIUS = 0.765;
const HALO_DISC_RADIUS = 0.85;
const HALO_Z_OFFSET = -0.18;

const COLOR_WHITE = new Color(1, 1, 1);
const COLOR_HALO_SSR = new Color(0.48, 0.46, 1.0);
const COLOR_HALO_SYLVAN = new Color(0.28, 0.90, 0.52);
const COLOR_HALO_LEVIATHAN = new Color(0.16, 0.62, 1.0);
const COLOR_HALO_PHOENIX = new Color(1.0, 0.28, 0.14);
const COLOR_HALO_UR = new Color(0.76, 0.88, 1.0);
const COLOR_HALO_SAKURA_UR = new Color(1.0, 0.56, 0.78);
const COLOR_HALO_SOLARIS_UR = new Color(1.0, 0.82, 0.40);
const COLOR_HALO_SP = new Color(0.66, 0.38, 1.0);

const COLOR_RING_SSR = new Color(0.44, 0.92, 1.0);
const COLOR_RING_SYLVAN = new Color(0.54, 0.98, 0.62);
const COLOR_RING_LEVIATHAN = new Color(0.22, 0.94, 0.96);
const COLOR_RING_PHOENIX = new Color(1.0, 0.46, 0.16);
const COLOR_RING_UR_PRIMARY = new Color(1.0, 0.84, 0.42);
const COLOR_RING_UR_SECONDARY = new Color(0.68, 0.92, 1.0);
const COLOR_RING_SAKURA_PRIMARY = new Color(1.0, 0.66, 0.78);
const COLOR_RING_SAKURA_SECONDARY = new Color(1.0, 0.88, 0.56);
const COLOR_RING_SOLARIS_PRIMARY = new Color(1.0, 0.78, 0.24);
const COLOR_RING_SOLARIS_SECONDARY = new Color(0.94, 0.97, 1.0);
const COLOR_RING_SP_PRIMARY = new Color(1.0, 0.78, 0.32);
const COLOR_RING_SP_SECONDARY = new Color(0.66, 0.44, 1.0);

const COLOR_PARTICLE_SSR_A = new Color(0.54, 0.96, 1.0);
const COLOR_PARTICLE_SSR_B = new Color(0.82, 0.98, 1.0);
const COLOR_PARTICLE_SYLVAN_A = new Color(1.0, 0.92, 0.52);
const COLOR_PARTICLE_SYLVAN_B = new Color(0.64, 1.0, 0.74);
const COLOR_PARTICLE_LEVIATHAN_A = new Color(0.46, 1.0, 0.96);
const COLOR_PARTICLE_LEVIATHAN_B = new Color(0.72, 0.92, 1.0);
const COLOR_PARTICLE_PHOENIX_A = new Color(1.0, 0.70, 0.24);
const COLOR_PARTICLE_PHOENIX_B = new Color(1.0, 0.30, 0.16);
const COLOR_PARTICLE_UR_A = new Color(1.0, 0.88, 0.56);
const COLOR_PARTICLE_UR_B = new Color(0.74, 0.94, 1.0);
const COLOR_PARTICLE_SAKURA_A = new Color(1.0, 0.78, 0.88);
const COLOR_PARTICLE_SAKURA_B = new Color(1.0, 0.92, 0.68);
const COLOR_PARTICLE_SOLARIS_A = new Color(1.0, 0.88, 0.44);
const COLOR_PARTICLE_SOLARIS_B = new Color(0.96, 0.98, 1.0);
const COLOR_PARTICLE_SP_A = new Color(1.0, 0.80, 0.42);
const COLOR_PARTICLE_SP_B = new Color(0.72, 0.52, 1.0);

function clamp01(x: number): number {
    return x <= 0 ? 0 : x >= 1 ? 1 : x;
}

function easeOutCubic(x: number): number {
    const inv = 1 - clamp01(x);
    return 1 - inv * inv * inv;
}

function burstCurve(phase: number): { settle: number; overshoot: number } {
    const p = clamp01(phase);
    const settle = easeOutCubic(p);
    const overshoot = Math.sin(p * Math.PI) * Math.pow(1 - p, 1.5);
    return { settle, overshoot };
}

function eventHorizonCurve(phase: number) {
    const p = clamp01(phase);
    if (p < 0.28) {
        const u = p / 0.28;
        const collapse = u * u;
        return {
            haloScale: 0.94 - 0.28 * collapse,
            haloIntensity: 0.45 + 0.45 * collapse,
            coreScale: 0.85 + 0.25 * collapse,
            ringScale: 1.0 - 0.36 * collapse,
            wingScale: 0.74 - 0.16 * collapse,
            wingOpacity: 0.32 + 0.35 * collapse,
            particleScale: 1.0 - 0.34 * collapse,
            burstGlow: 0.55 + 0.30 * collapse,
        };
    }
    const u = (p - 0.28) / 0.72;
    const settle = easeOutCubic(u);
    const overshoot = Math.sin(u * Math.PI) * Math.pow(1 - u, 1.5);
    return {
        haloScale: Math.min(1.015, 0.66 + 0.34 * settle + 0.015 * overshoot),
        haloIntensity: 0.90 + 0.10 * settle,
        coreScale: 1.10 - 0.10 * settle,
        ringScale: Math.min(1.01, 0.64 + 0.36 * settle + 0.01 * overshoot),
        wingScale: Math.min(1.012, 0.58 + 0.42 * settle + 0.012 * overshoot),
        wingOpacity: 0.67 + 0.33 * settle,
        particleScale: Math.min(1.008, 0.66 + 0.34 * settle + 0.008 * overshoot),
        burstGlow: 0.85 + 0.15 * settle,
    };
}

function createFacetedGeometry(faces: ReadonlyArray<readonly [Vector3, Vector3, Vector3]>): BufferGeometry {
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const ab = new Vector3();
    const ac = new Vector3();
    const normal = new Vector3();

    for (const [a, b, c] of faces) {
        const base = positions.length / 3;
        ab.subVectors(b, a);
        ac.subVectors(c, a);
        normal.crossVectors(ab, ac).normalize();
        positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
        normals.push(normal.x, normal.y, normal.z, normal.x, normal.y, normal.z, normal.x, normal.y, normal.z);
        uvs.push(0.5, 1, 0, 0, 1, 0);
        indices.push(base, base + 1, base + 2);
    }

    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeBoundingSphere();
    return geometry;
}

function createOctahedronGeometry(): BufferGeometry {
    const r = 0.24;
    const top = new Vector3(0, r, 0);
    const bottom = new Vector3(0, -r, 0);
    const px = new Vector3(r, 0, 0);
    const nx = new Vector3(-r, 0, 0);
    const pz = new Vector3(0, 0, r);
    const nz = new Vector3(0, 0, -r);
    return createFacetedGeometry([
        [top, pz, px], [top, px, nz], [top, nz, nx], [top, nx, pz],
        [bottom, px, pz], [bottom, nz, px], [bottom, nx, nz], [bottom, pz, nx],
    ]);
}

function createStarPolyhedronGeometry(): BufferGeometry {
    const phi = (1 + Math.sqrt(5)) * 0.5;
    const scale = 0.23 / Math.sqrt(1 + phi * phi);
    const raw = [
        [-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0],
        [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi],
        [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1],
    ].map(([x, y, z]) => new Vector3(x * scale, y * scale, z * scale));

    const tris: ReadonlyArray<readonly [number, number, number]> = [
        [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
        [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
        [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
        [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
    ];

    const faces: Array<readonly [Vector3, Vector3, Vector3]> = [];
    for (const [i, j, k] of tris) {
        const a = raw[i];
        const b = raw[j];
        const c = raw[k];
        const center = new Vector3().add(a).add(b).add(c).divideScalar(3).normalize().multiplyScalar(0.26);
        faces.push([a, b, center], [b, c, center], [c, a, center]);
    }
    return createFacetedGeometry(faces);
}

function createFlareBladesGeometry(): BufferGeometry {
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const axes: ReadonlyArray<readonly [Vector3, Vector3]> = [
        [new Vector3(1, 0, 0), new Vector3(0, 1, 0)],
        [new Vector3(0, 1, 0), new Vector3(0, 0, 1)],
        [new Vector3(0, 0, 1), new Vector3(1, 0, 0)],
    ];
    const len = 0.34;
    const wid = 0.09;
    for (const [uAxis, vAxis] of axes) {
        const base = positions.length / 3;
        const normal = new Vector3().crossVectors(uAxis, vAxis);
        const pts = [
            new Vector3().addScaledVector(uAxis, -len).addScaledVector(vAxis, -wid),
            new Vector3().addScaledVector(uAxis, len).addScaledVector(vAxis, -wid),
            new Vector3().addScaledVector(uAxis, len).addScaledVector(vAxis, wid),
            new Vector3().addScaledVector(uAxis, -len).addScaledVector(vAxis, wid),
        ];
        const tex: ReadonlyArray<readonly [number, number]> = [[0, 0], [1, 0], [1, 1], [0, 1]];
        for (let i = 0; i < 4; i++) {
            positions.push(pts[i].x, pts[i].y, pts[i].z);
            normals.push(normal.x, normal.y, normal.z);
            uvs.push(tex[i][0], tex[i][1]);
        }
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeBoundingSphere();
    return geometry;
}

function createAnnulusGeometry(
    innerRadius: number,
    outerRadius: number,
    segments: number,
    plane: 'xz' | 'xy' = 'xz',
): BufferGeometry {
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i <= segments; i++) {
        const u = i / segments;
        const angle = u * Math.PI * 2;
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        if (plane === 'xz') {
            positions.push(c * innerRadius, 0, s * innerRadius, c * outerRadius, 0, s * outerRadius);
            normals.push(0, 1, 0, 0, 1, 0);
        } else {
            positions.push(c * innerRadius, s * innerRadius, 0, c * outerRadius, s * outerRadius, 0);
            normals.push(0, 0, 1, 0, 0, 1);
        }
        uvs.push(u, 0, u, 1);
    }
    for (let i = 0; i < segments; i++) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, b, d, a, d, c);
    }

    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeBoundingSphere();
    return geometry;
}

function createDiamondWingGeometry(): BufferGeometry {
    const tip = new Vector3(0, 0.120, 0);
    const tail = new Vector3(0, -0.068, 0);
    const left = new Vector3(-0.044, 0.012, 0);
    const right = new Vector3(0.044, 0.012, 0);
    const front = new Vector3(0, 0.012, 0.015);
    const back = new Vector3(0, 0.012, -0.015);
    return createFacetedGeometry([
        [tip, front, right], [tip, left, front], [tail, right, front], [tail, front, left],
        [tip, right, back], [tip, back, left], [tail, back, right], [tail, left, back],
    ]);
}

function createParticleClusterGeometry(
    count: number,
    rMin: number,
    rMax: number,
    halfSize: number,
    seed: bigint,
): BufferGeometry {
    const positions: number[] = [];
    const sizes: number[] = [];
    const phases: number[] = [];
    const mixes: number[] = [];
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    const mask64 = (1n << 64n) - 1n;

    let state = seed & mask64;
    const nextUnit = () => {
        state = (state * 6364136223846793005n + 1442695040888963407n) & mask64;
        return Number((state >> 33n) & 0xffffn) / 0xffff;
    };

    for (let i = 0; i < count; i++) {
        const t = (i + 0.5) / count;
        const y = (1 - 2 * t) * 0.84;
        const planar = Math.sqrt(Math.max(0.01, 1 - y * y));
        const theta = i * goldenAngle + nextUnit() * 0.35;
        const radius = rMin + (rMax - rMin) * nextUnit();
        const dir = new Vector3(Math.cos(theta) * planar, y, Math.sin(theta) * planar);
        positions.push(dir.x * radius, dir.y * radius, dir.z * radius);
        sizes.push(halfSize * 2 * (0.65 + 0.35 * nextUnit()));
        phases.push(nextUnit() * Math.PI * 2);
        mixes.push(nextUnit());
    }

    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('aSize', new Float32BufferAttribute(sizes, 1));
    geometry.setAttribute('aPhase', new Float32BufferAttribute(phases, 1));
    geometry.setAttribute('aMix', new Float32BufferAttribute(mixes, 1));
    geometry.computeBoundingSphere();
    return geometry;
}

/**
 * Reusable 4-layer 3D sci-fi collectible renderer matching the macOS RealityKit/Metal palette and silhouette.
 */
export class CollectibleShell {
    readonly root: Group;

    private readonly nowMs: () => number;
    private readonly ownsBodyGeometry: boolean;
    private readonly bodyGeometry: BufferGeometry;
    private readonly ownedGeometries: BufferGeometry[] = [];
    private readonly ownedMaterials: Material[] = [];

    // 6 direct children of `root`.
    private readonly outerHalo: Mesh<BufferGeometry, ShaderMaterial>;
    private readonly innerCore: Group;
    private readonly energyShell: Group;
    private readonly energyShellBack: Mesh<BufferGeometry, ShaderMaterial>;
    private readonly energyShellFront: Mesh<BufferGeometry, ShaderMaterial>;
    private readonly energyFrontUniforms = createEnergyShellUniforms(1.0);
    private readonly energyFrontMaterials = new Map<CollectibleThemeId, ShaderMaterial>();
    private readonly orbitalRings: Group;
    private readonly floatingWings: Group;
    private readonly floatingParticles: Group;

    // Inner core pooled meshes.
    private readonly fusionOctahedron: Mesh<BufferGeometry, ShaderMaterial>;
    private readonly fusionHeatHalo: Mesh<BufferGeometry, ShaderMaterial>;
    private readonly arcPlasmaCore: Mesh<BufferGeometry, ShaderMaterial>;
    private readonly arcHoopA: Mesh<BufferGeometry, ShaderMaterial>;
    private readonly arcHoopB: Mesh<BufferGeometry, ShaderMaterial>;
    private readonly prismPolyhedron: Mesh<BufferGeometry, ShaderMaterial>;
    private readonly prismFlare: Mesh<BufferGeometry, ShaderMaterial>;
    private readonly spSingularity: Mesh<BufferGeometry, MeshBasicMaterial>;
    private readonly spLensingRing: Mesh<BufferGeometry, ShaderMaterial>;
    private readonly spAccretionDisk: Mesh<BufferGeometry, ShaderMaterial>;

    // Orbital ring pooled meshes.
    private readonly ringPrimary: Mesh<BufferGeometry, ShaderMaterial>;
    private readonly ringSecondary: Mesh<BufferGeometry, ShaderMaterial>;

    // Floating wings pooled meshes (SP).
    private readonly wings: Mesh<BufferGeometry, ShaderMaterial>[];

    // Particle points pools (single DrawCall per density tier).
    private readonly particlesSSR: Points<BufferGeometry, ShaderMaterial>;
    private readonly particlesUR: Points<BufferGeometry, ShaderMaterial>;
    private readonly particlesSP: Points<BufferGeometry, ShaderMaterial>;

    private currentTheme: CollectibleThemeId | null = null;
    private disposed = false;

    // Scratch math objects to avoid per-frame allocations.
    private readonly scratchParentQuat = new Quaternion();
    private readonly scratchInvCube = new Quaternion();
    private readonly scratchBillboardQuat = new Quaternion();
    private readonly scratchRotA = new Quaternion();
    private readonly scratchRotB = new Quaternion();
    private readonly scratchAxis = new Vector3();
    private readonly scratchRadial = new Vector3();
    private readonly scratchVertex = new Vector3();
    private readonly scratchMatParent = new Matrix4();
    private readonly scratchMatChild = new Matrix4();
    private readonly scratchMatCombined = new Matrix4();
    private readonly scratchDrawingSize = new Vector2();

    constructor(body?: BufferGeometry, options: CollectibleShellOptions = {}) {
        this.nowMs = options.nowMs ?? (() => Date.now());
        this.ownsBodyGeometry = !body;
        this.bodyGeometry = body ?? this.ownGeometry(createBodyGeometry());

        this.root = new Group();
        this.root.name = 'collectible-shell';

        // 1. Outer Halo (renderOrder: 1, Additive, depthWrite: false).
        const haloGeo = this.ownGeometry(new CircleGeometry(HALO_DISC_RADIUS, 48));
        const haloMat = this.ownMaterial(createOuterHaloMaterial());
        this.outerHalo = new Mesh(haloGeo, haloMat);
        this.outerHalo.name = 'outer-halo';
        this.outerHalo.renderOrder = 1;
        this.root.add(this.outerHalo);

        // 2. Inner Core (renderOrder: 2).
        this.innerCore = new Group();
        this.innerCore.name = 'inner-core';
        this.innerCore.renderOrder = 2;
        this.root.add(this.innerCore);

        this.fusionOctahedron = new Mesh(
            this.ownGeometry(createOctahedronGeometry()),
            this.ownMaterial(createCoreFacetMaterial('fusionOcta')),
        );
        this.fusionOctahedron.name = 'fusion-octahedron';
        this.fusionOctahedron.renderOrder = 2;
        this.innerCore.add(this.fusionOctahedron);

        this.fusionHeatHalo = new Mesh(
            this.ownGeometry(new SphereGeometry(0.30, 24, 18)),
            this.ownMaterial(createInnerGlowMaterial(new Color(1.0, 0.42, 0.08))),
        );
        this.fusionHeatHalo.name = 'fusion-heat-halo';
        this.fusionHeatHalo.renderOrder = 2;
        this.innerCore.add(this.fusionHeatHalo);

        this.arcPlasmaCore = new Mesh(
            this.ownGeometry(new SphereGeometry(0.16, 24, 18)),
            this.ownMaterial(createInnerGlowMaterial(new Color(0.62, 0.95, 1.0))),
        );
        this.arcPlasmaCore.name = 'arc-plasma-core';
        this.arcPlasmaCore.renderOrder = 2;
        this.innerCore.add(this.arcPlasmaCore);

        const innerHoopGeo = this.ownGeometry(createAnnulusGeometry(0.245, 0.285, 56, 'xz'));
        const innerHoopMatA = this.ownMaterial(createFlowRingMaterial('streak', true));
        innerHoopMatA.uniforms.uColor.value.setRGB(0.48, 0.94, 1.0);
        this.arcHoopA = new Mesh(innerHoopGeo, innerHoopMatA);
        this.arcHoopA.name = 'arc-hoop-a';
        this.arcHoopA.renderOrder = 2;

        const innerHoopMatB = this.ownMaterial(createFlowRingMaterial('streak', true));
        innerHoopMatB.uniforms.uColor.value.setRGB(0.58, 0.34, 1.0);
        this.arcHoopB = new Mesh(innerHoopGeo, innerHoopMatB);
        this.arcHoopB.name = 'arc-hoop-b';
        this.arcHoopB.renderOrder = 2;
        this.innerCore.add(this.arcHoopA, this.arcHoopB);

        this.prismPolyhedron = new Mesh(
            this.ownGeometry(createStarPolyhedronGeometry()),
            this.ownMaterial(createCoreFacetMaterial('prismPoly')),
        );
        this.prismPolyhedron.name = 'prism-polyhedron';
        this.prismPolyhedron.renderOrder = 2;
        this.innerCore.add(this.prismPolyhedron);

        this.prismFlare = new Mesh(
            this.ownGeometry(createFlareBladesGeometry()),
            this.ownMaterial(createFlareBladeMaterial()),
        );
        this.prismFlare.name = 'prism-flare';
        this.prismFlare.renderOrder = 2;
        this.innerCore.add(this.prismFlare);

        this.spSingularity = new Mesh(
            this.ownGeometry(new SphereGeometry(0.185, 32, 24)),
            this.ownMaterial(createSingularityMaterial()),
        );
        this.spSingularity.name = 'sp-singularity';
        this.spSingularity.renderOrder = 2;
        this.innerCore.add(this.spSingularity);

        const lensingMat = this.ownMaterial(createFlowRingMaterial('lensing', true));
        lensingMat.uniforms.uColor.value.setRGB(1.0, 0.86, 0.48);
        this.spLensingRing = new Mesh(
            this.ownGeometry(createAnnulusGeometry(0.175, 0.238, 56, 'xy')),
            lensingMat,
        );
        this.spLensingRing.name = 'sp-lensing-ring';
        this.spLensingRing.renderOrder = 2;
        this.innerCore.add(this.spLensingRing);

        this.spAccretionDisk = new Mesh(
            this.ownGeometry(createAnnulusGeometry(0.210, 0.425, 72, 'xz')),
            this.ownMaterial(createFlowRingMaterial('accretion', false)),
        );
        this.spAccretionDisk.name = 'sp-accretion-disk';
        this.spAccretionDisk.renderOrder = 2;
        this.innerCore.add(this.spAccretionDisk);

        // 3. Translucent Energy Shell (renderOrder: 3, subtle BackSide wall at 1.5 + FrontSide at 3).
        this.energyShell = new Group();
        this.energyShell.name = 'energy-shell';
        this.energyShell.renderOrder = 3;
        this.root.add(this.energyShell);

        this.energyShellBack = new Mesh(
            this.bodyGeometry,
            this.ownMaterial(createEnergyShellBackMaterial()),
        );
        this.energyShellBack.name = 'energy-shell-back';
        this.energyShellBack.renderOrder = 1.5;
        this.energyShell.add(this.energyShellBack);

        this.energyShellFront = new Mesh(
            this.bodyGeometry,
            this.getOrCreateEnergyFrontMaterial('quantumFrost'),
        );
        this.energyShellFront.name = 'energy-shell-front';
        this.energyShellFront.renderOrder = 3;
        this.energyShell.add(this.energyShellFront);

        // 4a. Orbital Rings (renderOrder: 4).
        this.orbitalRings = new Group();
        this.orbitalRings.name = 'orbital-rings';
        this.orbitalRings.renderOrder = 4;
        this.root.add(this.orbitalRings);

        this.ringPrimary = new Mesh(
            this.ownGeometry(createAnnulusGeometry(0.74, 0.84, 96, 'xz')),
            this.ownMaterial(createFlowRingMaterial('streak', true)),
        );
        this.ringPrimary.name = 'ring-primary';
        this.ringPrimary.renderOrder = 4;
        this.orbitalRings.add(this.ringPrimary);

        this.ringSecondary = new Mesh(
            this.ownGeometry(createAnnulusGeometry(0.79, 0.88, 96, 'xz')),
            this.ownMaterial(createFlowRingMaterial('graduated', true)),
        );
        this.ringSecondary.name = 'ring-secondary';
        this.ringSecondary.renderOrder = 4;
        this.orbitalRings.add(this.ringSecondary);

        // 4b. Floating Wings (renderOrder: 4, 4 diamond blades for SP).
        this.floatingWings = new Group();
        this.floatingWings.name = 'floating-wings';
        this.floatingWings.renderOrder = 4;
        this.root.add(this.floatingWings);

        const wingGeo = this.ownGeometry(createDiamondWingGeometry());
        const wingMat = this.ownMaterial(createDiamondWingMaterial());
        this.wings = [];
        for (let i = 0; i < 4; i++) {
            const wing = new Mesh(wingGeo, wingMat);
            wing.name = `wing-${i}`;
            wing.renderOrder = 4;
            this.floatingWings.add(wing);
            this.wings.push(wing);
        }

        // 4c. Floating Particles (renderOrder: 4, single DrawCall THREE.Points per density tier).
        this.floatingParticles = new Group();
        this.floatingParticles.name = 'floating-particles';
        this.floatingParticles.renderOrder = 4;
        this.root.add(this.floatingParticles);

        this.particlesSSR = this.makeParticles('particles-ssr', 22, 0.64, 0.855, 0.026, 101n);
        this.particlesUR = this.makeParticles('particles-ur', 42, 0.62, 0.865, 0.024, 202n);
        this.particlesSP = this.makeParticles('particles-sp', 72, 0.60, 0.870, 0.022, 303n);
        this.floatingParticles.add(this.particlesSSR, this.particlesUR, this.particlesSP);

        // Start in resting quantumFrost layout until first update().
        this.applyLayerVisibility('quantumFrost');
    }

    private ownGeometry<T extends BufferGeometry>(geometry: T): T {
        this.ownedGeometries.push(geometry);
        return geometry;
    }

    private ownMaterial<T extends Material>(material: T): T {
        this.ownedMaterials.push(material);
        return material;
    }

    private getOrCreateEnergyFrontMaterial(theme: CollectibleThemeId): ShaderMaterial {
        let material = this.energyFrontMaterials.get(theme);
        if (!material) {
            material = this.ownMaterial(createEnergyShellMaterial(FrontSide, theme, this.energyFrontUniforms));
            this.energyFrontMaterials.set(theme, material);
        }
        return material;
    }

    private makeParticles(
        name: string,
        count: number,
        rMin: number,
        rMax: number,
        halfSize: number,
        seed: bigint,
    ): Points<BufferGeometry, ShaderMaterial> {
        const geo = this.ownGeometry(createParticleClusterGeometry(count, rMin, rMax, halfSize, seed));
        const mat = this.ownMaterial(createParticlePointsMaterial());
        const pts = new Points(geo, mat);
        pts.name = name;
        pts.renderOrder = 4;
        pts.onBeforeRender = (renderer: WebGLRenderer, _scene, camera) => {
            renderer.getDrawingBufferSize(this.scratchDrawingSize);
            const fovDeg = 'isPerspectiveCamera' in camera && camera.isPerspectiveCamera
                ? (camera as PerspectiveCamera).fov
                : 32;
            const halfTan = Math.tan((fovDeg * Math.PI) / 360);
            if (this.scratchDrawingSize.y > 0 && halfTan > 0) {
                mat.uniforms.uPointPixelScale.value = this.scratchDrawingSize.y / (2 * halfTan);
            }
        };
        return pts;
    }

    update(
        presentation: CollectiblePresentation,
        hovered: boolean,
        reduced: boolean,
        activeTime: number,
        contact: Vector3 | null,
        cameraQuaternion: Quaternion,
    ): boolean {
        if (this.disposed) return false;

        const theme = presentation.theme;
        if (this.currentTheme !== theme) {
            this.applyLayerVisibility(theme);
            this.currentTheme = theme;
        }

        let phase = 1;
        if (!reduced && presentation.startedAt > 0) {
            const elapsedSec = Math.max(0, (this.nowMs() - presentation.startedAt) / 1000);
            phase = clamp01(elapsedSec / COLLECTIBLE_AWAKENING_DURATION);
        }

        const effectiveTime = reduced ? 0 : Math.max(0, activeTime);
        const effectiveContact = theme === 'arcOverdrive' && contact ? contact : null;

        this.applyLayerTransformsAndStyle(theme, phase, effectiveTime, hovered, cameraQuaternion);
        this.updateEnergyShellUniforms(theme, phase, effectiveTime, hovered, effectiveContact);

        return phase < 1;
    }

    private applyLayerVisibility(theme: CollectibleThemeId): void {
        const spec = collectibleSpec(theme);
        this.energyShell.visible = true;
        this.energyShellFront.visible = true;
        this.energyShellBack.visible = true;

        this.outerHalo.visible = spec.hasOrbitalRings;
        this.innerCore.visible = spec.hasInnerCore;
        this.orbitalRings.visible = spec.hasOrbitalRings;
        this.floatingWings.visible = spec.hasFloatingWings;
        this.floatingParticles.visible = spec.hasParticles;

        this.fusionOctahedron.visible = theme === 'fusionCore' || theme === 'starlightPlush';
        this.fusionHeatHalo.visible = theme === 'fusionCore' || theme === 'floraHeart' || theme === 'coralPearl' || theme === 'starlightPlush' || theme === 'frostmoonRelic';

        this.arcPlasmaCore.visible = theme === 'arcOverdrive' || theme === 'coralPearl' || theme === 'leviathanSurge' || theme === 'crimsonPhoenix';
        this.arcHoopA.visible = theme === 'arcOverdrive' || theme === 'leviathanSurge' || theme === 'crimsonPhoenix';
        this.arcHoopB.visible = theme === 'arcOverdrive' || theme === 'leviathanSurge' || theme === 'crimsonPhoenix';

        this.prismPolyhedron.visible = theme === 'astralPrism' || theme === 'floraHeart' || theme === 'sylvanBloom' || theme === 'celestialSakura' || theme === 'frostmoonRelic' || theme === 'solarisCrown';
        this.prismFlare.visible = theme === 'astralPrism' || theme === 'sylvanBloom' || theme === 'celestialSakura' || theme === 'solarisCrown';

        this.spSingularity.visible = theme === 'eventHorizon';
        this.spLensingRing.visible = theme === 'eventHorizon';
        this.spAccretionDisk.visible = theme === 'eventHorizon';

        this.ringPrimary.visible = spec.hasOrbitalRings;
        this.ringSecondary.visible = spec.rarity === 'UR' || spec.rarity === 'SP';

        this.particlesSSR.visible = spec.rarity === 'SSR';
        this.particlesUR.visible = spec.rarity === 'UR';
        this.particlesSP.visible = spec.rarity === 'SP';
    }

    private computeBillboardLocalQuaternion(cameraQuaternion: Quaternion): Quaternion {
        this.scratchParentQuat.identity();
        const ancestors: Object3D[] = [];
        let cursor = this.root.parent;
        while (cursor) {
            ancestors.push(cursor);
            cursor = cursor.parent;
        }
        for (let i = ancestors.length - 1; i >= 0; i--) {
            this.scratchParentQuat.multiply(ancestors[i].quaternion);
        }
        this.scratchParentQuat.multiply(this.root.quaternion);
        this.scratchInvCube.copy(this.scratchParentQuat).invert();
        return this.scratchBillboardQuat.copy(this.scratchInvCube).multiply(cameraQuaternion).normalize();
    }

    private applyLayerTransformsAndStyle(
        theme: CollectibleThemeId,
        phase: number,
        time: number,
        hovered: boolean,
        cameraQuaternion: Quaternion,
    ): void {
        const coreHoverDim = hovered ? 0.46 : 1.0;
        const haloHoverDim = hovered ? 0.80 : 1.0;
        const billboard = this.computeBillboardLocalQuaternion(cameraQuaternion);

        // Reset particle container transform for clean baseline before theme rules.
        this.floatingParticles.quaternion.identity();
        this.floatingParticles.scale.setScalar(1);

        switch (theme) {
            case 'quantumFrost':
            case 'emeraldVine':
            case 'sakuraMist':
            case 'abyssalTide':
            case 'amberHoney':
            case 'cloudMochi':
                break;

            case 'fusionCore':
            case 'starlightPlush': {
                const isPlush = theme === 'starlightPlush';
                const pulse = time === 0 && phase === 1 ? 1.0 : 1.0 + 0.06 * Math.sin(time * (isPlush ? 2.2 : 2.6));
                const awakeScale = phase < 1 ? 0.45 + 0.55 * easeOutCubic(phase) : 1.0;
                this.scratchAxis.set(0.35, 0.90, 0.25).normalize();
                this.scratchRotA.setFromAxisAngle(this.scratchAxis, 0.62 + time * (isPlush ? 0.50 : 0.65));
                this.scratchRotB.setFromAxisAngle(this.scratchAxis.set(1, 0, 0), 0.42);
                this.fusionOctahedron.quaternion.copy(this.scratchRotA).multiply(this.scratchRotB);
                this.fusionOctahedron.scale.setScalar(awakeScale * pulse * (isPlush ? 0.96 : 1.0));
                if (isPlush) {
                    this.fusionOctahedron.material.uniforms.uTint.value.setRGB(1.0, 0.84, 0.98);
                    this.fusionHeatHalo.material.uniforms.uColor.value.setRGB(0.88, 0.62, 1.0);
                } else {
                    this.fusionOctahedron.material.uniforms.uTint.value.copy(COLOR_WHITE);
                    this.fusionHeatHalo.material.uniforms.uColor.value.setRGB(1.0, 0.42, 0.08);
                }
                this.fusionOctahedron.material.uniforms.uOpacity.value = coreHoverDim;
                this.fusionOctahedron.material.uniforms.uTime.value = time;

                this.fusionHeatHalo.scale.setScalar(awakeScale * (1.0 + (time > 0 ? 0.08 * Math.sin(time * 2.6 + 0.7) : 0)));
                this.fusionHeatHalo.material.uniforms.uOpacity.value = 0.78 * coreHoverDim;
                break;
            }

            case 'floraHeart':
            case 'frostmoonRelic': {
                const isFrostmoon = theme === 'frostmoonRelic';
                const pulse = time === 0 && phase === 1 ? 1.0 : 1.0 + 0.06 * Math.sin(time * (isFrostmoon ? 1.9 : 2.1));
                const awakeScale = phase < 1 ? 0.45 + 0.55 * easeOutCubic(phase) : 1.0;
                this.scratchAxis.set(0.28, 0.94, 0.20).normalize();
                this.scratchRotA.setFromAxisAngle(this.scratchAxis, (isFrostmoon ? 0.68 : 0.52) + time * (isFrostmoon ? 0.42 : 0.48));
                this.scratchRotB.setFromAxisAngle(this.scratchAxis.set(1, 0, 0), isFrostmoon ? 0.36 : 0.30);
                this.prismPolyhedron.quaternion.copy(this.scratchRotA).multiply(this.scratchRotB);
                this.prismPolyhedron.scale.setScalar(awakeScale * pulse * (isFrostmoon ? 0.98 : 0.94));
                if (isFrostmoon) {
                    this.prismPolyhedron.material.uniforms.uTint.value.setRGB(0.84, 0.94, 1.0);
                    this.prismPolyhedron.material.uniforms.uRainbowMix.value = 0.0;
                    this.fusionHeatHalo.material.uniforms.uColor.value.setRGB(0.66, 0.86, 1.0);
                } else {
                    this.prismPolyhedron.material.uniforms.uTint.value.setRGB(1.0, 0.72, 0.82);
                    this.prismPolyhedron.material.uniforms.uRainbowMix.value = 1.0;
                    this.fusionHeatHalo.material.uniforms.uColor.value.setRGB(0.98, 0.58, 0.72);
                }
                this.prismPolyhedron.material.uniforms.uOpacity.value = coreHoverDim;
                this.prismPolyhedron.material.uniforms.uTime.value = time;

                this.fusionHeatHalo.scale.setScalar(awakeScale * (1.0 + (time > 0 ? 0.08 * Math.sin(time * (isFrostmoon ? 1.9 : 2.1) + 0.5) : 0)));
                this.fusionHeatHalo.material.uniforms.uOpacity.value = (isFrostmoon ? 0.78 : 0.74) * coreHoverDim;
                break;
            }

            case 'coralPearl': {
                const pulse = time === 0 && phase === 1 ? 1.0 : 1.0 + 0.05 * Math.sin(time * 2.0);
                const awakeScale = phase < 1 ? 0.45 + 0.55 * easeOutCubic(phase) : 1.0;
                this.arcPlasmaCore.material.uniforms.uColor.value.setRGB(1.0, 0.90, 0.88);
                this.arcPlasmaCore.scale.setScalar(awakeScale * pulse * 1.18);
                this.arcPlasmaCore.material.uniforms.uOpacity.value = 0.94 * coreHoverDim;

                this.fusionHeatHalo.material.uniforms.uColor.value.setRGB(0.34, 0.92, 0.90);
                this.fusionHeatHalo.scale.setScalar(awakeScale * (1.0 + (time > 0 ? 0.07 * Math.sin(time * 2.0 + 0.8) : 0)));
                this.fusionHeatHalo.material.uniforms.uOpacity.value = 0.76 * coreHoverDim;
                break;
            }

            case 'arcOverdrive':
            case 'leviathanSurge':
            case 'crimsonPhoenix': {
                const isOcean = theme === 'leviathanSurge';
                const isPhoenix = theme === 'crimsonPhoenix';
                const burst = burstCurve(phase);
                const haloScale = Math.min(1.015, 0.72 + 0.28 * burst.settle + 0.015 * burst.overshoot);
                const ringScale = Math.min(1.01, 0.74 + 0.26 * burst.settle + 0.01 * burst.overshoot);
                const particleScale = Math.min(1.01, 0.76 + 0.24 * burst.settle + 0.01 * burst.overshoot);

                this.updateOuterHalo(
                    billboard,
                    isPhoenix ? COLOR_HALO_PHOENIX : isOcean ? COLOR_HALO_LEVIATHAN : COLOR_HALO_SSR,
                    (isPhoenix ? 0.72 : 0.68) * haloHoverDim * (0.4 + 0.6 * burst.settle),
                    haloScale,
                );

                if (isPhoenix) {
                    this.arcPlasmaCore.material.uniforms.uColor.value.setRGB(1.0, 0.62, 0.16);
                    this.arcHoopA.material.uniforms.uColor.value.setRGB(1.0, 0.26, 0.16);
                    this.arcHoopB.material.uniforms.uColor.value.setRGB(1.0, 0.80, 0.24);
                } else if (isOcean) {
                    this.arcPlasmaCore.material.uniforms.uColor.value.setRGB(0.32, 0.98, 0.96);
                    this.arcHoopA.material.uniforms.uColor.value.setRGB(0.22, 0.96, 0.94);
                    this.arcHoopB.material.uniforms.uColor.value.setRGB(0.22, 0.78, 1.0);
                } else {
                    this.arcPlasmaCore.material.uniforms.uColor.value.setRGB(0.62, 0.95, 1.0);
                    this.arcHoopA.material.uniforms.uColor.value.setRGB(0.48, 0.94, 1.0);
                    this.arcHoopB.material.uniforms.uColor.value.setRGB(0.58, 0.34, 1.0);
                }

                this.arcPlasmaCore.scale.setScalar(0.85 + 0.15 * burst.settle + (time > 0 ? 0.05 * Math.sin(time * (isOcean ? 3.4 : 4.0)) : 0));
                this.arcPlasmaCore.material.uniforms.uOpacity.value = (isPhoenix ? 0.94 : 0.92) * coreHoverDim;

                this.scratchAxis.set(0.65, 0.72, 0.24).normalize();
                this.arcHoopA.quaternion.setFromAxisAngle(this.scratchAxis, 0.90 + time * (isPhoenix ? 1.15 : isOcean ? 0.95 : 1.45));
                this.scratchAxis.set(0.30, -0.78, 0.55).normalize();
                this.arcHoopB.quaternion.setFromAxisAngle(this.scratchAxis, -0.90 - time * (isPhoenix ? 0.98 : isOcean ? 0.82 : 1.25));

                this.arcHoopA.material.uniforms.uOpacity.value = 0.92 * coreHoverDim;
                this.arcHoopA.material.uniforms.uTime.value = time;
                this.arcHoopB.material.uniforms.uOpacity.value = 0.88 * coreHoverDim;
                this.arcHoopB.material.uniforms.uTime.value = -time;

                this.scratchAxis.set(0.75, 0.42, 0.25).normalize();
                this.scratchRotA.setFromAxisAngle(this.scratchAxis, isPhoenix ? 0.84 : isOcean ? 0.74 : 0.92);
                this.scratchRotB.setFromAxisAngle(UP_Y, time * (isPhoenix ? 0.82 : isOcean ? 0.72 : 0.95));
                this.ringPrimary.quaternion.copy(this.scratchRotA).multiply(this.scratchRotB);
                this.ringPrimary.scale.setScalar(ringScale);
                this.updateRingUniforms(
                    this.ringPrimary,
                    isPhoenix ? COLOR_RING_PHOENIX : isOcean ? COLOR_RING_LEVIATHAN : COLOR_RING_SSR,
                    (hovered ? 0.68 : (isPhoenix ? 0.96 : 0.95)) * (0.3 + 0.7 * burst.settle),
                    time,
                );

                this.scratchAxis.set(0.2, 1.0, 0.15).normalize();
                this.floatingParticles.quaternion.setFromAxisAngle(this.scratchAxis, time * 0.42);
                this.floatingParticles.scale.setScalar(particleScale);
                this.updateParticleUniforms(
                    this.particlesSSR,
                    isPhoenix ? COLOR_PARTICLE_PHOENIX_A : isOcean ? COLOR_PARTICLE_LEVIATHAN_A : COLOR_PARTICLE_SSR_A,
                    isPhoenix ? COLOR_PARTICLE_PHOENIX_B : isOcean ? COLOR_PARTICLE_LEVIATHAN_B : COLOR_PARTICLE_SSR_B,
                    hovered ? 0.75 : 0.98,
                    particleScale,
                    time,
                );
                break;
            }

            case 'sylvanBloom': {
                const burst = burstCurve(phase);
                const haloScale = Math.min(1.015, 0.72 + 0.28 * burst.settle + 0.015 * burst.overshoot);
                const ringScale = Math.min(1.01, 0.74 + 0.26 * burst.settle + 0.01 * burst.overshoot);
                const particleScale = Math.min(1.01, 0.76 + 0.24 * burst.settle + 0.01 * burst.overshoot);

                this.updateOuterHalo(billboard, COLOR_HALO_SYLVAN, 0.68 * haloHoverDim * (0.4 + 0.6 * burst.settle), haloScale);

                this.scratchAxis.set(0.28, 1.0, 0.22).normalize();
                this.scratchRotA.setFromAxisAngle(this.scratchAxis, 0.46 + time * 0.52);
                this.scratchRotB.setFromAxisAngle(this.scratchAxis.set(1, 0, 0), 0.28);
                this.prismPolyhedron.quaternion.copy(this.scratchRotA).multiply(this.scratchRotB);
                this.prismPolyhedron.scale.setScalar((0.62 + 0.38 * burst.settle) * 0.92);
                this.prismPolyhedron.material.uniforms.uTint.value.setRGB(0.94, 1.0, 0.64);
                this.prismPolyhedron.material.uniforms.uRainbowMix.value = 1.0;
                this.prismPolyhedron.material.uniforms.uOpacity.value = coreHoverDim;
                this.prismPolyhedron.material.uniforms.uTime.value = time;

                this.scratchRotB.setFromAxisAngle(this.scratchAxis.set(0, 0, 1), -time * 0.32);
                this.prismFlare.quaternion.copy(this.prismPolyhedron.quaternion).multiply(this.scratchRotB);
                this.prismFlare.scale.setScalar((0.42 + 0.50 * burst.settle) * (1.0 + (time > 0 ? 0.05 * Math.sin(time * 2.4) : 0)));
                this.prismFlare.material.uniforms.uTint.value.setRGB(1.0, 0.92, 0.46);
                this.prismFlare.material.uniforms.uOpacity.value = 0.82 * coreHoverDim;

                this.scratchAxis.set(0.74, 0.48, 0.20).normalize();
                this.scratchRotA.setFromAxisAngle(this.scratchAxis, 0.82);
                this.scratchRotB.setFromAxisAngle(UP_Y, time * 0.58);
                this.ringPrimary.quaternion.copy(this.scratchRotA).multiply(this.scratchRotB);
                this.ringPrimary.scale.setScalar(ringScale);
                this.updateRingUniforms(this.ringPrimary, COLOR_RING_SYLVAN, (hovered ? 0.68 : 0.95) * (0.3 + 0.7 * burst.settle), time);

                this.scratchAxis.set(0.18, 1.0, -0.16).normalize();
                this.floatingParticles.quaternion.setFromAxisAngle(this.scratchAxis, time * 0.36);
                this.floatingParticles.scale.setScalar(particleScale);
                this.updateParticleUniforms(
                    this.particlesSSR,
                    COLOR_PARTICLE_SYLVAN_A,
                    COLOR_PARTICLE_SYLVAN_B,
                    hovered ? 0.75 : 0.98,
                    particleScale,
                    time,
                );
                break;
            }

            case 'astralPrism':
            case 'celestialSakura':
            case 'solarisCrown': {
                const isSakura = theme === 'celestialSakura';
                const isSolaris = theme === 'solarisCrown';
                const burst = burstCurve(phase);
                const haloScale = Math.min(1.015, 0.70 + 0.30 * burst.settle + 0.015 * burst.overshoot);
                const ringPrimaryScale = Math.min(1.01, 0.70 + 0.30 * burst.settle + 0.01 * burst.overshoot);
                const ringSecondaryScale = Math.min(1.01, 0.68 + 0.32 * burst.settle + 0.01 * burst.overshoot);
                const particleScale = Math.min(1.01, 0.72 + 0.28 * burst.settle + 0.01 * burst.overshoot);

                this.updateOuterHalo(
                    billboard,
                    isSolaris ? COLOR_HALO_SOLARIS_UR : isSakura ? COLOR_HALO_SAKURA_UR : COLOR_HALO_UR,
                    (isSolaris ? 0.74 : 0.70) * haloHoverDim * (0.35 + 0.65 * burst.settle),
                    haloScale,
                );

                this.scratchAxis.set(0.3, 1.0, 0.2).normalize();
                this.scratchRotA.setFromAxisAngle(this.scratchAxis, 0.48 + time * (isSolaris ? 0.48 : 0.55));
                this.scratchRotB.setFromAxisAngle(this.scratchAxis.set(1, 0, 0), 0.32);
                this.prismPolyhedron.quaternion.copy(this.scratchRotA).multiply(this.scratchRotB);
                this.prismPolyhedron.scale.setScalar(0.60 + 0.40 * burst.settle);
                if (isSolaris) {
                    this.prismPolyhedron.material.uniforms.uTint.value.setRGB(1.0, 0.86, 0.36);
                    this.prismPolyhedron.material.uniforms.uRainbowMix.value = 0.0;
                    this.prismFlare.material.uniforms.uTint.value.setRGB(1.0, 0.95, 0.68);
                } else if (isSakura) {
                    this.prismPolyhedron.material.uniforms.uTint.value.setRGB(1.0, 0.74, 0.88);
                    this.prismPolyhedron.material.uniforms.uRainbowMix.value = 1.0;
                    this.prismFlare.material.uniforms.uTint.value.setRGB(1.0, 0.80, 0.70);
                } else {
                    this.prismPolyhedron.material.uniforms.uTint.value.copy(COLOR_WHITE);
                    this.prismPolyhedron.material.uniforms.uRainbowMix.value = 1.0;
                    this.prismFlare.material.uniforms.uTint.value.setRGB(1.0, 0.96, 0.82);
                }
                this.prismPolyhedron.material.uniforms.uOpacity.value = coreHoverDim;
                this.prismPolyhedron.material.uniforms.uTime.value = time;

                this.scratchRotB.setFromAxisAngle(this.scratchAxis.set(0, 0, 1), -time * 0.35);
                this.prismFlare.quaternion.copy(this.prismPolyhedron.quaternion).multiply(this.scratchRotB);
                this.prismFlare.scale.setScalar((0.45 + 0.55 * burst.settle) * (1.0 + (time > 0 ? 0.05 * Math.sin(time * 2.5) : 0)));
                this.prismFlare.material.uniforms.uOpacity.value = (isSolaris ? 0.94 : 0.88) * coreHoverDim;

                this.scratchAxis.set(0.78, 0.45, 0.18).normalize();
                this.scratchRotA.setFromAxisAngle(this.scratchAxis, isSolaris ? 0.82 : 0.86);
                this.scratchRotB.setFromAxisAngle(UP_Y, time * 0.55);
                this.ringPrimary.quaternion.copy(this.scratchRotA).multiply(this.scratchRotB);
                this.ringPrimary.scale.setScalar(ringPrimaryScale);
                this.updateRingUniforms(
                    this.ringPrimary,
                    isSolaris ? COLOR_RING_SOLARIS_PRIMARY : isSakura ? COLOR_RING_SAKURA_PRIMARY : COLOR_RING_UR_PRIMARY,
                    (hovered ? 0.70 : (isSolaris ? 0.98 : 0.96)) * (0.25 + 0.75 * burst.settle),
                    time,
                );

                this.scratchAxis.set(0.36, -0.82, 0.28).normalize();
                this.scratchRotA.setFromAxisAngle(this.scratchAxis, isSolaris ? -0.90 : -0.94);
                this.scratchRotB.setFromAxisAngle(UP_Y, -time * 0.48);
                this.ringSecondary.quaternion.copy(this.scratchRotA).multiply(this.scratchRotB);
                this.ringSecondary.scale.setScalar(ringSecondaryScale);
                this.updateRingUniforms(
                    this.ringSecondary,
                    isSolaris ? COLOR_RING_SOLARIS_SECONDARY : isSakura ? COLOR_RING_SAKURA_SECONDARY : COLOR_RING_UR_SECONDARY,
                    (hovered ? 0.68 : (isSolaris ? 0.94 : 0.92)) * (0.25 + 0.75 * burst.settle),
                    time,
                );

                this.scratchAxis.set(-0.25, 1.0, 0.18).normalize();
                this.floatingParticles.quaternion.setFromAxisAngle(this.scratchAxis, time * 0.32);
                this.floatingParticles.scale.setScalar(particleScale);
                this.updateParticleUniforms(
                    this.particlesUR,
                    isSolaris ? COLOR_PARTICLE_SOLARIS_A : isSakura ? COLOR_PARTICLE_SAKURA_A : COLOR_PARTICLE_UR_A,
                    isSolaris ? COLOR_PARTICLE_SOLARIS_B : isSakura ? COLOR_PARTICLE_SAKURA_B : COLOR_PARTICLE_UR_B,
                    hovered ? 0.75 : 0.98,
                    particleScale,
                    time,
                );
                break;
            }

            case 'eventHorizon': {
                const spMotion = eventHorizonCurve(phase);

                this.updateOuterHalo(billboard, COLOR_HALO_SP, 0.74 * haloHoverDim * spMotion.haloIntensity, spMotion.haloScale);

                this.spSingularity.scale.setScalar(spMotion.coreScale);

                this.spLensingRing.quaternion.copy(billboard);
                this.spLensingRing.scale.setScalar(spMotion.coreScale);
                this.spLensingRing.material.uniforms.uOpacity.value = 0.96 * (hovered ? 0.40 : 1.0);
                this.spLensingRing.material.uniforms.uTime.value = time;

                this.scratchAxis.set(0.26, 0.88, 0.39).normalize().applyQuaternion(DISPLAY_TILT_INV);
                this.scratchRotA.setFromUnitVectors(UP_Y, this.scratchAxis);
                this.scratchRotB.setFromAxisAngle(UP_Y, time * 0.75);
                this.spAccretionDisk.quaternion.copy(this.scratchRotA).multiply(this.scratchRotB);
                this.spAccretionDisk.scale.setScalar(spMotion.coreScale);
                this.spAccretionDisk.material.uniforms.uOpacity.value = (hovered ? 0.42 : 0.98) * spMotion.burstGlow;
                this.spAccretionDisk.material.uniforms.uTime.value = time;

                this.scratchAxis.set(0.82, 0.36, 0.22).normalize();
                this.scratchRotA.setFromAxisAngle(this.scratchAxis, 0.78);
                this.scratchRotB.setFromAxisAngle(UP_Y, time * 0.46);
                this.ringPrimary.quaternion.copy(this.scratchRotA).multiply(this.scratchRotB);
                this.ringPrimary.scale.setScalar(spMotion.ringScale);
                this.updateRingUniforms(this.ringPrimary, COLOR_RING_SP_PRIMARY, (hovered ? 0.70 : 0.96) * spMotion.burstGlow, time);

                this.scratchAxis.set(0.38, -0.76, 0.34).normalize();
                this.scratchRotA.setFromAxisAngle(this.scratchAxis, -0.84);
                this.scratchRotB.setFromAxisAngle(UP_Y, -time * 0.52);
                this.ringSecondary.quaternion.copy(this.scratchRotA).multiply(this.scratchRotB);
                this.ringSecondary.scale.setScalar(spMotion.ringScale);
                this.updateRingUniforms(this.ringSecondary, COLOR_RING_SP_SECONDARY, (hovered ? 0.68 : 0.92) * spMotion.burstGlow, time);

                const wingAnchorRadius = WING_ANCHOR_BASE_RADIUS * spMotion.wingScale;
                const bob = time === 0 && phase === 1 ? 0 : 0.012 * Math.sin(time * 2.2);
                for (let idx = 0; idx < this.wings.length; idx++) {
                    const wing = this.wings[idx];
                    const theta = WING_ANGLES[idx] + time * 0.14;
                    const zOffset = idx % 2 === 0 ? 0.12 : -0.12;
                    this.scratchRadial.set(Math.cos(theta), Math.sin(theta), zOffset).normalize().applyQuaternion(DISPLAY_TILT_INV);
                    wing.position.copy(this.scratchRadial).multiplyScalar(wingAnchorRadius + bob);
                    this.scratchRotA.setFromUnitVectors(UP_Y, this.scratchRadial);
                    this.scratchRotB.setFromAxisAngle(UP_Y, idx % 2 === 0 ? 0.28 : -0.28);
                    wing.quaternion.copy(this.scratchRotA).multiply(this.scratchRotB);
                    wing.scale.setScalar(spMotion.wingScale);
                }
                this.wings[0].material.uniforms.uOpacity.value = (hovered ? 0.74 : 0.98) * spMotion.wingOpacity;

                this.scratchAxis.set(0.18, 0.94, 0.28).normalize();
                this.floatingParticles.quaternion.setFromAxisAngle(this.scratchAxis, time * 0.38);
                this.floatingParticles.scale.setScalar(spMotion.particleScale);
                this.updateParticleUniforms(
                    this.particlesSP,
                    COLOR_PARTICLE_SP_A,
                    COLOR_PARTICLE_SP_B,
                    hovered ? 0.76 : 0.98,
                    spMotion.particleScale,
                    time,
                );
                break;
            }
        }
    }

    private updateOuterHalo(billboard: Quaternion, tint: Color, opacity: number, scale: number): void {
        this.outerHalo.quaternion.copy(billboard);
        this.outerHalo.position.set(0, 0, HALO_Z_OFFSET).applyQuaternion(billboard);
        this.outerHalo.scale.setScalar(scale);
        this.outerHalo.material.uniforms.uColor.value.copy(tint);
        this.outerHalo.material.uniforms.uOpacity.value = opacity;
    }

    private updateRingUniforms(ring: Mesh<BufferGeometry, ShaderMaterial>, tint: Color, opacity: number, time: number): void {
        ring.material.uniforms.uColor.value.copy(tint);
        ring.material.uniforms.uOpacity.value = opacity;
        ring.material.uniforms.uTime.value = time;
    }

    private updateParticleUniforms(
        points: Points<BufferGeometry, ShaderMaterial>,
        primary: Color,
        accent: Color,
        opacity: number,
        scale: number,
        time: number,
    ): void {
        points.material.uniforms.uColor.value.copy(primary);
        points.material.uniforms.uAccentColor.value.copy(accent);
        points.material.uniforms.uOpacity.value = opacity;
        points.material.uniforms.uScale.value = scale;
        points.material.uniforms.uTime.value = time;
    }

    private updateEnergyShellUniforms(
        theme: CollectibleThemeId,
        phase: number,
        time: number,
        hovered: boolean,
        contact: Vector3 | null,
    ): void {
        const ordinal = THEME_ORDINAL[theme];
        const rarity = collectibleSpec(theme).rarity;
        const backBaseAlpha = rarity === 'SP' ? 0.14 : rarity === 'UR' ? 0.22 : 0.28;

        const frontMaterial = this.getOrCreateEnergyFrontMaterial(theme);
        if (this.energyShellFront.material !== frontMaterial) {
            this.energyShellFront.material = frontMaterial;
        }

        const frontUniforms = this.energyFrontUniforms;
        frontUniforms.uTheme.value = ordinal;
        frontUniforms.uPhase.value = phase;
        frontUniforms.uTime.value = time;
        frontUniforms.uHovered.value = hovered ? 1 : 0;
        if (contact) {
            frontUniforms.uContact.value.copy(contact);
            frontUniforms.uContactActive.value = 1;
        } else {
            frontUniforms.uContact.value.set(0, 0, 0);
            frontUniforms.uContactActive.value = 0;
        }
        frontUniforms.uOpacityScale.value = 1.0;

        const backPalette = energyShellBackPalette(theme);
        const backUniforms = this.energyShellBack.material.uniforms;
        (backUniforms.uDeepColor.value as Color).setRGB(backPalette.deep[0], backPalette.deep[1], backPalette.deep[2]);
        (backUniforms.uRimColor.value as Color).setRGB(backPalette.rim[0], backPalette.rim[1], backPalette.rim[2]);
        backUniforms.uHovered.value = hovered ? 1 : 0;
        backUniforms.uOpacityScale.value = backBaseAlpha * (hovered ? 0.40 : 1.0);
    }

    /**
     * Computes the true un-clamped maximum 3D radius from cube center across all layers visible for `theme`,
     * including transformed vertices, ring bounds, SP wing bob offsets, and point-sprite half-diagonals.
     */
    envelopeRadius(theme: CollectibleThemeId): number {
        const spec = collectibleSpec(theme);
        const useLiveTransforms = this.currentTheme === theme;
        let maxRadius = 0;

        const measureObject = (obj: Object3D, parentMatrix: Matrix4 | null, parentScale: number) => {
            this.scratchMatChild.compose(obj.position, obj.quaternion, obj.scale);
            if (parentMatrix) {
                this.scratchMatCombined.multiplyMatrices(parentMatrix, this.scratchMatChild);
            } else {
                this.scratchMatCombined.copy(this.scratchMatChild);
            }
            const objScale = useLiveTransforms ? Math.max(obj.scale.x, obj.scale.y, obj.scale.z) * parentScale : 1;

            if (obj instanceof Mesh || obj instanceof Points) {
                const pos = obj.geometry.getAttribute('position');
                const sizes = obj instanceof Points ? obj.geometry.getAttribute('aSize') : undefined;
                for (let i = 0; i < pos.count; i++) {
                    this.scratchVertex.fromBufferAttribute(pos, i);
                    if (useLiveTransforms) {
                        this.scratchVertex.applyMatrix4(this.scratchMatCombined);
                    } else if (obj === this.outerHalo) {
                        this.scratchVertex.z += HALO_Z_OFFSET;
                    } else {
                        const idx = this.wings.findIndex(w => w === obj);
                        if (idx >= 0) {
                            const theta = WING_ANGLES[idx];
                            const zOffset = idx % 2 === 0 ? 0.12 : -0.12;
                            this.scratchRadial.set(Math.cos(theta), Math.sin(theta), zOffset).normalize().applyQuaternion(DISPLAY_TILT_INV);
                            this.scratchRotA.setFromUnitVectors(UP_Y, this.scratchRadial);
                            this.scratchRotB.setFromAxisAngle(UP_Y, idx % 2 === 0 ? 0.28 : -0.28);
                            this.scratchVertex
                                .applyQuaternion(this.scratchRotA.multiply(this.scratchRotB))
                                .addScaledVector(this.scratchRadial, WING_ANCHOR_BASE_RADIUS);
                        }
                    }
                    const spriteExtent = sizes ? sizes.getX(i) * 0.5 * Math.SQRT2 * objScale : 0;
                    maxRadius = Math.max(maxRadius, this.scratchVertex.length() + spriteExtent);
                }
            }
        };

        // 1. Energy Shell
        measureObject(this.energyShellFront, null, 1);

        // 2. Outer Halo
        if (spec.hasOrbitalRings) {
            measureObject(this.outerHalo, null, 1);
        }

        // 3. Inner Core
        if (spec.hasInnerCore) {
            this.scratchMatParent.compose(this.innerCore.position, this.innerCore.quaternion, this.innerCore.scale);
            const coreScale = useLiveTransforms ? Math.max(this.innerCore.scale.x, this.innerCore.scale.y, this.innerCore.scale.z) : 1;
            const coreParts: Mesh[] = (theme === 'fusionCore' || theme === 'starlightPlush')
                ? [this.fusionOctahedron, this.fusionHeatHalo]
                : (theme === 'floraHeart' || theme === 'frostmoonRelic')
                    ? [this.prismPolyhedron, this.fusionHeatHalo]
                    : theme === 'coralPearl'
                        ? [this.arcPlasmaCore, this.fusionHeatHalo]
                        : (theme === 'arcOverdrive' || theme === 'leviathanSurge' || theme === 'crimsonPhoenix')
                            ? [this.arcPlasmaCore, this.arcHoopA, this.arcHoopB]
                            : (theme === 'sylvanBloom' || theme === 'astralPrism' || theme === 'celestialSakura' || theme === 'solarisCrown')
                                ? [this.prismPolyhedron, this.prismFlare]
                                : [this.spSingularity, this.spLensingRing, this.spAccretionDisk];
            for (const part of coreParts) {
                measureObject(part, useLiveTransforms ? this.scratchMatParent : null, coreScale);
            }
        }

        // 4a. Orbital Rings
        if (spec.hasOrbitalRings) {
            this.scratchMatParent.compose(this.orbitalRings.position, this.orbitalRings.quaternion, this.orbitalRings.scale);
            const ringsScale = useLiveTransforms ? Math.max(this.orbitalRings.scale.x, this.orbitalRings.scale.y, this.orbitalRings.scale.z) : 1;
            measureObject(this.ringPrimary, useLiveTransforms ? this.scratchMatParent : null, ringsScale);
            if (spec.rarity === 'UR' || spec.rarity === 'SP') {
                measureObject(this.ringSecondary, useLiveTransforms ? this.scratchMatParent : null, ringsScale);
            }
        }

        // 4b. Floating Wings (SP)
        if (spec.hasFloatingWings) {
            this.scratchMatParent.compose(this.floatingWings.position, this.floatingWings.quaternion, this.floatingWings.scale);
            const wingsScale = useLiveTransforms ? Math.max(this.floatingWings.scale.x, this.floatingWings.scale.y, this.floatingWings.scale.z) : 1;
            for (const wing of this.wings) {
                measureObject(wing, useLiveTransforms ? this.scratchMatParent : null, wingsScale);
            }
        }

        // 4c. Floating Particles
        if (spec.hasParticles) {
            this.scratchMatParent.compose(this.floatingParticles.position, this.floatingParticles.quaternion, this.floatingParticles.scale);
            const particlesScale = useLiveTransforms
                ? Math.max(this.floatingParticles.scale.x, this.floatingParticles.scale.y, this.floatingParticles.scale.z)
                : 1;
            const activePoints = spec.rarity === 'SSR'
                ? this.particlesSSR
                : spec.rarity === 'UR'
                    ? this.particlesUR
                    : this.particlesSP;
            measureObject(activePoints, useLiveTransforms ? this.scratchMatParent : null, particlesScale);
        }

        return maxRadius;
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.root.removeFromParent();
        for (const geometry of this.ownedGeometries) {
            if (!this.ownsBodyGeometry && geometry === this.bodyGeometry) continue;
            geometry.dispose();
        }
        for (const material of this.ownedMaterials) {
            material.dispose();
        }
    }
}
