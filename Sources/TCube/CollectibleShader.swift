import Foundation
import Metal
import simd

struct CollectibleShaderUniforms {
    var viewDirAndPhase: SIMD4<Float>
    var contactAndActive: SIMD4<Float>
    var state: SIMD4<Float>
}

enum CollectibleShaderError: Error, LocalizedError {
    case metalUnavailable
    case pipelineCompilationFailed(String)

    var errorDescription: String? {
        switch self {
        case .metalUnavailable:
            "Metal GPU 设备不可用，无法初始化收藏主题着色器。"
        case .pipelineCompilationFailed(let detail):
            "收藏主题 Metal 着色器编译失败：\(detail)"
        }
    }
}

/// GPU compute generator for the 6-face (`768×512`, `256×256` per face) translucent collectible shell atlas.
@MainActor
final class CollectibleShader {
    static let faceSize = 256
    static let atlasWidth = faceSize * 3
    static let atlasHeight = faceSize * 2

    private static var pipelineCache: [ObjectIdentifier: MTLComputePipelineState] = [:]

    private let device: MTLDevice
    private let commandQueue: MTLCommandQueue
    private let pipeline: MTLComputePipelineState
    private let outputTexture: MTLTexture
    let texture: MetalTexture

    init() throws {
        guard let context = MetalRenderContext.shared else {
            throw CollectibleShaderError.metalUnavailable
        }
        self.device = context.device
        self.commandQueue = context.commandQueue
        self.pipeline = try Self.sharedPipeline(for: context.device)

        let descriptor = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .rgba8Unorm,
            width: Self.atlasWidth,
            height: Self.atlasHeight,
            mipmapped: false
        )
        descriptor.usage = [.shaderRead, .shaderWrite]
        descriptor.storageMode = .private
        guard let texture = context.device.makeTexture(descriptor: descriptor) else {
            throw CollectibleShaderError.metalUnavailable
        }
        self.outputTexture = texture
        self.texture = MetalTexture(mtlTexture: texture, isPremultiplied: false, isEncodedSRGB: false)
    }

    func encode(uniforms: CollectibleShaderUniforms, into externalCommandBuffer: MTLCommandBuffer? = nil) throws {
        let ownBuffer = externalCommandBuffer == nil
        guard let commandBuffer = externalCommandBuffer ?? commandQueue.makeCommandBuffer(),
              let encoder = commandBuffer.makeComputeCommandEncoder() else {
            throw CollectibleShaderError.metalUnavailable
        }
        var copy = uniforms
        encoder.setComputePipelineState(pipeline)
        encoder.setTexture(outputTexture, index: 0)
        encoder.setBytes(&copy, length: MemoryLayout<CollectibleShaderUniforms>.stride, index: 0)

        let threadgroup = MTLSize(width: 16, height: 16, depth: 1)
        let threadgroups = MTLSize(
            width: Self.atlasWidth / threadgroup.width,
            height: Self.atlasHeight / threadgroup.height,
            depth: 1
        )
        encoder.dispatchThreadgroups(threadgroups, threadsPerThreadgroup: threadgroup)
        encoder.endEncoding()
        if ownBuffer {
            commandBuffer.commit()
        }
    }

    private static func sharedPipeline(for device: MTLDevice) throws -> MTLComputePipelineState {
        let key = ObjectIdentifier(device)
        if let existing = pipelineCache[key] {
            return existing
        }
        let library: MTLLibrary
        do {
            library = try device.makeLibrary(source: metalSource, options: nil)
        } catch {
            throw CollectibleShaderError.pipelineCompilationFailed(error.localizedDescription)
        }
        guard let kernel = library.makeFunction(name: "collectibleAtlasKernel") else {
            throw CollectibleShaderError.pipelineCompilationFailed("Missing collectibleAtlasKernel")
        }
        do {
            let state = try device.makeComputePipelineState(function: kernel)
            pipelineCache[key] = state
            return state
        } catch {
            throw CollectibleShaderError.pipelineCompilationFailed(error.localizedDescription)
        }
    }

    private static let metalSource = """
    #include <metal_stdlib>
    using namespace metal;

    struct Uniforms {
        float4 viewDirAndPhase;
        float4 contactAndActive;
        float4 state;
    };

    inline float hash31(float3 p) {
        p = fract(p * 0.1031);
        p += dot(p, p.yzx + 33.33);
        return fract((p.x + p.y) * p.z);
    }

    inline float noise3(float3 p) {
        float3 i = floor(p);
        float3 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float n000 = hash31(i + float3(0, 0, 0));
        float n100 = hash31(i + float3(1, 0, 0));
        float n010 = hash31(i + float3(0, 1, 0));
        float n110 = hash31(i + float3(1, 1, 0));
        float n001 = hash31(i + float3(0, 0, 1));
        float n101 = hash31(i + float3(1, 0, 1));
        float n011 = hash31(i + float3(0, 1, 1));
        float n111 = hash31(i + float3(1, 1, 1));
        float nx00 = mix(n000, n100, f.x);
        float nx10 = mix(n010, n110, f.x);
        float nx01 = mix(n001, n101, f.x);
        float nx11 = mix(n011, n111, f.x);
        float nxy0 = mix(nx00, nx10, f.y);
        float nxy1 = mix(nx01, nx11, f.y);
        return mix(nxy0, nxy1, f.z);
    }

    inline float fbm3(float3 p) {
        float sum = 0.0;
        float amp = 0.5;
        for (int i = 0; i < 3; i++) {
            sum += amp * noise3(p);
            p = p * 2.03 + float3(13.7, 7.3, 19.1);
            amp *= 0.5;
        }
        return sum;
    }

    inline float ridgedFbm3(float3 p) {
        float sum = 0.0;
        float amp = 0.55;
        for (int i = 0; i < 3; i++) {
            float n = 1.0 - abs(noise3(p) * 2.0 - 1.0);
            sum += amp * (n * n);
            p = p * 2.17 + float3(5.9, 17.3, 11.1);
            amp *= 0.5;
        }
        return sum;
    }

    inline float3 holographicSpectrum(float t) {
        return clamp(0.5 + 0.5 * cos(6.2831853 * (t + float3(0.0, 0.33, 0.67))), 0.0, 1.0);
    }

    inline float sq(float x) {
        return x * x;
    }

    inline float safePow(float base, float exponent) {
        return pow(max(0.0001, base), exponent);
    }

    kernel void collectibleAtlasKernel(
        texture2d<float, access::write> outTexture [[texture(0)]],
        constant Uniforms& u [[buffer(0)]],
        uint2 gid [[thread_position_in_grid]]
    ) {
        if (gid.x >= 768 || gid.y >= 512) { return; }

        uint col = gid.x / 256;
        uint row = gid.y / 256;
        uint face = row * 3 + col;

        float lx = float(gid.x % 256) + 0.5;
        float ly = float(gid.y % 256) + 0.5;

        const float tilePad = 1.5 / 256.0;
        float uPad = lx / 256.0;
        float vPad = 1.0 - ly / 256.0;
        float uLocal = clamp((uPad - tilePad) / (1.0 - 2.0 * tilePad), 0.0, 1.0);
        float vLocal = clamp((vPad - tilePad) / (1.0 - 2.0 * tilePad), 0.0, 1.0);
        float s = uLocal * 2.0 - 1.0;
        float t = vLocal * 2.0 - 1.0;

        float3 forward;
        float3 right;
        float3 up;
        switch (face) {
            case 0: // front (+Z)
                forward = float3(0, 0, 1); right = float3(1, 0, 0); up = float3(0, 1, 0); break;
            case 1: // right (+X)
                forward = float3(1, 0, 0); right = float3(0, 0, -1); up = float3(0, 1, 0); break;
            case 2: // back (-Z)
                forward = float3(0, 0, -1); right = float3(-1, 0, 0); up = float3(0, 1, 0); break;
            case 3: // left (-X)
                forward = float3(-1, 0, 0); right = float3(0, 0, 1); up = float3(0, 1, 0); break;
            case 4: // top (+Y)
                forward = float3(0, 1, 0); right = float3(1, 0, 0); up = float3(0, 0, -1); break;
            default: // bottom (-Y)
                forward = float3(0, -1, 0); right = float3(1, 0, 0); up = float3(0, 0, 1); break;
        }

        float3 dir = normalize(forward + s * right + t * up);
        float3 d4 = dir * dir * dir * dir;
        float3 pos = 0.5 * dir / safePow(d4.x + d4.y + d4.z, 0.25);
        float3 pUnit = pos / 0.5;
        float3 N = normalize(pUnit * pUnit * pUnit);
        float3 V = normalize(u.viewDirAndPhase.xyz);
        float ndotv = clamp(abs(dot(N, V)), 0.0, 1.0);

        float phase = clamp(u.viewDirAndPhase.w, 0.0, 1.0);
        float time = u.state.x;
        bool hovered = u.state.y > 0.5;
        int theme = int(round(u.state.z));

        // Pure 3D optical soft-glass basis: continuous across the superellipsoid with zero square edge outlines.
        float3 upHint = abs(V.y) < 0.9 ? float3(0.0, 1.0, 0.0) : float3(1.0, 0.0, 0.0);
        float3 rightV = normalize(cross(upHint, V));
        float3 upV = cross(V, rightV);
        float3 lightKey = normalize(V * 0.74 + upV * 0.54 + rightV * 0.38);
        float3 lightFill = normalize(V * 0.55 - upV * 0.50 - rightV * 0.66);
        float specKey = safePow(max(0.0, dot(N, normalize(lightKey + V))), 26.0);
        float rimSheen = safePow(max(0.0, dot(N, normalize(lightFill + V))), 12.0) * (1.0 - ndotv);
        float softContour = smoothstep(0.30, 0.92, 1.0 - ndotv);
        float centerClear = smoothstep(0.20, 0.78, ndotv);
        float rSphere = length(pos) / 0.62;
        // Smooth C1 awakening envelope: rises gently and decays seamlessly to 0 at phase = 1.0 (zero pop/dimming).
        float awakeEnv = smoothstep(0.0, 0.14, phase) * smoothstep(1.0, 0.62, phase);

        float3 color = float3(0.0);
        float alpha = 0.22;

        if (theme == 0) {
            // R: Quantum Frost (silky aurora ice glass + organic crystalline flow)
            float fresnel = safePow(1.0 - ndotv, 2.35);
            float crystal = fbm3(pos * 6.4 + float3(time * 0.16, -time * 0.12, time * 0.14));
            float frostCaustic = safePow(ridgedFbm3(pos * 4.4 + float3(-time * 0.10, time * 0.14, time * 0.08)), 2.2);
            float pulse = 0.5 + 0.5 * sin(time * 2.0 + (pos.x + pos.y + pos.z) * 4.5);

            float3 deepIce = float3(0.06, 0.34, 0.66);
            float3 auroraCyan = float3(0.28, 0.88, 1.0);
            float3 coldWhite = float3(0.92, 0.98, 1.0);

            color = mix(deepIce, auroraCyan, clamp(0.42 + 0.38 * crystal + 0.44 * fresnel + 0.28 * frostCaustic, 0.0, 1.0));
            color = mix(color, coldWhite, clamp(fresnel * 0.56 + specKey * 0.68 + rimSheen * 0.36 + frostCaustic * 0.24, 0.0, 1.0));
            color += auroraCyan * (0.14 * pulse * (0.30 + 0.70 * softContour));

            float sweepCoord = dot(pos, float3(0.577)) + 0.55 - phase * 1.45;
            float sweep = exp(-sq(sweepCoord / 0.15)) * awakeEnv;
            color += coldWhite * sweep * 0.45;
            alpha = clamp(0.11 + 0.44 * fresnel + 0.09 * frostCaustic + 0.10 * specKey + 0.06 * crystal + 0.12 * sweep, 0.10, 0.64);
        } else if (theme == 1) {
            // SR: Fusion Core (smoked obsidian amber glass + organic molten currents)
            float fresnel = safePow(1.0 - ndotv, 2.25);
            float magma = safePow(ridgedFbm3(pos * 5.2 + float3(0.0, time * 0.30, -time * 0.22)), 2.3);
            float vein = smoothstep(0.38, 0.86, magma) * (0.35 + 0.65 * softContour);

            float3 obsidian = float3(0.15, 0.052, 0.018);
            float3 moltenOrange = float3(1.0, 0.40, 0.06);
            float3 solarGold = float3(1.0, 0.86, 0.36);

            color = mix(obsidian, moltenOrange, clamp(fresnel * 0.82 + vein * 0.88 + rimSheen * 0.42, 0.0, 1.0));
            color = mix(color, solarGold, clamp(fresnel * 0.42 + specKey * 0.62 + sq(vein) * 0.72, 0.0, 1.0));

            float surge = exp(-sq((length(pos) - (0.34 + phase * 0.44)) / 0.15)) * awakeEnv;
            color += solarGold * surge * 0.42;
            alpha = clamp(0.11 + 0.42 * fresnel + 0.20 * vein + 0.09 * specKey + 0.10 * surge, 0.10, 0.64);
        } else if (theme == 2) {
            // SSR: Arc Overdrive (deep thunder violet glass + organic 3D plasma arcs + pointer contact)
            float fresnel = safePow(1.0 - ndotv, 2.35);
            float arcNoise = ridgedFbm3(pos * 6.4 + float3(time * 0.72, -time * 0.52, time * 0.42));
            float arcs = safePow(clamp(arcNoise, 0.0, 1.0), 3.0);
            float coronaArc = smoothstep(0.42, 0.90, arcs) * (0.38 + 0.62 * softContour);

            float3 deepViolet = float3(0.15, 0.055, 0.42);
            float3 neonViolet = float3(0.58, 0.24, 1.0);
            float3 arcCyan = float3(0.52, 0.96, 1.0);

            color = mix(deepViolet, neonViolet, clamp(0.36 + 0.52 * fresnel + 0.34 * arcs, 0.0, 1.0));
            color = mix(color, arcCyan, clamp(fresnel * 0.54 + coronaArc * 0.92 + specKey * 0.52 + rimSheen * 0.38, 0.0, 1.0));

            float contactGlow = 0.0;
            if (u.contactAndActive.w > 0.5) {
                float d = length(pos - u.contactAndActive.xyz);
                float attract = exp(-d * 5.2);
                float filament = safePow(ridgedFbm3(pos * 10.0 + float3(time * 1.4, 0.0, -time * 1.1)), 2.5) * exp(-d * 2.6);
                contactGlow = clamp(attract * 0.85 + filament * 1.1, 0.0, 1.4);
                color = mix(color, float3(0.90, 0.99, 1.0), clamp(contactGlow * 0.80, 0.0, 1.0));
            }

            float overcharge = awakeEnv * (0.45 + 0.55 * arcs);
            color += arcCyan * overcharge * 0.55;
            alpha = clamp(0.13 + 0.46 * fresnel + 0.22 * coronaArc + 0.09 * specKey + 0.18 * contactGlow + 0.14 * overcharge, 0.12, 0.72);
        } else if (theme == 3) {
            // UR: Astral Prism (liquid holographic thin-film glass + smooth starlight dispersion)
            float fresnel = safePow(1.0 - ndotv, 2.25);
            float caustic = fbm3(pos * 5.4 + float3(-time * 0.22, time * 0.28, time * 0.16));
            float huePhase = ndotv * 1.25 + dot(pos, float3(0.65, 0.48, 0.37)) + caustic * 0.40 + time * 0.12;
            float3 prism = holographicSpectrum(huePhase);
            float3 starWhite = float3(0.96, 0.98, 1.0);
            float3 astralGold = float3(1.0, 0.84, 0.42);

            color = mix(prism * 0.84 + starWhite * 0.16, starWhite, clamp(0.28 * fresnel + 0.55 * specKey + 0.20 * caustic, 0.0, 1.0));
            color = mix(color, astralGold, clamp(fresnel * 0.46 + rimSheen * 0.52, 0.0, 1.0));

            float bloom = exp(-sq((rSphere - phase * 1.30) / 0.22)) * awakeEnv;
            color += mix(prism, starWhite, 0.5) * bloom * 0.62;
            alpha = clamp(0.11 + 0.48 * fresnel + 0.11 * specKey + 0.09 * caustic + 0.14 * bloom, 0.10, 0.70);
        } else if (theme == 4) {
            // SP: Event Horizon (ultra-clear gravitational-lens glass dome + silky violet/gold lensing halo)
            float fresnel = safePow(1.0 - ndotv, 2.75);
            float lensingRim = safePow(1.0 - ndotv, 4.4);
            float swirl = fbm3(pos * 4.6 + float3(time * 0.24, -time * 0.20, time * 0.28));

            float3 voidIndigo = float3(0.04, 0.025, 0.11);
            float3 cosmicViolet = float3(0.56, 0.30, 1.0);
            float3 accretionGold = float3(1.0, 0.78, 0.36);
            float3 photonWhite = float3(1.0, 0.96, 0.86);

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
                    color += photonWhite * implosionFlash * 0.65 * awakeEnv;
                    waveBoost = (0.08 * pullRipple + 0.18 * implosionFlash) * awakeEnv;
                } else {
                    float uBurst = (phase - 0.28) / 0.72;
                    float front = exp(-sq((rSphere - uBurst * 1.35) / 0.20)) * awakeEnv;
                    color += mix(accretionGold, photonWhite, 0.45) * front * 0.48;
                    waveBoost = 0.12 * front;
                }
            }

            // SP center stays ultra-clear like an optical lens so the black hole singularity shines cleanly.
            alpha = clamp(0.028 + 0.40 * fresnel + 0.14 * lensingRim + 0.08 * specKey + waveBoost, 0.025, 0.56);
        } else if (theme == 5) {
            // R: Emerald Vine (forest jade glass + sinuous botanical leaf veins + sunlit mist)
            float fresnel = safePow(1.0 - ndotv, 2.25);
            float3 vineCoord = float3(pos.x * 5.8 + sin(pos.y * 5.0 + time * 0.25) * 0.45, pos.y * 4.2 - time * 0.14, pos.z * 5.8);
            float veins = safePow(ridgedFbm3(vineCoord), 2.3);
            float dew = fbm3(pos * 6.0 + float3(0.0, time * 0.12, -time * 0.10));

            float3 mossDeep = float3(0.04, 0.22, 0.12);
            float3 leafJade = float3(0.18, 0.78, 0.46);
            float3 dewGold = float3(0.84, 0.98, 0.76);

            color = mix(mossDeep, leafJade, clamp(0.38 + 0.42 * dew + 0.44 * fresnel + 0.32 * veins, 0.0, 1.0));
            color = mix(color, dewGold, clamp(fresnel * 0.42 + specKey * 0.64 + rimSheen * 0.36 + sq(veins) * 0.38, 0.0, 1.0));

            float sweep = exp(-sq((pos.y + 0.55 - phase * 1.35) / 0.16)) * awakeEnv;
            color += dewGold * sweep * 0.42;
            alpha = clamp(0.13 + 0.44 * fresnel + 0.12 * veins + 0.10 * specKey + 0.06 * dew + 0.10 * sweep, 0.11, 0.65);
        } else if (theme == 6) {
            // R: Sakura Mist (blush cherry-blossom frosted glass + silky petal sheen)
            float fresnel = safePow(1.0 - ndotv, 2.15);
            float petals = fbm3(pos * 5.2 + float3(time * 0.14, -time * 0.22, time * 0.10));
            float silkRipple = safePow(ridgedFbm3(pos * 3.8 + float3(-time * 0.12, time * 0.16, 0.0)), 2.0);

            float3 roseDeep = float3(0.42, 0.15, 0.28);
            float3 sakuraPink = float3(1.0, 0.64, 0.78);
            float3 pearlCream = float3(1.0, 0.94, 0.97);

            color = mix(roseDeep, sakuraPink, clamp(0.45 + 0.38 * petals + 0.40 * fresnel, 0.0, 1.0));
            color = mix(color, pearlCream, clamp(fresnel * 0.52 + specKey * 0.68 + rimSheen * 0.42 + silkRipple * 0.22, 0.0, 1.0));

            float sweep = exp(-sq((dot(pos, float3(0.4, 0.8, 0.4)) + 0.5 - phase * 1.4) / 0.16)) * awakeEnv;
            color += pearlCream * sweep * 0.42;
            alpha = clamp(0.14 + 0.44 * fresnel + 0.09 * silkRipple + 0.11 * specKey + 0.07 * petals + 0.10 * sweep, 0.12, 0.66);
        } else if (theme == 7) {
            // R: Abyssal Tide (sapphire ocean crystal + shimmering underwater caustic webs)
            float fresnel = safePow(1.0 - ndotv, 2.30);
            float causticA = ridgedFbm3(pos * 5.6 + float3(time * 0.22, time * 0.14, -time * 0.18));
            float causticB = ridgedFbm3(pos * 6.8 + float3(-time * 0.16, time * 0.20, time * 0.15));
            float caustics = safePow(clamp(causticA * causticB * 1.45, 0.0, 1.0), 1.8);

            float3 deepOcean = float3(0.03, 0.15, 0.42);
            float3 seaAqua = float3(0.14, 0.76, 0.90);
            float3 foamWhite = float3(0.84, 0.98, 1.0);

            color = mix(deepOcean, seaAqua, clamp(0.38 + 0.48 * fresnel + 0.55 * caustics, 0.0, 1.0));
            color = mix(color, foamWhite, clamp(fresnel * 0.46 + specKey * 0.70 + caustics * 0.48 + rimSheen * 0.34, 0.0, 1.0));

            float wave = exp(-sq((pos.y - 0.55 + phase * 1.4) / 0.16)) * awakeEnv;
            color += foamWhite * wave * 0.42;
            alpha = clamp(0.12 + 0.44 * fresnel + 0.14 * caustics + 0.10 * specKey + 0.10 * wave, 0.11, 0.66);
        } else if (theme == 8) {
            // R: Amber Honey (warm honey-amber glass + viscous golden nectar sheen)
            float fresnel = safePow(1.0 - ndotv, 2.10);
            float nectar = fbm3(pos * 4.8 + float3(time * 0.10, -time * 0.16, time * 0.12));
            float glowRibbon = safePow(ridgedFbm3(pos * 3.6 + float3(0.0, time * 0.14, -time * 0.10)), 2.2);

            float3 deepAmber = float3(0.36, 0.15, 0.03);
            float3 honeyGold = float3(0.98, 0.68, 0.16);
            float3 champagne = float3(1.0, 0.95, 0.76);

            color = mix(deepAmber, honeyGold, clamp(0.46 + 0.36 * nectar + 0.44 * fresnel + 0.24 * glowRibbon, 0.0, 1.0));
            color = mix(color, champagne, clamp(fresnel * 0.44 + specKey * 0.72 + rimSheen * 0.40 + glowRibbon * 0.22, 0.0, 1.0));

            float sweep = exp(-sq((dot(pos, float3(0.577)) + 0.5 - phase * 1.35) / 0.16)) * awakeEnv;
            color += champagne * sweep * 0.40;
            alpha = clamp(0.14 + 0.44 * fresnel + 0.10 * glowRibbon + 0.11 * specKey + 0.07 * nectar + 0.10 * sweep, 0.12, 0.66);
        } else if (theme == 9) {
            // R: Cloud Mochi (plush milky opalescent white + soft macaron pink/sky iridescence)
            float fresnel = safePow(1.0 - ndotv, 1.95);
            float cloud = fbm3(pos * 4.2 + float3(time * 0.10, time * 0.08, -time * 0.10));
            float blushMix = 0.5 + 0.5 * sin(dot(pos, float3(3.2, 2.4, -2.8)) + time * 0.45);

            float3 mochiMilk = float3(0.84, 0.88, 0.96);
            float3 macaronPink = float3(1.0, 0.76, 0.89);
            float3 skyCotton = float3(0.68, 0.90, 1.0);
            float3 pureCream = float3(1.0, 0.99, 1.0);

            float3 pastelRim = mix(macaronPink, skyCotton, blushMix);
            color = mix(mochiMilk, pastelRim, clamp(0.32 + 0.46 * fresnel + 0.24 * cloud, 0.0, 1.0));
            color = mix(color, pureCream, clamp(specKey * 0.72 + rimSheen * 0.38 + (1.0 - fresnel) * 0.22, 0.0, 1.0));

            float sweep = exp(-sq((rSphere - phase * 1.25) / 0.20)) * awakeEnv;
            color += pureCream * sweep * 0.36;
            alpha = clamp(0.18 + 0.44 * fresnel + 0.10 * specKey + 0.07 * cloud + 0.09 * sweep, 0.16, 0.68);
        } else if (theme == 10) {
            // SR: Flora Heart (translucent spring emerald crystal + blossom rose-gold rim framing inner lotus core)
            float fresnel = safePow(1.0 - ndotv, 2.25);
            float leafFlow = safePow(ridgedFbm3(pos * 5.0 + float3(time * 0.18, -time * 0.16, time * 0.14)), 2.2);
            float vein = smoothstep(0.34, 0.84, leafFlow) * (0.32 + 0.68 * softContour);

            float3 forestGlass = float3(0.05, 0.24, 0.16);
            float3 springJade = float3(0.24, 0.84, 0.54);
            float3 blossomGold = float3(1.0, 0.72, 0.80);

            color = mix(forestGlass, springJade, clamp(fresnel * 0.78 + vein * 0.80 + rimSheen * 0.38, 0.0, 1.0));
            color = mix(color, blossomGold, clamp(fresnel * 0.46 + specKey * 0.64 + sq(vein) * 0.55, 0.0, 1.0));

            float surge = exp(-sq((length(pos) - (0.34 + phase * 0.44)) / 0.15)) * awakeEnv;
            color += blossomGold * surge * 0.42;
            alpha = clamp(0.10 + 0.42 * fresnel + 0.16 * vein + 0.09 * specKey + 0.10 * surge, 0.09, 0.62);
        } else if (theme == 11) {
            // SR: Coral Pearl (translucent turquoise reef crystal + coral blush rim framing inner pearl sphere)
            float fresnel = safePow(1.0 - ndotv, 2.20);
            float reefCaustic = safePow(ridgedFbm3(pos * 5.4 + float3(-time * 0.18, time * 0.22, time * 0.14)), 2.2);
            float shimmer = smoothstep(0.34, 0.86, reefCaustic) * (0.34 + 0.66 * softContour);

            float3 lagoonDeep = float3(0.04, 0.22, 0.32);
            float3 reefTeal = float3(0.16, 0.82, 0.82);
            float3 coralBlush = float3(1.0, 0.62, 0.58);

            color = mix(lagoonDeep, reefTeal, clamp(fresnel * 0.80 + shimmer * 0.82, 0.0, 1.0));
            color = mix(color, coralBlush, clamp(fresnel * 0.44 + rimSheen * 0.48 + sq(shimmer) * 0.52, 0.0, 1.0));
            color = mix(color, float3(1.0, 0.96, 0.95), clamp(specKey * 0.66, 0.0, 1.0));

            float surge = exp(-sq((length(pos) - (0.34 + phase * 0.44)) / 0.15)) * awakeEnv;
            color += float3(1.0, 0.92, 0.88) * surge * 0.42;
            alpha = clamp(0.10 + 0.42 * fresnel + 0.16 * shimmer + 0.09 * specKey + 0.10 * surge, 0.09, 0.62);
        } else if (theme == 12) {
            // SR: Starlight Plush (dreamy translucent lavender jelly-glass + pastel candy star sheen)
            float fresnel = safePow(1.0 - ndotv, 2.10);
            float jelly = fbm3(pos * 4.8 + float3(time * 0.16, time * 0.14, -time * 0.16));
            float sparkle = safePow(ridgedFbm3(pos * 6.0 + float3(-time * 0.14, time * 0.18, 0.0)), 2.4);

            float3 twilightLilac = float3(0.24, 0.14, 0.46);
            float3 dreamyViolet = float3(0.74, 0.54, 1.0);
            float3 candyCream = float3(1.0, 0.86, 0.96);

            color = mix(twilightLilac, dreamyViolet, clamp(0.36 + 0.56 * fresnel + 0.34 * jelly, 0.0, 1.0));
            color = mix(color, candyCream, clamp(fresnel * 0.48 + specKey * 0.68 + rimSheen * 0.44 + sparkle * 0.35, 0.0, 1.0));

            float surge = exp(-sq((length(pos) - (0.34 + phase * 0.44)) / 0.15)) * awakeEnv;
            color += candyCream * surge * 0.44;
            alpha = clamp(0.11 + 0.43 * fresnel + 0.14 * sparkle + 0.09 * specKey + 0.10 * surge, 0.10, 0.63);
        } else if (theme == 13) {
            // SSR: Sylvan Bloom (emerald sanctuary glass + golden life-vine filigree)
            float fresnel = safePow(1.0 - ndotv, 2.35);
            float vineNoise = ridgedFbm3(pos * 6.0 + float3(time * 0.38, -time * 0.32, time * 0.26));
            float filigree = safePow(clamp(vineNoise, 0.0, 1.0), 2.8);
            float vineGlow = smoothstep(0.38, 0.88, filigree) * (0.38 + 0.62 * softContour);

            float3 canopyDeep = float3(0.03, 0.20, 0.12);
            float3 emeraldLight = float3(0.20, 0.88, 0.52);
            float3 lifeGold = float3(1.0, 0.88, 0.42);

            color = mix(canopyDeep, emeraldLight, clamp(0.36 + 0.52 * fresnel + 0.34 * filigree, 0.0, 1.0));
            color = mix(color, lifeGold, clamp(fresnel * 0.50 + vineGlow * 0.90 + specKey * 0.56 + rimSheen * 0.40, 0.0, 1.0));

            float overcharge = awakeEnv * (0.45 + 0.55 * filigree);
            color += lifeGold * overcharge * 0.52;
            alpha = clamp(0.11 + 0.45 * fresnel + 0.20 * vineGlow + 0.09 * specKey + 0.14 * overcharge, 0.10, 0.70);
        } else if (theme == 14) {
            // SSR: Leviathan Surge (abyssal storm-sea glass + bioluminescent pelagic currents)
            float fresnel = safePow(1.0 - ndotv, 2.35);
            float surgeNoise = ridgedFbm3(pos * 6.2 + float3(-time * 0.55, time * 0.46, time * 0.36));
            float currents = safePow(clamp(surgeNoise, 0.0, 1.0), 2.8);
            float bioGlow = smoothstep(0.40, 0.90, currents) * (0.38 + 0.62 * softContour);

            float3 trenchBlue = float3(0.03, 0.11, 0.36);
            float3 pelagicBlue = float3(0.16, 0.46, 0.98);
            float3 bioAqua = float3(0.24, 0.98, 0.96);

            color = mix(trenchBlue, pelagicBlue, clamp(0.38 + 0.50 * fresnel + 0.32 * currents, 0.0, 1.0));
            color = mix(color, bioAqua, clamp(fresnel * 0.56 + bioGlow * 0.92 + specKey * 0.56 + rimSheen * 0.40, 0.0, 1.0));

            float overcharge = awakeEnv * (0.45 + 0.55 * currents);
            color += bioAqua * overcharge * 0.55;
            alpha = clamp(0.11 + 0.45 * fresnel + 0.21 * bioGlow + 0.09 * specKey + 0.14 * overcharge, 0.10, 0.70);
        } else if (theme == 15) {
            // UR: Celestial Sakura (twilight imperial sakura-moon holographic dispersion)
            float fresnel = safePow(1.0 - ndotv, 2.30);
            float moonFlow = fbm3(pos * 5.2 + float3(-time * 0.20, time * 0.26, time * 0.18));
            float blendWave = 0.5 + 0.5 * sin(ndotv * 4.6 + dot(pos, float3(2.8, 2.2, 1.9)) + moonFlow * 2.4 + time * 0.45);

            float3 twilightPlum = float3(0.24, 0.07, 0.28);
            float3 crimsonSakura = float3(1.0, 0.42, 0.70);
            float3 moonLavender = float3(0.66, 0.54, 1.0);
            float3 imperialGold = float3(1.0, 0.88, 0.52);

            float3 sakuraPrism = mix(crimsonSakura, moonLavender, blendWave);
            color = mix(twilightPlum, sakuraPrism, clamp(0.42 + 0.48 * fresnel + 0.28 * moonFlow, 0.0, 1.0));
            color = mix(color, imperialGold, clamp(fresnel * 0.48 + rimSheen * 0.52 + specKey * 0.58, 0.0, 1.0));
            color = mix(color, float3(1.0, 0.96, 0.98), clamp(specKey * 0.48, 0.0, 1.0));

            float bloom = exp(-sq((rSphere - phase * 1.30) / 0.22)) * awakeEnv;
            color += mix(sakuraPrism, imperialGold, 0.45) * bloom * 0.62;
            alpha = clamp(0.10 + 0.48 * fresnel + 0.11 * specKey + 0.09 * moonFlow + 0.14 * bloom, 0.09, 0.70);
        } else if (theme == 16) {
            // SR: Frostmoon Relic (moonlit silver-sapphire crystal + crisp glacial frost striations)
            float fresnel = safePow(1.0 - ndotv, 2.05);
            float mist = fbm3(pos * 4.8 + float3(-time * 0.12, time * 0.14, time * 0.10));
            float frost = safePow(ridgedFbm3(pos * 5.6 + float3(time * 0.16, -time * 0.12, time * 0.14)), 2.1);
            float frostLine = smoothstep(0.28, 0.80, frost) * (0.40 + 0.60 * softContour);

            float3 lunarSapphire = float3(0.14, 0.28, 0.54);
            float3 mithrilBlue = float3(0.54, 0.76, 0.98);
            float3 frostSilver = float3(0.82, 0.92, 1.0);
            float3 moonPearl = float3(0.98, 0.99, 1.0);

            color = mix(lunarSapphire, mithrilBlue, clamp(0.38 + 0.54 * fresnel + 0.26 * mist, 0.0, 1.0));
            color = mix(color, frostSilver, clamp(frostLine * 0.78 + fresnel * 0.42 + rimSheen * 0.46, 0.0, 1.0));
            color = mix(color, moonPearl, clamp(specKey * 0.80 + sq(frostLine) * 0.48, 0.0, 1.0));

            float surge = exp(-sq((length(pos) - (0.34 + phase * 0.44)) / 0.15)) * awakeEnv;
            color += frostSilver * surge * 0.52;
            alpha = clamp(0.16 + 0.48 * fresnel + 0.20 * frostLine + 0.12 * specKey + 0.06 * mist + 0.10 * surge, 0.14, 0.70);
        } else if (theme == 17) {
            // SSR: Crimson Phoenix (smoked obsidian-crimson crystal + incandescent molten-gold lava veins)
            float fresnel = safePow(1.0 - ndotv, 2.20);
            float plumeNoise = ridgedFbm3(pos * 5.8 + float3(time * 0.24, -time * 0.52, time * 0.30));
            float embers = safePow(clamp(plumeNoise, 0.0, 1.0), 2.35);
            float lavaVein = smoothstep(0.32, 0.84, embers) * (0.42 + 0.58 * softContour);

            float3 obsidianCrimson = float3(0.24, 0.03, 0.045);
            float3 phoenixScarlet = float3(1.0, 0.16, 0.16);
            float3 moltenGold = float3(1.0, 0.80, 0.24);
            float3 whiteHot = float3(1.0, 0.97, 0.86);

            color = mix(obsidianCrimson, phoenixScarlet, clamp(0.36 + 0.62 * fresnel + 0.46 * embers, 0.0, 1.0));
            color = mix(color, moltenGold, clamp(fresnel * 0.50 + lavaVein * 0.96 + rimSheen * 0.52, 0.0, 1.0));
            color = mix(color, whiteHot, clamp(specKey * 0.66 + sq(lavaVein) * 0.62, 0.0, 1.0));

            float overcharge = awakeEnv * (0.45 + 0.55 * embers);
            color += moltenGold * overcharge * 0.60;
            alpha = clamp(0.13 + 0.47 * fresnel + 0.24 * lavaVein + 0.10 * specKey + 0.14 * overcharge, 0.12, 0.73);
        } else {
            // UR (theme == 18): Solaris Crown (radiant platinum champagne-gold diamond crystal)
            float fresnel = safePow(1.0 - ndotv, 2.05);
            float solarFlow = fbm3(pos * 5.0 + float3(time * 0.18, time * 0.24, -time * 0.16));
            float fireFacet = safePow(ridgedFbm3(pos * 6.2 + float3(-time * 0.16, time * 0.20, time * 0.14)), 2.2);
            float shimmerWave = 0.5 + 0.5 * sin(ndotv * 4.8 + dot(pos, float3(2.6, 2.4, -2.0)) + solarFlow * 2.2 + time * 0.42);

            float3 warmChampagne = float3(0.56, 0.40, 0.16);
            float3 imperialGold = float3(1.0, 0.82, 0.26);
            float3 platinumIvory = float3(1.0, 0.97, 0.90);
            float3 diamondIce = float3(0.86, 0.97, 1.0);

            float3 crownTint = mix(imperialGold, platinumIvory, 0.36 + 0.52 * shimmerWave);
            color = mix(warmChampagne, crownTint, clamp(0.54 + 0.44 * fresnel + 0.26 * solarFlow, 0.0, 1.0));
            color = mix(color, diamondIce, clamp(fireFacet * 0.46 + rimSheen * 0.34, 0.0, 1.0));
            color = mix(color, imperialGold, clamp(fresnel * 0.58 + rimSheen * 0.48, 0.0, 1.0));
            color = mix(color, float3(1.0, 0.99, 0.95), clamp(specKey * 0.84 + sq(fireFacet) * 0.48, 0.0, 1.0));

            float bloom = exp(-sq((rSphere - phase * 1.30) / 0.22)) * awakeEnv;
            color += mix(imperialGold, float3(1.0, 0.99, 0.94), 0.50) * bloom * 0.68;
            alpha = clamp(0.12 + 0.50 * fresnel + 0.16 * fireFacet + 0.13 * specKey + 0.07 * solarFlow + 0.14 * bloom, 0.11, 0.72);
        }

        if (hovered) {
            color *= mix(1.0, 0.46, centerClear);
            alpha *= mix(1.0, 0.56, centerClear);
        }

        float3 linearRGB = pow(clamp(color, 0.0001, 1.0), float3(2.2));
        outTexture.write(float4(linearRGB, clamp(alpha, 0.0, 1.0)), gid);
    }
    """
}
