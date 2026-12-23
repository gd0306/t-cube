import AppKit
import RealityKit
import CubeCore
import simd
import Combine

@MainActor
final class CubeView: ARView {
    let model: AppModel
    let cube = Entity()
    private let anchor = AnchorEntity(world: .zero)
    private let keyLight = DirectionalLight()
    private let fillLight = DirectionalLight()
    private var panels: [CubeFace: ModelEntity] = [:]
    // At most one signature per live face. Materials own the current textures;
    // replacing a face never retains a history of its old images or resources.
    private var faceArtwork: [CubeFace: CubeTheme.FaceArtwork] = [:]
    private var aura: CubeAura!
    private var lightUpdates: (any Cancellable)?
    private var lightElapsed: TimeInterval = 0
    private var keepRenderingUntil: TimeInterval = 0
    var idlePowerSavingEnabled = false {
        didSet {
            if idlePowerSavingEnabled != oldValue {
                requestRendering()
                updateContinuousAnimationActivity()
            }
        }
    }
    var renderingRequested: (() -> Bool)?
    var staticFrameRequested: (() -> Void)?
    var appearanceTransitionRequested: ((@escaping () -> Void) -> Void)?
    var presentationTransitionActive = false
    nonisolated(unsafe) private var continuousAnimationActivity: NSObjectProtocol?
    private var preparedFrames = 0
    private var framePrepared: (() -> Void)?
    private(set) var appliedAppearance: CubeAppearance?
    private(set) var collectible: CollectibleShell?
    private(set) var appliedCollectiblePresentation: ActiveCollectiblePresentation?
    private(set) var failedCollectiblePresentation: ActiveCollectiblePresentation?
    private(set) var collectibleTime: Float = 0
    private(set) var collectibleContact: SIMD3<Float>?
    private let collectibleSortGroup = ModelSortGroup(depthPass: .postPass)
    private var surfaceManagedVisible: Bool?
    var collectibleShellFactory: (ModelSortGroup) throws -> CollectibleShell = { try CollectibleShell(sortGroup: $0) }
    var errorReporter: ((Error) -> Void)?

    func afterPreparedFrames(_ completion: @escaping () -> Void) {
        preparedFrames = 2
        framePrepared = completion
    }

    private var effectiveActiveCollectiblePresentation: ActiveCollectiblePresentation? {
        guard let presentation = model.activeCollectiblePresentation,
              failedCollectiblePresentation != presentation else {
            return nil
        }
        return presentation
    }

    private var currentRenderingMode: CubeRenderingMode {
        let reducedMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        let activePresentation = effectiveActiveCollectiblePresentation
        let awakening = activePresentation?.isAwakening(
            at: ProcessInfo.processInfo.systemUptime,
            reducedMotion: reducedMotion
        ) ?? false
        let collectibleContinuous = activePresentation != nil && !idlePowerSavingEnabled
        let slimeRunning = activePresentation == nil && slimeEnabled && slime.isActive
        return CubeRenderingPolicy.mode(visible: window?.isVisible == true, hovered: isHovered,
            interacting: leftTracker.origin != nil || rightTracker.origin != nil || voiceHold.phase != .idle,
            autoRotates: model.configuration.autoRotatesWhenIdle && !idlePowerSavingEnabled,
            slimeActive: slimeRunning || awakening,
            reducedMotion: reducedMotion,
            collectibleContinuous: collectibleContinuous)
    }

    var requiresContinuousRendering: Bool {
        currentRenderingMode != .suspended
    }
    private(set) var animationUpdatesRunning = false

    private func updateContinuousAnimationActivity(interactive: Bool? = nil) {
        // Hold the high-priority user-initiated activity assertion only during active interaction,
        // hover, or awakening; allow macOS to schedule passive idle rotation onto efficiency cores.
        let shouldHoldActivity = animationUpdatesRunning && (interactive ?? (currentRenderingMode == .interactive))
        if shouldHoldActivity {
            if continuousAnimationActivity == nil {
                continuousAnimationActivity = ProcessInfo.processInfo.beginActivity(
                    options: .userInitiatedAllowingIdleSystemSleep,
                    reason: "T-Cube interactive desktop cube animation"
                )
            }
        } else if let activity = continuousAnimationActivity {
            ProcessInfo.processInfo.endActivity(activity)
            continuousAnimationActivity = nil
        }
    }

