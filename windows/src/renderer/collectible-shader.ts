import {
    AdditiveBlending,
    BackSide,
    Color,
    DoubleSide,
    FrontSide,
    MeshBasicMaterial,
    NormalBlending,
    ShaderMaterial,
    Vector3,
} from 'three';
import type { CollectibleThemeId } from '../shared/collectibles';

const COMMON_MATH_GLSL = /* glsl */ `
vec3 safeNormalize(vec3 v) {
    float len = length(v);
    return len > 0.0001 ? v / len : vec3(0.0, 0.0, 1.0);
}

float sq(float x) {
    return x * x;
}

float safePow(float base, float exponent) {
    return pow(max(0.0001, base), exponent);
}
`;

const NOISE_BASE_GLSL = /* glsl */ `
float hash31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
}

float noise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
    float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
    float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
    float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
    float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
    float nx00 = mix(n000, n100, f.x);
    float nx10 = mix(n010, n110, f.x);
    float nx01 = mix(n001, n101, f.x);
    float nx11 = mix(n011, n111, f.x);
    float nxy0 = mix(nx00, nx10, f.y);
    float nxy1 = mix(nx01, nx11, f.y);
    return mix(nxy0, nxy1, f.z);
}
`;

const FBM3_GLSL = /* glsl */ `
float fbm3(vec3 p) {
    float sum = 0.0;
    float amp = 0.5;
    for (int i = 0; i < 3; i++) {
        sum += amp * noise3(p);
        p = p * 2.03 + vec3(13.7, 7.3, 19.1);
        amp *= 0.5;
    }
    return sum;
}
`;

const RIDGED_FBM3_GLSL = /* glsl */ `
float ridgedFbm3(vec3 p) {
    float sum = 0.0;
    float amp = 0.55;
    for (int i = 0; i < 3; i++) {
        float n = 1.0 - abs(noise3(p) * 2.0 - 1.0);
        sum += amp * (n * n);
        p = p * 2.17 + vec3(5.9, 17.3, 11.1);
        amp *= 0.5;
    }
    return sum;
}
`;

const HOLO_SPECTRUM_GLSL = /* glsl */ `
vec3 holographicSpectrum(float t) {
    return clamp(0.5 + 0.5 * cos(6.2831853 * (t + vec3(0.0, 0.33, 0.67))), 0.0, 1.0);
}
`;

const ENERGY_SHELL_VERTEX_SHADER = /* glsl */ `
varying vec3 vLocalPos;
varying vec3 vViewNormal;
varying vec3 vTowardCamera;
void main() {
    vLocalPos = position;
    vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
    vViewNormal = normalMatrix * normal;
    vTowardCamera = -viewPosition.xyz;
    gl_Position = projectionMatrix * viewPosition;
}
`;

interface EnergyShellThemeShaderSpec {
    usesFbm?: boolean;
    usesRidged?: boolean;
    usesHolo?: boolean;
    backDeep: readonly [number, number, number];
    backRim: readonly [number, number, number];
    body: string;
}

/**
 * Per-theme fragment bodies keep each compiled WebGL/D3D11 program tiny (1-2 noise calls, zero 16-way uber-branching),
 * preventing ANGLE/FXC shader compilation stalls and GPU TDR hangs on Windows.
 */
