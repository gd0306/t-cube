import AppKit
import CubeCore
import Testing
import simd
@testable import TCube

@MainActor
@Suite(.serialized)
struct CollectibleThemeTests {
    @Test func allNineteenThemesStayWithinViewportEnvelope() throws {
        let shell = try CollectibleShell()
        let front = CubeRotation.snapped(to: .front)

        #expect(CollectibleShell.maxEnvelopeRadius <= 0.92)
        #expect(CollectibleShell.atlasFaces == [.front, .right, .back, .left, .top, .bottom])
        #expect(shell.entity.children.count == 6)
        #expect(CollectibleThemeID.allCases.count == 19)

        for theme in CollectibleThemeID.allCases {
            for (phase, time) in [(Float(0.0), Float(0.05)), (Float(0.2), Float(0.714)), (Float(0.26), Float(0.88)), (Float(0.35), Float(0.714)), (Float(0.5), Float(0.714)), (Float(0.65), Float(0.714)), (Float(0.8), Float(0.714)), (Float(1.0), Float(0.0))] {
                try shell.draw(
                    theme: theme,
                    phase: phase,
                    time: time,
                    orientation: front,
                    hovered: false,
                    contact: nil
                )
                let radius = shell.currentEnvelopeRadius(for: theme)
                #expect(radius > 0.5 && radius <= CollectibleShell.maxEnvelopeRadius,
                        "\(theme.rawValue) at phase \(phase) exceeded viewport envelope: \(radius)")
            }

            let outerHalo = try #require(shell.entity.findEntity(named: "outer-halo"))
            let innerCore = try #require(shell.entity.findEntity(named: "inner-core"))
            let energyShell = try #require(shell.entity.findEntity(named: "energy-shell"))
            let orbitalRings = try #require(shell.entity.findEntity(named: "orbital-rings"))
            let floatingWings = try #require(shell.entity.findEntity(named: "floating-wings"))
            let floatingParticles = try #require(shell.entity.findEntity(named: "floating-particles"))

            #expect(energyShell.isEnabled)

            switch CollectibleCatalog.spec(for: theme).rarity {
            case .r:
                #expect(!outerHalo.isEnabled)
                #expect(!innerCore.isEnabled)
                #expect(!orbitalRings.isEnabled)
                #expect(!floatingWings.isEnabled)
                #expect(!floatingParticles.isEnabled)
            case .sr:
                #expect(!outerHalo.isEnabled)
                #expect(innerCore.isEnabled)
                #expect(shell.entity.findEntity(named: "fusion-heat-halo")?.isEnabled == true)
                let hasCoreMesh = shell.entity.findEntity(named: "fusion-octahedron")?.isEnabled == true
                    || shell.entity.findEntity(named: "prism-polyhedron")?.isEnabled == true
                    || shell.entity.findEntity(named: "arc-plasma-core")?.isEnabled == true
                #expect(hasCoreMesh)
                #expect(!orbitalRings.isEnabled)
                #expect(!floatingWings.isEnabled)
                #expect(!floatingParticles.isEnabled)
            case .ssr:
                #expect(outerHalo.isEnabled)
                #expect(innerCore.isEnabled)
                let hasSSRCore = shell.entity.findEntity(named: "arc-plasma-core")?.isEnabled == true
                    || shell.entity.findEntity(named: "prism-polyhedron")?.isEnabled == true
                #expect(hasSSRCore)
                #expect(orbitalRings.isEnabled)
                #expect(shell.entity.findEntity(named: "ring-primary")?.isEnabled == true)
                #expect(shell.entity.findEntity(named: "ring-secondary")?.isEnabled == false)
                #expect(!floatingWings.isEnabled)
                #expect(floatingParticles.isEnabled)
                #expect(shell.entity.findEntity(named: "particles-ssr")?.isEnabled == true)
            case .ur:
                #expect(outerHalo.isEnabled)
                #expect(innerCore.isEnabled)
                #expect(shell.entity.findEntity(named: "prism-polyhedron")?.isEnabled == true)
                #expect(orbitalRings.isEnabled)
                #expect(shell.entity.findEntity(named: "ring-primary")?.isEnabled == true)
                #expect(shell.entity.findEntity(named: "ring-secondary")?.isEnabled == true)
                #expect(!floatingWings.isEnabled)
                #expect(floatingParticles.isEnabled)
                #expect(shell.entity.findEntity(named: "particles-ur")?.isEnabled == true)
            case .sp:
                #expect(outerHalo.isEnabled)
                #expect(innerCore.isEnabled)
                #expect(shell.entity.findEntity(named: "sp-singularity")?.isEnabled == true)
                #expect(shell.entity.findEntity(named: "sp-accretion-disk")?.isEnabled == true)
                #expect(orbitalRings.isEnabled)
                #expect(shell.entity.findEntity(named: "ring-primary")?.isEnabled == true)
                #expect(shell.entity.findEntity(named: "ring-secondary")?.isEnabled == true)
                #expect(floatingWings.isEnabled)
                #expect(floatingParticles.isEnabled)
                #expect(shell.entity.findEntity(named: "particles-sp")?.isEnabled == true)
            }
        }
    }

    @Test func classicCycleDoesNotWakeCollectibleAndFallbackUsesLatestAppearance() throws {
        _ = NSApplication.shared
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = ConfigurationStore(url: folder.appendingPathComponent("configuration.json"))
        var config = CubeConfiguration()
        config.themeCycle = CubeThemeCycle(isEnabled: true)
        try store.save(config)
        let model = AppModel(store: store)
        model.stopThemeCycle()
        let view = CubeView(model: model)
        view.idlePowerSavingEnabled = true
        view.setSurfaceVisibleForCollectible(true, materializeIfNeeded: false)
        model.onAppearanceChange = { [weak view] in view?.refreshAppearance() }
        let theme = ActiveCollectiblePresentation(theme: .eventHorizon, awakeningStart: 0)
        model.setActiveCollectiblePresentation(theme)
        let shell = try #require(view.collectible)
        view.suspendAnimationUpdates()
        let initial = view.appliedAppearance
        model.advanceTheme()
        #expect(initial != model.displayedAppearance)
        #expect(view.appliedAppearance == initial)
        #expect(!view.animationUpdatesRunning)
        #expect(view.collectible === shell)

        model.setActiveCollectiblePresentation(nil)
        #expect(view.collectible == nil)
        #expect(view.appliedAppearance == model.displayedAppearance)

        model.setActiveCollectiblePresentation(theme)
        model.advanceTheme()
        view.setSurfaceVisibleForCollectible(false, materializeIfNeeded: false)
        view.collectibleShellFactory = { _ in throw CollectibleShaderError.metalUnavailable }
        view.errorReporter = { _ in }
        view.setSurfaceVisibleForCollectible(true, materializeIfNeeded: true)
        #expect(view.failedCollectiblePresentation == theme)
        #expect(view.appliedAppearance == model.displayedAppearance)
    }

    @Test func idleFreezeStopsMetalSubmissionsAfterAwakening() throws {
        let shell = try CollectibleShell()
        let pose = CubeRotation.snapped(to: .front)
        try shell.draw(theme: .eventHorizon, phase: 1.0, time: 0, orientation: pose, hovered: false, contact: nil)
        let baseline = shell.submissions
        #expect(baseline == 1)

        for _ in 0..<12 {
            try shell.draw(theme: .eventHorizon, phase: 1.0, time: 0, orientation: pose, hovered: false, contact: nil)
        }
        #expect(shell.submissions == baseline, "Identical resting inputs must submit 0 additional Metal frames")

        // Verify CubeView also freezes collectibleTime at 0 and emits 0 additional Metal submissions when idle.
        _ = NSApplication.shared
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = ConfigurationStore(url: folder.appendingPathComponent("configuration.json"))
        var config = CubeConfiguration()
        config.autoRotatesWhenIdle = false
        try store.save(config)
        let model = AppModel(store: store)
        let presentation = ActiveCollectiblePresentation(theme: .astralPrism, awakeningStart: 0, isPreview: false)
        model.setActiveCollectiblePresentation(presentation)

        let view = CubeView(model: model)
        view.idlePowerSavingEnabled = true
        let window = NSPanel(
            contentRect: NSRect(x: 120, y: 120, width: 164, height: 164),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = view
        window.orderFrontRegardless()
        defer { window.orderOut(nil); window.contentView = nil; model.stopThemeCycle() }

        view.refreshAppearance()
        view.advanceAnimations(deltaTime: 1.0 / 30, reducedMotion: false)
        let activeShell = try #require(view.collectible)
        let frozenSubmissions = activeShell.submissions
        #expect(frozenSubmissions >= 1)
        #expect(view.collectibleTime == 0)

        for _ in 0..<20 {
            view.advanceAnimations(deltaTime: 1.0 / 30, reducedMotion: false)
        }
        #expect(view.collectibleTime == 0)
        #expect(activeShell.submissions == frozenSubmissions)
        #expect(!view.requiresContinuousRendering)

        // Turning power saving OFF keeps collectible animation running continuously even when autoRotatesWhenIdle is false.
        view.idlePowerSavingEnabled = false
        #expect(view.requiresContinuousRendering)
        view.advanceAnimations(deltaTime: 1.0 / 30, reducedMotion: false)
        view.advanceAnimations(deltaTime: 1.0 / 30, reducedMotion: false)
        let continuousTime = view.collectibleTime
        #expect(continuousTime > 0)

        // Turning power saving ON plays continuously while hovered, then freezes in-place (without snapping back to 0) on leave.
        view.idlePowerSavingEnabled = true
        view.setHovered(true)
        #expect(view.requiresContinuousRendering)
        view.advanceAnimations(deltaTime: 1.0 / 30, reducedMotion: false)
        let hoveredTime = view.collectibleTime
        #expect(hoveredTime > continuousTime)

        view.setHovered(false)
        #expect(!view.requiresContinuousRendering)
        let leaveSubmissions = activeShell.submissions
        for _ in 0..<10 {
            view.advanceAnimations(deltaTime: 1.0 / 30, reducedMotion: false)
        }
        #expect(view.collectibleTime == hoveredTime, "Leaving hover in power-saving mode must freeze in-place without jumping back to 0")
        #expect(activeShell.submissions == leaveSubmissions)
    }

    @Test func repeatedSwitchesReuseShellWithoutLeakingEntities() throws {
        let shell = try CollectibleShell()
        let pose = CubeRotation.snapped(to: .front)
        let initialDirectChildren = shell.entity.children.count
        let initialDescendants = descendantCount(of: shell.entity)

        for index in 0..<80 {
            let theme = CollectibleThemeID.allCases[index % CollectibleThemeID.allCases.count]
            try shell.draw(
                theme: theme,
                phase: 1.0,
                time: Float(index) * 0.05,
                orientation: pose,
                hovered: index.isMultiple(of: 2),
                contact: theme == .arcOverdrive ? SIMD3<Float>(0.1, 0.2, 0.5) : nil
            )
            #expect(shell.entity.children.count == initialDirectChildren)
            #expect(descendantCount(of: shell.entity) == initialDescendants)
        }
    }

    @Test func reducedMotionSkipsAwakeningBurstToRestingPose() {
        let presentation = ActiveCollectiblePresentation(theme: .eventHorizon, awakeningStart: 100, isPreview: false)
        #expect(presentation.phase(at: 100, reducedMotion: true) == 1.0)
        #expect(presentation.phase(at: 100.85, reducedMotion: true) == 1.0)
        #expect(!presentation.isAwakening(at: 100.5, reducedMotion: true))
        #expect(presentation.isAwakening(at: 100.5, reducedMotion: false))
        #expect(abs(presentation.phase(at: 101.7, reducedMotion: false) - 0.5) < 0.001)
        #expect(presentation.phase(at: 103.4, reducedMotion: false) == 1.0)
        #expect(!presentation.isAwakening(at: 103.4, reducedMotion: false))
    }

    @Test func pointerContactAppliesOnlyToArcOverdriveAndHitTestingIgnoresOuterLayers() throws {
        _ = NSApplication.shared
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = ConfigurationStore(url: folder.appendingPathComponent("configuration.json"))
        let model = AppModel(store: store)
        let view = CubeView(model: model)
        let window = NSPanel(
            contentRect: NSRect(x: 120, y: 120, width: 164, height: 164),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = view
        window.orderFrontRegardless()
        defer { window.orderOut(nil); window.contentView = nil; model.stopThemeCycle() }

        model.setActiveCollectiblePresentation(ActiveCollectiblePresentation(theme: .arcOverdrive, awakeningStart: 0))
        view.refreshAppearance()
        view.setHovered(true)
        view.updateSlimePointer(atWindowPoint: NSPoint(x: 82, y: 82))
        view.advanceAnimations(deltaTime: 1.0 / 30, reducedMotion: false)
        #expect(view.collectibleContact != nil)

        model.setActiveCollectiblePresentation(ActiveCollectiblePresentation(theme: .eventHorizon, awakeningStart: 0))
        view.refreshAppearance()
        view.updateSlimePointer(atWindowPoint: NSPoint(x: 82, y: 82))
        view.advanceAnimations(deltaTime: 1.0 / 30, reducedMotion: false)
        #expect(view.collectibleContact == nil)

        // Outer rings/particles have no CollisionComponent, so corner hit-testing stays outside cube body.
        #expect(!view.containsCube(atWindowPoint: NSPoint(x: 6, y: 6)))
        #expect(view.containsCube(atWindowPoint: NSPoint(x: 82, y: 82)))

        // Launcher panels remain on top and enabled on hover.
        let frontPanel = try #require(view.cube.findEntity(named: "front"))
        #expect(frontPanel.opacity == 1)
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["TCUBE_RENDER_PREVIEWS"] == "1"))
    func exportCollectibleThemePreviews() async throws {
        _ = NSApplication.shared
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = ConfigurationStore(url: folder.appendingPathComponent("configuration.json"))
        var config = CubeConfiguration()
        config.autoRotatesWhenIdle = false
        let apps = [
            "/System/Applications/Messages.app",
            "/System/Applications/Calendar.app",
            "/System/Applications/Music.app",
            "/System/Applications/Notes.app"
        ]
        for face in CubeFace.allCases {
            for path in apps {
                try config.add(
                    LauncherItem(
                        url: URL(fileURLWithPath: path, isDirectory: true),
                        name: URL(fileURLWithPath: path).lastPathComponent,
                        kind: .application
                    ),
                    to: face
                )
            }
        }
        try store.save(config)
        let model = AppModel(store: store)
        let view = CubeView(model: model)
        view.idlePowerSavingEnabled = true

        let output = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
            .appendingPathComponent(".build/collectible-previews/macos", isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)

        let window = NSPanel(
            contentRect: NSRect(x: 160, y: 160, width: 164, height: 164),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = view
        window.orderFrontRegardless()
        defer { window.orderOut(nil); window.contentView = nil; model.stopThemeCycle() }

        view.environment.background = .color(.clear)
        view.cube.orientation = CubeRotation.snapped(to: .front)

        for theme in CollectibleThemeID.allCases {
            // 1. Desktop-idle (164x164)
            window.setContentSize(NSSize(width: 164, height: 164))
            view.frame = NSRect(origin: .zero, size: NSSize(width: 164, height: 164))
            view.setHovered(false)
            model.setActiveCollectiblePresentation(ActiveCollectiblePresentation(theme: theme, awakeningStart: 0))
            view.refreshAppearance()
            view.suspendAnimationUpdates()
            let shell = try #require(view.collectible)
            try shell.draw(
                theme: theme,
                phase: 1.0,
                time: 0,
                orientation: view.cube.orientation,
                hovered: false,
                contact: nil
            )
            try await Task.sleep(for: .milliseconds(300))
            let idleImage: NSImage? = await withCheckedContinuation { continuation in
                view.snapshot(saveToHDR: false) { continuation.resume(returning: $0) }
            }
            let idleBitmap = try #require(idleImage?.tiffRepresentation.flatMap(NSBitmapImageRep.init(data:)))
            #expect(idleBitmap.colorAt(x: 0, y: 0)?.alphaComponent == 0, "\(theme.rawValue) idle corner must remain unclipped")
            try #require(idleBitmap.representation(using: .png, properties: [:]))
                .write(to: output.appendingPathComponent("\(theme.rawValue)-idle-164.png"))

            // 2. Awakening (360x360 showcase)
            window.setContentSize(NSSize(width: 360, height: 360))
            view.frame = NSRect(origin: .zero, size: NSSize(width: 360, height: 360))
            let awakeningPhase: Float = theme == .eventHorizon ? 0.55 : 0.45
            try shell.draw(
                theme: theme,
                phase: awakeningPhase,
                time: 1.4,
                orientation: view.cube.orientation,
                hovered: false,
                contact: nil
            )
            try await Task.sleep(for: .milliseconds(300))
            let awakeImage: NSImage? = await withCheckedContinuation { continuation in
                view.snapshot(saveToHDR: false) { continuation.resume(returning: $0) }
            }
            let awakeBitmap = try #require(awakeImage?.tiffRepresentation.flatMap(NSBitmapImageRep.init(data:)))
            try #require(awakeBitmap.representation(using: .png, properties: [:]))
                .write(to: output.appendingPathComponent("\(theme.rawValue)-awakening.png"))

            // 3. Hovered with launcher icons (360x360 showcase)
            view.setHovered(true)
            view.suspendAnimationUpdates()
            try shell.draw(
                theme: theme,
                phase: 1.0,
                time: 0.9,
                orientation: view.cube.orientation,
                hovered: true,
                contact: theme == .arcOverdrive ? SIMD3<Float>(0.16, 0.16, 0.5) : nil
            )
            try await Task.sleep(for: .milliseconds(300))
            let hoverImage: NSImage? = await withCheckedContinuation { continuation in
                view.snapshot(saveToHDR: false) { continuation.resume(returning: $0) }
            }
            let hoverBitmap = try #require(hoverImage?.tiffRepresentation.flatMap(NSBitmapImageRep.init(data:)))
            try #require(hoverBitmap.representation(using: .png, properties: [:]))
                .write(to: output.appendingPathComponent("\(theme.rawValue)-hovered-icons.png"))
        }
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["TCUBE_EXPORT_ALL_THEME_PREVIEWS"] == "1"))
    func exportBundledCollectiblePreviews() async throws {
        _ = NSApplication.shared
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = ConfigurationStore(url: folder.appendingPathComponent("configuration.json"))
        var config = CubeConfiguration()
        config.autoRotatesWhenIdle = false
        try store.save(config)
        let model = AppModel(store: store)
        let view = CubeView(model: model)
        view.idlePowerSavingEnabled = true

        let repoRoot = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
        let macOutput = repoRoot.appendingPathComponent("Resources/CollectiblePreviews", isDirectory: true)
        let winOutput = repoRoot.appendingPathComponent("windows/src/renderer/assets/collectibles", isDirectory: true)
        try FileManager.default.createDirectory(at: macOutput, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: winOutput, withIntermediateDirectories: true)

        let window = NSPanel(
            contentRect: NSRect(x: 160, y: 160, width: 256, height: 256),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = view
        window.orderFrontRegardless()
        defer { window.orderOut(nil); window.contentView = nil; model.stopThemeCycle() }

        view.environment.background = .color(.clear)
        // Slight three-quarter hero angle showcases edges, inner core, and orbital rings cleanly.
        let heroYaw = simd_quatf(angle: 0.42, axis: SIMD3<Float>(0, 1, 0))
        let heroPitch = simd_quatf(angle: -0.34, axis: SIMD3<Float>(1, 0, 0))
        let heroOrientation = simd_normalize(heroPitch * heroYaw)
        view.cube.orientation = heroOrientation

        for theme in CollectibleThemeID.allCases {
            view.setHovered(false)
            model.setActiveCollectiblePresentation(ActiveCollectiblePresentation(theme: theme, awakeningStart: 0))
            view.refreshAppearance()
            view.suspendAnimationUpdates()
            let shell = try #require(view.collectible)
            let sampleTime: Float = switch CollectibleCatalog.spec(for: theme).rarity {
            case .r: 0.35
            case .sr: 0.55
            case .ssr: 0.72
            case .ur: 0.85
            case .sp: 0.40
            }
            try shell.draw(
                theme: theme,
                phase: 1.0,
                time: sampleTime,
                orientation: heroOrientation,
                hovered: false,
                contact: nil
            )
            try await Task.sleep(for: .milliseconds(260))
            let rawImage: NSImage? = await withCheckedContinuation { continuation in
                view.snapshot(saveToHDR: false) { continuation.resume(returning: $0) }
            }
            let cgSnapshot = try #require(rawImage?.cgImage(forProposedRect: nil, context: nil, hints: nil))
            let pngData = try Self.makeVignettedPreviewPNG(from: cgSnapshot, size: 256)
            try pngData.write(to: macOutput.appendingPathComponent("\(theme.rawValue).png"))
            try pngData.write(to: winOutput.appendingPathComponent("\(theme.rawValue).png"))
        }
    }

    private static func makeVignettedPreviewPNG(from source: CGImage, size: Int) throws -> Data {
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: size,
            height: size,
            bitsPerComponent: 8,
            bytesPerRow: size * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            throw CollectibleShaderError.metalUnavailable
        }
        ctx.interpolationQuality = .high
        ctx.setFillColor(red: 17.0 / 255.0, green: 20.0 / 255.0, blue: 31.0 / 255.0, alpha: 1.0)
        ctx.fill(CGRect(x: 0, y: 0, width: size, height: size))
        ctx.draw(source, in: CGRect(x: 0, y: 0, width: size, height: size))

        guard let rawPtr = ctx.data else {
            throw CollectibleShaderError.metalUnavailable
        }
        let pixels = rawPtr.bindMemory(to: UInt8.self, capacity: size * size * 4)
        let half = Float(size) * 0.5
        for y in 0..<size {
            let dy = (Float(y) + 0.5 - half) / half
            for x in 0..<size {
                let dx = (Float(x) + 0.5 - half) / half
                let dist = sqrt(dx * dx + dy * dy)
                let mask: Float
                if dist <= 0.72 {
                    mask = 1.0
                } else if dist >= 0.99 {
                    mask = 0.0
                } else {
                    let t = (dist - 0.72) / (0.99 - 0.72)
                    mask = 1.0 - (t * t * (3.0 - 2.0 * t))
                }
                let idx = (y * size + x) * 4
                pixels[idx] = UInt8(max(0, min(255, Int((Float(pixels[idx]) * mask).rounded()))))
                pixels[idx + 1] = UInt8(max(0, min(255, Int((Float(pixels[idx + 1]) * mask).rounded()))))
                pixels[idx + 2] = UInt8(max(0, min(255, Int((Float(pixels[idx + 2]) * mask).rounded()))))
                pixels[idx + 3] = UInt8(max(0, min(255, Int((Float(pixels[idx + 3]) * mask).rounded()))))
            }
        }

        let composited = try #require(ctx.makeImage())
        let rep = NSBitmapImageRep(cgImage: composited)
        return try #require(rep.representation(using: .png, properties: [:]))
    }

    @Test func failedCollectibleMaterializationReportsOnceAndFallsBackToClassicCube() throws {
        _ = NSApplication.shared
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = ConfigurationStore(url: folder.appendingPathComponent("configuration.json"))
        var config = CubeConfiguration()
        config.autoRotatesWhenIdle = false
        try store.save(config)
        let model = AppModel(store: store)
        let view = CubeView(model: model)
        view.idlePowerSavingEnabled = true

        var factoryAttempts = 0
        var shouldFailFactory = true
        var reportedErrors: [Error] = []
        view.collectibleShellFactory = { sortPass in
            factoryAttempts += 1
            if shouldFailFactory {
                throw CollectibleShaderError.metalUnavailable
            }
            return try CollectibleShell(sortPass: sortPass)
        }
        view.errorReporter = { error in
            reportedErrors.append(error)
        }

        let window = NSPanel(
            contentRect: NSRect(x: 120, y: 120, width: 164, height: 164),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = view
        window.orderFrontRegardless()
        defer { window.orderOut(nil); window.contentView = nil; model.stopThemeCycle() }

        let now = ProcessInfo.processInfo.systemUptime
        let firstPresentation = ActiveCollectiblePresentation(theme: .eventHorizon, awakeningStart: now, isPreview: false)
        model.setActiveCollectiblePresentation(firstPresentation)
        view.refreshAppearance()

        #expect(factoryAttempts == 1)
        #expect(reportedErrors.count == 1)
        #expect(view.collectible == nil)
        #expect(view.appliedCollectiblePresentation == nil)
        #expect(view.failedCollectiblePresentation == firstPresentation)
        #expect(view.alphaValue == 1)
        #expect(view.cube.findEntity(named: "cube-aura")?.isEnabled == true)
        let frontPanel = try #require(view.cube.findEntity(named: "front"))
        #expect(frontPanel.sortPass != .planarUI)
        #expect(!view.requiresContinuousRendering)

        // Repeated animation ticks, appearance refreshes, and materialization checks must NOT retry or spam errors.
        for _ in 0..<25 {
            view.advanceAnimations(deltaTime: 1.0 / 30, reducedMotion: false)
        }
        view.refreshAppearance()
        view.materializeCollectibleIfNeeded()

        #expect(factoryAttempts == 1)
        #expect(reportedErrors.count == 1)
        #expect(view.collectible == nil)
        #expect(view.cube.findEntity(named: "cube-aura")?.isEnabled == true)
        #expect(frontPanel.sortPass != .planarUI)

        // Switching directly to a different presentation attempts materialization once for that new presentation.
        let secondPresentation = ActiveCollectiblePresentation(theme: .astralPrism, awakeningStart: now + 1, isPreview: true)
        model.setActiveCollectiblePresentation(secondPresentation)
        view.refreshAppearance()
        view.advanceAnimations(deltaTime: 1.0 / 30, reducedMotion: false)

        #expect(factoryAttempts == 2)
        #expect(reportedErrors.count == 2)
        #expect(view.failedCollectiblePresentation == secondPresentation)
        #expect(view.cube.findEntity(named: "cube-aura")?.isEnabled == true)

        // Switching back to classic clears the failure guard.
        model.setActiveCollectiblePresentation(nil)
        view.refreshAppearance()
        #expect(view.failedCollectiblePresentation == nil)
        #expect(view.cube.findEntity(named: "cube-aura")?.isEnabled == true)

        // Re-entering a collectible presentation after classic reset retries when factory recovers.
        shouldFailFactory = false
        model.setActiveCollectiblePresentation(firstPresentation)
        view.refreshAppearance()

        #expect(factoryAttempts == 3)
        #expect(reportedErrors.count == 2)
        #expect(view.collectible != nil)
        #expect(view.appliedCollectiblePresentation == firstPresentation)
        #expect(view.failedCollectiblePresentation == nil)
        #expect(view.cube.findEntity(named: "cube-aura")?.isEnabled == false)
        #expect(frontPanel.sortPass == .planarUI)

        // Verify CubeSurfaceView integration also keeps classic fallback visible and un-hidden when materialization fails.
        shouldFailFactory = true
        model.setActiveCollectiblePresentation(nil)
        view.refreshAppearance()
        var surfaceCaptures: [(NSImage?) -> Void] = []
        let surface = CubeSurfaceView(cubeView: view, frameCapture: { surfaceCaptures.append($0) })
        window.contentView = surface
        surface.enableRenderingManagement()
        _ = surface.resumeRendering(forInput: true)

        let thirdPresentation = ActiveCollectiblePresentation(theme: .fusionCore, awakeningStart: now + 2, isPreview: false)
        model.setActiveCollectiblePresentation(thirdPresentation)
        view.refreshAppearance()
        surfaceCaptures.popLast()?(nil)
        for _ in 0..<3 {
            view.advanceAnimations(deltaTime: 1.0 / 30, reducedMotion: false)
        }
        surfaceCaptures.popLast()?(nil)
        _ = surface.resumeRendering(forInput: true)

        #expect(factoryAttempts == 4)
        #expect(reportedErrors.count == 3)
        #expect(view.collectible == nil)
        #expect(view.alphaValue == 1)
        #expect(!surface.hasFrozenFrame)
        #expect(view.cube.findEntity(named: "cube-aura")?.isEnabled == true)
    }

    @Test func nonPowerSavingCollectibleRevealsLiveSurfaceAndAnimatesWithoutHover() throws {
        _ = NSApplication.shared
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = ConfigurationStore(url: folder.appendingPathComponent("configuration.json"))
        var config = CubeConfiguration()
        config.autoRotatesWhenIdle = false
        try store.save(config)

        let model = AppModel(store: store)
        let view = CubeView(model: model)
        var capturedCallbacks: [(NSImage?) -> Void] = []
        let surface = CubeSurfaceView(cubeView: view, frameCapture: { capturedCallbacks.append($0) })
        let window = NSPanel(
            contentRect: NSRect(x: 120, y: 120, width: 164, height: 164),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = surface
        window.orderFrontRegardless()
        defer { window.orderOut(nil); window.contentView = nil; model.stopThemeCycle() }

        surface.enableRenderingManagement()
        // Establish visible desktop surface in headless test (where NSPanel occlusionState starts empty),
        // then simulate idle power-saving frozen frame with mouse away.
        _ = surface.resumeRendering(forInput: true)
        view.idlePowerSavingEnabled = true
        view.setHovered(false)
        let dummyFrozen = NSImage(size: NSSize(width: 16, height: 16))
        surface.retainDockingFrame(dummyFrozen)
        #expect(surface.hasFrozenFrame)

        // Equip a collectible and turn OFF power saving while still NOT hovering.
        model.setActiveCollectiblePresentation(ActiveCollectiblePresentation(theme: .astralPrism, awakeningStart: 0))
        view.refreshAppearance()
        view.idlePowerSavingEnabled = false

        #expect(view.requiresContinuousRendering)
        #expect(!surface.hasFrozenFrame)
        #expect(!surface.rendererDetached)
        #expect(view.alphaValue == 1)
        #expect(view.animationUpdatesRunning)

        let beforeTime = view.collectibleTime
        for _ in 0..<6 {
            view.advanceAnimations(deltaTime: 1.0 / 30.0, reducedMotion: false)
        }
        #expect(view.collectibleTime > beforeTime)
        #expect(view.preferredFramesPerSecond == 15)
        #expect(!view.isPaused)

        view.setHovered(true)
        view.advanceAnimations(deltaTime: 1.0 / 30.0, reducedMotion: false)
        #expect(view.preferredFramesPerSecond == 30)

        view.suspendAnimationUpdates()
        #expect(view.isPaused)
    }

    @Test func expandedFaceThemeStyleCoversAllNineteenThemesAndAnimatedTiers() {
        for spec in CollectibleCatalog.all {
            let style = ExpandedFaceThemeStyle.style(for: spec.id)
            #expect(style.theme == spec.id)
            #expect(style.rarity == spec.rarity)
            #expect(style.isAnimated == (spec.rarity >= .ssr))
            #expect(style.isRainbow == (spec.rarity == .sp))
        }
    }

    private func descendantCount(of node: MetalSceneNode) -> Int {
        node.children.reduce(0) { $0 + 1 + descendantCount(of: $1) }
    }
}