    func resumeAnimationUpdates() {
        keepRenderingUntil = ProcessInfo.processInfo.systemUptime + 0.65
        if lightUpdates == nil {
            lightElapsed = 0
            animationUpdatesRunning = true
            lightUpdates = scene.subscribe(to: SceneEvents.Update.self) { [weak self] event in
                MainActor.assumeIsolated {
                    self?.advanceAnimations(deltaTime: event.deltaTime, reducedMotion: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
                }
            }
        }
        updateContinuousAnimationActivity()
    }

    func suspendAnimationUpdates() {
        lightUpdates?.cancel()
        lightUpdates = nil
        preparedFrames = 0
        framePrepared = nil
        lightElapsed = 0
        animationUpdatesRunning = false
        updateContinuousAnimationActivity()
    }

    deinit {
        if let activity = continuousAnimationActivity {
            ProcessInfo.processInfo.endActivity(activity)
        }
    }

    private func requestRendering() {
        guard renderingRequested?() != false else { suspendAnimationUpdates(); return }
        resumeAnimationUpdates()
    }
    private var leftTracker = PointerDragTracker()
    private var leftMoveOnly = false
    private var voiceHold = VoiceHoldGesture()
    private var voiceHoldTimerTask: Task<Void, Never>?
    var voiceHoldDuration: TimeInterval = 0.42 {
        didSet { voiceHold = VoiceHoldGesture(holdDuration: voiceHoldDuration) }
    }
    var voiceHoldEnabledProvider: () -> Bool = { false }
    var voiceHoldStarted: (() -> Void)?
    var voiceHoldEnded: (() -> Void)?
    var voiceHoldCancelled: (() -> Void)?
    private var rightTracker = PointerDragTracker()
    private var rightDragOrientation = simd_quatf(real: 1, imag: .zero)
    private var idleRotation = CubeIdleRotation()
    private var slime = SlimeMotion()
    private var slimeEnabled = false
    private var slimePointer: NSPoint?
    private var slimePointerNeedsUpdate = false
    private var slimePointerFrame = NSRect.zero
    private var slimePointerOrientation: simd_quatf?
    private var panelOrigin = NSPoint.zero
    private(set) var isHovered = false
    private static let curvedIconMesh: MeshResource? = {
        let geometry = CurvedFaceGeometry()
        var descriptor = MeshDescriptor(name: "curved-launcher-icons")
        descriptor.positions = .init(geometry.positions)
        descriptor.normals = .init(geometry.normals)
        descriptor.textureCoordinates = .init(geometry.textureCoordinates)
        descriptor.primitives = .triangles(geometry.indices)
        return try? MeshResource.generate(from: [descriptor])
    }()
    var editRequested: (() -> Void)?
    var faceRequested: ((CubeFace, NSRect) -> Void)?
    var launchRequested: ((Int, CubeFace) -> Void)?
    var interactionChanged: ((Bool) -> Void)?
    var positionCommitted: ((NSRect) -> Void)?

    init(model: AppModel) {
        self.model = model
        super.init(frame: NSRect(origin: .zero, size: CubeTheme.windowSize))
        environment.background = .color(.clear)
        environment.reverb = .noReverb
        wantsLayer = true
        layer?.isOpaque = false
        scene.addAnchor(anchor)
        let camera = PerspectiveCamera()
        camera.camera.fieldOfViewInDegrees = 32
        camera.position = [0, 0, 3.45]
        anchor.addChild(camera)
        keyLight.light.intensity = 1600
        keyLight.look(at: .zero, from: [-2, 4, 4], relativeTo: nil)
        anchor.addChild(keyLight)
        fillLight.light.intensity = 450
        fillLight.look(at: .zero, from: [3, -2, 1], relativeTo: nil)
        anchor.addChild(fillLight)
        anchor.addChild(cube)
        cube.orientation = CubeRotation.snapped(to: .front)
        let collider = Entity()
        collider.name = "body"
        collider.components.set(CollisionComponent(shapes: [.generateBox(size: SIMD3<Float>(repeating: 1))]))
        cube.addChild(collider)
        aura = CubeAura(parent: cube, appearance: model.displayedAppearance)
        if let mesh = Self.curvedIconMesh {
            for face in CubeFace.allCases {
                let panel = ModelEntity(mesh: mesh)
                panel.name = face.rawValue
                panel.orientation = face.orientation
                panels[face] = panel
                cube.addChild(panel)
            }
        }
        refreshTextures()
        registerForDraggedTypes([.fileURL])
        setAccessibilityLabel("T-Cube 透明立方体")
        resumeAnimationUpdates()
    }

    @available(*, unavailable)
    required init(frame frameRect: NSRect) { fatalError("Use init(model:)") }
    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("Use init(model:)") }
    override var acceptsFirstResponder: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard surfaceManagedVisible == nil else { return }
        if window == nil {
            disposeCollectible(clearingFailure: false)
        } else if window?.isVisible == true {
            materializeCollectibleIfNeeded()
        }
    }

    private var canMaterializeCollectible: Bool {
        if let surfaceManagedVisible {
            return surfaceManagedVisible
        }
        return window?.isVisible == true
    }

    func setSurfaceVisibleForCollectible(_ visible: Bool, materializeIfNeeded: Bool) {
        surfaceManagedVisible = visible
        if !visible {
            disposeCollectible(clearingFailure: false)
        } else if materializeIfNeeded {
            materializeCollectibleIfNeeded()
        }
    }

    func materializeCollectibleIfNeeded() {
        guard canMaterializeCollectible,
              let presentation = effectiveActiveCollectiblePresentation else { return }
        if collectible == nil || appliedCollectiblePresentation != presentation {
            materializeCollectible(presentation)
        }
    }

    func refreshTextures() {
        requestRendering()
        refreshAppearance()
        setAccessibilityHelp(model.configuration.expandsFacesOnClick
            ? "悬停显示入口；滚动旋转；左键拖动位置；右键拖动旋转；单击面展开入口；右键单击设置。"
            : "悬停显示入口；滚动旋转；左键拖动位置；右键拖动旋转；单击图标直接打开；右键单击设置。")
        for (ordinal, face) in CubeFace.allCases.enumerated() {
            let group = model.configuration.group(for: face)
            let artwork = CubeTheme.FaceArtwork(group: group, websiteIconRevision: WebsiteIconCache.shared.revision)
            guard faceArtwork[face] != artwork, let panel = panels[face] else { continue }
            do {
                var material = UnlitMaterial(applyPostProcessToneMap: false)
                if artwork.isEmpty {
                    material.color = .init(tint: .clear)
                } else {
                    guard let image = CubeTheme.faceImage(group: group, ordinal: ordinal,
                                                         appearance: model.configuration.appearance) else { continue }
                    let texture = try TextureResource(image: image, options: .init(semantic: .color))
                    material.color = .init(tint: .white, texture: .init(texture))
                }
                material.blending = .transparent(opacity: .init(floatLiteral: 1))
                material.faceCulling = .back
                material.writesDepth = false
                material.readsDepth = collectible == nil
                panel.model?.materials = [material]
                panel.components.set(OpacityComponent(opacity: isHovered ? 1 : 0))
                faceArtwork[face] = artwork
            } catch { model.report(error) }
        }
    }

    private func reportError(_ error: Error) {
        if let errorReporter {
            errorReporter(error)
        } else {
            model.report(error)
        }
    }

    private func appearanceUpdateState(
        for appearance: CubeAppearance,
        presentation: ActiveCollectiblePresentation?
    ) -> (effectivePresentation: ActiveCollectiblePresentation?, appearanceChanged: Bool, needsUpdate: Bool) {
        let effectivePresentation = (presentation != nil && presentation == failedCollectiblePresentation) ? nil : presentation
        // Keep cycling in the model, but leave hidden glass textures and the frozen frame alone.
        let appearanceChanged = (effectivePresentation == nil || appliedAppearance == nil) && appearance != appliedAppearance
        let collectibleChanged = effectivePresentation != appliedCollectiblePresentation
        let needsMaterialize = effectivePresentation != nil && collectible == nil && canMaterializeCollectible
        let needsDispose = (presentation == nil && (collectible != nil || appliedCollectiblePresentation != nil || failedCollectiblePresentation != nil))
            || (effectivePresentation == nil && (collectible != nil || appliedCollectiblePresentation != nil))
        return (effectivePresentation, appearanceChanged, appearanceChanged || collectibleChanged || needsMaterialize || needsDispose)
    }

    func refreshAppearance() {
        let update = appearanceUpdateState(for: model.displayedAppearance, presentation: model.activeCollectiblePresentation)
        guard update.needsUpdate else { return }
        // A hidden surface can defer this request across many theme ticks, including
        // a wrap back to the already-applied theme. Resolve the latest value on reveal.
        let apply = { [weak self] in
            guard let self else { return }
            self.applyAppearance(self.model.displayedAppearance, presentation: self.model.activeCollectiblePresentation)
        }
        // Live collectible switches apply directly without a static snapshot crossfade (prevents brief dimming).
        // Hidden/occluded surfaces and classic-theme switches still route through `appearanceTransitionRequested`.
        let useStaticTransition = appliedAppearance != nil
            && (update.effectivePresentation == nil || !canMaterializeCollectible)
        if useStaticTransition, let appearanceTransitionRequested {
            appearanceTransitionRequested { apply() }
        } else { apply() }
    }

    private func applyAppearance(_ appearance: CubeAppearance, presentation: ActiveCollectiblePresentation?) {
        let update = appearanceUpdateState(for: appearance, presentation: presentation)
        guard update.needsUpdate else { return }
        if update.appearanceChanged { applyClassicAppearance(appearance) }
        if let effectivePresentation = update.effectivePresentation {
            if canMaterializeCollectible {
                materializeCollectible(effectivePresentation)
            }
        } else {
            disposeCollectible(clearingFailure: presentation == nil)
        }
        requestRendering()
        updateContinuousAnimationActivity()
    }

    private func applyClassicAppearance(_ appearance: CubeAppearance) {
        appliedAppearance = appearance
        let enabled = appearance.material == .slime
        if enabled != slimeEnabled {
            slime = SlimeMotion()
            slimeEnabled = enabled
            slimePointerNeedsUpdate = true
        }
        aura.update(appearance: appearance)
    }

    private func materializeCollectible(_ presentation: ActiveCollectiblePresentation) {
        guard failedCollectiblePresentation != presentation else { return }
        failedCollectiblePresentation = nil
        if collectible == nil {
            do {
                let shell = try collectibleShellFactory(collectibleSortGroup)
                cube.addChild(shell.entity)
                collectible = shell
            } catch {
                failedCollectiblePresentation = presentation
                disposeCollectible(clearingFailure: false, restoreClassic: true)
                reportError(error)
                return
            }
        }
        let previous = appliedCollectiblePresentation
        appliedCollectiblePresentation = presentation
        if previous != presentation {
            collectibleTime = 0
            slimePointerNeedsUpdate = true
        }
        if presentation.theme != .arcOverdrive {
            collectibleContact = nil
        }
        cube.findEntity(named: "cube-aura")?.isEnabled = false
        keyLight.isEnabled = false
        fillLight.isEnabled = false
        setPanelsCollectibleOrdering(enabled: true)
        drawCollectibleFrame(
            at: ProcessInfo.processInfo.systemUptime,
            reducedMotion: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        )
    }

    private func disposeCollectible(clearingFailure: Bool = true, restoreClassic: Bool = false) {
        let hadCollectible = collectible != nil || appliedCollectiblePresentation != nil
        collectible?.entity.removeFromParent()
        collectible = nil
        appliedCollectiblePresentation = nil
        collectibleTime = 0
        collectibleContact = nil
        if clearingFailure {
            failedCollectiblePresentation = nil
        }
        if hadCollectible || restoreClassic {
            // A failed Metal setup or draw can expose glass without an appearance callback.
            if failedCollectiblePresentation != nil, appliedAppearance != model.displayedAppearance {
                applyClassicAppearance(model.displayedAppearance)
            }
            cube.findEntity(named: "cube-aura")?.isEnabled = true
            keyLight.isEnabled = true
            fillLight.isEnabled = true
            setPanelsCollectibleOrdering(enabled: false)
        }
    }

    private func setPanelsCollectibleOrdering(enabled: Bool) {
        for panel in panels.values {
            if enabled {
                panel.components.set(ModelSortGroupComponent(group: .planarUIAlwaysInFront, order: 0))
            } else {
                panel.components.remove(ModelSortGroupComponent.self)
            }
            if var material = panel.model?.materials.first as? UnlitMaterial {
                material.readsDepth = !enabled
                panel.model?.materials = [material]
            }
        }
    }

    private func drawCollectibleFrame(at now: TimeInterval, reducedMotion: Bool) {
        guard let collectible, let presentation = appliedCollectiblePresentation ?? effectiveActiveCollectiblePresentation else { return }
        let phase = presentation.phase(at: now, reducedMotion: reducedMotion)
        let effectiveTime: Float = reducedMotion ? 0 : collectibleTime
        do {
            try collectible.draw(
                theme: presentation.theme,
                phase: phase,
                time: effectiveTime,
                orientation: cube.orientation,
                hovered: isHovered,
                contact: presentation.theme == .arcOverdrive ? collectibleContact : nil
            )
        } catch {
            failedCollectiblePresentation = presentation
            disposeCollectible(clearingFailure: false)
            reportError(error)
        }
    }

    func advanceAnimations(deltaTime: TimeInterval, reducedMotion: Bool) {
        guard window?.isVisible == true else { lightElapsed = 0; return }
        guard deltaTime.isFinite, deltaTime > 0 else { return }
        lightElapsed += min(deltaTime, 0.1)
        let now = ProcessInfo.processInfo.systemUptime
        let rawPresentation = model.activeCollectiblePresentation
        if let rawPresentation {
            if collectible == nil, canMaterializeCollectible, failedCollectiblePresentation != rawPresentation {
                materializeCollectible(rawPresentation)
            }
        } else if collectible != nil || appliedCollectiblePresentation != nil || failedCollectiblePresentation != nil {
            disposeCollectible()
        }
        let activePresentation = effectiveActiveCollectiblePresentation
        let awakening = activePresentation?.isAwakening(at: now, reducedMotion: reducedMotion) ?? false
        let collectibleContinuous = activePresentation != nil && !idlePowerSavingEnabled
        let mode = CubeRenderingPolicy.mode(visible: true, hovered: isHovered,
            interacting: leftTracker.origin != nil || rightTracker.origin != nil || voiceHold.phase != .idle,
            autoRotates: model.configuration.autoRotatesWhenIdle && !idlePowerSavingEnabled,
            slimeActive: (activePresentation == nil && slimeEnabled && slime.isActive) || awakening,
            reducedMotion: reducedMotion,
            collectibleContinuous: collectibleContinuous)
        if mode == .suspended, preparedFrames == 0, !presentationTransitionActive, now >= keepRenderingUntil,
           let staticFrameRequested {
            if let collectible {
                // Freeze smoothly in-place at the current `collectibleTime` instead of snapping back to 0.
                let hadContact = collectibleContact != nil
                let previousSubmissions = collectible.submissions
                collectibleContact = nil
                drawCollectibleFrame(at: now, reducedMotion: reducedMotion)
                if hadContact || collectible.submissions != previousSubmissions {
                    preparedFrames = 2
                    lightElapsed = 0
                    return
                }
            }
            staticFrameRequested()
            return
        }
        updateContinuousAnimationActivity(interactive: mode == .interactive)
        let interval = mode == .suspended ? 1.0 / 30 : mode.animationInterval
        guard lightElapsed >= interval else { return }
        let paused = presentationTransitionActive || isHovered || leftTracker.origin != nil || rightTracker.origin != nil ||
            !model.configuration.autoRotatesWhenIdle || (idlePowerSavingEnabled && !isHovered) || reducedMotion
        cube.orientation = idleRotation.advance(from: cube.orientation, deltaTime: lightElapsed, paused: paused)
        if collectible != nil, activePresentation != nil {
            let interacting = leftTracker.origin != nil || rightTracker.origin != nil
            let collectibleActive = !reducedMotion && (isHovered || interacting || awakening || !idlePowerSavingEnabled)
            if collectibleActive {
                if !presentationTransitionActive {
                    collectibleTime += Float(lightElapsed)
                }
                if !reducedMotion && !presentationTransitionActive && activePresentation?.theme == .arcOverdrive {
                    refreshSurfaceContact()
                } else {
                    collectibleContact = nil
                }
            } else {
                collectibleContact = nil
            }
            drawCollectibleFrame(at: now, reducedMotion: reducedMotion)
        } else {
            aura.advance(deltaTime: presentationTransitionActive ? 0 : lightElapsed, hovered: isHovered, reducedMotion: reducedMotion)
            if slimeEnabled && !presentationTransitionActive {
                if reducedMotion { slimePointerNeedsUpdate = true }
                else { refreshSurfaceContact() }
                let previous = slime.deformation
                slime.advance(deltaTime: lightElapsed, reducedMotion: reducedMotion)
                if previous != slime.deformation { aura.deform(slime.deformation) }
            }
        }
        lightElapsed = 0
        if preparedFrames > 0 {
            preparedFrames -= 1
            if preparedFrames == 0 {
                let completion = framePrepared
                framePrepared = nil
                completion?()
            }
        }
    }

    func setHovered(_ hovered: Bool) {
        guard hovered != isHovered else { return }
        requestRendering()
        isHovered = hovered
        if !hovered { updateSlimePointer(atWindowPoint: nil) }
        for panel in panels.values { panel.components.set(OpacityComponent(opacity: hovered ? 1 : 0)) }
        if collectible != nil {
            drawCollectibleFrame(
                at: ProcessInfo.processInfo.systemUptime,
                reducedMotion: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
            )
        }
    }

    func updateSlimePointer(atWindowPoint point: NSPoint?) {
        let activePresentation = appliedCollectiblePresentation ?? effectiveActiveCollectiblePresentation
        let usesArcContact = activePresentation?.theme == .arcOverdrive
        if usesArcContact || (activePresentation == nil && slimeEnabled) {
            requestRendering()
        }
        guard let point, let window, isHovered, leftTracker.origin == nil, rightTracker.origin == nil else {
            slimePointer = nil
            slime.setContact(nil)
            collectibleContact = nil
            return
        }
        slimePointer = window.convertPoint(toScreen: point)
        slimePointerNeedsUpdate = true
    }

    private func refreshSurfaceContact() {
        guard let point = slimePointer, let window,
              slimePointerNeedsUpdate || slimePointerFrame != window.frame || slimePointerOrientation != cube.orientation else { return }
        slimePointerNeedsUpdate = false
        slimePointerFrame = window.frame
        slimePointerOrientation = cube.orientation
        // Reproject a stationary pointer after wheel rotation, Control resizing,
        // or a scale change. Coalesce high-frequency input to the render cadence.
        let local = convert(window.convertPoint(fromScreen: point), from: nil)
        guard bounds.contains(local), let ray = ray(through: local) else {
            slime.setContact(nil)
            collectibleContact = nil
            return
        }
        let surface = CubeFacePicking.surfacePoint(origin: cube.convert(position: ray.origin, from: nil),
                                                     direction: cube.convert(direction: ray.direction, from: nil))
        if appliedCollectiblePresentation?.theme == .arcOverdrive {
            collectibleContact = surface
            slime.setContact(nil)
        } else {
            collectibleContact = nil
            slime.setContact(surface)
        }
    }

    func containsCube(atWindowPoint point: NSPoint) -> Bool {
        if leftTracker.origin != nil || rightTracker.origin != nil { return true }
        let local = convert(point, from: nil)
        return bounds.contains(local) && !hitTest(local, query: .nearest).isEmpty
    }

    private func pointer(_ event: NSEvent) -> SIMD2<Float> {
        let point = window?.convertPoint(toScreen: event.locationInWindow) ?? event.locationInWindow
        return [Float(point.x), Float(point.y)]
    }

    override func mouseDown(with event: NSEvent) {
        let point = window?.convertPoint(toScreen: event.locationInWindow) ?? event.locationInWindow
        beginPrimaryDrag(atScreenPoint: point)
    }

    func presentFace(_ face: CubeFace) {
        model.selectedFace = face
        cube.orientation = CubeRotation.snapped(to: face)
        requestRendering()
    }

    func beginPrimaryDrag(atScreenPoint point: NSPoint, moveOnly: Bool = false) {
        guard rightTracker.origin == nil else { return }
        if voiceHold.phase != .idle {
            voiceHoldTimerTask?.cancel()
            voiceHoldTimerTask = nil
            if voiceHold.cancel() { voiceHoldCancelled?() }
        }
        requestRendering()
        updateSlimePointer(atWindowPoint: nil)
        leftMoveOnly = moveOnly
        let simdPoint: SIMD2<Float> = [Float(point.x), Float(point.y)]
        leftTracker.start(at: simdPoint)
        panelOrigin = window?.frame.origin ?? .zero
        interactionChanged?(true)

        voiceHoldTimerTask?.cancel()
        voiceHoldTimerTask = nil
        if let token = voiceHold.beginPress(at: simdPoint, enabled: !moveOnly && voiceHoldEnabledProvider()) {
            let delay = voiceHold.holdDuration
            voiceHoldTimerTask = Task { [weak self] in
                do { try await Task.sleep(for: .milliseconds(Int((delay * 1000).rounded()))) }
                catch { return }
                guard let self, !Task.isCancelled else { return }
                if self.voiceHold.activateIfArmed(generation: token) {
                    self.leftTracker = PointerDragTracker()
                    self.voiceHoldStarted?()
                }
            }
        }
    }
    override func mouseDragged(with event: NSEvent) {
        let p = pointer(event)
        if voiceHold.phase == .active { return }
        if voiceHold.pointerMoved(to: p) {
            voiceHoldTimerTask?.cancel()
            voiceHoldTimerTask = nil
        }
        guard leftTracker.update(to: p) else { return }
        window?.setFrameOrigin(NSPoint(x: panelOrigin.x + CGFloat(leftTracker.translation.x), y: panelOrigin.y + CGFloat(leftTracker.translation.y)))
        NSCursor.closedHand.set()
    }
    override func mouseUp(with event: NSEvent) {
        voiceHoldTimerTask?.cancel()
        voiceHoldTimerTask = nil
        if voiceHold.endPress() {
            leftTracker = PointerDragTracker()
            leftMoveOnly = false
            NSCursor.arrow.set()
            interactionChanged?(false)
            voiceHoldEnded?()
            return
        }
        guard leftTracker.origin != nil else { return }
        defer { leftMoveOnly = false; interactionChanged?(false) }
        let outcome = leftTracker.end(at: pointer(event))
        if outcome == .drag {
            finishMove(translation: leftTracker.translation)
            return
        }
        guard outcome == .click, !leftMoveOnly else { return }
        let point = convert(event.locationInWindow, from: nil)
        guard let ray = ray(through: point) else { return }
        let origin = cube.convert(position: ray.origin, from: nil)
        let direction = cube.convert(direction: ray.direction, from: nil)
        if model.configuration.expandsFacesOnClick {
            guard let face = CubeFacePicking.face(origin: origin, direction: direction) else { return }
            model.selectedFace = face
            faceRequested?(face, NSRect(x: point.x - 1, y: point.y - 1, width: 2, height: 2))
        } else {
            guard isHovered, let hit = CubeFacePicking.icon(origin: origin, direction: direction, configuration: model.configuration),
                  model.configuration.group(for: hit.face).slots[hit.slot] != nil else { return }
            model.selectedFace = hit.face
            launchRequested?(hit.slot, hit.face)
        }
    }

    func hoveredItemTitle(atWindowPoint point: NSPoint) -> String? {
        guard let ray = ray(through: convert(point, from: nil)),
              let hit = CubeFacePicking.icon(origin: cube.convert(position: ray.origin, from: nil),
                  direction: cube.convert(direction: ray.direction, from: nil), configuration: model.configuration),
              let item = model.configuration.group(for: hit.face).slots[hit.slot] else { return nil }
        return item.name
    }

    func websiteTitle(atWindowPoint point: NSPoint) -> String? {
        guard let ray = ray(through: convert(point, from: nil)),
              let hit = CubeFacePicking.icon(origin: cube.convert(position: ray.origin, from: nil),
                  direction: cube.convert(direction: ray.direction, from: nil), configuration: model.configuration),
              let item = model.configuration.group(for: hit.face).slots[hit.slot], item.kind == .website else { return nil }
        return item.name
    }

    var currentFaceLabel: String {
        let face = CubeRotation.nearestFace(to: cube.orientation)
        let groupName = model.configuration.group(for: face).name
        return "\(groupName)（\(face.displayName)）"
    }

    private func finishMove(translation: SIMD2<Float>) {
        guard let window else { return }
        let origin = NSPoint(x: panelOrigin.x + CGFloat(translation.x), y: panelOrigin.y + CGFloat(translation.y))
        let clamped = WindowPlacement.clamp(origin, size: window.frame.size, screens: NSScreen.screens.map(\.visibleFrame))
        window.setFrameOrigin(clamped)
        if let positionCommitted { positionCommitted(window.frame) }
        else { model.savePosition(clamped) }
        NSCursor.arrow.set()
    }

    func cancelRightDrag() {
        guard rightTracker.origin != nil else { return }
        defer { interactionChanged?(false) }
        rightTracker = PointerDragTracker()
        NSCursor.arrow.set()
    }

    func cancelPrimaryDrag() {
        voiceHoldTimerTask?.cancel()
        voiceHoldTimerTask = nil
        let hadActiveVoice = voiceHold.cancel()
        if hadActiveVoice {
            leftTracker = PointerDragTracker()
            leftMoveOnly = false
            NSCursor.arrow.set()
            interactionChanged?(false)
            voiceHoldCancelled?()
            return
        }
        guard leftTracker.origin != nil else { return }
        if leftTracker.isDragging { finishMove(translation: leftTracker.translation) }
        leftTracker = PointerDragTracker()
        leftMoveOnly = false
        NSCursor.arrow.set()
        interactionChanged?(false)
    }

    override func rightMouseDown(with event: NSEvent) {
        let point = window?.convertPoint(toScreen: event.locationInWindow) ?? event.locationInWindow
        beginSecondaryDrag(atScreenPoint: point)
    }

    func beginSecondaryDrag(atScreenPoint point: NSPoint) {
        guard leftTracker.origin == nil else { return }
        requestRendering()
        updateSlimePointer(atWindowPoint: nil)
        rightTracker.start(at: [Float(point.x), Float(point.y)])
        rightDragOrientation = cube.orientation
        interactionChanged?(true)
    }
    override func rightMouseDragged(with event: NSEvent) {
        guard rightTracker.update(to: pointer(event)) else { return }
        applyRightDragRotation()
        NSCursor.closedHand.set()
    }
    override func rightMouseUp(with event: NSEvent) {
        guard rightTracker.origin != nil else { return }
        defer { NSCursor.arrow.set(); interactionChanged?(false) }
        let outcome = rightTracker.end(at: pointer(event))
        switch outcome {
        case .drag:
            applyRightDragRotation()
        case .click: editRequested?()
        case .none: break
        }
    }

    private func applyRightDragRotation() {
        cube.orientation = CubeRotation.dragged(from: rightDragOrientation, translation: rightTracker.translation)
        model.selectedFace = CubeScrollMotion.targetFace(for: cube.orientation)
    }

    override func scrollWheel(with event: NSEvent) {
        guard leftTracker.origin == nil, rightTracker.origin == nil, event.momentumPhase.isEmpty else { return }
        var delta = SIMD2<Float>(Float(event.scrollingDeltaX), Float(event.scrollingDeltaY))
        if !event.hasPreciseScrollingDeltas, event.modifierFlags.contains(.shift) { delta = [delta.y, 0] }
        rotate(with: delta, precise: event.hasPreciseScrollingDeltas, inverted: event.isDirectionInvertedFromDevice)
    }

    func rotate(with delta: SIMD2<Float>, precise: Bool, inverted: Bool) {
        guard delta != .zero else { return }
        requestRendering()
        let rotation = CubeScrollMotion.rotated(from: cube.orientation, delta: delta, precise: precise, inverted: inverted)
        cube.orientation = rotation
        model.selectedFace = CubeScrollMotion.targetFace(for: rotation)
    }

    override func draggingEntered(_ sender: any NSDraggingInfo) -> NSDragOperation {
        guard leftTracker.origin == nil, rightTracker.origin == nil else { return [] }
        return sender.draggingPasteboard.canReadObject(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) ? .copy : []
    }
    override func prepareForDragOperation(_ sender: any NSDraggingInfo) -> Bool { leftTracker.origin == nil && rightTracker.origin == nil }
    override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool {
        guard let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty else { return false }
        let face = CubeRotation.nearestFace(to: cube.orientation)
        Task { @MainActor [weak self] in self?.model.add(urls, to: face) }
        return true
    }
}
