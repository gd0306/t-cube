import CubeCore
import AppKit
import RealityKit
import simd

/// Active collectible presentation state consumed by `CubeView`.
struct ActiveCollectiblePresentation: Equatable, Sendable {
    static let awakeningDuration: TimeInterval = 3.4

    let theme: CollectibleThemeID
    let awakeningStart: TimeInterval
    let isPreview: Bool

    init(theme: CollectibleThemeID, awakeningStart: TimeInterval, isPreview: Bool = false) {
        self.theme = theme
        self.awakeningStart = awakeningStart
        self.isPreview = isPreview
    }

    func phase(at now: TimeInterval, reducedMotion: Bool) -> Float {
        if reducedMotion { return 1 }
        let elapsed = max(0, now - awakeningStart)
        return Float(min(1, elapsed / Self.awakeningDuration))
    }

    func isAwakening(at now: TimeInterval, reducedMotion: Bool) -> Bool {
        !reducedMotion && phase(at: now, reducedMotion: false) < 1
    }
}

/// Four-layer 3D sci-fi collectible renderer built from shared procedural meshes,
/// procedural sprite/ring textures, and a 6-face Metal compute atlas (`CollectibleShader`).
@MainActor
final class CollectibleShell {
    static let maxEnvelopeRadius: Float = 0.92
    private(set) static var creationCount: Int = 0

    let entity: Entity
    private(set) var submissions: Int = 0

    private struct Frame: Equatable {
        var theme: CollectibleThemeID
        var phase: Float
        var time: Float
        var orientation: simd_quatf
        var hovered: Bool
        var contact: SIMD3<Float>?
    }

    private let shader: CollectibleShader
    private let prePassGroup = ModelSortGroup(depthPass: .prePass)
    private let postPassGroup: ModelSortGroup
    private var lastFrame: Frame?

    // Direct children of `entity` (6 top-level layers).
    private let outerHalo: ModelEntity
    private let innerCore: Entity
    private let energyShell: Entity
    private let energyShellFront: ModelEntity
    private let energyShellBack: ModelEntity
    private let orbitalRings: Entity
    private let floatingWings: Entity
    private let floatingParticles: Entity

    // Inner-core sub-entities (reused across all theme switches).
    private let fusionOctahedron: ModelEntity
    private let fusionHeatHalo: ModelEntity
    private let arcPlasmaCore: ModelEntity
    private let arcHoopA: ModelEntity
    private let arcHoopB: ModelEntity
    private let prismPolyhedron: ModelEntity
    private let prismFlare: ModelEntity
    private let spSingularity: ModelEntity
    private let spLensingRing: ModelEntity
    private let spAccretionDisk: ModelEntity

    // Orbital-ring sub-entities.
    private let ringPrimary: ModelEntity
    private let ringSecondary: ModelEntity

    // Floating-wing sub-entities (SP).
    private let wings: [ModelEntity]

    // Pre-merged 1-draw-call particle clusters per density tier.
    private let particlesSSR: ModelEntity
    private let particlesUR: ModelEntity
    private let particlesSP: ModelEntity

    // Dynamic state tracked for accurate envelope inspection.
    private var haloScale: Float = 1
    private var ringPrimaryScale: Float = 1
    private var ringSecondaryScale: Float = 1
    private var wingScale: Float = 1
    private var wingBobExtent: Float = 0
    private var particleScale: Float = 1
    private var currentTheme: CollectibleThemeID = .quantumFrost