const ENERGY_SHELL_THEME_SPECS: Record<CollectibleThemeId, EnergyShellThemeShaderSpec> = {
    quantumFrost: {
        usesFbm: true,
        usesRidged: true,
        backDeep: [0.06, 0.34, 0.66],
        backRim: [0.28, 0.88, 1.0],
        body: /* glsl */ `
            // R: Quantum Frost (silky aurora ice glass + organic crystalline flow)
            float fresnel = safePow(1.0 - ndotv, 2.35);
            float crystal = fbm3(pos * 6.4 + vec3(time * 0.16, -time * 0.12, time * 0.14));
            float frostCaustic = safePow(ridgedFbm3(pos * 4.4 + vec3(-time * 0.10, time * 0.14, time * 0.08)), 2.2);
            float pulse = 0.5 + 0.5 * sin(time * 2.0 + (pos.x + pos.y + pos.z) * 4.5);

            vec3 deepIce = vec3(0.06, 0.34, 0.66);
            vec3 auroraCyan = vec3(0.28, 0.88, 1.0);
            vec3 coldWhite = vec3(0.92, 0.98, 1.0);

            color = mix(deepIce, auroraCyan, clamp(0.42 + 0.38 * crystal + 0.44 * fresnel + 0.28 * frostCaustic, 0.0, 1.0));
            color = mix(color, coldWhite, clamp(fresnel * 0.56 + specKey * 0.68 + rimSheen * 0.36 + frostCaustic * 0.24, 0.0, 1.0));
            color += auroraCyan * (0.14 * pulse * (0.30 + 0.70 * softContour));

            float sweepCoord = dot(pos, vec3(0.577)) + 0.55 - phase * 1.45;
            float sweep = exp(-sq(sweepCoord / 0.15)) * awakeEnv;
            color += coldWhite * sweep * 0.68;
            alpha = clamp(0.16 + 0.48 * fresnel + 0.10 * frostCaustic + 0.12 * specKey + 0.06 * crystal + 0.14 * sweep, 0.14, 0.72);
        `,
    },
    fusionCore: {
        usesRidged: true,
        backDeep: [0.14, 0.048, 0.016],
        backRim: [1.0, 0.40, 0.06],
        body: /* glsl */ `
            // SR: Fusion Core (smoked obsidian amber glass + organic molten currents)
            float fresnel = safePow(1.0 - ndotv, 2.25);
            float magma = safePow(ridgedFbm3(pos * 5.2 + vec3(0.0, time * 0.30, -time * 0.22)), 2.3);
            float vein = smoothstep(0.38, 0.86, magma) * (0.35 + 0.65 * softContour);

            vec3 obsidian = vec3(0.14, 0.048, 0.016);
            vec3 moltenOrange = vec3(1.0, 0.40, 0.06);
            vec3 solarGold = vec3(1.0, 0.86, 0.36);

            color = mix(obsidian, moltenOrange, clamp(fresnel * 0.82 + vein * 0.88 + rimSheen * 0.42, 0.0, 1.0));
            color = mix(color, solarGold, clamp(fresnel * 0.42 + specKey * 0.62 + sq(vein) * 0.72, 0.0, 1.0));

            float surge = exp(-sq((length(pos) - (0.34 + phase * 0.44)) / 0.15)) * awakeEnv;
            color += solarGold * surge * 0.62;
            alpha = clamp(0.16 + 0.46 * fresnel + 0.22 * vein + 0.10 * specKey + 0.12 * surge, 0.14, 0.72);
        `,
    },
    arcOverdrive: {
        usesRidged: true,
        backDeep: [0.15, 0.055, 0.42],
        backRim: [0.52, 0.96, 1.0],
        body: /* glsl */ `
            // SSR: Arc Overdrive (deep thunder violet glass + organic 3D plasma arcs + pointer contact)
            float fresnel = safePow(1.0 - ndotv, 2.35);
            float arcNoise = ridgedFbm3(pos * 6.4 + vec3(time * 0.72, -time * 0.52, time * 0.42));
            float arcs = safePow(clamp(arcNoise, 0.0, 1.0), 3.0);
            float coronaArc = smoothstep(0.42, 0.90, arcs) * (0.38 + 0.62 * softContour);

            vec3 deepViolet = vec3(0.15, 0.055, 0.42);
            vec3 neonViolet = vec3(0.58, 0.24, 1.0);
            vec3 arcCyan = vec3(0.52, 0.96, 1.0);

            color = mix(deepViolet, neonViolet, clamp(0.36 + 0.52 * fresnel + 0.34 * arcs, 0.0, 1.0));
            color = mix(color, arcCyan, clamp(fresnel * 0.54 + coronaArc * 0.92 + specKey * 0.52 + rimSheen * 0.38, 0.0, 1.0));

            float contactGlow = 0.0;
            if (uContactActive > 0.5) {
                float d = length(pos - uContact);
                float attract = exp(-d * 5.2);
                float filament = safePow(ridgedFbm3(pos * 10.0 + vec3(time * 1.4, 0.0, -time * 1.1)), 2.5) * exp(-d * 2.6);
                contactGlow = clamp(attract * 0.85 + filament * 1.1, 0.0, 1.4);
                color = mix(color, vec3(0.90, 0.99, 1.0), clamp(contactGlow * 0.80, 0.0, 1.0));
            }

            float overcharge = awakeEnv * (0.45 + 0.55 * arcs);
            color += arcCyan * overcharge * 0.58;
            alpha = clamp(0.16 + 0.48 * fresnel + 0.22 * coronaArc + 0.10 * specKey + 0.18 * contactGlow + 0.14 * overcharge, 0.14, 0.74);
        `,
    },
    astralPrism: {
        usesFbm: true,
        usesHolo: true,
        backDeep: [0.36, 0.44, 0.72],
        backRim: [1.0, 0.84, 0.42],
        body: /* glsl */ `
            // UR: Astral Prism (liquid holographic thin-film glass + smooth starlight dispersion)
            float fresnel = safePow(1.0 - ndotv, 2.25);
            float caustic = fbm3(pos * 5.4 + vec3(-time * 0.22, time * 0.28, time * 0.16));
            float huePhase = ndotv * 1.25 + dot(pos, vec3(0.65, 0.48, 0.37)) + caustic * 0.40 + time * 0.12;
            vec3 prism = holographicSpectrum(huePhase);
            vec3 starWhite = vec3(0.96, 0.98, 1.0);
            vec3 astralGold = vec3(1.0, 0.84, 0.42);

            color = mix(prism * 0.84 + starWhite * 0.16, starWhite, clamp(0.28 * fresnel + 0.55 * specKey + 0.20 * caustic, 0.0, 1.0));
            color = mix(color, astralGold, clamp(fresnel * 0.46 + rimSheen * 0.52, 0.0, 1.0));

            float bloom = exp(-sq((rSphere - phase * 1.30) / 0.22)) * awakeEnv;
            color += mix(prism, starWhite, 0.5) * bloom * 0.64;
            alpha = clamp(0.14 + 0.50 * fresnel + 0.11 * specKey + 0.09 * caustic + 0.14 * bloom, 0.12, 0.72);
        `,
    },
    eventHorizon: {
        usesFbm: true,
        backDeep: [0.04, 0.025, 0.11],
        backRim: [1.0, 0.76, 0.32],
        body: /* glsl */ `
            // SP: Event Horizon (ultra-clear gravitational-lens glass dome + silky violet/gold lensing halo)
            float fresnel = safePow(1.0 - ndotv, 2.75);
            float lensingRim = safePow(1.0 - ndotv, 4.4);
            float swirl = fbm3(pos * 4.6 + vec3(time * 0.24, -time * 0.20, time * 0.28));

            vec3 voidIndigo = vec3(0.04, 0.025, 0.11);
            vec3 cosmicViolet = vec3(0.56, 0.30, 1.0);
            vec3 accretionGold = vec3(1.0, 0.76, 0.32);
            vec3 photonWhite = vec3(1.0, 0.96, 0.86);

            color = mix(voidIndigo, cosmicViolet, clamp(fresnel * 0.88 + swirl * 0.34, 0.0, 1.0));
            color = mix(color, accretionGold, clamp(lensingRim * 0.86 + rimSheen * 0.48, 0.0, 1.0));
            color = mix(color, photonWhite, clamp(specKey * 0.62 + sq(lensingRim) * 0.45, 0.0, 1.0));

            float waveBoost = 0.0;
            if (awakeEnv > 0.0001) {
                if (phase < 0.28) {
                    float uCollapse = phase / 0.28;
                    float pullRipple = 0.5 + 0.5 * sin(rSphere * 14.0 + uCollapse * 11.0);
                    float implosionFlash = exp(-sq((phase - 0.26) / 0.045));
                    color = mix(color, cosmicViolet, 0.35 * pullRipple * awakeEnv * (1.0 - centerClear * 0.35));
                    color += photonWhite * implosionFlash * 0.82 * awakeEnv;
                    waveBoost = (0.10 * pullRipple + 0.22 * implosionFlash) * awakeEnv;
                } else {
                    float uBurst = (phase - 0.28) / 0.72;
                    float front = exp(-sq((rSphere - uBurst * 1.35) / 0.20)) * awakeEnv;
                    color += mix(accretionGold, photonWhite, 0.45) * front * 0.68;
                    waveBoost = 0.16 * front;
                }
            }

            alpha = clamp(0.055 + 0.46 * fresnel + 0.18 * lensingRim + 0.09 * specKey + waveBoost, 0.05, 0.66);
        `,
    },
    emeraldVine: {
        usesFbm: true,
        usesRidged: true,
        backDeep: [0.04, 0.22, 0.12],
        backRim: [0.18, 0.78, 0.46],
        body: /* glsl */ `
            // R: Emerald Vine (forest jade glass + sinuous botanical leaf veins + sunlit mist)
            float fresnel = safePow(1.0 - ndotv, 2.25);
            vec3 vineCoord = vec3(pos.x * 5.8 + sin(pos.y * 5.0 + time * 0.25) * 0.45, pos.y * 4.2 - time * 0.14, pos.z * 5.8);
            float veins = safePow(ridgedFbm3(vineCoord), 2.3);
            float dew = fbm3(pos * 6.0 + vec3(0.0, time * 0.12, -time * 0.10));

            vec3 mossDeep = vec3(0.04, 0.22, 0.12);
            vec3 leafJade = vec3(0.18, 0.78, 0.46);
            vec3 dewGold = vec3(0.84, 0.98, 0.76);

            color = mix(mossDeep, leafJade, clamp(0.38 + 0.42 * dew + 0.44 * fresnel + 0.32 * veins, 0.0, 1.0));
            color = mix(color, dewGold, clamp(fresnel * 0.42 + specKey * 0.64 + rimSheen * 0.36 + sq(veins) * 0.38, 0.0, 1.0));

            float sweep = exp(-sq((pos.y + 0.55 - phase * 1.35) / 0.16)) * awakeEnv;
            color += dewGold * sweep * 0.52;
            alpha = clamp(0.15 + 0.46 * fresnel + 0.12 * veins + 0.10 * specKey + 0.06 * dew + 0.12 * sweep, 0.13, 0.70);
        `,
    },
    sakuraMist: {
        usesFbm: true,
        usesRidged: true,
        backDeep: [0.42, 0.15, 0.28],
        backRim: [1.0, 0.64, 0.78],
        body: /* glsl */ `
            // R: Sakura Mist (blush cherry-blossom frosted glass + silky petal sheen)
            float fresnel = safePow(1.0 - ndotv, 2.15);
            float petals = fbm3(pos * 5.2 + vec3(time * 0.14, -time * 0.22, time * 0.10));
            float silkRipple = safePow(ridgedFbm3(pos * 3.8 + vec3(-time * 0.12, time * 0.16, 0.0)), 2.0);

            vec3 roseDeep = vec3(0.42, 0.15, 0.28);
            vec3 sakuraPink = vec3(1.0, 0.64, 0.78);
            vec3 pearlCream = vec3(1.0, 0.94, 0.97);

            color = mix(roseDeep, sakuraPink, clamp(0.45 + 0.38 * petals + 0.40 * fresnel, 0.0, 1.0));
            color = mix(color, pearlCream, clamp(fresnel * 0.52 + specKey * 0.68 + rimSheen * 0.42 + silkRipple * 0.22, 0.0, 1.0));

            float sweep = exp(-sq((dot(pos, vec3(0.4, 0.8, 0.4)) + 0.5 - phase * 1.4) / 0.16)) * awakeEnv;
            color += pearlCream * sweep * 0.52;
            alpha = clamp(0.16 + 0.46 * fresnel + 0.09 * silkRipple + 0.11 * specKey + 0.07 * petals + 0.12 * sweep, 0.14, 0.70);
        `,
    },
    abyssalTide: {
        usesRidged: true,
        backDeep: [0.03, 0.15, 0.42],
        backRim: [0.14, 0.76, 0.90],
        body: /* glsl */ `
            // R: Abyssal Tide (sapphire ocean crystal + shimmering underwater caustic webs)
            float fresnel = safePow(1.0 - ndotv, 2.30);
            float causticA = ridgedFbm3(pos * 5.6 + vec3(time * 0.22, time * 0.14, -time * 0.18));
            float causticB = ridgedFbm3(pos * 6.8 + vec3(-time * 0.16, time * 0.20, time * 0.15));
            float caustics = safePow(clamp(causticA * causticB * 1.45, 0.0, 1.0), 1.8);

            vec3 deepOcean = vec3(0.03, 0.15, 0.42);
            vec3 seaAqua = vec3(0.14, 0.76, 0.90);
            vec3 foamWhite = vec3(0.84, 0.98, 1.0);

            color = mix(deepOcean, seaAqua, clamp(0.38 + 0.48 * fresnel + 0.55 * caustics, 0.0, 1.0));
            color = mix(color, foamWhite, clamp(fresnel * 0.46 + specKey * 0.70 + caustics * 0.48 + rimSheen * 0.34, 0.0, 1.0));

            float wave = exp(-sq((pos.y - 0.55 + phase * 1.4) / 0.16)) * awakeEnv;
            color += foamWhite * wave * 0.52;
            alpha = clamp(0.15 + 0.46 * fresnel + 0.14 * caustics + 0.10 * specKey + 0.12 * wave, 0.13, 0.70);
        `,
    },
    amberHoney: {
        usesFbm: true,
        usesRidged: true,
        backDeep: [0.36, 0.15, 0.03],
        backRim: [0.98, 0.68, 0.16],
        body: /* glsl */ `
            // R: Amber Honey (warm honey-amber glass + viscous golden nectar sheen)
            float fresnel = safePow(1.0 - ndotv, 2.10);
            float nectar = fbm3(pos * 4.8 + vec3(time * 0.10, -time * 0.16, time * 0.12));
            float glowRibbon = safePow(ridgedFbm3(pos * 3.6 + vec3(0.0, time * 0.14, -time * 0.10)), 2.2);

            vec3 deepAmber = vec3(0.36, 0.15, 0.03);
            vec3 honeyGold = vec3(0.98, 0.68, 0.16);
            vec3 champagne = vec3(1.0, 0.95, 0.76);

            color = mix(deepAmber, honeyGold, clamp(0.46 + 0.36 * nectar + 0.44 * fresnel + 0.24 * glowRibbon, 0.0, 1.0));
            color = mix(color, champagne, clamp(fresnel * 0.44 + specKey * 0.72 + rimSheen * 0.40 + glowRibbon * 0.22, 0.0, 1.0));

            float sweep = exp(-sq((dot(pos, vec3(0.577)) + 0.5 - phase * 1.35) / 0.16)) * awakeEnv;
            color += champagne * sweep * 0.50;
            alpha = clamp(0.16 + 0.46 * fresnel + 0.10 * glowRibbon + 0.11 * specKey + 0.07 * nectar + 0.12 * sweep, 0.14, 0.70);
        `,
    },
    cloudMochi: {
        usesFbm: true,
        backDeep: [0.78, 0.84, 0.94],
        backRim: [1.0, 0.84, 0.94],
        body: /* glsl */ `
            // R: Cloud Mochi (plush milky opalescent white + soft macaron pink/sky iridescence)
            float fresnel = safePow(1.0 - ndotv, 1.95);
            float cloud = fbm3(pos * 4.2 + vec3(time * 0.10, time * 0.08, -time * 0.10));
            float blushMix = 0.5 + 0.5 * sin(dot(pos, vec3(3.2, 2.4, -2.8)) + time * 0.45);

            vec3 mochiMilk = vec3(0.84, 0.88, 0.96);
            vec3 macaronPink = vec3(1.0, 0.76, 0.89);
            vec3 skyCotton = vec3(0.68, 0.90, 1.0);
            vec3 pureCream = vec3(1.0, 0.99, 1.0);

            vec3 pastelRim = mix(macaronPink, skyCotton, blushMix);
            color = mix(mochiMilk, pastelRim, clamp(0.32 + 0.46 * fresnel + 0.24 * cloud, 0.0, 1.0));
            color = mix(color, pureCream, clamp(specKey * 0.72 + rimSheen * 0.38 + (1.0 - fresnel) * 0.22, 0.0, 1.0));

            float sweep = exp(-sq((rSphere - phase * 1.25) / 0.20)) * awakeEnv;
            color += pureCream * sweep * 0.45;
            alpha = clamp(0.20 + 0.46 * fresnel + 0.10 * specKey + 0.07 * cloud + 0.10 * sweep, 0.18, 0.72);
        `,
    },
    floraHeart: {
        usesRidged: true,
        backDeep: [0.05, 0.24, 0.16],
        backRim: [1.0, 0.72, 0.80],
        body: /* glsl */ `
            // SR: Flora Heart (translucent spring emerald crystal + blossom rose-gold rim framing inner lotus core)
            float fresnel = safePow(1.0 - ndotv, 2.25);
            float leafFlow = safePow(ridgedFbm3(pos * 5.0 + vec3(time * 0.18, -time * 0.16, time * 0.14)), 2.2);
            float vein = smoothstep(0.34, 0.84, leafFlow) * (0.32 + 0.68 * softContour);

            vec3 forestGlass = vec3(0.05, 0.24, 0.16);
            vec3 springJade = vec3(0.24, 0.84, 0.54);
            vec3 blossomGold = vec3(1.0, 0.72, 0.80);

            color = mix(forestGlass, springJade, clamp(fresnel * 0.78 + vein * 0.80 + rimSheen * 0.38, 0.0, 1.0));
            color = mix(color, blossomGold, clamp(fresnel * 0.46 + specKey * 0.64 + sq(vein) * 0.55, 0.0, 1.0));

            float surge = exp(-sq((length(pos) - (0.34 + phase * 0.44)) / 0.15)) * awakeEnv;
            color += blossomGold * surge * 0.54;
            alpha = clamp(0.14 + 0.44 * fresnel + 0.18 * vein + 0.10 * specKey + 0.12 * surge, 0.12, 0.68);
        `,
    },
    coralPearl: {
        usesRidged: true,
        backDeep: [0.04, 0.22, 0.32],
        backRim: [1.0, 0.62, 0.58],
        body: /* glsl */ `
            // SR: Coral Pearl (translucent turquoise reef crystal + coral blush rim framing inner pearl sphere)
            float fresnel = safePow(1.0 - ndotv, 2.20);
            float reefCaustic = safePow(ridgedFbm3(pos * 5.4 + vec3(-time * 0.18, time * 0.22, time * 0.14)), 2.2);
            float shimmer = smoothstep(0.34, 0.86, reefCaustic) * (0.34 + 0.66 * softContour);

            vec3 lagoonDeep = vec3(0.04, 0.22, 0.32);
            vec3 reefTeal = vec3(0.16, 0.82, 0.82);
            vec3 coralBlush = vec3(1.0, 0.62, 0.58);

            color = mix(lagoonDeep, reefTeal, clamp(fresnel * 0.80 + shimmer * 0.82, 0.0, 1.0));
            color = mix(color, coralBlush, clamp(fresnel * 0.44 + rimSheen * 0.48 + sq(shimmer) * 0.52, 0.0, 1.0));
            color = mix(color, vec3(1.0, 0.96, 0.95), clamp(specKey * 0.66, 0.0, 1.0));

            float surge = exp(-sq((length(pos) - (0.34 + phase * 0.44)) / 0.15)) * awakeEnv;
            color += vec3(1.0, 0.92, 0.88) * surge * 0.54;
            alpha = clamp(0.14 + 0.44 * fresnel + 0.18 * shimmer + 0.10 * specKey + 0.12 * surge, 0.12, 0.68);
        `,
    },
    starlightPlush: {
        usesFbm: true,
        usesRidged: true,
        backDeep: [0.24, 0.14, 0.46],
        backRim: [0.74, 0.54, 1.0],
        body: /* glsl */ `
            // SR: Starlight Plush (dreamy translucent lavender jelly-glass + pastel candy star sheen)
            float fresnel = safePow(1.0 - ndotv, 2.10);
            float jelly = fbm3(pos * 4.8 + vec3(time * 0.16, time * 0.14, -time * 0.16));
            float sparkle = safePow(ridgedFbm3(pos * 6.0 + vec3(-time * 0.14, time * 0.18, 0.0)), 2.4);

            vec3 twilightLilac = vec3(0.24, 0.14, 0.46);
            vec3 dreamyViolet = vec3(0.74, 0.54, 1.0);
            vec3 candyCream = vec3(1.0, 0.86, 0.96);

            color = mix(twilightLilac, dreamyViolet, clamp(0.36 + 0.56 * fresnel + 0.34 * jelly, 0.0, 1.0));
            color = mix(color, candyCream, clamp(fresnel * 0.48 + specKey * 0.68 + rimSheen * 0.44 + sparkle * 0.35, 0.0, 1.0));

            float surge = exp(-sq((length(pos) - (0.34 + phase * 0.44)) / 0.15)) * awakeEnv;
            color += candyCream * surge * 0.56;
            alpha = clamp(0.15 + 0.45 * fresnel + 0.16 * sparkle + 0.10 * specKey + 0.12 * surge, 0.13, 0.68);
        `,
    },
    sylvanBloom: {
        usesRidged: true,
        backDeep: [0.03, 0.20, 0.12],
        backRim: [1.0, 0.88, 0.42],
        body: /* glsl */ `
            // SSR: Sylvan Bloom (emerald sanctuary glass + golden life-vine filigree)
            float fresnel = safePow(1.0 - ndotv, 2.35);
            float vineNoise = ridgedFbm3(pos * 6.0 + vec3(time * 0.38, -time * 0.32, time * 0.26));
            float filigree = safePow(clamp(vineNoise, 0.0, 1.0), 2.8);
            float vineGlow = smoothstep(0.38, 0.88, filigree) * (0.38 + 0.62 * softContour);

            vec3 canopyDeep = vec3(0.03, 0.20, 0.12);
            vec3 emeraldLight = vec3(0.20, 0.88, 0.52);
            vec3 lifeGold = vec3(1.0, 0.88, 0.42);

            color = mix(canopyDeep, emeraldLight, clamp(0.36 + 0.52 * fresnel + 0.34 * filigree, 0.0, 1.0));
            color = mix(color, lifeGold, clamp(fresnel * 0.50 + vineGlow * 0.90 + specKey * 0.56 + rimSheen * 0.40, 0.0, 1.0));

            float overcharge = awakeEnv * (0.45 + 0.55 * filigree);
            color += lifeGold * overcharge * 0.56;
            alpha = clamp(0.14 + 0.46 * fresnel + 0.20 * vineGlow + 0.10 * specKey + 0.14 * overcharge, 0.12, 0.72);
        `,
    },
    leviathanSurge: {
        usesRidged: true,
        backDeep: [0.03, 0.11, 0.36],
        backRim: [0.24, 0.98, 0.96],
        body: /* glsl */ `
            // SSR: Leviathan Surge (abyssal storm-sea glass + bioluminescent pelagic currents)
            float fresnel = safePow(1.0 - ndotv, 2.35);
            float surgeNoise = ridgedFbm3(pos * 6.2 + vec3(-time * 0.55, time * 0.46, time * 0.36));
            float currents = safePow(clamp(surgeNoise, 0.0, 1.0), 2.8);
            float bioGlow = smoothstep(0.40, 0.90, currents) * (0.38 + 0.62 * softContour);

            vec3 trenchBlue = vec3(0.03, 0.11, 0.36);
            vec3 pelagicBlue = vec3(0.16, 0.46, 0.98);
            vec3 bioAqua = vec3(0.24, 0.98, 0.96);

            color = mix(trenchBlue, pelagicBlue, clamp(0.38 + 0.50 * fresnel + 0.32 * currents, 0.0, 1.0));
            color = mix(color, bioAqua, clamp(fresnel * 0.56 + bioGlow * 0.92 + specKey * 0.56 + rimSheen * 0.40, 0.0, 1.0));

            float overcharge = awakeEnv * (0.45 + 0.55 * currents);
            color += bioAqua * overcharge * 0.58;
            alpha = clamp(0.14 + 0.46 * fresnel + 0.21 * bioGlow + 0.10 * specKey + 0.14 * overcharge, 0.12, 0.72);
        `,
    },
    celestialSakura: {
        usesFbm: true,
        backDeep: [0.24, 0.07, 0.28],
        backRim: [1.0, 0.88, 0.52],
        body: /* glsl */ `
            // UR: Celestial Sakura (twilight imperial sakura-moon holographic dispersion)
            float fresnel = safePow(1.0 - ndotv, 2.30);
            float moonFlow = fbm3(pos * 5.2 + vec3(-time * 0.20, time * 0.26, time * 0.18));
            float blendWave = 0.5 + 0.5 * sin(ndotv * 4.6 + dot(pos, vec3(2.8, 2.2, 1.9)) + moonFlow * 2.4 + time * 0.45);

            vec3 twilightPlum = vec3(0.24, 0.07, 0.28);
            vec3 crimsonSakura = vec3(1.0, 0.42, 0.70);
            vec3 moonLavender = vec3(0.66, 0.54, 1.0);
            vec3 imperialGold = vec3(1.0, 0.88, 0.52);

            vec3 sakuraPrism = mix(crimsonSakura, moonLavender, blendWave);
            color = mix(twilightPlum, sakuraPrism, clamp(0.42 + 0.48 * fresnel + 0.28 * moonFlow, 0.0, 1.0));
            color = mix(color, imperialGold, clamp(fresnel * 0.48 + rimSheen * 0.52 + specKey * 0.58, 0.0, 1.0));
            color = mix(color, vec3(1.0, 0.96, 0.98), clamp(specKey * 0.48, 0.0, 1.0));

            float bloom = exp(-sq((rSphere - phase * 1.30) / 0.22)) * awakeEnv;
            color += mix(sakuraPrism, imperialGold, 0.45) * bloom * 0.64;
            alpha = clamp(0.13 + 0.50 * fresnel + 0.11 * specKey + 0.09 * moonFlow + 0.14 * bloom, 0.11, 0.72);
        `,
    },
    frostmoonRelic: {
        usesFbm: true,
        usesRidged: true,
        backDeep: [0.14, 0.28, 0.54],
        backRim: [0.82, 0.92, 1.0],
        body: /* glsl */ `
            // SR: Frostmoon Relic (moonlit silver-sapphire crystal + crisp glacial frost striations)
            float fresnel = safePow(1.0 - ndotv, 2.05);
            float mist = fbm3(pos * 4.8 + vec3(-time * 0.12, time * 0.14, time * 0.10));
            float frost = safePow(ridgedFbm3(pos * 5.6 + vec3(time * 0.16, -time * 0.12, time * 0.14)), 2.1);
            float frostLine = smoothstep(0.28, 0.80, frost) * (0.40 + 0.60 * softContour);

            vec3 lunarSapphire = vec3(0.14, 0.28, 0.54);
            vec3 mithrilBlue = vec3(0.54, 0.76, 0.98);
            vec3 frostSilver = vec3(0.82, 0.92, 1.0);
            vec3 moonPearl = vec3(0.98, 0.99, 1.0);

            color = mix(lunarSapphire, mithrilBlue, clamp(0.38 + 0.54 * fresnel + 0.26 * mist, 0.0, 1.0));
            color = mix(color, frostSilver, clamp(frostLine * 0.78 + fresnel * 0.42 + rimSheen * 0.46, 0.0, 1.0));
            color = mix(color, moonPearl, clamp(specKey * 0.80 + sq(frostLine) * 0.48, 0.0, 1.0));

            float surge = exp(-sq((length(pos) - (0.34 + phase * 0.44)) / 0.15)) * awakeEnv;
            color += frostSilver * surge * 0.54;
            alpha = clamp(0.17 + 0.48 * fresnel + 0.20 * frostLine + 0.12 * specKey + 0.06 * mist + 0.12 * surge, 0.15, 0.72);
        `,
    },
    crimsonPhoenix: {
        usesRidged: true,
        backDeep: [0.24, 0.03, 0.045],
        backRim: [1.0, 0.80, 0.24],
        body: /* glsl */ `
            // SSR: Crimson Phoenix (smoked obsidian-crimson crystal + incandescent molten-gold lava veins)
            float fresnel = safePow(1.0 - ndotv, 2.20);
            float plumeNoise = ridgedFbm3(pos * 5.8 + vec3(time * 0.24, -time * 0.52, time * 0.30));
            float embers = safePow(clamp(plumeNoise, 0.0, 1.0), 2.35);
            float lavaVein = smoothstep(0.32, 0.84, embers) * (0.42 + 0.58 * softContour);

            vec3 obsidianCrimson = vec3(0.24, 0.03, 0.045);
            vec3 phoenixScarlet = vec3(1.0, 0.16, 0.16);
            vec3 moltenGold = vec3(1.0, 0.80, 0.24);
            vec3 whiteHot = vec3(1.0, 0.97, 0.86);

            color = mix(obsidianCrimson, phoenixScarlet, clamp(0.36 + 0.62 * fresnel + 0.46 * embers, 0.0, 1.0));
            color = mix(color, moltenGold, clamp(fresnel * 0.50 + lavaVein * 0.96 + rimSheen * 0.52, 0.0, 1.0));
            color = mix(color, whiteHot, clamp(specKey * 0.66 + sq(lavaVein) * 0.62, 0.0, 1.0));

            float overcharge = awakeEnv * (0.45 + 0.55 * embers);
            color += moltenGold * overcharge * 0.62;
            alpha = clamp(0.15 + 0.47 * fresnel + 0.24 * lavaVein + 0.10 * specKey + 0.14 * overcharge, 0.13, 0.75);
        `,
    },
    solarisCrown: {
        usesFbm: true,
        usesRidged: true,
        backDeep: [0.56, 0.40, 0.16],
        backRim: [1.0, 0.82, 0.26],
        body: /* glsl */ `
            // UR: Solaris Crown (radiant platinum champagne-gold diamond crystal)
            float fresnel = safePow(1.0 - ndotv, 2.05);
            float solarFlow = fbm3(pos * 5.0 + vec3(time * 0.18, time * 0.24, -time * 0.16));
            float fireFacet = safePow(ridgedFbm3(pos * 6.2 + vec3(-time * 0.16, time * 0.20, time * 0.14)), 2.2);
            float shimmerWave = 0.5 + 0.5 * sin(ndotv * 4.8 + dot(pos, vec3(2.6, 2.4, -2.0)) + solarFlow * 2.2 + time * 0.42);

            vec3 warmChampagne = vec3(0.56, 0.40, 0.16);
            vec3 imperialGold = vec3(1.0, 0.82, 0.26);
            vec3 platinumIvory = vec3(1.0, 0.97, 0.90);
            vec3 diamondIce = vec3(0.86, 0.97, 1.0);

            vec3 crownTint = mix(imperialGold, platinumIvory, 0.36 + 0.52 * shimmerWave);
            color = mix(warmChampagne, crownTint, clamp(0.54 + 0.44 * fresnel + 0.26 * solarFlow, 0.0, 1.0));
            color = mix(color, diamondIce, clamp(fireFacet * 0.46 + rimSheen * 0.34, 0.0, 1.0));
            color = mix(color, imperialGold, clamp(fresnel * 0.58 + rimSheen * 0.48, 0.0, 1.0));
            color = mix(color, vec3(1.0, 0.99, 0.95), clamp(specKey * 0.84 + sq(fireFacet) * 0.48, 0.0, 1.0));

            float bloom = exp(-sq((rSphere - phase * 1.30) / 0.22)) * awakeEnv;
            color += mix(imperialGold, vec3(1.0, 0.99, 0.94), 0.50) * bloom * 0.70;
            alpha = clamp(0.14 + 0.50 * fresnel + 0.16 * fireFacet + 0.13 * specKey + 0.07 * solarFlow + 0.14 * bloom, 0.12, 0.74);
        `,
    },
};

