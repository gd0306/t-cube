import AppKit
import CubeCore
import Metal
import MetalKit
import simd

@MainActor
final class CubeView: MTKView, MTKViewDelegate {
    struct RenderEnvironment {
        enum Background {
            case color(NSColor)
        }
        var background: Background = .color(.clear)
        var studioLightBoost: Float = 0

        var clearNSColor: NSColor {
            switch background {
            case .color(let color): color
            }
        }
    }

    let model: AppModel
    let sceneRoot = MetalSceneNode(name: "scene-root")
    let cube = MetalSceneNode(name: "cube")
    var environment = RenderEnvironment()
    private let camera = MetalCamera(position: [0, 0, 3.45], fovYDegrees: 32)
    private var panels: [CubeFace: MetalSceneNode] = [:]
    // At most one signature per live face. Materials own the current textures;
    // replacing a face never retains a history of its old images or resources.
    private var faceArtwork: [CubeFace: CubeTheme.FaceArtwork] = [:]
    private var aura: CubeAura!
    private var lightElapsed: TimeInterval = 0
    private var lastRenderTimestamp: TimeInterval?
    private var keepRenderingUntil: TimeInterval = 0
    var idlePowerSavingEnabled = false {
        didSet {
            if idlePowerSavingEnabled != oldValue {
                requestRendering()
                syncDisplayLinkCadence()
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
    var errorReporter: ((Error) -> Void)?

    func afterPreparedFrames(_ completion: @escaping () -> Void) {
        preparedFrames = 2
        framePrepared = completion
        syncDisplayLinkCadence()
    }

    private var currentRenderingMode: CubeRenderingMode {
        let reducedMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        let slimeRunning = slimeEnabled && slime.isActive
        return CubeRenderingPolicy.mode(visible: window?.isVisible == true, hovered: isHovered,
            interacting: leftTracker.origin != nil || rightTracker.origin != nil || voiceHold.phase != .idle,
            autoRotates: model.configuration.autoRotatesWhenIdle && !idlePowerSavingEnabled,
            slimeActive: slimeRunning,
            reducedMotion: reducedMotion,
            extensionContinuous: model.hasExtensionLayer && !idlePowerSavingEnabled)
    }

    var requiresContinuousRendering: Bool {
        currentRenderingMode != .suspended
    }
    private(set) var animationUpdatesRunning = false

    private func updateContinuousAnimationActivity(interactive: Bool? = nil) {
        // Hold the high-priority user-initiated activity assertion only during active interaction,
        // hover; allow macOS to schedule passive idle rotation onto efficiency cores.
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

    private func syncDisplayLinkCadence(mode overrideMode: CubeRenderingMode? = nil) {
        guard animationUpdatesRunning else {
            if !isPaused { isPaused = true }
            return
        }
        let mode = overrideMode ?? currentRenderingMode
        let targetFPS: Int
        switch mode {
        case .idle:
            targetFPS = 15
        case .interactive, .suspended:
            // While suspended inside the warmup/keepRenderingUntil window, run at 30fps
            // so prepared frames and static snapshot handoff complete without delay.
            targetFPS = 30
        }
        if preferredFramesPerSecond != targetFPS {
            preferredFramesPerSecond = targetFPS
        }
        if isPaused {
            isPaused = false
        }
    }

    func resumeAnimationUpdates() {
        keepRenderingUntil = ProcessInfo.processInfo.systemUptime + 0.65
        if !animationUpdatesRunning {
            lightElapsed = 0
            lastRenderTimestamp = nil
            animationUpdatesRunning = true
        }
        syncDisplayLinkCadence()
        updateContinuousAnimationActivity()
    }

    func suspendAnimationUpdates() {
        preparedFrames = 0
        framePrepared = nil
        lightElapsed = 0
        lastRenderTimestamp = nil
        animationUpdatesRunning = false
        isPaused = true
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
    private var lastRightDragTranslation: SIMD2<Float> = .zero
    private var idleRotation = CubeIdleRotation()
    private var slime = SlimeMotion()
    private var slimeEnabled = false
    private var slimePointer: NSPoint?
    private var slimePointerNeedsUpdate = false
    private var slimePointerFrame = NSRect.zero
    private var slimePointerOrientation: simd_quatf?
    private var panelOrigin = NSPoint.zero
    private(set) var isHovered = false
    private static let curvedIconMesh: MetalMesh? = {
        guard let context = MetalRenderContext.shared else { return nil }
        let geometry = CurvedFaceGeometry()
        return MetalMesh(
            device: context.device,
            name: "curved-launcher-icons",
            positions: geometry.positions,
            normals: geometry.normals,
            uvs: geometry.textureCoordinates,
            indices: geometry.indices
        )
    }()
    var editRequested: (() -> Void)?
    var faceRequested: ((CubeFace, NSRect) -> Void)?
    var launchRequested: ((Int, CubeFace) -> Void)?
    var interactionChanged: ((Bool) -> Void)?
    var positionCommitted: ((NSRect) -> Void)?
    var onPrimaryDragMoved: ((NSRect) -> Void)?
    var onSpinDelta: ((SIMD2<Float>) -> Void)?

    init(model: AppModel) {
        self.model = model
        super.init(frame: NSRect(origin: .zero, size: CubeTheme.windowSize), device: MetalRenderContext.shared?.device)
        colorPixelFormat = MetalRenderContext.outputPixelFormat
        depthStencilPixelFormat = MetalRenderContext.depthPixelFormat
        sampleCount = MetalRenderContext.sampleCount
        framebufferOnly = true
        clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
        wantsLayer = true
        layer?.isOpaque = false
        colorspace = CGColorSpace(name: CGColorSpace.displayP3)
        enableSetNeedsDisplay = false
        isPaused = true
        preferredFramesPerSecond = 15
        delegate = self

        sceneRoot.addChild(cube)
        cube.orientation = CubeRotation.snapped(to: .front)
        aura = CubeAura(parent: cube, appearance: model.displayedAppearance)
        if let mesh = Self.curvedIconMesh {
            for face in CubeFace.allCases {
                let panel = MetalSceneNode(name: face.rawValue, mesh: mesh)
                panel.orientation = face.orientation
                panel.sortPass = .postPass
                panel.sortOrder = 80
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
    required init(coder: NSCoder) { fatalError("Use init(model:)") }
    override var isOpaque: Bool { false }
    override var acceptsFirstResponder: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    // MARK: - MTKViewDelegate

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

    func draw(in view: MTKView) {
        guard animationUpdatesRunning else {
            isPaused = true
            return
        }
        let now = ProcessInfo.processInfo.systemUptime
        let fallbackDT = 1.0 / Double(max(15, preferredFramesPerSecond))
        let dt = lastRenderTimestamp.map { min(max(now - $0, 1.0 / 120.0), 0.1) } ?? fallbackDT
        lastRenderTimestamp = now

        guard let context = MetalRenderContext.shared,
              let commandBuffer = context.commandQueue.makeCommandBuffer() else {
            advanceAnimations(deltaTime: dt, reducedMotion: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
            return
        }

        advanceAnimations(
            deltaTime: dt,
            reducedMotion: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion,
            commandBuffer: commandBuffer
        )

        guard window?.isVisible == true,
              let passDescriptor = view.currentRenderPassDescriptor,
              let drawable = view.currentDrawable else {
            commandBuffer.commit()
            return
        }

        context.encodeScene(
            root: sceneRoot,
            camera: camera,
            viewportSize: view.drawableSize,
            renderPassDescriptor: passDescriptor,
            commandBuffer: commandBuffer,
            clearColor: environment.clearNSColor,
            studioLightBoost: environment.studioLightBoost
        )
        commandBuffer.present(drawable)
        commandBuffer.commit()
    }

    // MARK: - Projection, Ray Picking & Snapshots

    func ray(through point: NSPoint) -> (origin: SIMD3<Float>, direction: SIMD3<Float>)? {
        camera.ray(through: point, in: bounds.size)
    }

    func project(_ worldPoint: SIMD3<Float>) -> NSPoint? {
        camera.project(worldPoint, in: bounds.size)
    }

    func snapshot(saveToHDR: Bool, completion: @escaping (NSImage?) -> Void) {
        guard let context = MetalRenderContext.shared else {
            completion(nil)
            return
        }
        let size = bounds.size.width > 0 && bounds.size.height > 0 ? bounds.size : CubeTheme.windowSize
        let scale = window?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
        let image = context.renderSnapshot(
            root: sceneRoot,
            camera: camera,
            pointSize: size,
            scaleFactor: scale,
            clearColor: environment.clearNSColor,
            studioLightBoost: environment.studioLightBoost,
            beforeRender: nil
        )
        completion(image)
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
            var material = MetalMaterial(
                kind: .unlit,
                texture: nil,
                tint: .clear,
                opacity: 1.0,
                faceCulling: .back,
                readsDepth: true,
                writesDepth: false
            )
            if !artwork.isEmpty {
                guard let image = CubeTheme.faceImage(group: group, ordinal: ordinal,
                                                      appearance: model.configuration.appearance),
                      let texture = MetalRenderContext.shared?.makeTexture(from: image, srgb: true) else { continue }
                material.texture = texture
                material.tint = .white
            }
            panel.material = material
            panel.opacity = isHovered ? 1 : 0
            faceArtwork[face] = artwork
        }
    }

    private func reportError(_ error: Error) {
        if let errorReporter {
            errorReporter(error)
        } else {
            model.report(error)
        }
    }

    func refreshAppearance() {
        guard model.displayedAppearance != appliedAppearance else { return }
        // A hidden surface can defer this request across many theme ticks, including
        // a wrap back to the already-applied theme. Resolve the latest value on reveal.
        let apply = { [weak self] in
            guard let self else { return }
            self.applyAppearance(self.model.displayedAppearance)
        }
        let useStaticTransition = appliedAppearance != nil
        if useStaticTransition, let appearanceTransitionRequested {
            appearanceTransitionRequested { apply() }
        } else { apply() }
    }

    private func applyAppearance(_ appearance: CubeAppearance) {
        guard appliedAppearance != appearance else { return }
        applyClassicAppearance(appearance)
        requestRendering()
        syncDisplayLinkCadence()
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

    func advanceAnimations(
        deltaTime: TimeInterval,
        reducedMotion: Bool,
        commandBuffer: MTLCommandBuffer? = nil
    ) {
        guard window?.isVisible == true else { lightElapsed = 0; return }
        guard deltaTime.isFinite, deltaTime > 0 else { return }
        lightElapsed += min(deltaTime, 0.1)
        let now = ProcessInfo.processInfo.systemUptime
        let mode = CubeRenderingPolicy.mode(visible: true, hovered: isHovered,
            interacting: leftTracker.origin != nil || rightTracker.origin != nil || voiceHold.phase != .idle,
            autoRotates: model.configuration.autoRotatesWhenIdle && !idlePowerSavingEnabled,
            slimeActive: slimeEnabled && slime.isActive,
            reducedMotion: reducedMotion,
            extensionContinuous: model.hasExtensionLayer && !idlePowerSavingEnabled)
        if mode == .suspended, preparedFrames == 0, !presentationTransitionActive, now >= keepRenderingUntil,
           let staticFrameRequested {
            staticFrameRequested()
            return
        }
        syncDisplayLinkCadence(mode: mode)
        updateContinuousAnimationActivity(interactive: mode == .interactive)
        let interval = mode == .suspended ? 1.0 / 30 : mode.animationInterval
        // Allow small CVDisplayLink jitter (~10%) so 15fps callbacks don't skip alternate ticks.
        guard lightElapsed >= interval * 0.9 else { return }
        let paused = presentationTransitionActive || isHovered || leftTracker.origin != nil || rightTracker.origin != nil ||
            !model.configuration.autoRotatesWhenIdle || (idlePowerSavingEnabled && !isHovered) || reducedMotion
        cube.orientation = idleRotation.advance(from: cube.orientation, deltaTime: lightElapsed, paused: paused)
            aura.advance(deltaTime: presentationTransitionActive ? 0 : lightElapsed, hovered: isHovered, reducedMotion: reducedMotion)
            if slimeEnabled && !presentationTransitionActive {
                if reducedMotion { slimePointerNeedsUpdate = true }
                else { refreshSurfaceContact() }
                let previous = slime.deformation
                slime.advance(deltaTime: lightElapsed, reducedMotion: reducedMotion)
                if previous != slime.deformation { aura.deform(slime.deformation) }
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
        for panel in panels.values { panel.opacity = hovered ? 1 : 0 }
        syncDisplayLinkCadence()
    }

    func updateSlimePointer(atWindowPoint point: NSPoint?) {
        if slimeEnabled {
            requestRendering()
        }
        guard let point, let window, isHovered, leftTracker.origin == nil, rightTracker.origin == nil else {
            slimePointer = nil
            slime.setContact(nil)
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
            return
        }
        let surface = CubeFacePicking.surfacePoint(origin: cube.convert(position: ray.origin, from: nil),
                                                     direction: cube.convert(direction: ray.direction, from: nil))
        slime.setContact(surface)
    }

    func containsCube(atWindowPoint point: NSPoint) -> Bool {
        if leftTracker.origin != nil || rightTracker.origin != nil { return true }
        let local = convert(point, from: nil)
        guard bounds.contains(local), let ray = ray(through: local) else { return false }
        let origin = cube.convert(position: ray.origin, from: nil)
        let direction = cube.convert(direction: ray.direction, from: nil)
        return Self.rayIntersectsUnitBox(origin: origin, direction: direction)
    }

    private static func rayIntersectsUnitBox(origin: SIMD3<Float>, direction: SIMD3<Float>) -> Bool {
        var entry = -Float.infinity
        var exit = Float.infinity
        for axis in 0..<3 {
            if abs(direction[axis]) < 1e-7 {
                guard abs(origin[axis]) <= 0.5 else { return false }
                continue
            }
            let a = (-0.5 - origin[axis]) / direction[axis]
            let b = (0.5 - origin[axis]) / direction[axis]
            entry = max(entry, min(a, b))
            exit = min(exit, max(a, b))
            guard entry <= exit else { return false }
        }
        return exit >= 0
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
        let nextOrigin = NSPoint(x: panelOrigin.x + CGFloat(leftTracker.translation.x), y: panelOrigin.y + CGFloat(leftTracker.translation.y))
        window?.setFrameOrigin(nextOrigin)
        if let frame = window?.frame {
            onPrimaryDragMoved?(frame)
        }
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
        lastRightDragTranslation = .zero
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
        let delta = rightTracker.translation - lastRightDragTranslation
        lastRightDragTranslation = rightTracker.translation
        cube.orientation = CubeRotation.dragged(from: rightDragOrientation, translation: rightTracker.translation)
        model.selectedFace = CubeScrollMotion.targetFace(for: cube.orientation)
        if delta != .zero {
            onSpinDelta?(delta)
        }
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
        onSpinDelta?(delta)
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