    init(sortGroup: ModelSortGroup = ModelSortGroup(depthPass: .postPass)) throws {
        self.shader = try CollectibleShader()
        self.postPassGroup = sortGroup
        Self.creationCount += 1

        let root = Entity()
        root.name = "collectible-shell"
        self.entity = root

        // 1. Outer Halo (behind cube, pre-pass, r <= 0.90).
        let haloMaterial = Self.makeSpriteMaterial(texture: Self.haloTexture, tint: .white, readsDepth: false, writesDepth: false)
        let halo = ModelEntity(mesh: Self.haloDiscMesh, materials: [haloMaterial])
        halo.name = "outer-halo"
        halo.components.set(ModelSortGroupComponent(group: prePassGroup, order: 10))
        self.outerHalo = halo
        root.addChild(halo)

        // 2. Inner Core container (pre-pass so front shell always wraps over core).
        let coreRoot = Entity()
        coreRoot.name = "inner-core"
        self.innerCore = coreRoot
        root.addChild(coreRoot)

        let fusionOctaMat = Self.makeSpriteMaterial(
            texture: Self.octaCoreTexture,
            tint: .white,
            readsDepth: true,
            writesDepth: false,
            faceCulling: .back
        )
        let fusionOcta = ModelEntity(mesh: Self.octahedronMesh, materials: [fusionOctaMat])
        fusionOcta.name = "fusion-octahedron"
        fusionOcta.components.set(ModelSortGroupComponent(group: prePassGroup, order: 20))
        self.fusionOctahedron = fusionOcta
        coreRoot.addChild(fusionOcta)

        let fusionHaloMat = Self.makeSpriteMaterial(
            texture: Self.haloTexture,
            tint: NSColor(srgbRed: 1.0, green: 0.42, blue: 0.08, alpha: 1),
            readsDepth: true,
            writesDepth: false,
            faceCulling: .back
        )
        let fusionHalo = ModelEntity(mesh: Self.innerGlowSphereMesh, materials: [fusionHaloMat])
        fusionHalo.name = "fusion-heat-halo"
        fusionHalo.components.set(ModelSortGroupComponent(group: prePassGroup, order: 21))
        self.fusionHeatHalo = fusionHalo
        coreRoot.addChild(fusionHalo)

        let plasmaMat = Self.makeSpriteMaterial(
            texture: Self.haloTexture,
            tint: NSColor(srgbRed: 0.62, green: 0.95, blue: 1.0, alpha: 1),
            readsDepth: true,
            writesDepth: false,
            faceCulling: .back
        )
        let plasma = ModelEntity(mesh: Self.plasmaSphereMesh, materials: [plasmaMat])
        plasma.name = "arc-plasma-core"
        plasma.components.set(ModelSortGroupComponent(group: prePassGroup, order: 20))
        self.arcPlasmaCore = plasma
        coreRoot.addChild(plasma)

        let hoopMat = Self.makeSpriteMaterial(
            texture: Self.ringStreakTexture,
            tint: NSColor(srgbRed: 0.48, green: 0.94, blue: 1.0, alpha: 1),
            readsDepth: true,
            writesDepth: false
        )
        let hoopA = ModelEntity(mesh: Self.innerArcHoopMesh, materials: [hoopMat])
        hoopA.name = "arc-hoop-a"
        hoopA.components.set(ModelSortGroupComponent(group: prePassGroup, order: 21))
        let hoopB = ModelEntity(mesh: Self.innerArcHoopMesh, materials: [hoopMat])
        hoopB.name = "arc-hoop-b"
        hoopB.components.set(ModelSortGroupComponent(group: prePassGroup, order: 22))
        self.arcHoopA = hoopA
        self.arcHoopB = hoopB
        coreRoot.addChild(hoopA)
        coreRoot.addChild(hoopB)

        let prismMat = Self.makeSpriteMaterial(
            texture: Self.prismCoreTexture,
            tint: .white,
            readsDepth: true,
            writesDepth: false,
            faceCulling: .back
        )
        let prism = ModelEntity(mesh: Self.starPolyhedronMesh, materials: [prismMat])
        prism.name = "prism-polyhedron"
        prism.components.set(ModelSortGroupComponent(group: prePassGroup, order: 20))
        self.prismPolyhedron = prism
        coreRoot.addChild(prism)

        let flareMat = Self.makeSpriteMaterial(
            texture: Self.flareBladeTexture,
            tint: NSColor(srgbRed: 1.0, green: 0.92, blue: 0.62, alpha: 1),
            readsDepth: true,
            writesDepth: false
        )
        let flare = ModelEntity(mesh: Self.flareBladesMesh, materials: [flareMat])
        flare.name = "prism-flare"
        flare.components.set(ModelSortGroupComponent(group: prePassGroup, order: 21))
        self.prismFlare = flare
        coreRoot.addChild(flare)

        var voidMat = UnlitMaterial(applyPostProcessToneMap: false)
        voidMat.color = .init(tint: .black)
        voidMat.blending = .transparent(opacity: .init(scale: 1.0))
        voidMat.faceCulling = .back
        voidMat.readsDepth = true
        voidMat.writesDepth = true
        let singularity = ModelEntity(mesh: Self.singularitySphereMesh, materials: [voidMat])
        singularity.name = "sp-singularity"
        singularity.components.set(ModelSortGroupComponent(group: prePassGroup, order: 20))
        self.spSingularity = singularity
        coreRoot.addChild(singularity)

        let lensingMat = Self.makeSpriteMaterial(
            texture: Self.lensingTexture,
            tint: NSColor(srgbRed: 1.0, green: 0.96, blue: 0.86, alpha: 1),
            readsDepth: true,
            writesDepth: false
        )
        let lensing = ModelEntity(mesh: Self.lensingRingMesh, materials: [lensingMat])
        lensing.name = "sp-lensing-ring"
        lensing.components.set(ModelSortGroupComponent(group: prePassGroup, order: 21))
        self.spLensingRing = lensing
        coreRoot.addChild(lensing)

        let accretionMat = Self.makeSpriteMaterial(
            texture: Self.accretionTexture,
            tint: .white,
            readsDepth: true,
            writesDepth: false
        )
        let accretion = ModelEntity(mesh: Self.accretionDiskMesh, materials: [accretionMat])
        accretion.name = "sp-accretion-disk"
        accretion.components.set(ModelSortGroupComponent(group: prePassGroup, order: 22))
        self.spAccretionDisk = accretion
        coreRoot.addChild(accretion)

        // 3. Translucent Energy Shell (back wall in pre-pass, front shell in post-pass).
        let shellRoot = Entity()
        shellRoot.name = "energy-shell"
        self.energyShell = shellRoot
        root.addChild(shellRoot)

        var shellBackMat = UnlitMaterial(applyPostProcessToneMap: false)
        shellBackMat.color = .init(tint: .white, texture: .init(shader.textureResource))
        shellBackMat.blending = .transparent(opacity: .init(scale: 1.0))
        shellBackMat.faceCulling = .front
        shellBackMat.readsDepth = false
        shellBackMat.writesDepth = false
        let shellBack = ModelEntity(mesh: Self.atlasBodyMesh, materials: [shellBackMat])
        shellBack.name = "energy-shell-back"
        shellBack.components.set(ModelSortGroupComponent(group: prePassGroup, order: 15))
        shellBack.components.set(OpacityComponent(opacity: 0.28))
        self.energyShellBack = shellBack
        shellRoot.addChild(shellBack)

        var shellFrontMat = UnlitMaterial(applyPostProcessToneMap: false)
        shellFrontMat.color = .init(tint: .white, texture: .init(shader.textureResource))
        shellFrontMat.blending = .transparent(opacity: .init(scale: 1.0))
        shellFrontMat.faceCulling = .back
        shellFrontMat.readsDepth = true
        shellFrontMat.writesDepth = false
        let shellFront = ModelEntity(mesh: Self.atlasBodyMesh, materials: [shellFrontMat])
        shellFront.name = "energy-shell-front"
        shellFront.components.set(ModelSortGroupComponent(group: postPassGroup, order: 30))
        self.energyShellFront = shellFront
        shellRoot.addChild(shellFront)

        // 4. Orbital Rings (post-pass, 1 for SSR, 2 for UR/SP).
        let ringsRoot = Entity()
        ringsRoot.name = "orbital-rings"
        self.orbitalRings = ringsRoot
        root.addChild(ringsRoot)

        let ringMatPrimary = Self.makeSpriteMaterial(
            texture: Self.ringStreakTexture,
            tint: .white,
            readsDepth: true,
            writesDepth: false
        )
        let primaryRing = ModelEntity(mesh: Self.primaryRingMesh, materials: [ringMatPrimary])
        primaryRing.name = "ring-primary"
        primaryRing.components.set(ModelSortGroupComponent(group: postPassGroup, order: 40))
        self.ringPrimary = primaryRing
        ringsRoot.addChild(primaryRing)

        let ringMatSecondary = Self.makeSpriteMaterial(
            texture: Self.ringGraduatedTexture,
            tint: .white,
            readsDepth: true,
            writesDepth: false
        )
        let secondaryRing = ModelEntity(mesh: Self.secondaryRingMesh, materials: [ringMatSecondary])
        secondaryRing.name = "ring-secondary"
        secondaryRing.components.set(ModelSortGroupComponent(group: postPassGroup, order: 41))
        self.ringSecondary = secondaryRing
        ringsRoot.addChild(secondaryRing)

        // 5. Floating Wings (4 diamond blades for SP, r <= 0.90).
        let wingsRoot = Entity()
        wingsRoot.name = "floating-wings"
        self.floatingWings = wingsRoot
        root.addChild(wingsRoot)

        var createdWings: [ModelEntity] = []
        let wingMat = Self.makeSpriteMaterial(
            texture: Self.wingTexture,
            tint: .white,
            readsDepth: true,
            writesDepth: false
        )
        for index in 0..<4 {
            let wing = ModelEntity(mesh: Self.diamondWingMesh, materials: [wingMat])
            wing.name = "wing-\(index)"
            wing.components.set(ModelSortGroupComponent(group: postPassGroup, order: 50 + Int32(index)))
            wingsRoot.addChild(wing)
            createdWings.append(wing)
        }
        self.wings = createdWings

        // 6. Floating Particles (single pre-merged crossed-quad mesh per density tier).
        let particlesRoot = Entity()
        particlesRoot.name = "floating-particles"
        self.floatingParticles = particlesRoot
        root.addChild(particlesRoot)

        let pSSR = ModelEntity(
            mesh: Self.particleMeshSSR,
            materials: [Self.makeSpriteMaterial(texture: Self.particleSpriteTexture, tint: NSColor(srgbRed: 0.54, green: 0.96, blue: 1.0, alpha: 1), readsDepth: true, writesDepth: false)]
        )
        pSSR.name = "particles-ssr"
        pSSR.components.set(ModelSortGroupComponent(group: postPassGroup, order: 60))
        self.particlesSSR = pSSR
        particlesRoot.addChild(pSSR)

        let pUR = ModelEntity(
            mesh: Self.particleMeshUR,
            materials: [Self.makeSpriteMaterial(texture: Self.particleSpriteTexture, tint: NSColor(srgbRed: 1.0, green: 0.88, blue: 0.56, alpha: 1), readsDepth: true, writesDepth: false)]
        )
        pUR.name = "particles-ur"
        pUR.components.set(ModelSortGroupComponent(group: postPassGroup, order: 61))
        self.particlesUR = pUR
        particlesRoot.addChild(pUR)

        let pSP = ModelEntity(
            mesh: Self.particleMeshSP,
            materials: [Self.makeSpriteMaterial(texture: Self.particleSpriteTexture, tint: NSColor(srgbRed: 1.0, green: 0.80, blue: 0.42, alpha: 1), readsDepth: true, writesDepth: false)]
        )
        pSP.name = "particles-sp"
        pSP.components.set(ModelSortGroupComponent(group: postPassGroup, order: 62))
        self.particlesSP = pSP
        particlesRoot.addChild(pSP)
    }

    func currentEnvelopeRadius(for theme: CollectibleThemeID) -> Float {
        var maxRadius: Float = Self.bodyCornerRadius
        switch CollectibleCatalog.spec(for: theme).rarity {
        case .r, .sr:
            break
        case .ssr:
            maxRadius = max(maxRadius, Self.haloMaxRadius * haloScale)
            maxRadius = max(maxRadius, Self.ringPrimaryOuter * ringPrimaryScale)
            maxRadius = max(maxRadius, Self.particleMaxRadiusSSR * particleScale)
        case .ur:
            maxRadius = max(maxRadius, Self.haloMaxRadius * haloScale)
            maxRadius = max(maxRadius, Self.ringPrimaryOuter * ringPrimaryScale)
            maxRadius = max(maxRadius, Self.ringSecondaryOuter * ringSecondaryScale)
            maxRadius = max(maxRadius, Self.particleMaxRadiusUR * particleScale)
        case .sp:
            maxRadius = max(maxRadius, Self.haloMaxRadius * haloScale)
            maxRadius = max(maxRadius, Self.ringPrimaryOuter * ringPrimaryScale)
            maxRadius = max(maxRadius, Self.ringSecondaryOuter * ringSecondaryScale)
            maxRadius = max(maxRadius, Self.wingTipRadius * wingScale + wingBobExtent)
            maxRadius = max(maxRadius, Self.particleMaxRadiusSP * particleScale)
        }
        return maxRadius
    }

    func draw(
        theme: CollectibleThemeID,
        phase: Float,
        time: Float,
        orientation: simd_quatf,
        hovered: Bool,
        contact: SIMD3<Float>?
    ) throws {
        let clampedPhase = max(0, min(1, phase))
        let normalizedOrientation = simd_normalize(orientation)
        let effectiveContact = theme == .arcOverdrive ? contact : nil
        let frame = Frame(
            theme: theme,
            phase: clampedPhase,
            time: time,
            orientation: normalizedOrientation,
            hovered: hovered,
            contact: effectiveContact
        )
        if frame == lastFrame {
            return
        }
        currentTheme = theme
        if lastFrame?.theme != theme {
            configureLayerVisibility(for: theme)
        }
        applyLayerTransformsAndStyle(
            theme: theme,
            phase: clampedPhase,
            time: time,
            orientation: normalizedOrientation,
            hovered: hovered
        )

        let localView = simd_normalize(normalizedOrientation.inverse.act([0, 0, 1]))
        let contactVec = effectiveContact ?? .zero
        let uniforms = CollectibleShaderUniforms(
            viewDirAndPhase: SIMD4(localView, clampedPhase),
            contactAndActive: SIMD4(contactVec, effectiveContact != nil ? 1 : 0),
            state: SIMD4(time, hovered ? 1 : 0, Float(Self.themeOrdinal(theme)), 1)
        )
        try shader.encode(uniforms: uniforms)
        lastFrame = frame
        submissions += 1
    }

