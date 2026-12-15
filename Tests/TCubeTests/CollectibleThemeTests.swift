import AppKit
import CubeCore
import RealityKit
import Testing
import simd
@testable import TCube

@MainActor
@Suite(.serialized)
struct CollectibleThemeTests {
    @Test func allFiveTiersStayWithinViewportEnvelope() throws {
        let shell = try CollectibleShell()
        let front = CubeRotation.snapped(to: .front)

        #expect(CollectibleShell.maxEnvelopeRadius <= 0.92)
        #expect(CollectibleShell.atlasFaces == [.front, .right, .back, .left, .top, .bottom])
        #expect(shell.entity.children.count == 6)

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

            switch theme {
            case .quantumFrost:
                #expect(!outerHalo.isEnabled)
                #expect(!innerCore.isEnabled)
                #expect(!orbitalRings.isEnabled)
                #expect(!floatingWings.isEnabled)
                #expect(!floatingParticles.isEnabled)
            case .fusionCore:
                #expect(!outerHalo.isEnabled)
                #expect(innerCore.isEnabled)
                #expect(shell.entity.findEntity(named: "fusion-octahedron")?.isEnabled == true)
                #expect(!orbitalRings.isEnabled)
                #expect(!floatingWings.isEnabled)
                #expect(!floatingParticles.isEnabled)
            case .arcOverdrive:
                #expect(outerHalo.isEnabled)
                #expect(innerCore.isEnabled)
                #expect(shell.entity.findEntity(named: "arc-plasma-core")?.isEnabled == true)
                #expect(orbitalRings.isEnabled)
                #expect(shell.entity.findEntity(named: "ring-primary")?.isEnabled == true)
                #expect(shell.entity.findEntity(named: "ring-secondary")?.isEnabled == false)
                #expect(!floatingWings.isEnabled)
                #expect(floatingParticles.isEnabled)
                #expect(shell.entity.findEntity(named: "particles-ssr")?.isEnabled == true)
            case .astralPrism:
                #expect(outerHalo.isEnabled)
                #expect(innerCore.isEnabled)
                #expect(shell.entity.findEntity(named: "prism-polyhedron")?.isEnabled == true)
                #expect(orbitalRings.isEnabled)
                #expect(shell.entity.findEntity(named: "ring-primary")?.isEnabled == true)
                #expect(shell.entity.findEntity(named: "ring-secondary")?.isEnabled == true)
                #expect(!floatingWings.isEnabled)
                #expect(floatingParticles.isEnabled)
                #expect(shell.entity.findEntity(named: "particles-ur")?.isEnabled == true)
            case .eventHorizon:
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
        #expect(frontPanel.components[OpacityComponent.self]?.opacity == 1)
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
        view.collectibleShellFactory = { sortGroup in
            factoryAttempts += 1
            if shouldFailFactory {
                throw CollectibleShaderError.metalUnavailable
            }
            return try CollectibleShell(sortGroup: sortGroup)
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
        #expect(frontPanel.components[ModelSortGroupComponent.self] == nil)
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
        #expect(frontPanel.components[ModelSortGroupComponent.self] == nil)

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
        #expect(frontPanel.components[ModelSortGroupComponent.self] != nil)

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

    private func descendantCount(of entity: Entity) -> Int {
        entity.children.reduce(0) { $0 + 1 + descendantCount(of: $1) }
    }
}
