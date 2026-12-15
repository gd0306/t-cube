import Foundation
import Metal
import RealityKit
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
    private let lowLevelTexture: LowLevelTexture
    let textureResource: TextureResource

    init() throws {
        guard let device = MTLCreateSystemDefaultDevice(),
              let commandQueue = device.makeCommandQueue() else {
            throw CollectibleShaderError.metalUnavailable
        }
        self.device = device
        self.commandQueue = commandQueue
        self.pipeline = try Self.sharedPipeline(for: device)

        let descriptor = LowLevelTexture.Descriptor(
            textureType: .type2D,
            pixelFormat: .rgba8Unorm,
            width: Self.atlasWidth,
            height: Self.atlasHeight,
            depth: 1,
            mipmapLevelCount: 1,
            arrayLength: 1,
            textureUsage: [.shaderRead, .shaderWrite]
        )
        self.lowLevelTexture = try LowLevelTexture(descriptor: descriptor)
        self.textureResource = try TextureResource(from: lowLevelTexture)
    }

    func encode(uniforms: CollectibleShaderUniforms) throws {
        guard let commandBuffer = commandQueue.makeCommandBuffer(),
              let encoder = commandBuffer.makeComputeCommandEncoder() else {
            throw CollectibleShaderError.metalUnavailable
        }
        var copy = uniforms
        let outputTexture = lowLevelTexture.replace(using: commandBuffer)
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
        commandBuffer.commit()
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

            if (phase < 0.999) {
                float sweepCoord = dot(pos, float3(0.577)) + 0.55 - phase * 1.45;
                float sweep = exp(-sq(sweepCoord / 0.15));
                color += coldWhite * sweep * 0.65;
                alpha = clamp(0.11 + 0.44 * fresnel + 0.10 * frostCaustic + 0.12 * specKey + 0.20 * sweep, 0.10, 0.66);
            } else {
                alpha = clamp(0.11 + 0.44 * fresnel + 0.09 * frostCaustic + 0.10 * specKey + 0.06 * crystal, 0.10, 0.60);
            }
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

            if (phase < 0.999) {
                float surge = exp(-sq((length(pos) - (0.34 + phase * 0.44)) / 0.15));
                color += solarGold * surge * 0.60;
                alpha = clamp(0.11 + 0.42 * fresnel + 0.22 * vein + 0.10 * specKey + 0.16 * surge, 0.10, 0.66);
            } else {
                alpha = clamp(0.11 + 0.42 * fresnel + 0.20 * vein + 0.09 * specKey, 0.10, 0.62);
            }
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

            if (phase < 0.999) {
                float overcharge = sin(phase * 3.1415926) * (0.45 + 0.55 * arcs);
                color += arcCyan * overcharge * 0.90;
                alpha = clamp(0.13 + 0.46 * fresnel + 0.24 * coronaArc + 0.10 * specKey + 0.22 * overcharge, 0.12, 0.74);
            } else {
                alpha = clamp(0.13 + 0.46 * fresnel + 0.22 * coronaArc + 0.09 * specKey + 0.18 * contactGlow, 0.12, 0.68);
            }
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

            if (phase < 0.999) {
                float bloom = exp(-sq((rSphere - phase * 1.30) / 0.22));
                color += mix(prism, starWhite, 0.5) * bloom * 0.95;
                alpha = clamp(0.11 + 0.48 * fresnel + 0.12 * specKey + 0.10 * caustic + 0.24 * bloom, 0.10, 0.72);
            } else {
                alpha = clamp(0.11 + 0.48 * fresnel + 0.11 * specKey + 0.09 * caustic, 0.10, 0.66);
            }
        } else {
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
            if (phase < 0.999) {
                if (phase < 0.28) {
                    // Collapse phase: smooth inward gravitational pull ripples.
                    float uCollapse = phase / 0.28;
                    float pullRipple = 0.5 + 0.5 * sin(rSphere * 14.0 + uCollapse * 11.0);
                    float implosionFlash = exp(-sq((phase - 0.26) / 0.045));
                    color = mix(color, cosmicViolet, 0.42 * pullRipple * (1.0 - centerClear * 0.35));
                    color += photonWhite * implosionFlash * 0.95;
                    waveBoost = 0.12 * pullRipple + 0.26 * implosionFlash;
                } else {
                    // Burst phase: smooth outward shockwave after singularity flash.
                    float uBurst = (phase - 0.28) / 0.72;
                    float front = exp(-sq((rSphere - uBurst * 1.35) / 0.20));
                    color += mix(accretionGold, photonWhite, 0.45) * front * 0.65;
                    waveBoost = 0.16 * front;
                }
            }

            // SP center stays ultra-clear like an optical lens so the black hole singularity shines cleanly.
            alpha = clamp(0.028 + 0.40 * fresnel + 0.14 * lensingRim + 0.08 * specKey + waveBoost, 0.025, 0.56);
        }

        if (hovered) {
            color *= mix(1.0, 0.28, centerClear);
            alpha *= mix(1.0, 0.38, centerClear);
        }

        float3 linearRGB = pow(clamp(color, 0.0001, 1.0), float3(2.2));
        outTexture.write(float4(linearRGB, clamp(alpha, 0.0, 1.0)), gid);
    }
    """
}