    private func configureLayerVisibility(for theme: CollectibleThemeID) {
        let spec = CollectibleCatalog.spec(for: theme)
        energyShell.isEnabled = true
        energyShellFront.isEnabled = true
        energyShellBack.isEnabled = true

        outerHalo.isEnabled = spec.hasOrbitalRings
        innerCore.isEnabled = spec.hasInnerCore
        orbitalRings.isEnabled = spec.hasOrbitalRings
        floatingWings.isEnabled = spec.hasFloatingWings
        floatingParticles.isEnabled = spec.hasParticles

        fusionOctahedron.isEnabled = theme == .fusionCore || theme == .starlightPlush
        fusionHeatHalo.isEnabled = theme == .fusionCore || theme == .floraHeart || theme == .coralPearl || theme == .starlightPlush || theme == .frostmoonRelic

        arcPlasmaCore.isEnabled = theme == .arcOverdrive || theme == .coralPearl || theme == .leviathanSurge || theme == .crimsonPhoenix
        arcHoopA.isEnabled = theme == .arcOverdrive || theme == .leviathanSurge || theme == .crimsonPhoenix
        arcHoopB.isEnabled = theme == .arcOverdrive || theme == .leviathanSurge || theme == .crimsonPhoenix

        prismPolyhedron.isEnabled = theme == .astralPrism || theme == .floraHeart || theme == .sylvanBloom || theme == .celestialSakura || theme == .frostmoonRelic || theme == .solarisCrown
        prismFlare.isEnabled = theme == .astralPrism || theme == .sylvanBloom || theme == .celestialSakura || theme == .solarisCrown

        spSingularity.isEnabled = theme == .eventHorizon
        spLensingRing.isEnabled = theme == .eventHorizon
        spAccretionDisk.isEnabled = theme == .eventHorizon

        ringPrimary.isEnabled = spec.hasOrbitalRings
        ringSecondary.isEnabled = spec.rarity == .ur || spec.rarity == .sp

        particlesSSR.isEnabled = spec.rarity == .ssr
        particlesUR.isEnabled = spec.rarity == .ur
        particlesSP.isEnabled = spec.rarity == .sp
    }