export interface EnergyShellUniforms {
    [uniform: string]: { value: unknown };
    uTheme: { value: number };
    uPhase: { value: number };
    uTime: { value: number };
    uHovered: { value: number };
    uContact: { value: Vector3 };
    uContactActive: { value: number };
    uOpacityScale: { value: number };
}

export function createEnergyShellUniforms(opacityScale = 1.0): EnergyShellUniforms {
    return {
        uTheme: { value: 0 },
        uPhase: { value: 1 },
        uTime: { value: 0 },
        uHovered: { value: 0 },
        uContact: { value: new Vector3() },
        uContactActive: { value: 0 },
        uOpacityScale: { value: opacityScale },
    };
}

export function energyShellBackPalette(theme: CollectibleThemeId): {
    deep: readonly [number, number, number];
    rim: readonly [number, number, number];
} {
    const spec = ENERGY_SHELL_THEME_SPECS[theme];
    return { deep: spec.backDeep, rim: spec.backRim };
}

/**
 * Lightweight noise-free inner-wall glass shader for the BackSide energy shell pass.
 * Cuts fragment shading work in half while preserving translucent interior depth.
 */
export function createEnergyShellBackMaterial(): ShaderMaterial {
    return new ShaderMaterial({
        name: 'collectible-energy-shell-back',
        transparent: true,
        depthWrite: false,
        depthTest: false,
        side: BackSide,
        toneMapped: false,
        uniforms: {
            uDeepColor: { value: new Color(0.06, 0.34, 0.66) },
            uRimColor: { value: new Color(0.28, 0.88, 1.0) },
            uHovered: { value: 0 },
            uOpacityScale: { value: 0.28 },
        },
        vertexShader: ENERGY_SHELL_VERTEX_SHADER,
        fragmentShader: /* glsl */ `
            uniform vec3 uDeepColor;
            uniform vec3 uRimColor;
            uniform float uHovered;
            uniform float uOpacityScale;
            varying vec3 vLocalPos;
            varying vec3 vViewNormal;
            varying vec3 vTowardCamera;
            ${COMMON_MATH_GLSL}

            void main() {
                vec3 N = safeNormalize(vViewNormal);
                vec3 V = safeNormalize(vTowardCamera);
                float ndotv = clamp(abs(dot(N, V)), 0.0, 1.0);
                float fresnel = safePow(1.0 - ndotv, 2.25);
                float centerClear = smoothstep(0.20, 0.78, ndotv);

                vec3 color = mix(uDeepColor, uRimColor, clamp(0.28 + 0.68 * fresnel, 0.0, 1.0));
                float alpha = clamp(0.18 + 0.50 * fresnel, 0.14, 0.68);

                if (uHovered > 0.5) {
                    color *= mix(1.0, 0.46, centerClear);
                    alpha *= mix(1.0, 0.56, centerClear);
                }

                gl_FragColor = vec4(clamp(color, 0.0, 1.0), clamp(alpha * uOpacityScale, 0.0, 1.0));
            }
        `,
    });
}

