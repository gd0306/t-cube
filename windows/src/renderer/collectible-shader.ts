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

const NOISE_GLSL = /* glsl */ `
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

vec3 holographicSpectrum(float t) {
    return clamp(0.5 + 0.5 * cos(6.2831853 * (t + vec3(0.0, 0.33, 0.67))), 0.0, 1.0);
}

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

export function createEnergyShellMaterial(side: typeof FrontSide | typeof BackSide): ShaderMaterial {
    const isBack = side === BackSide;
    return new ShaderMaterial({
        name: isBack ? 'collectible-energy-shell-back' : 'collectible-energy-shell-front',
        transparent: true,
        depthWrite: false,
        depthTest: !isBack,
        side,
        toneMapped: false,
        uniforms: {
            uTheme: { value: 0 },
            uPhase: { value: 1 },
            uTime: { value: 0 },
            uHovered: { value: 0 },
            uContact: { value: new Vector3() },
            uContactActive: { value: 0 },
            uOpacityScale: { value: isBack ? 0.28 : 1.0 },
        },
        vertexShader: /* glsl */ `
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
        `,
        fragmentShader: /* glsl */ `
            uniform float uTheme;
            uniform float uPhase;
            uniform float uTime;
            uniform float uHovered;
            uniform vec3 uContact;
            uniform float uContactActive;
            uniform float uOpacityScale;
            varying vec3 vLocalPos;
            varying vec3 vViewNormal;
            varying vec3 vTowardCamera;
            ${NOISE_GLSL}

            void main() {
                vec3 pos = vLocalPos;
                vec3 ap = abs(pos);
                vec2 faceST;
                if (ap.x >= ap.y && ap.x >= ap.z) {
                    faceST = pos.yz / max(0.0001, ap.x);
                } else if (ap.y >= ap.x && ap.y >= ap.z) {
                    faceST = pos.xz / max(0.0001, ap.y);
                } else {
                    faceST = pos.xy / max(0.0001, ap.z);
                }
                float s = faceST.x;
                float t = faceST.y;

                vec3 N = safeNormalize(vViewNormal);
                vec3 V = safeNormalize(vTowardCamera);
                float ndotv = clamp(abs(dot(N, V)), 0.0, 1.0);
                float phase = clamp(uPhase, 0.0, 1.0);
                float time = uTime;

                float faceEdge = max(abs(s), abs(t));
                float rFace = length(faceST);
                float bevelFrame = smoothstep(0.75, 0.91, faceEdge) * (1.0 - smoothstep(0.955, 1.0, faceEdge));
                float innerTrack = smoothstep(0.66, 0.70, faceEdge) * (1.0 - smoothstep(0.70, 0.74, faceEdge));
                float cornerAccent = smoothstep(0.68, 0.95, min(abs(s), abs(t))) * smoothstep(0.76, 0.98, faceEdge);
                float centerMask = 1.0 - smoothstep(0.16, 0.84, faceEdge);

                vec3 color = vec3(0.0);
                float alpha = 0.25;

                if (uTheme < 0.5) {
                    // R: Quantum Frost (aurora ice cyan + crisp geometric frost circuits)
                    float fresnel = safePow(1.0 - ndotv, 2.5);
                    float crystal = fbm3(pos * 7.2 + vec3(time * 0.16, -time * 0.12, time * 0.14));
                    float diag = abs(abs(s) - abs(t));
                    float diagTrace = (1.0 - smoothstep(0.015, 0.055, diag)) * smoothstep(0.45, 0.90, faceEdge);
                    float rail = smoothstep(0.76, 0.80, faceEdge) * (1.0 - smoothstep(0.82, 0.86, faceEdge));
                    float pulse = 0.5 + 0.5 * sin(time * 2.0 + (pos.x + pos.y + pos.z) * 5.0);

                    vec3 deepIce = vec3(0.05, 0.36, 0.68);
                    vec3 auroraCyan = vec3(0.24, 0.86, 1.0);
                    vec3 coldWhite = vec3(0.92, 0.98, 1.0);

                    color = mix(deepIce, auroraCyan, 0.48 + 0.42 * crystal + 0.36 * fresnel);
                    color = mix(color, coldWhite, clamp(bevelFrame * 0.82 + rail * 0.65 + diagTrace * 0.58 + cornerAccent * 0.68 + fresnel * 0.38, 0.0, 1.0));
                    color += auroraCyan * (0.14 * pulse * (0.25 + 0.75 * bevelFrame));

                    if (phase < 0.999) {
                        float sweepCoord = dot(pos, vec3(0.577)) + 0.55 - phase * 1.45;
                        float sweep = exp(-sq(sweepCoord / 0.14));
                        color += coldWhite * sweep * 1.15;
                        alpha = clamp(0.22 + 0.42 * fresnel + 0.24 * bevelFrame + 0.16 * rail + 0.26 * sweep, 0.20, 0.82);
                    } else {
                        alpha = clamp(0.22 + 0.42 * fresnel + 0.24 * bevelFrame + 0.14 * rail + 0.08 * crystal, 0.20, 0.74);
                    }
                } else if (uTheme < 1.5) {
                    // SR: Fusion Core (dark smoked amber obsidian + molten magma fractures)
                    float fresnel = safePow(1.0 - ndotv, 2.2);
                    float magma = safePow(ridgedFbm3(pos * 5.8 + vec3(0.0, time * 0.32, -time * 0.24)), 2.4);
                    float vein = smoothstep(0.42, 0.88, magma) * smoothstep(0.24, 0.92, faceEdge);

                    vec3 obsidian = vec3(0.14, 0.045, 0.015);
                    vec3 moltenOrange = vec3(1.0, 0.38, 0.04);
                    vec3 solarGold = vec3(1.0, 0.86, 0.32);

                    color = mix(obsidian, moltenOrange, clamp(fresnel * 0.85 + vein * 0.92 + bevelFrame * 0.82, 0.0, 1.0));
                    color = mix(color, solarGold, clamp(bevelFrame * 0.74 + cornerAccent * 0.88 + sq(vein) * 0.75, 0.0, 1.0));

                    if (phase < 0.999) {
                        float surge = exp(-sq((length(pos) - (0.35 + phase * 0.45)) / 0.14));
                        color += solarGold * surge * 1.05;
                        alpha = clamp(0.24 + 0.40 * fresnel + 0.28 * bevelFrame + 0.24 * vein + 0.20 * surge, 0.22, 0.82);
                    } else {
                        alpha = clamp(0.24 + 0.40 * fresnel + 0.28 * bevelFrame + 0.22 * vein, 0.22, 0.78);
                    }
                } else if (uTheme < 2.5) {
                    // SSR: Arc Overdrive (deep thunder violet + high-voltage neon cyan arcs + pointer contact)
                    float fresnel = safePow(1.0 - ndotv, 2.4);
                    float arcNoise = ridgedFbm3(pos * 6.8 + vec3(time * 0.75, -time * 0.55, time * 0.45));
                    float arcs = safePow(clamp(arcNoise, 0.0, 1.0), 3.2);
                    float edgeArc = smoothstep(0.45, 0.92, arcs) * smoothstep(0.25, 0.95, faceEdge);

                    vec3 deepViolet = vec3(0.16, 0.06, 0.44);
                    vec3 neonViolet = vec3(0.58, 0.24, 1.0);
                    vec3 arcCyan = vec3(0.52, 0.96, 1.0);

                    color = mix(deepViolet, neonViolet, 0.40 + 0.50 * fresnel + 0.35 * arcs);
                    color = mix(color, arcCyan, clamp(bevelFrame * 0.75 + edgeArc * 0.95 + cornerAccent * 0.70 + fresnel * 0.35, 0.0, 1.0));

                    float contactGlow = 0.0;
                    if (uContactActive > 0.5) {
                        float d = length(pos - uContact);
                        float attract = exp(-d * 5.2);
                        float filament = safePow(ridgedFbm3(pos * 10.0 + vec3(time * 1.4, 0.0, -time * 1.1)), 2.5) * exp(-d * 2.6);
                        contactGlow = clamp(attract * 0.85 + filament * 1.1, 0.0, 1.4);
                        color = mix(color, vec3(0.90, 0.99, 1.0), clamp(contactGlow * 0.80, 0.0, 1.0));
                    }

                    if (phase < 0.999) {
                        float overcharge = sin(phase * 3.1415926) * (0.45 + 0.55 * arcs);
                        color += arcCyan * overcharge * 0.95;
                        alpha = clamp(0.20 + 0.40 * fresnel + 0.26 * bevelFrame + 0.25 * edgeArc + 0.24 * overcharge, 0.18, 0.82);
                    } else {
                        alpha = clamp(0.20 + 0.40 * fresnel + 0.26 * bevelFrame + 0.24 * edgeArc + 0.18 * contactGlow, 0.18, 0.78);
                    }
                } else if (uTheme < 3.5) {
                    // UR: Astral Prism (holographic thin-film dispersion + gilded celestial ridges)
                    float fresnel = safePow(1.0 - ndotv, 2.3);
                    float caustic = fbm3(pos * 5.8 + vec3(-time * 0.22, time * 0.28, time * 0.16));
                    float huePhase = ndotv * 1.15 + dot(pos, vec3(0.65, 0.48, 0.37)) + caustic * 0.42 + time * 0.12;
                    vec3 prism = holographicSpectrum(huePhase);
                    vec3 starWhite = vec3(0.96, 0.98, 1.0);
                    vec3 astralGold = vec3(1.0, 0.82, 0.36);

                    color = mix(prism * 0.85 + starWhite * 0.15, starWhite, 0.28 * fresnel + 0.22 * caustic);
                    color = mix(color, astralGold, clamp(bevelFrame * 0.85 + innerTrack * 0.65 + cornerAccent * 0.90, 0.0, 1.0));

                    if (phase < 0.999) {
                        float bloom = exp(-sq((rFace - phase * 1.35) / 0.20));
                        color += mix(prism, starWhite, 0.5) * bloom * 1.05;
                        alpha = clamp(0.18 + 0.44 * fresnel + 0.26 * bevelFrame + 0.16 * innerTrack + 0.25 * bloom, 0.16, 0.80);
                    } else {
                        alpha = clamp(0.18 + 0.44 * fresnel + 0.26 * bevelFrame + 0.14 * innerTrack + 0.10 * caustic, 0.16, 0.74);
                    }
                } else {
                    // SP: Event Horizon (ultra-clear center showcasing black hole + gilded/violet force-field frame)
                    float fresnel = safePow(1.0 - ndotv, 2.9);
                    float swirl = fbm3(pos * 4.8 + vec3(time * 0.25, -time * 0.20, time * 0.30));
                    float spRim = smoothstep(0.84, 0.94, faceEdge) * (1.0 - smoothstep(0.965, 1.0, faceEdge));

                    vec3 voidIndigo = vec3(0.04, 0.025, 0.10);
                    vec3 cosmicViolet = vec3(0.55, 0.28, 1.0);
                    vec3 accretionGold = vec3(1.0, 0.74, 0.26);
                    vec3 photonWhite = vec3(1.0, 0.95, 0.84);

                    color = mix(voidIndigo, cosmicViolet, clamp(fresnel * 0.85 + swirl * 0.35, 0.0, 1.0));
                    color = mix(color, accretionGold, clamp(spRim * 0.90 + cornerAccent * 0.92 + innerTrack * 0.35, 0.0, 1.0));
                    color = mix(color, photonWhite, clamp(sq(spRim) * 0.65 + cornerAccent * 0.55, 0.0, 1.0));

                    float waveBoost = 0.0;
                    if (phase < 0.999) {
                        if (phase < 0.28) {
                            float uCollapse = phase / 0.28;
                            float pullRipple = 0.5 + 0.5 * sin(rFace * 16.0 + uCollapse * 11.0);
                            float implosionFlash = exp(-sq((phase - 0.26) / 0.045));
                            color = mix(color, cosmicViolet, 0.45 * pullRipple * (1.0 - centerMask * 0.4));
                            color += photonWhite * implosionFlash * 1.35;
                            waveBoost = 0.18 * pullRipple + 0.38 * implosionFlash;
                        } else {
                            float uBurst = (phase - 0.28) / 0.72;
                            float front = exp(-sq((rFace - uBurst * 1.45) / 0.18));
                            color += mix(accretionGold, photonWhite, 0.45) * front * 1.25;
                            waveBoost = 0.28 * front;
                        }
                    }

                    alpha = clamp(0.08 + 0.44 * fresnel + 0.32 * spRim + 0.10 * innerTrack + waveBoost, 0.07, 0.72);
                }

                if (uHovered > 0.5) {
                    color *= mix(1.0, 0.24, centerMask);
                    alpha *= mix(1.0, 0.36, centerMask);
                }

                gl_FragColor = vec4(clamp(color, 0.0, 1.0), clamp(alpha * uOpacityScale, 0.0, 1.0));
            }
        `,
    });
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
        fragmentShader: isFusion
            ? /* glsl */ `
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
                    );
                    gl_FragColor = vec4(color, clamp(0.96 * uOpacity, 0.0, 1.0));
                }
            `
            : /* glsl */ `
                uniform float uOpacity;
                uniform float uTime;
                varying vec2 vUv;
                void main() {
                    float u = vUv.x;
                    float v = vUv.y;
                    float hue = u * 0.75 + v * 0.45 + uTime * 0.08;
                    vec3 rainbow = 0.5 + 0.5 * cos(6.2831853 * (hue + vec3(0.0, 0.33, 0.67)));
                    float edgeDist = min(v, min(u, 1.0 - u));
                    float rimArg = edgeDist / 0.12;
                    float rim = exp(-(rimArg * rimArg));
                    vec3 color = vec3(
                        min(1.0, rainbow.r * 0.65 + 0.35 + rim * 0.30),
                        min(1.0, rainbow.g * 0.65 + 0.35 + rim * 0.30),
                        min(1.0, rainbow.b * 0.65 + 0.35 + rim * 0.20)
                    );
                    gl_FragColor = vec4(color, clamp(0.95 * uOpacity, 0.0, 1.0));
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
            uniform float uOpacity;
            varying vec2 vUv;
            void main() {
                float dx = abs(vUv.x - 0.5) * 2.0;
                float dy = abs(vUv.y - 0.5) * 2.0;
                float star = exp(-dx * 8.0) * max(0.0, 1.0 - dy) + exp(-dy * 8.0) * max(0.0, 1.0 - dx);
                float core = exp(-(dx * dx + dy * dy) * 7.0);
                float alpha = clamp((star * 0.8 + core * 0.85) * uOpacity, 0.0, 1.0);
                gl_FragColor = vec4(1.0, 0.96, 0.82, alpha);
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