    private func applyLayerTransformsAndStyle(
        theme: CollectibleThemeID,
        phase: Float,
        time: Float,
        orientation: simd_quatf,
        hovered: Bool
    ) {
        // Reset dynamic scale metrics to 1.0 before computing theme-specific transforms.
        haloScale = 1
        ringPrimaryScale = 1
        ringSecondaryScale = 1
        wingScale = 1
        wingBobExtent = 0
        particleScale = 1

        let spec = CollectibleCatalog.spec(for: theme)
        let coreHoverDim: Float = hovered ? 0.46 : 1.0
        let haloHoverDim: Float = hovered ? 0.80 : 1.0
        let invCube = orientation.inverse

        // Energy shell back opacity adjusts per tier so SP/UR centers stay ultra-clean.
        if lastFrame?.theme != theme || lastFrame?.hovered != hovered {
            let backBaseAlpha: Float = spec.rarity == .sp ? 0.14 : (spec.rarity == .ur ? 0.22 : 0.28)
            energyShellBack.components.set(OpacityComponent(opacity: backBaseAlpha * (hovered ? 0.56 : 1.0)))
        }

        switch theme {
        case .quantumFrost, .emeraldVine, .sakuraMist, .abyssalTide, .amberHoney, .cloudMochi:
            // Pure optical soft-glass crystal shells (R tier).
            break

        case .fusionCore, .starlightPlush:
            let isPlush = theme == .starlightPlush
            let pulse: Float = time == 0 && phase == 1 ? 1.0 : (1.0 + 0.06 * sin(time * (isPlush ? 2.2 : 2.6)))
            let awakeScale: Float = phase < 1 ? (0.45 + 0.55 * easeOutCubic(phase)) : 1.0
            let heroRot = simd_quatf(angle: 0.62 + time * (isPlush ? 0.50 : 0.65), axis: simd_normalize([0.35, 0.90, 0.25]))
                * simd_quatf(angle: 0.42, axis: [1, 0, 0])
            updateTint(
                on: fusionOctahedron,
                color: isPlush ? NSColor(srgbRed: 1.0, green: 0.84, blue: 0.98, alpha: 1) : .white
            )
            fusionOctahedron.orientation = heroRot
            fusionOctahedron.scale = SIMD3(repeating: awakeScale * pulse * (isPlush ? 0.96 : 1.0))
            fusionOctahedron.components.set(OpacityComponent(opacity: coreHoverDim))

            updateTint(
                on: fusionHeatHalo,
                color: isPlush
                    ? NSColor(srgbRed: 0.88, green: 0.62, blue: 1.0, alpha: 1)
                    : NSColor(srgbRed: 1.0, green: 0.42, blue: 0.08, alpha: 1)
            )
            fusionHeatHalo.scale = SIMD3(repeating: awakeScale * (1.0 + 0.08 * sin(time * 2.6 + 0.7)))
            fusionHeatHalo.components.set(OpacityComponent(opacity: 0.78 * coreHoverDim))

        case .floraHeart, .frostmoonRelic:
            let isFrostmoon = theme == .frostmoonRelic
            let pulse: Float = time == 0 && phase == 1 ? 1.0 : (1.0 + 0.06 * sin(time * (isFrostmoon ? 1.9 : 2.1)))
            let awakeScale: Float = phase < 1 ? (0.45 + 0.55 * easeOutCubic(phase)) : 1.0
            let heroRot = simd_quatf(angle: (isFrostmoon ? 0.68 : 0.52) + time * (isFrostmoon ? 0.42 : 0.48), axis: simd_normalize([0.28, 0.94, 0.20]))
                * simd_quatf(angle: isFrostmoon ? 0.36 : 0.30, axis: [1, 0, 0])
            updateTintAndTexture(
                on: prismPolyhedron,
                color: isFrostmoon
                    ? NSColor(srgbRed: 0.84, green: 0.94, blue: 1.0, alpha: 1)
                    : NSColor(srgbRed: 1.0, green: 0.72, blue: 0.82, alpha: 1),
                texture: isFrostmoon ? Self.crystalCoreTexture : Self.prismCoreTexture
            )
            prismPolyhedron.orientation = heroRot
            prismPolyhedron.scale = SIMD3(repeating: awakeScale * pulse * (isFrostmoon ? 0.98 : 0.94))
            prismPolyhedron.components.set(OpacityComponent(opacity: coreHoverDim))

            updateTint(
                on: fusionHeatHalo,
                color: isFrostmoon
                    ? NSColor(srgbRed: 0.66, green: 0.86, blue: 1.0, alpha: 1)
                    : NSColor(srgbRed: 0.98, green: 0.58, blue: 0.72, alpha: 1)
            )
            fusionHeatHalo.scale = SIMD3(repeating: awakeScale * (1.0 + 0.08 * sin(time * (isFrostmoon ? 1.9 : 2.1) + 0.5)))
            fusionHeatHalo.components.set(OpacityComponent(opacity: (isFrostmoon ? 0.78 : 0.74) * coreHoverDim))

        case .coralPearl:
            let pulse: Float = time == 0 && phase == 1 ? 1.0 : (1.0 + 0.05 * sin(time * 2.0))
            let awakeScale: Float = phase < 1 ? (0.45 + 0.55 * easeOutCubic(phase)) : 1.0
            updateTint(on: arcPlasmaCore, color: NSColor(srgbRed: 1.0, green: 0.90, blue: 0.88, alpha: 1))
            arcPlasmaCore.scale = SIMD3(repeating: awakeScale * pulse * 1.18)
            arcPlasmaCore.components.set(OpacityComponent(opacity: 0.94 * coreHoverDim))

            updateTint(on: fusionHeatHalo, color: NSColor(srgbRed: 0.34, green: 0.92, blue: 0.90, alpha: 1))
            fusionHeatHalo.scale = SIMD3(repeating: awakeScale * (1.0 + 0.07 * sin(time * 2.0 + 0.8)))
            fusionHeatHalo.components.set(OpacityComponent(opacity: 0.76 * coreHoverDim))

        case .arcOverdrive, .leviathanSurge, .crimsonPhoenix:
            let isOcean = theme == .leviathanSurge
            let isPhoenix = theme == .crimsonPhoenix
            let burst = burstCurve(phase)
            haloScale = min(1.015, 0.72 + 0.28 * burst.settle + 0.015 * burst.overshoot)
            ringPrimaryScale = min(1.01, 0.74 + 0.26 * burst.settle + 0.01 * burst.overshoot)
            particleScale = min(1.01, 0.76 + 0.24 * burst.settle + 0.01 * burst.overshoot)

            updateOuterHalo(
                invCube: invCube,
                tint: isPhoenix
                    ? NSColor(srgbRed: 1.0, green: 0.28, blue: 0.14, alpha: 1)
                    : isOcean
                        ? NSColor(srgbRed: 0.16, green: 0.62, blue: 1.0, alpha: 1)
                        : NSColor(srgbRed: 0.48, green: 0.46, blue: 1.0, alpha: 1),
                opacity: (isPhoenix ? 0.72 : 0.68) * haloHoverDim * (0.4 + 0.6 * burst.settle),
                scale: haloScale
            )

            let spinA = simd_quatf(angle: 0.90 + time * (isPhoenix ? 1.15 : (isOcean ? 0.95 : 1.45)), axis: simd_normalize([0.65, 0.72, 0.24]))
            let spinB = simd_quatf(angle: -0.90 - time * (isPhoenix ? 0.98 : (isOcean ? 0.82 : 1.25)), axis: simd_normalize([0.30, -0.78, 0.55]))
            updateTint(
                on: arcPlasmaCore,
                color: isPhoenix
                    ? NSColor(srgbRed: 1.0, green: 0.62, blue: 0.16, alpha: 1)
                    : isOcean
                        ? NSColor(srgbRed: 0.32, green: 0.98, blue: 0.96, alpha: 1)
                        : NSColor(srgbRed: 0.62, green: 0.95, blue: 1.0, alpha: 1)
            )
            arcPlasmaCore.scale = SIMD3(repeating: 0.85 + 0.15 * burst.settle + (time > 0 ? 0.05 * sin(time * 3.6) : 0))
            arcPlasmaCore.components.set(OpacityComponent(opacity: (isPhoenix ? 0.94 : 0.92) * coreHoverDim))

            let hoopAColor = isPhoenix
                ? NSColor(srgbRed: 1.0, green: 0.26, blue: 0.16, alpha: 1)
                : isOcean
                    ? NSColor(srgbRed: 0.22, green: 0.96, blue: 0.94, alpha: 1)
                    : NSColor(srgbRed: 0.48, green: 0.94, blue: 1.0, alpha: 1)
            let hoopBColor = isPhoenix
                ? NSColor(srgbRed: 1.0, green: 0.80, blue: 0.24, alpha: 1)
                : hoopAColor
            updateTint(on: arcHoopA, color: hoopAColor)
            updateTint(on: arcHoopB, color: hoopBColor)
            arcHoopA.orientation = spinA
            arcHoopB.orientation = spinB
            arcHoopA.components.set(OpacityComponent(opacity: 0.92 * coreHoverDim))
            arcHoopB.components.set(OpacityComponent(opacity: 0.88 * coreHoverDim))

            ringPrimary.orientation = simd_quatf(angle: isPhoenix ? 0.84 : (isOcean ? 0.74 : 0.92), axis: simd_normalize([0.75, 0.42, 0.25]))
                * simd_quatf(angle: time * (isPhoenix ? 0.82 : (isOcean ? 0.72 : 0.95)), axis: [0, 1, 0])
            ringPrimary.scale = SIMD3(repeating: ringPrimaryScale)
            updateTint(
                on: ringPrimary,
                color: isPhoenix
                    ? NSColor(srgbRed: 1.0, green: 0.46, blue: 0.16, alpha: 1)
                    : isOcean
                        ? NSColor(srgbRed: 0.22, green: 0.94, blue: 0.96, alpha: 1)
                        : NSColor(srgbRed: 0.44, green: 0.92, blue: 1.0, alpha: 1)
            )
            ringPrimary.components.set(OpacityComponent(opacity: (hovered ? 0.68 : (isPhoenix ? 0.96 : 0.95)) * (0.3 + 0.7 * burst.settle)))

            updateTint(
                on: particlesSSR,
                color: isPhoenix
                    ? NSColor(srgbRed: 1.0, green: 0.70, blue: 0.24, alpha: 1)
                    : isOcean
                        ? NSColor(srgbRed: 0.46, green: 1.0, blue: 0.96, alpha: 1)
                        : NSColor(srgbRed: 0.54, green: 0.96, blue: 1.0, alpha: 1)
            )
            floatingParticles.orientation = simd_quatf(angle: time * 0.42, axis: simd_normalize([0.2, 1.0, 0.15]))
            floatingParticles.scale = SIMD3(repeating: particleScale)
            particlesSSR.components.set(OpacityComponent(opacity: hovered ? 0.75 : 0.98))

        case .sylvanBloom:
            let burst = burstCurve(phase)
            haloScale = min(1.015, 0.72 + 0.28 * burst.settle + 0.015 * burst.overshoot)
            ringPrimaryScale = min(1.01, 0.74 + 0.26 * burst.settle + 0.01 * burst.overshoot)
            particleScale = min(1.01, 0.76 + 0.24 * burst.settle + 0.01 * burst.overshoot)

            updateOuterHalo(
                invCube: invCube,
                tint: NSColor(srgbRed: 0.28, green: 0.90, blue: 0.52, alpha: 1),
                opacity: 0.68 * haloHoverDim * (0.4 + 0.6 * burst.settle),
                scale: haloScale
            )

            let coreRot = simd_quatf(angle: 0.46 + time * 0.52, axis: simd_normalize([0.28, 1.0, 0.22]))
                * simd_quatf(angle: 0.28, axis: [1, 0, 0])
            updateTintAndTexture(on: prismPolyhedron, color: NSColor(srgbRed: 0.94, green: 1.0, blue: 0.64, alpha: 1), texture: Self.prismCoreTexture)
            prismPolyhedron.orientation = coreRot
            prismPolyhedron.scale = SIMD3(repeating: (0.62 + 0.38 * burst.settle) * 0.92)
            prismPolyhedron.components.set(OpacityComponent(opacity: coreHoverDim))

            updateTint(on: prismFlare, color: NSColor(srgbRed: 1.0, green: 0.92, blue: 0.46, alpha: 1))
            prismFlare.orientation = coreRot * simd_quatf(angle: -time * 0.32, axis: [0, 0, 1])
            prismFlare.scale = SIMD3(repeating: (0.42 + 0.50 * burst.settle) * (1.0 + (time > 0 ? 0.05 * sin(time * 2.4) : 0)))
            prismFlare.components.set(OpacityComponent(opacity: 0.82 * coreHoverDim))

            ringPrimary.orientation = simd_quatf(angle: 0.82, axis: simd_normalize([0.74, 0.48, 0.20]))
                * simd_quatf(angle: time * 0.58, axis: [0, 1, 0])
            ringPrimary.scale = SIMD3(repeating: ringPrimaryScale)
            updateTint(on: ringPrimary, color: NSColor(srgbRed: 0.54, green: 0.98, blue: 0.62, alpha: 1))
            ringPrimary.components.set(OpacityComponent(opacity: (hovered ? 0.68 : 0.95) * (0.3 + 0.7 * burst.settle)))

            updateTint(on: particlesSSR, color: NSColor(srgbRed: 1.0, green: 0.92, blue: 0.52, alpha: 1))
            floatingParticles.orientation = simd_quatf(angle: time * 0.36, axis: simd_normalize([0.18, 1.0, -0.16]))
            floatingParticles.scale = SIMD3(repeating: particleScale)
            particlesSSR.components.set(OpacityComponent(opacity: hovered ? 0.75 : 0.98))

        case .astralPrism, .celestialSakura, .solarisCrown:
            let isSakura = theme == .celestialSakura
            let isSolaris = theme == .solarisCrown
            let burst = burstCurve(phase)
            haloScale = min(1.015, 0.70 + 0.30 * burst.settle + 0.015 * burst.overshoot)
            ringPrimaryScale = min(1.01, 0.70 + 0.30 * burst.settle + 0.01 * burst.overshoot)
            ringSecondaryScale = min(1.01, 0.68 + 0.32 * burst.settle + 0.01 * burst.overshoot)
            particleScale = min(1.01, 0.72 + 0.28 * burst.settle + 0.01 * burst.overshoot)

            updateOuterHalo(
                invCube: invCube,
                tint: isSolaris
                    ? NSColor(srgbRed: 1.0, green: 0.82, blue: 0.40, alpha: 1)
                    : isSakura
                        ? NSColor(srgbRed: 1.0, green: 0.56, blue: 0.78, alpha: 1)
                        : NSColor(srgbRed: 0.76, green: 0.88, blue: 1.0, alpha: 1),
                opacity: (isSolaris ? 0.74 : 0.70) * haloHoverDim * (0.35 + 0.65 * burst.settle),
                scale: haloScale
            )

            let coreRot = simd_quatf(angle: 0.48 + time * (isSolaris ? 0.48 : 0.55), axis: simd_normalize([0.3, 1.0, 0.2]))
                * simd_quatf(angle: 0.32, axis: [1, 0, 0])
            updateTintAndTexture(
                on: prismPolyhedron,
                color: isSolaris
                    ? NSColor(srgbRed: 1.0, green: 0.86, blue: 0.36, alpha: 1)
                    : isSakura
                        ? NSColor(srgbRed: 1.0, green: 0.74, blue: 0.88, alpha: 1)
                        : .white,
                texture: isSolaris ? Self.crystalCoreTexture : Self.prismCoreTexture
            )
            prismPolyhedron.orientation = coreRot
            prismPolyhedron.scale = SIMD3(repeating: 0.60 + 0.40 * burst.settle)
            prismPolyhedron.components.set(OpacityComponent(opacity: coreHoverDim))

            updateTint(
                on: prismFlare,
                color: isSolaris
                    ? NSColor(srgbRed: 1.0, green: 0.95, blue: 0.68, alpha: 1)
                    : isSakura
                        ? NSColor(srgbRed: 1.0, green: 0.80, blue: 0.70, alpha: 1)
                        : NSColor(srgbRed: 1.0, green: 0.92, blue: 0.62, alpha: 1)
            )
            prismFlare.orientation = coreRot * simd_quatf(angle: -time * 0.35, axis: [0, 0, 1])
            prismFlare.scale = SIMD3(repeating: (0.45 + 0.55 * burst.settle) * (1.0 + (time > 0 ? 0.05 * sin(time * 2.5) : 0)))
            prismFlare.components.set(OpacityComponent(opacity: (isSolaris ? 0.94 : 0.88) * coreHoverDim))

            ringPrimary.orientation = simd_quatf(angle: isSolaris ? 0.82 : 0.86, axis: simd_normalize([0.78, 0.45, 0.18]))
                * simd_quatf(angle: time * 0.55, axis: [0, 1, 0])
            ringPrimary.scale = SIMD3(repeating: ringPrimaryScale)
            updateTint(
                on: ringPrimary,
                color: isSolaris
                    ? NSColor(srgbRed: 1.0, green: 0.78, blue: 0.24, alpha: 1)
                    : isSakura
                        ? NSColor(srgbRed: 1.0, green: 0.66, blue: 0.78, alpha: 1)
                        : NSColor(srgbRed: 1.0, green: 0.84, blue: 0.42, alpha: 1)
            )
            ringPrimary.components.set(OpacityComponent(opacity: (hovered ? 0.70 : (isSolaris ? 0.98 : 0.96)) * (0.25 + 0.75 * burst.settle)))

            ringSecondary.orientation = simd_quatf(angle: isSolaris ? -0.90 : -0.94, axis: simd_normalize([0.36, -0.82, 0.28]))
                * simd_quatf(angle: -time * 0.48, axis: [0, 1, 0])
            ringSecondary.scale = SIMD3(repeating: ringSecondaryScale)
            updateTint(
                on: ringSecondary,
                color: isSolaris
                    ? NSColor(srgbRed: 0.94, green: 0.97, blue: 1.0, alpha: 1)
                    : isSakura
                        ? NSColor(srgbRed: 1.0, green: 0.88, blue: 0.56, alpha: 1)
                        : NSColor(srgbRed: 0.68, green: 0.92, blue: 1.0, alpha: 1)
            )
            ringSecondary.components.set(OpacityComponent(opacity: (hovered ? 0.68 : (isSolaris ? 0.94 : 0.92)) * (0.25 + 0.75 * burst.settle)))

            updateTint(
                on: particlesUR,
                color: isSolaris
                    ? NSColor(srgbRed: 1.0, green: 0.88, blue: 0.44, alpha: 1)
                    : isSakura
                        ? NSColor(srgbRed: 1.0, green: 0.78, blue: 0.88, alpha: 1)
                        : NSColor(srgbRed: 1.0, green: 0.88, blue: 0.56, alpha: 1)
            )
            floatingParticles.orientation = simd_quatf(angle: time * 0.32, axis: simd_normalize([-0.25, 1.0, 0.18]))
            floatingParticles.scale = SIMD3(repeating: particleScale)
            particlesUR.components.set(OpacityComponent(opacity: hovered ? 0.75 : 0.98))

        case .eventHorizon:
            // Exclusive SP Collapse (< 0.28) -> Burst (>= 0.28) -> Hero Rest (= 1.0).
            let spMotion = eventHorizonCurve(phase)
            haloScale = spMotion.haloScale
            ringPrimaryScale = spMotion.ringScale
            ringSecondaryScale = spMotion.ringScale
            wingScale = spMotion.wingScale
            particleScale = spMotion.particleScale

            updateOuterHalo(
                invCube: invCube,
                tint: NSColor(srgbRed: 0.66, green: 0.38, blue: 1.0, alpha: 1),
                opacity: 0.74 * haloHoverDim * spMotion.haloIntensity,
                scale: haloScale
            )

            // Black hole core + camera-facing photon lensing ring + dramatic oblique Gargantua accretion disk.
            spSingularity.scale = SIMD3(repeating: spMotion.coreScale)
            spSingularity.components.set(OpacityComponent(opacity: 1.0))

            spLensingRing.orientation = invCube * simd_quatf(angle: .pi / 2, axis: [1, 0, 0])
            spLensingRing.scale = SIMD3(repeating: spMotion.coreScale)
            spLensingRing.components.set(OpacityComponent(opacity: 0.96 * (hovered ? 0.40 : 1.0)))

            let localAccretionNormal = CubeRotation.displayTilt.inverse.act(simd_normalize([0.26, 0.88, 0.39]))
            let accretionTilt = simd_quatf(from: [0, 1, 0], to: localAccretionNormal)
            spAccretionDisk.orientation = accretionTilt * simd_quatf(angle: time * 0.75, axis: [0, 1, 0])
            spAccretionDisk.scale = SIMD3(repeating: spMotion.coreScale)
            spAccretionDisk.components.set(OpacityComponent(opacity: (hovered ? 0.42 : 0.98) * spMotion.burstGlow))

            // Dual grand orbital rings.
            ringPrimary.orientation = simd_quatf(angle: 0.78, axis: simd_normalize([0.82, 0.36, 0.22]))
                * simd_quatf(angle: time * 0.46, axis: [0, 1, 0])
            ringPrimary.scale = SIMD3(repeating: ringPrimaryScale)
            updateTint(on: ringPrimary, color: NSColor(srgbRed: 1.0, green: 0.78, blue: 0.32, alpha: 1))
            ringPrimary.components.set(OpacityComponent(opacity: (hovered ? 0.70 : 0.96) * spMotion.burstGlow))

            ringSecondary.orientation = simd_quatf(angle: -0.84, axis: simd_normalize([0.38, -0.76, 0.34]))
                * simd_quatf(angle: -time * 0.52, axis: [0, 1, 0])
            ringSecondary.scale = SIMD3(repeating: ringSecondaryScale)
            updateTint(on: ringSecondary, color: NSColor(srgbRed: 0.66, green: 0.44, blue: 1.0, alpha: 1))
            ringSecondary.components.set(OpacityComponent(opacity: (hovered ? 0.68 : 0.92) * spMotion.burstGlow))

            // 4 symmetric floating diamond wings placed around the cube perimeter (all 4 visible, max tip <= 0.91).
            let wingAngles: [Float] = [.pi * 0.24, .pi * 0.76, .pi * 1.24, .pi * 1.76]
            let wingAnchorRadius: Float = Self.wingAnchorBaseRadius * wingScale
            let bob = time == 0 && phase == 1 ? Float(0) : 0.012 * sin(time * 2.2)
            wingBobExtent = abs(bob)
            let wingBasis = CubeRotation.displayTilt.inverse
            for (idx, wing) in wings.enumerated() {
                let theta = wingAngles[idx] + time * 0.14
                let zOffset: Float = (idx.isMultiple(of: 2) ? 0.12 : -0.12)
                let radialDir = simd_normalize(wingBasis.act(SIMD3<Float>(cos(theta), sin(theta), zOffset)))
                wing.position = radialDir * (wingAnchorRadius + bob)
                wing.orientation = simd_quatf(from: [0, 1, 0], to: radialDir)
                    * simd_quatf(angle: idx.isMultiple(of: 2) ? 0.28 : -0.28, axis: [0, 1, 0])
                wing.scale = SIMD3(repeating: wingScale)
                wing.components.set(OpacityComponent(opacity: (hovered ? 0.74 : 0.98) * spMotion.wingOpacity))
            }

            // Gravitational vortex stardust particles.
            floatingParticles.orientation = simd_quatf(angle: time * 0.38, axis: simd_normalize([0.18, 0.94, 0.28]))
            floatingParticles.scale = SIMD3(repeating: particleScale)
            particlesSP.components.set(OpacityComponent(opacity: hovered ? 0.76 : 0.98))
        }
    }