function buildEnergyShellFrontFragmentShader(theme: CollectibleThemeId): string {
    const spec = ENERGY_SHELL_THEME_SPECS[theme];
    const helpers = [
        COMMON_MATH_GLSL,
        spec.usesFbm || spec.usesRidged ? NOISE_BASE_GLSL : '',
        spec.usesFbm ? FBM3_GLSL : '',
        spec.usesRidged ? RIDGED_FBM3_GLSL : '',
        spec.usesHolo ? HOLO_SPECTRUM_GLSL : '',
    ].join('\n');

    return /* glsl */ `
        uniform float uPhase;
        uniform float uTime;
        uniform float uHovered;
        uniform vec3 uContact;
        uniform float uContactActive;
        uniform float uOpacityScale;
        varying vec3 vLocalPos;
        varying vec3 vViewNormal;
        varying vec3 vTowardCamera;
        ${helpers}

        void main() {
            vec3 pos = vLocalPos;
            vec3 N = safeNormalize(vViewNormal);
            vec3 V = safeNormalize(vTowardCamera);
            float ndotv = clamp(abs(dot(N, V)), 0.0, 1.0);
            float phase = clamp(uPhase, 0.0, 1.0);
            float time = uTime;

            // Pure 3D optical soft-glass basis: continuous across the superellipsoid with zero square edge outlines.
            vec3 upHint = abs(V.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
            vec3 rightV = safeNormalize(cross(upHint, V));
            vec3 upV = cross(V, rightV);
            vec3 lightKey = safeNormalize(V * 0.74 + upV * 0.54 + rightV * 0.38);
            vec3 lightFill = safeNormalize(V * 0.55 - upV * 0.50 - rightV * 0.66);
            float specKey = safePow(max(0.0, dot(N, safeNormalize(lightKey + V))), 26.0);
            float rimSheen = safePow(max(0.0, dot(N, safeNormalize(lightFill + V))), 12.0) * (1.0 - ndotv);
            float softContour = smoothstep(0.30, 0.92, 1.0 - ndotv);
            float centerClear = smoothstep(0.20, 0.78, ndotv);
            float rSphere = length(pos) / 0.62;
            // Smooth C1 awakening envelope: rises gently and decays seamlessly to 0 at phase = 1.0 (zero pop/dimming).
            float awakeEnv = smoothstep(0.0, 0.14, phase) * smoothstep(1.0, 0.62, phase);

            vec3 color = vec3(0.0);
            float alpha = 0.22;
            ${spec.body}

            if (uHovered > 0.5) {
                color *= mix(1.0, 0.46, centerClear);
                alpha *= mix(1.0, 0.56, centerClear);
            }

            gl_FragColor = vec4(clamp(color, 0.0, 1.0), clamp(alpha * uOpacityScale, 0.0, 1.0));
        }
    `;
}