    private func updateOuterHalo(invCube: simd_quatf, tint: NSColor, opacity: Float, scale: Float) {
        outerHalo.orientation = invCube
        outerHalo.position = invCube.act([0, 0, -0.18])
        outerHalo.scale = SIMD3(repeating: scale)
        updateTint(on: outerHalo, color: tint)
        outerHalo.components.set(OpacityComponent(opacity: opacity))
    }

    private func easeOutCubic(_ x: Float) -> Float {
        1 - pow(1 - max(0, min(1, x)), 3)
    }

    private func burstCurve(_ phase: Float) -> (settle: Float, overshoot: Float) {
        let p = max(0, min(1, phase))
        let settle = easeOutCubic(p)
        let overshoot = sin(p * .pi) * pow(1 - p, 1.5)
        return (settle, overshoot)
    }

    private func eventHorizonCurve(_ phase: Float) -> (
        haloScale: Float,
        haloIntensity: Float,
        coreScale: Float,
        ringScale: Float,
        wingScale: Float,
        wingOpacity: Float,
        particleScale: Float,
        burstGlow: Float
    ) {
        let p = max(0, min(1, phase))
        if p < 0.28 {
            let u = p / 0.28
            let collapse = u * u
            return (
                haloScale: 0.94 - 0.28 * collapse,
                haloIntensity: 0.45 + 0.45 * collapse,
                coreScale: 0.85 + 0.25 * collapse,
                ringScale: 1.0 - 0.36 * collapse,
                wingScale: 0.74 - 0.16 * collapse,
                wingOpacity: 0.32 + 0.35 * collapse,
                particleScale: 1.0 - 0.34 * collapse,
                burstGlow: 0.55 + 0.30 * collapse
            )
        }
        let u = (p - 0.28) / 0.72
        let settle = easeOutCubic(u)
        let overshoot = sin(u * .pi) * pow(1 - u, 1.5)
        return (
            haloScale: min(1.015, 0.66 + 0.34 * settle + 0.015 * overshoot),
            haloIntensity: 0.90 + 0.10 * settle,
            coreScale: 1.10 - 0.10 * settle,
            ringScale: min(1.01, 0.64 + 0.36 * settle + 0.01 * overshoot),
            wingScale: min(1.012, 0.58 + 0.42 * settle + 0.012 * overshoot),
            wingOpacity: 0.67 + 0.33 * settle,
            particleScale: min(1.008, 0.66 + 0.34 * settle + 0.008 * overshoot),
            burstGlow: 0.85 + 0.15 * settle
        )
    }

    private static func themeOrdinal(_ theme: CollectibleThemeID) -> Int {
        switch theme {
        case .quantumFrost: 0
        case .fusionCore: 1
        case .arcOverdrive: 2
        case .astralPrism: 3
        case .eventHorizon: 4
        case .emeraldVine: 5
        case .sakuraMist: 6
        case .abyssalTide: 7
        case .amberHoney: 8
        case .cloudMochi: 9
        case .floraHeart: 10
        case .coralPearl: 11
        case .starlightPlush: 12
        case .sylvanBloom: 13
        case .leviathanSurge: 14
        case .celestialSakura: 15
        case .frostmoonRelic: 16
        case .crimsonPhoenix: 17
        case .solarisCrown: 18
        }
    }

    // Layer tints depend only on theme. Keep the existing RealityKit materials on animation ticks.
    private func updateTint(on entity: ModelEntity, color: @autoclosure () -> NSColor) {
        guard lastFrame?.theme != currentTheme else { return }
        guard var material = entity.model?.materials.first as? UnlitMaterial else { return }
        material.color = .init(tint: color(), texture: material.color.texture)
        entity.model?.materials = [material]
    }

    private func updateTintAndTexture(on entity: ModelEntity, color: @autoclosure () -> NSColor, texture: TextureResource?) {
        guard lastFrame?.theme != currentTheme else { return }
        guard var material = entity.model?.materials.first as? UnlitMaterial else { return }
        material.color = .init(tint: color(), texture: texture.map { .init($0) } ?? material.color.texture)
        entity.model?.materials = [material]
    }

    private static func makeSpriteMaterial(
        texture: TextureResource?,
        tint: NSColor,
        readsDepth: Bool,
        writesDepth: Bool,
        faceCulling: UnlitMaterial.FaceCulling = .none
    ) -> UnlitMaterial {
        var material = UnlitMaterial(applyPostProcessToneMap: false)
        if let texture {
            material.color = .init(tint: tint, texture: .init(texture))
        } else {
            material.color = .init(tint: tint)
        }
        material.blending = .transparent(opacity: .init(scale: 1.0))
        material.faceCulling = faceCulling
        material.readsDepth = readsDepth
        material.writesDepth = writesDepth
        return material
    }

    // MARK: - Envelope Metrics & Atlas Order

    static let atlasFaces: [CubeFace] = [.front, .right, .back, .left, .top, .bottom]

    private static let bodyCornerRadius: Float = atlasBodyBuild.maxRadius
    private static let haloDiscRadius: Float = 0.85
    private static let haloMaxRadius: Float = hypot(haloDiscRadius, 0.18) // ~0.869
    private static let ringPrimaryOuter: Float = 0.84
    private static let ringSecondaryOuter: Float = 0.88
    private static let wingAnchorBaseRadius: Float = 0.765
    private static let wingTipRadius: Float = wingAnchorBaseRadius + diamondWingBuild.maxRadius
    private static let particleMaxRadiusSSR: Float = particleClusterSSR.maxRadius
    private static let particleMaxRadiusUR: Float = particleClusterUR.maxRadius
    private static let particleMaxRadiusSP: Float = particleClusterSP.maxRadius

    // MARK: - Shared Procedural Meshes

    private static let atlasBodyMesh: MeshResource = atlasBodyBuild.mesh

    private static let atlasBodyBuild: (mesh: MeshResource, maxRadius: Float) = {
        let segments = 18
        let tilePad: Float = 1.5 / Float(CollectibleShader.faceSize)
        var positions: [SIMD3<Float>] = []
        var normals: [SIMD3<Float>] = []
        var uvs: [SIMD2<Float>] = []
        var indices: [UInt32] = []

        for (ordinal, face) in atlasFaces.enumerated() {
            let col = Float(ordinal % 3)
            let row = Float(ordinal / 3)
            let forward = face.orientation.act([0, 0, 1])
            let right = face.orientation.act([1, 0, 0])
            let up = face.orientation.act([0, 1, 0])
            let baseVertex = UInt32(positions.count)

            for r in 0...segments {
                let vLocal = Float(r) / Float(segments)
                let t = vLocal * 2 - 1
                let vPad = tilePad + vLocal * (1 - 2 * tilePad)
                let v = 1 - (row + (1 - vPad)) / 2
                for c in 0...segments {
                    let uLocal = Float(c) / Float(segments)
                    let s = uLocal * 2 - 1
                    let uPad = tilePad + uLocal * (1 - 2 * tilePad)
                    let u = (col + uPad) / 3
                    let dir = simd_normalize(forward + s * right + t * up)
                    let d2 = dir * dir
                    let denom = pow(simd_dot(d2, d2), Float(0.25))
                    let pos = 0.5 * dir / denom
                    let pUnit = pos / 0.5
                    let normal = simd_normalize(pUnit * pUnit * pUnit)
                    positions.append(pos)
                    normals.append(normal)
                    uvs.append(SIMD2(u, v))
                }
            }

            let stride = UInt32(segments + 1)
            for r in 0..<segments {
                for c in 0..<segments {
                    let a = baseVertex + UInt32(r) * stride + UInt32(c)
                    let b = a + 1
                    let d = a + stride
                    let e = d + 1
                    indices.append(contentsOf: [a, b, e, a, e, d])
                }
            }
        }

        let maxRadius = positions.reduce(Float(0)) { max($0, simd_length($1)) }
        let mesh = makeMesh(name: "collectible-atlas-body", positions: positions, normals: normals, uvs: uvs, indices: indices)
        return (mesh, maxRadius)
    }()

    private static let haloDiscMesh: MeshResource = {
        makeDiscMesh(name: "collectible-halo-disc", radius: haloDiscRadius, segments: 48)
    }()

    private static let octahedronMesh: MeshResource = {
        let r: Float = 0.24
        let top = SIMD3<Float>(0, r, 0)
        let bottom = SIMD3<Float>(0, -r, 0)
        let px = SIMD3<Float>(r, 0, 0)
        let nx = SIMD3<Float>(-r, 0, 0)
        let pz = SIMD3<Float>(0, 0, r)
        let nz = SIMD3<Float>(0, 0, -r)
        let faces: [(SIMD3<Float>, SIMD3<Float>, SIMD3<Float>)] = [
            (top, pz, px), (top, px, nz), (top, nz, nx), (top, nx, pz),
            (bottom, px, pz), (bottom, nz, px), (bottom, nx, nz), (bottom, pz, nx)
        ]
        return makeFacetedMesh(name: "collectible-octahedron", faces: faces)
    }()

    private static let innerGlowSphereMesh: MeshResource = .generateSphere(radius: 0.30)
    private static let plasmaSphereMesh: MeshResource = .generateSphere(radius: 0.16)
    private static let singularitySphereMesh: MeshResource = .generateSphere(radius: 0.185)

    private static let innerArcHoopMesh: MeshResource = {
        makeAnnulusMesh(name: "collectible-inner-arc-hoop", innerRadius: 0.245, outerRadius: 0.285, segments: 56)
    }()

    private static let starPolyhedronMesh: MeshResource = {
        let phi: Float = (1 + sqrt(5)) * 0.5
        let scale: Float = 0.23 / sqrt(1 + phi * phi)
        let raw: [SIMD3<Float>] = [
            [-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0],
            [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi],
            [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1]
        ].map { $0 * scale }
        let tris: [(Int, Int, Int)] = [
            (0, 11, 5), (0, 5, 1), (0, 1, 7), (0, 7, 10), (0, 10, 11),
            (1, 5, 9), (5, 11, 4), (11, 10, 2), (10, 7, 6), (7, 1, 8),
            (3, 9, 4), (3, 4, 2), (3, 2, 6), (3, 6, 8), (3, 8, 9),
            (4, 9, 5), (2, 4, 11), (6, 2, 10), (8, 6, 7), (9, 8, 1)
        ]
        // Stellated peak per face gives a crisp faceted prism silhouette.
        var faces: [(SIMD3<Float>, SIMD3<Float>, SIMD3<Float>)] = []
        for (i, j, k) in tris {
            let a = raw[i], b = raw[j], c = raw[k]
            let center = simd_normalize((a + b + c) / 3) * 0.26
            faces.append((a, b, center))
            faces.append((b, c, center))
            faces.append((c, a, center))
        }
        return makeFacetedMesh(name: "collectible-star-polyhedron", faces: faces)
    }()