export function createEnergyShellMaterial(
    side: typeof FrontSide | typeof BackSide,
    theme: CollectibleThemeId = 'quantumFrost',
    sharedUniforms?: EnergyShellUniforms,
): ShaderMaterial {
    if (side === BackSide) {
        return createEnergyShellBackMaterial();
    }
    const material = new ShaderMaterial({
        name: `collectible-energy-shell-front-${theme}`,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: FrontSide,
        toneMapped: false,
        uniforms: sharedUniforms ?? createEnergyShellUniforms(1.0),
        vertexShader: ENERGY_SHELL_VERTEX_SHADER,
        fragmentShader: buildEnergyShellFrontFragmentShader(theme),
    });
    if (sharedUniforms) {
        // Ensure every per-theme front material points to the exact same uniforms object reference.
        material.uniforms = sharedUniforms;
    }
    material.customProgramCacheKey = () => `collectible-energy-shell-front-${theme}`;
    return material;
}

export function createOuterHaloMaterial(): ShaderMaterial {
    return new ShaderMaterial({
        name: 'collectible-outer-halo',
        transparent: true,
        depthWrite: false,
        depthTest: false,
        blending: AdditiveBlending,
        side: DoubleSide,
        toneMapped: false,
        uniforms: {
            uColor: { value: new Color(0.48, 0.46, 1.0) },
            uOpacity: { value: 0.68 },
        },
        vertexShader: /* glsl */ `
            varying vec2 vUv;
            void main() {
                vUv = uv;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: /* glsl */ `
            uniform vec3 uColor;
            uniform float uOpacity;
            varying vec2 vUv;
            void main() {
                float r = length((vUv - 0.5) * 2.0);
                float falloff = max(0.0001, 1.0 - r);
                float glow = pow(falloff, 1.9) * 0.86 + pow(falloff, 4.5) * 0.55;
                gl_FragColor = vec4(clamp(uColor, 0.0, 1.0), clamp(glow * uOpacity, 0.0, 1.0));
            }
        `,
    });
}

export type FlowRingMode = 'streak' | 'graduated' | 'accretion' | 'lensing';

const FLOW_MODE_CODE: Record<FlowRingMode, number> = {
    streak: 0,
    graduated: 1,
    accretion: 2,
    lensing: 3,
};

export function createFlowRingMaterial(mode: FlowRingMode, additive = true): ShaderMaterial {
    return new ShaderMaterial({
        name: `collectible-ring-${mode}`,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending: additive ? AdditiveBlending : NormalBlending,
        side: DoubleSide,
        toneMapped: false,
        uniforms: {
            uMode: { value: FLOW_MODE_CODE[mode] },
            uColor: { value: new Color(1, 1, 1) },
            uOpacity: { value: 1.0 },
            uTime: { value: 0.0 },
        },
        vertexShader: /* glsl */ `
            varying vec2 vUv;
            void main() {
                vUv = uv;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: /* glsl */ `
            uniform float uMode;
            uniform vec3 uColor;
            uniform float uOpacity;
            uniform float uTime;
            varying vec2 vUv;
            void main() {
                float u = vUv.x;
                float v = clamp(vUv.y, 0.0, 1.0);
                vec3 color = uColor;
                float alpha = 0.0;

                if (uMode < 0.5) {
                    // Flowing energy streak ring (SSR/UR/SP primary + SSR inner hoops)
                    float flowU = fract(u + uTime * 0.22);
                    float radialDist = (v - 0.5) / 0.24;
                    float radial = exp(-(radialDist * radialDist));
                    float streakWave = max(0.0001, 0.5 + 0.5 * sin(6.2831853 * flowU * 2.0));
                    float streak = 0.48 + 0.52 * pow(streakWave, 2.5);
                    float filDist = (v - 0.5) / 0.08;
                    float filament = exp(-(filDist * filDist));
                    alpha = clamp(radial * streak * 0.85 + filament * 0.55, 0.0, 1.0);
                } else if (uMode < 1.5) {
                    // Graduated celestial tick ring (UR/SP secondary)
                    float flowU = fract(u - uTime * 0.16);
                    float radialDist = (v - 0.5) / 0.22;
                    float radial = exp(-(radialDist * radialDist));
                    float tickWave = pow(max(0.0001, cos(6.2831853 * u * 36.0)), 12.0);
                    float ticks = (v > 0.28 && v < 0.72) ? (0.45 + 0.55 * tickWave) : 1.0;
                    float sweep = 0.55 + 0.45 * sin(6.2831853 * (flowU * 2.0 + 0.2));
                    float coreDist = (v - 0.5) / 0.08;
                    float coreLine = exp(-(coreDist * coreDist));
                    alpha = clamp(radial * sweep * 0.75 + coreLine * ticks * 0.55, 0.0, 1.0);
                } else if (uMode < 2.5) {
                    // SP Gargantua oblique accretion disk (hot inner gold/white -> fiery amber -> cosmic violet)
                    float flowU = fract(u + uTime * 0.28);
                    float envelope = max(0.0001, sin(3.1415926 * v));
                    float spiral = 0.62 + 0.38 * sin(6.2831853 * (flowU * 3.0 - v * 2.5));
                    float dHot = (v - 0.22) / 0.16;
                    float dMid = (v - 0.45) / 0.26;
                    float dOut = (v - 0.76) / 0.22;
                    float innerHot = exp(-(dHot * dHot));
                    float midAmber = exp(-(dMid * dMid));
                    float outerViolet = exp(-(dOut * dOut));
                    color = vec3(
                        min(1.0, innerHot * 1.0 + midAmber * 0.98 + outerViolet * 0.48),
                        min(1.0, innerHot * 0.94 + midAmber * 0.56 + outerViolet * 0.22),
                        min(1.0, innerHot * 0.78 + midAmber * 0.14 + outerViolet * 0.95)
                    );
                    alpha = clamp(pow(envelope, 0.65) * spiral * (0.55 + 0.45 * innerHot), 0.0, 1.0);
                } else {
                    // SP photon gravitational lensing ring
                    float flowU = fract(u + uTime * 0.18);
                    float radialDist = (v - 0.55) / 0.22;
                    float radial = exp(-(radialDist * radialDist));
                    float shimmer = 0.75 + 0.25 * cos(6.2831853 * flowU * 3.0);
                    color = vec3(1.0, 0.90, 0.62) * uColor;
                    alpha = clamp(radial * shimmer, 0.0, 1.0);
                }

                gl_FragColor = vec4(clamp(color, 0.0, 1.0), clamp(alpha * uOpacity, 0.0, 1.0));
            }
        `,
    });
}

export function createCoreFacetMaterial(variant: 'fusionOcta' | 'prismPoly'): ShaderMaterial {
    const isFusion = variant === 'fusionOcta';
    return new ShaderMaterial({
        name: isFusion ? 'collectible-fusion-octa' : 'collectible-prism-poly',
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: FrontSide,
        toneMapped: false,
        uniforms: {
            uTint: { value: new Color(1, 1, 1) },
            uOpacity: { value: 1.0 },
            uTime: { value: 0.0 },
            uRainbowMix: { value: 1.0 },
        },
        vertexShader: /* glsl */ `
            varying vec2 vUv;
            void main() {
                vUv = uv;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: isFusion
            ? /* glsl */ `
                uniform vec3 uTint;
                uniform float uOpacity;
                uniform float uTime;
                varying vec2 vUv;
                void main() {
                    float u = vUv.x;
                    float v = vUv.y;
                    float edgeDist = min(v, min(u + (1.0 - v) * 0.5, (1.0 - u) + (1.0 - v) * 0.5));
                    float ridgeArg = edgeDist / 0.16;
                    float ridge = exp(-(ridgeArg * ridgeArg));
                    float emberV = (v - 0.36) / 0.26;
                    float emberU = (u - 0.5) / 0.26;
                    float coreEmber = exp(-(emberV * emberV)) * exp(-(emberU * emberU));
                    float pulse = 0.92 + 0.08 * sin(uTime * 2.6);
                    vec3 color = vec3(
                        min(1.0, (0.28 + 0.55 * coreEmber + 0.72 * ridge) * pulse),
                        min(1.0, (0.07 + 0.26 * coreEmber + 0.82 * ridge) * 0.92),
                        min(1.0, 0.02 + 0.04 * coreEmber + 0.55 * ridge * ridge)
                    ) * uTint;
                    gl_FragColor = vec4(clamp(color, 0.0, 1.0), clamp(0.96 * uOpacity, 0.0, 1.0));
                }
            `
            : /* glsl */ `
                uniform vec3 uTint;
                uniform float uOpacity;
                uniform float uTime;
                uniform float uRainbowMix;
                varying vec2 vUv;
                void main() {
                    float u = vUv.x;
                    float v = vUv.y;
                    float hue = u * 0.75 + v * 0.45 + uTime * 0.08;
                    vec3 rainbow = 0.5 + 0.5 * cos(6.2831853 * (hue + vec3(0.0, 0.33, 0.67)));
                    float edgeDist = min(v, min(u, 1.0 - u));
                    float rimArg = edgeDist / 0.12;
                    float rim = exp(-(rimArg * rimArg));
                    vec3 prismBase = vec3(
                        min(1.0, rainbow.r * 0.65 + 0.35 + rim * 0.30),
                        min(1.0, rainbow.g * 0.65 + 0.35 + rim * 0.30),
                        min(1.0, rainbow.b * 0.65 + 0.35 + rim * 0.20)
                    );
                    float facetShade = 0.52 + 0.34 * v + 0.14 * cos(6.2831853 * (u - 0.5));
                    float crystalEdge = min(v, min(u + (1.0 - v) * 0.5, (1.0 - u) + (1.0 - v) * 0.5));
                    float cRimArg = crystalEdge / 0.14;
                    float cRim = exp(-(cRimArg * cRimArg));
                    float spU = (u - 0.5) / 0.24;
                    float spV = (v - 0.66) / 0.24;
                    float sparkle = exp(-(spU * spU)) * exp(-(spV * spV));
                    float lum = min(1.0, facetShade + cRim * 0.52 + sparkle * 0.28);
                    vec3 crystalBase = vec3(lum, lum, min(1.0, lum * 1.02));
                    vec3 color = mix(crystalBase, prismBase, clamp(uRainbowMix, 0.0, 1.0)) * uTint;
                    gl_FragColor = vec4(clamp(color, 0.0, 1.0), clamp(0.96 * uOpacity, 0.0, 1.0));
                }
            `,
    });
}

export function createInnerGlowMaterial(color: Color): ShaderMaterial {
    return new ShaderMaterial({
        name: 'collectible-inner-glow',
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending: AdditiveBlending,
        side: FrontSide,
        toneMapped: false,
        uniforms: {
            uColor: { value: color.clone() },
            uOpacity: { value: 0.85 },
        },
        vertexShader: /* glsl */ `
            varying vec3 vNormal;
            varying vec3 vViewDir;
            void main() {
                vec4 mv = modelViewMatrix * vec4(position, 1.0);
                vNormal = normalMatrix * normal;
                vViewDir = -mv.xyz;
                gl_Position = projectionMatrix * mv;
            }
        `,
        fragmentShader: /* glsl */ `
            uniform vec3 uColor;
            uniform float uOpacity;
            varying vec3 vNormal;
            varying vec3 vViewDir;
            void main() {
                float lenN = length(vNormal);
                float lenV = length(vViewDir);
                vec3 N = lenN > 0.0001 ? vNormal / lenN : vec3(0.0, 0.0, 1.0);
                vec3 V = lenV > 0.0001 ? vViewDir / lenV : vec3(0.0, 0.0, 1.0);
                float ndotv = clamp(dot(N, V), 0.0001, 1.0);
                float core = pow(ndotv, 1.7) * 0.90 + pow(ndotv, 4.2) * 0.45;
                gl_FragColor = vec4(clamp(uColor, 0.0, 1.0), clamp(core * uOpacity, 0.0, 1.0));
            }
        `,
    });
}

export function createFlareBladeMaterial(): ShaderMaterial {
    return new ShaderMaterial({
        name: 'collectible-prism-flare',
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending: AdditiveBlending,
        side: DoubleSide,
        toneMapped: false,
        uniforms: {
            uTint: { value: new Color(1.0, 0.96, 0.82) },
            uOpacity: { value: 0.88 },
        },
        vertexShader: /* glsl */ `
            varying vec2 vUv;
            void main() {
                vUv = uv;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: /* glsl */ `
            uniform vec3 uTint;
            uniform float uOpacity;
            varying vec2 vUv;
            void main() {
                float dx = abs(vUv.x - 0.5) * 2.0;
                float dy = abs(vUv.y - 0.5) * 2.0;
                float star = exp(-dx * 8.0) * max(0.0, 1.0 - dy) + exp(-dy * 8.0) * max(0.0, 1.0 - dx);
                float core = exp(-(dx * dx + dy * dy) * 7.0);
                float alpha = clamp((star * 0.8 + core * 0.85) * uOpacity, 0.0, 1.0);
                gl_FragColor = vec4(clamp(uTint, 0.0, 1.0), alpha);
            }
        `,
    });
}

export function createDiamondWingMaterial(): ShaderMaterial {
    return new ShaderMaterial({
        name: 'collectible-diamond-wing',
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: DoubleSide,
        toneMapped: false,
        uniforms: {
            uOpacity: { value: 0.98 },
        },
        vertexShader: /* glsl */ `
            varying vec2 vUv;
            void main() {
                vUv = uv;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: /* glsl */ `
            uniform float uOpacity;
            varying vec2 vUv;
            void main() {
                float u = vUv.x;
                float v = vUv.y;
                float spineArg = (u - 0.5) / 0.14;
                float spine = exp(-(spineArg * spineArg));
                float tipGlow = pow(max(0.0001, v), 1.5);
                vec3 color = vec3(
                    min(1.0, 0.55 + 0.45 * spine + 0.35 * tipGlow),
                    min(1.0, 0.32 + 0.48 * spine + 0.28 * tipGlow),
                    min(1.0, 0.95 + 0.05 * spine)
                );
                float alpha = clamp((0.58 + 0.42 * spine) * uOpacity, 0.0, 1.0);
                gl_FragColor = vec4(color, alpha);
            }
        `,
    });
}

export function createSingularityMaterial(): MeshBasicMaterial {
    return new MeshBasicMaterial({
        name: 'collectible-sp-singularity',
        color: 0x000000,
        transparent: true,
        opacity: 1.0,
        depthWrite: true,
        depthTest: true,
        side: FrontSide,
        toneMapped: false,
    });
}

export function createParticlePointsMaterial(): ShaderMaterial {
    return new ShaderMaterial({
        name: 'collectible-floating-particles',
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending: AdditiveBlending,
        toneMapped: false,
        uniforms: {
            uColor: { value: new Color(0.54, 0.96, 1.0) },
            uAccentColor: { value: new Color(0.95, 0.98, 1.0) },
            uOpacity: { value: 0.98 },
            uScale: { value: 1.0 },
            uTime: { value: 0.0 },
            uPointPixelScale: { value: 628.0 },
        },
        vertexShader: /* glsl */ `
            attribute float aSize;
            attribute float aPhase;
            attribute float aMix;
            uniform float uScale;
            uniform float uTime;
            uniform float uPointPixelScale;
            varying float vMix;
            varying float vTwinkle;
            void main() {
                vMix = aMix;
                float twinkle = uTime > 0.0 ? (0.78 + 0.22 * sin(uTime * 3.8 + aPhase)) : 1.0;
                vTwinkle = twinkle;
                vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
                gl_Position = projectionMatrix * mvPosition;
                gl_PointSize = clamp(aSize * uScale * uPointPixelScale * twinkle / max(0.5, -mvPosition.z), 2.0, 48.0);
            }
        `,
        fragmentShader: /* glsl */ `
            uniform vec3 uColor;
            uniform vec3 uAccentColor;
            uniform float uOpacity;
            varying float vMix;
            varying float vTwinkle;
            void main() {
                vec2 p = (gl_PointCoord - 0.5) * 2.0;
                float r = length(p);
                if (r > 1.0) discard;
                float falloff = max(0.0001, 1.0 - r);
                float core = pow(falloff, 2.2);
                float crossSpark = exp(-abs(p.x) * 7.5) * exp(-abs(p.y) * 2.0)
                    + exp(-abs(p.y) * 7.5) * exp(-abs(p.x) * 2.0);
                float alpha = clamp((core * 1.15 + 0.65 * crossSpark * falloff) * uOpacity * vTwinkle, 0.0, 1.0);
                vec3 rgb = mix(uColor, uAccentColor, vMix);
                gl_FragColor = vec4(clamp(rgb, 0.0, 1.0), alpha);
            }
        `,
    });
}