    private static let flareBladesMesh: MeshResource = {
        var positions: [SIMD3<Float>] = []
        var normals: [SIMD3<Float>] = []
        var uvs: [SIMD2<Float>] = []
        var indices: [UInt32] = []
        let axes: [(SIMD3<Float>, SIMD3<Float>)] = [
            ([1, 0, 0], [0, 1, 0]),
            ([0, 1, 0], [0, 0, 1]),
            ([0, 0, 1], [1, 0, 0])
        ]
        for (uAxis, vAxis) in axes {
            let base = UInt32(positions.count)
            let len: Float = 0.34
            let wid: Float = 0.09
            let normal = simd_cross(uAxis, vAxis)
            let pts = [
                -uAxis * len - vAxis * wid,
                uAxis * len - vAxis * wid,
                uAxis * len + vAxis * wid,
                -uAxis * len + vAxis * wid
            ]
            let tex: [SIMD2<Float>] = [[0, 0], [1, 0], [1, 1], [0, 1]]
            for idx in 0..<4 {
                positions.append(pts[idx])
                normals.append(normal)
                uvs.append(tex[idx])
            }
            indices.append(contentsOf: [base, base + 1, base + 2, base, base + 2, base + 3])
        }
        return makeMesh(name: "collectible-flare-blades", positions: positions, normals: normals, uvs: uvs, indices: indices)
    }()

    private static let lensingRingMesh: MeshResource = {
        makeAnnulusMesh(name: "collectible-lensing-ring", innerRadius: 0.175, outerRadius: 0.252, segments: 56)
    }()

    private static let accretionDiskMesh: MeshResource = {
        makeAnnulusMesh(name: "collectible-accretion-disk", innerRadius: 0.210, outerRadius: 0.425, segments: 72)
    }()

    private static let primaryRingMesh: MeshResource = {
        makeAnnulusMesh(name: "collectible-ring-primary", innerRadius: 0.74, outerRadius: ringPrimaryOuter, segments: 96)
    }()

    private static let secondaryRingMesh: MeshResource = {
        makeAnnulusMesh(name: "collectible-ring-secondary", innerRadius: 0.79, outerRadius: ringSecondaryOuter, segments: 96)
    }()

    private static let diamondWingMesh: MeshResource = diamondWingBuild.mesh

    private static let diamondWingBuild: (mesh: MeshResource, maxRadius: Float) = {
        // Double-sided slender diamond blade oriented along local +Y (outer tip at y = +0.120 -> 0.765 + 0.120 = 0.885 <= 0.90).
        let tip = SIMD3<Float>(0, 0.120, 0)
        let tail = SIMD3<Float>(0, -0.068, 0)
        let left = SIMD3<Float>(-0.044, 0.012, 0)
        let right = SIMD3<Float>(0.044, 0.012, 0)
        let front = SIMD3<Float>(0, 0.012, 0.015)
        let back = SIMD3<Float>(0, 0.012, -0.015)
        let faces: [(SIMD3<Float>, SIMD3<Float>, SIMD3<Float>)] = [
            (tip, front, right), (tip, left, front), (tail, right, front), (tail, front, left),
            (tip, right, back), (tip, back, left), (tail, back, right), (tail, left, back)
        ]
        let maxLocal = [tip, tail, left, right, front, back].reduce(Float(0)) { max($0, simd_length($1)) }
        return (makeFacetedMesh(name: "collectible-diamond-wing", faces: faces), maxLocal)
    }()

    private static let particleClusterSSR = makeParticleClusterMesh(name: "collectible-particles-ssr", count: 22, rMin: 0.64, rMax: 0.855, halfSize: 0.028, seed: 101)
    private static let particleClusterUR = makeParticleClusterMesh(name: "collectible-particles-ur", count: 42, rMin: 0.62, rMax: 0.865, halfSize: 0.026, seed: 202)
    private static let particleClusterSP = makeParticleClusterMesh(name: "collectible-particles-sp", count: 72, rMin: 0.60, rMax: 0.870, halfSize: 0.024, seed: 303)

    private static let particleMeshSSR: MeshResource = particleClusterSSR.mesh
    private static let particleMeshUR: MeshResource = particleClusterUR.mesh
    private static let particleMeshSP: MeshResource = particleClusterSP.mesh

    // MARK: - Procedural Geometry Helpers

    private static func makeMesh(
        name: String,
        positions: [SIMD3<Float>],
        normals: [SIMD3<Float>],
        uvs: [SIMD2<Float>],
        indices: [UInt32]
    ) -> MeshResource {
        var descriptor = MeshDescriptor(name: name)
        descriptor.positions = .init(positions)
        descriptor.normals = .init(normals)
        descriptor.textureCoordinates = .init(uvs)
        descriptor.primitives = .triangles(indices)
        return try! MeshResource.generate(from: [descriptor])
    }

    private static func makeFacetedMesh(
        name: String,
        faces: [(SIMD3<Float>, SIMD3<Float>, SIMD3<Float>)]
    ) -> MeshResource {
        var positions: [SIMD3<Float>] = []
        var normals: [SIMD3<Float>] = []
        var uvs: [SIMD2<Float>] = []
        var indices: [UInt32] = []
        for (a, b, c) in faces {
            let base = UInt32(positions.count)
            let n = simd_normalize(simd_cross(b - a, c - a))
            positions.append(contentsOf: [a, b, c])
            normals.append(contentsOf: [n, n, n])
            uvs.append(contentsOf: [SIMD2(0.5, 1), SIMD2(0, 0), SIMD2(1, 0)])
            indices.append(contentsOf: [base, base + 1, base + 2])
        }
        return makeMesh(name: name, positions: positions, normals: normals, uvs: uvs, indices: indices)
    }

    private static func makeDiscMesh(name: String, radius: Float, segments: Int) -> MeshResource {
        var positions: [SIMD3<Float>] = [[0, 0, 0]]
        var normals: [SIMD3<Float>] = [[0, 0, 1]]
        var uvs: [SIMD2<Float>] = [[0.5, 0.5]]
        var indices: [UInt32] = []
        for i in 0...segments {
            let angle = Float(i) * 2 * .pi / Float(segments)
            let x = cos(angle), y = sin(angle)
            positions.append([x * radius, y * radius, 0])
            normals.append([0, 0, 1])
            uvs.append([0.5 + 0.5 * x, 0.5 + 0.5 * y])
        }
        for i in 1...segments {
            indices.append(contentsOf: [0, UInt32(i), UInt32(i + 1)])
        }
        return makeMesh(name: name, positions: positions, normals: normals, uvs: uvs, indices: indices)
    }

    private static func makeAnnulusMesh(name: String, innerRadius: Float, outerRadius: Float, segments: Int) -> MeshResource {
        var positions: [SIMD3<Float>] = []
        var normals: [SIMD3<Float>] = []
        var uvs: [SIMD2<Float>] = []
        var indices: [UInt32] = []
        for i in 0...segments {
            let u = Float(i) / Float(segments)
            let angle = u * 2 * .pi
            let c = cos(angle), s = sin(angle)
            positions.append([c * innerRadius, 0, s * innerRadius])
            positions.append([c * outerRadius, 0, s * outerRadius])
            normals.append(contentsOf: [[0, 1, 0], [0, 1, 0]])
            uvs.append(contentsOf: [[u, 0], [u, 1]])
        }
        for i in 0..<segments {
            let a = UInt32(i * 2)
            let b = a + 1
            let c = a + 2
            let d = a + 3
            indices.append(contentsOf: [a, b, d, a, d, c])
        }
        return makeMesh(name: name, positions: positions, normals: normals, uvs: uvs, indices: indices)
    }

    private static func makeParticleClusterMesh(
        name: String,
        count: Int,
        rMin: Float,
        rMax: Float,
        halfSize: Float,
        seed: UInt64
    ) -> (mesh: MeshResource, maxRadius: Float) {
        var positions: [SIMD3<Float>] = []
        var normals: [SIMD3<Float>] = []
        var uvs: [SIMD2<Float>] = []
        var indices: [UInt32] = []
        let goldenAngle: Float = .pi * (3 - sqrt(5))

        var state = seed
        func nextUnit() -> Float {
            state = state &* 6364136223846793005 &+ 1442695040888963407
            return Float((state >> 33) & 0xFFFF) / Float(0xFFFF)
        }

        for i in 0..<count {
            let t = (Float(i) + 0.5) / Float(count)
            // Concentrate slightly around equatorial orbital bands while covering full 3D sphere.
            let y = (1 - 2 * t) * 0.84
            let planar = sqrt(max(0.01, 1 - y * y))
            let theta = Float(i) * goldenAngle + nextUnit() * 0.35
            let radius = rMin + (rMax - rMin) * nextUnit()
            let center = SIMD3<Float>(cos(theta) * planar, y, sin(theta) * planar) * radius
            let s = halfSize * (0.65 + 0.35 * nextUnit())

            // Two crossed quads per particle give full 3D starburst parallax from every angle in 1 draw call.
            let quadPairs: [(SIMD3<Float>, SIMD3<Float>)] = [
                ([s, 0, 0], [0, s, 0]),
                ([0, 0, s], [0, s, 0])
            ]
            for (uAxis, vAxis) in quadPairs {
                let base = UInt32(positions.count)
                let normal = simd_normalize(simd_cross(uAxis, vAxis))
                positions.append(contentsOf: [
                    center - uAxis - vAxis,
                    center + uAxis - vAxis,
                    center + uAxis + vAxis,
                    center - uAxis + vAxis
                ])
                normals.append(contentsOf: [normal, normal, normal, normal])
                uvs.append(contentsOf: [SIMD2(0, 0), SIMD2(1, 0), SIMD2(1, 1), SIMD2(0, 1)])
                indices.append(contentsOf: [base, base + 1, base + 2, base, base + 2, base + 3])
            }
        }
        let maxRadius = positions.reduce(Float(0)) { max($0, simd_length($1)) }
        return (makeMesh(name: name, positions: positions, normals: normals, uvs: uvs, indices: indices), maxRadius)
    }

    // MARK: - Shared Procedural Sprite Textures

    private static let haloTexture: TextureResource? = buildTexture(width: 128, height: 128) { u, v in
        let dx = (u - 0.5) * 2
        let dy = (v - 0.5) * 2
        let r = sqrt(dx * dx + dy * dy)
        let falloff = max(0, 1 - r)
        let glow = pow(falloff, 1.9) * 0.86 + pow(falloff, 4.5) * 0.55
        return (1, 1, 1, min(1, glow))
    }

    private static let particleSpriteTexture: TextureResource? = buildTexture(width: 64, height: 64) { u, v in
        let dx = (u - 0.5) * 2
        let dy = (v - 0.5) * 2
        let r = sqrt(dx * dx + dy * dy)
        let falloff = max(0, 1 - r)
        let core = pow(falloff, 2.2)
        let cross = exp(-abs(dx) * 7.5) * exp(-abs(dy) * 2.0) + exp(-abs(dy) * 7.5) * exp(-abs(dx) * 2.0)
        let alpha = min(1, core * 1.15 + 0.65 * cross * falloff)
        return (1, 1, 1, alpha)
    }

    private static let ringStreakTexture: TextureResource? = buildTexture(width: 256, height: 32) { u, v in
        let radial = exp(-pow((v - 0.5) / 0.24, 2))
        let streak = 0.48 + 0.52 * pow(0.5 + 0.5 * sin(2 * .pi * u * 2), 2.5)
        let filament = exp(-pow((v - 0.5) / 0.08, 2))
        let alpha = min(1, radial * streak * 0.85 + filament * 0.55)
        return (1, 1, 1, alpha)
    }

    private static let ringGraduatedTexture: TextureResource? = buildTexture(width: 256, height: 32) { u, v in
        let radial = exp(-pow((v - 0.5) / 0.22, 2))
        let ticks = v > 0.28 && v < 0.72 ? (0.45 + 0.55 * pow(max(0, cos(2 * .pi * u * 36)), 12)) : 1
        let sweep = 0.55 + 0.45 * sin(2 * .pi * (u * 2 + 0.2))
        let alpha = min(1, radial * sweep * 0.75 + exp(-pow((v - 0.5) / 0.08, 2)) * ticks * 0.55)
        return (1, 1, 1, alpha)
    }

    private static let octaCoreTexture: TextureResource? = buildTexture(width: 128, height: 128) { u, v in
        // Dark molten-obsidian interior facets with blazing incandescent solar-gold edges.
        let edgeDist = min(v, min(u + (1 - v) * 0.5, (1 - u) + (1 - v) * 0.5))
        let ridge = exp(-pow(edgeDist / 0.16, 2))
        let coreEmber = exp(-pow((v - 0.36) / 0.26, 2)) * exp(-pow((u - 0.5) / 0.26, 2))
        let r = min(1, 0.28 + 0.55 * coreEmber + 0.72 * ridge)
        let g = min(1, 0.07 + 0.26 * coreEmber + 0.82 * ridge)
        let b = min(1, 0.02 + 0.04 * coreEmber + 0.55 * pow(ridge, 2))
        return (r, g, b, 0.96)
    }

    private static let prismCoreTexture: TextureResource? = buildTexture(width: 128, height: 128) { u, v in
        let hue = u * 0.75 + v * 0.45
        let r = 0.5 + 0.5 * cos(2 * .pi * hue)
        let g = 0.5 + 0.5 * cos(2 * .pi * (hue + 0.33))
        let b = 0.5 + 0.5 * cos(2 * .pi * (hue + 0.67))
        let edgeDist = min(v, min(u, 1 - u))
        let rim = exp(-pow(edgeDist / 0.12, 2))
        return (min(1, r * 0.65 + 0.35 + rim * 0.3), min(1, g * 0.65 + 0.35 + rim * 0.3), min(1, b * 0.65 + 0.35 + rim * 0.2), 0.95)
    }

    /// Pure faceted crystal gem texture (zero rainbow green/magenta bias) for metallic/lunar/solar star cores.
    private static let crystalCoreTexture: TextureResource? = buildTexture(width: 128, height: 128) { u, v in
        let facetShade = 0.52 + 0.34 * v + 0.14 * cos(2 * .pi * (u - 0.5))
        let edgeDist = min(v, min(u + (1 - v) * 0.5, (1 - u) + (1 - v) * 0.5))
        let rim = exp(-pow(edgeDist / 0.14, 2))
        let sparkle = exp(-pow((u - 0.5) / 0.24, 2)) * exp(-pow((v - 0.66) / 0.24, 2))
        let lum = min(1.0, facetShade + rim * 0.52 + sparkle * 0.28)
        return (lum, lum, min(1.0, lum * 1.02), 0.97)
    }

    private static let flareBladeTexture: TextureResource? = buildTexture(width: 128, height: 128) { u, v in
        let dx = abs(u - 0.5) * 2
        let dy = abs(v - 0.5) * 2
        let star = exp(-dx * 8) * max(0, 1 - dy) + exp(-dy * 8) * max(0, 1 - dx)
        let core = exp(-(dx * dx + dy * dy) * 7)
        let alpha = min(1, star * 0.8 + core * 0.85)
        return (1, 0.96, 0.82, alpha)
    }

    private static let lensingTexture: TextureResource? = buildTexture(width: 128, height: 128) { u, v in
        let radial = exp(-pow((v - 0.55) / 0.22, 2))
        let shimmer = 0.75 + 0.25 * cos(2 * .pi * u * 3)
        return (1, 0.90, 0.62, min(1, radial * shimmer))
    }

    private static let accretionTexture: TextureResource? = buildTexture(width: 256, height: 64) { u, v in
        // v = 0 near singularity (hot gold/white), v = 1 outer accretion edge (violet-indigo fading to 0).
        let envelope = sin(.pi * min(1, max(0, v)))
        let spiral = 0.62 + 0.38 * sin(2 * .pi * (u * 3 - v * 2.5))
        let innerHot = exp(-pow((v - 0.22) / 0.16, 2))
        let midAmber = exp(-pow((v - 0.45) / 0.26, 2))
        let outerViolet = exp(-pow((v - 0.76) / 0.22, 2))
        let r = min(1, innerHot * 1.0 + midAmber * 0.98 + outerViolet * 0.48)
        let g = min(1, innerHot * 0.94 + midAmber * 0.56 + outerViolet * 0.22)
        let b = min(1, innerHot * 0.78 + midAmber * 0.14 + outerViolet * 0.95)
        let alpha = min(1, pow(envelope, 0.65) * spiral * (0.55 + 0.45 * innerHot))
        return (r, g, b, alpha)
    }

    private static let wingTexture: TextureResource? = buildTexture(width: 128, height: 128) { u, v in
        let spine = exp(-pow((u - 0.5) / 0.14, 2))
        let tipGlow = pow(v, 1.5)
        let r = min(1, 0.55 + 0.45 * spine + 0.35 * tipGlow)
        let g = min(1, 0.32 + 0.48 * spine + 0.28 * tipGlow)
        let b = min(1, 0.95 + 0.05 * spine)
        let alpha = min(1, 0.58 + 0.42 * spine)
        return (r, g, b, alpha)
    }

    private static func buildTexture(
        width: Int,
        height: Int,
        pixel: (_ u: Double, _ v: Double) -> (r: Double, g: Double, b: Double, a: Double)
    ) -> TextureResource? {
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        for y in 0..<height {
            let v = 1 - Double(y) / Double(max(1, height - 1))
            for x in 0..<width {
                let u = Double(x) / Double(max(1, width - 1))
                let rgba = pixel(u, v)
                let idx = (y * width + x) * 4
                bytes[idx] = UInt8(max(0, min(255, (rgba.r * 255).rounded())))
                bytes[idx + 1] = UInt8(max(0, min(255, (rgba.g * 255).rounded())))
                bytes[idx + 2] = UInt8(max(0, min(255, (rgba.b * 255).rounded())))
                bytes[idx + 3] = UInt8(max(0, min(255, (rgba.a * 255).rounded())))
            }
        }
        guard let provider = CGDataProvider(data: Data(bytes) as CFData),
              let cgImage = CGImage(
                  width: width,
                  height: height,
                  bitsPerComponent: 8,
                  bitsPerPixel: 32,
                  bytesPerRow: width * 4,
                  space: CGColorSpaceCreateDeviceRGB(),
                  bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue),
                  provider: provider,
                  decode: nil,
                  shouldInterpolate: true,
                  intent: .defaultIntent
              ) else { return nil }
        return try? TextureResource(image: cgImage, options: .init(semantic: .color))
    }
}
