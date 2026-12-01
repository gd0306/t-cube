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
    private var panels: [CubeFace: ModelEntity] = [:]
    // At most one signature per live face. Materials own the current textures;
    // replacing a face never retains a history of its old images or resources.
    private var faceArtwork: [CubeFace: CubeTheme.FaceArtwork] = [:]
    private var aura: CubeAura!
    private var lightUpdates: (any Cancellable)?
    private var lightElapsed: TimeInterval = 0
    private var keepRenderingUntil: TimeInterval = 0
    var idlePowerSavingEnabled = false {
        didSet { if idlePowerSavingEnabled != oldValue { requestRendering() } }
    }
    var renderingRequested: (() -> Bool)?
    var staticFrameRequested: (() -> Void)?
    var appearanceTransitionRequested: ((@escaping () -> Void) -> Void)?
    var presentationTransitionActive = false
    private var preparedFrames = 0
    private var framePrepared: (() -> Void)?
    private(set) var appliedAppearance: CubeAppearance?

    func afterPreparedFrames(_ completion: @escaping () -> Void) {
        preparedFrames = 2
        framePrepared = completion
    }

    var requiresContinuousRendering: Bool {
        CubeRenderingPolicy.mode(visible: window?.isVisible == true, hovered: isHovered,
            interacting: leftTracker.origin != nil || rightTracker.origin != nil,
            autoRotates: model.configuration.autoRotatesWhenIdle && !idlePowerSavingEnabled,
            slimeActive: slimeEnabled && slime.isActive,
            reducedMotion: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion) != .suspended
    }
    private(set) var animationUpdatesRunning = false

    func resumeAnimationUpdates() {
        keepRenderingUntil = ProcessInfo.processInfo.systemUptime + 0.65
        guard lightUpdates == nil else { return }
        lightElapsed = 0
        animationUpdatesRunning = true
        lightUpdates = scene.subscribe(to: SceneEvents.Update.self) { [weak self] event in
            MainActor.assumeIsolated {
                self?.advanceAnimations(deltaTime: event.deltaTime, reducedMotion: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
            }
        }
    }

    func suspendAnimationUpdates() {
        lightUpdates?.cancel()
        lightUpdates = nil
        preparedFrames = 0
        framePrepared = nil
        lightElapsed = 0
        animationUpdatesRunning = false
    }

    private func requestRendering() {
        guard renderingRequested?() != false else { suspendAnimationUpdates(); return }
        resumeAnimationUpdates()
    }
    private var leftTracker = PointerDragTracker()
    private var leftMoveOnly = false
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
        wantsLayer = true
        layer?.isOpaque = false
        scene.addAnchor(anchor)
        let camera = PerspectiveCamera()
        camera.camera.fieldOfViewInDegrees = 32
        camera.position = [0, 0, 3.45]
        anchor.addChild(camera)
        let key = DirectionalLight()
        key.light.intensity = 1600
        key.look(at: .zero, from: [-2, 4, 4], relativeTo: nil)
        anchor.addChild(key)
        let fill = DirectionalLight()
        fill.light.intensity = 450
        fill.look(at: .zero, from: [3, -2, 1], relativeTo: nil)
        anchor.addChild(fill)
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
                panel.model?.materials = [material]
                panel.components.set(OpacityComponent(opacity: isHovered ? 1 : 0))
                faceArtwork[face] = artwork
            } catch { model.report(error) }
        }
    }

    func refreshAppearance() {
        let appearance = model.displayedAppearance
        guard appearance != appliedAppearance else { return }
        // A hidden surface can defer this request across many theme ticks, including
        // a wrap back to the already-applied theme. Resolve the latest value on reveal.
        let apply = { [weak self] in
            guard let self else { return }
            self.applyAppearance(self.model.displayedAppearance)
        }
        if appliedAppearance != nil, let appearanceTransitionRequested {
            appearanceTransitionRequested { apply() }
        } else { apply() }
    }

    private func applyAppearance(_ appearance: CubeAppearance) {
        guard appearance != appliedAppearance else { return }
        requestRendering()
        appliedAppearance = appearance
        let enabled = appearance.material == .slime
        if enabled != slimeEnabled {
            slime = SlimeMotion()
            slimeEnabled = enabled
            slimePointerNeedsUpdate = true
        }
        aura.update(appearance: appearance)
    }

    func advanceAnimations(deltaTime: TimeInterval, reducedMotion: Bool) {
        guard window?.isVisible == true else { lightElapsed = 0; return }
        guard deltaTime.isFinite, deltaTime > 0 else { return }
        lightElapsed += min(deltaTime, 0.1)
        let mode = CubeRenderingPolicy.mode(visible: true, hovered: isHovered,
            interacting: leftTracker.origin != nil || rightTracker.origin != nil,
            autoRotates: model.configuration.autoRotatesWhenIdle && !idlePowerSavingEnabled, slimeActive: slimeEnabled && slime.isActive,
            reducedMotion: reducedMotion)
        if mode == .suspended, preparedFrames == 0, !presentationTransitionActive, ProcessInfo.processInfo.systemUptime >= keepRenderingUntil,
           let staticFrameRequested {
            staticFrameRequested()
            return
        }
        let interval = mode == .suspended ? 1.0 / 30 : mode.animationInterval
        guard lightElapsed >= interval else { return }
        let paused = presentationTransitionActive || isHovered || leftTracker.origin != nil || rightTracker.origin != nil ||
            !model.configuration.autoRotatesWhenIdle || (idlePowerSavingEnabled && !isHovered) || reducedMotion
        cube.orientation = idleRotation.advance(from: cube.orientation, deltaTime: lightElapsed, paused: paused)
        aura.advance(deltaTime: presentationTransitionActive ? 0 : lightElapsed, hovered: isHovered, reducedMotion: reducedMotion)
        if slimeEnabled && !presentationTransitionActive {
            if reducedMotion { slimePointerNeedsUpdate = true }
            else { refreshSlimeContact() }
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
        for panel in panels.values { panel.components.set(OpacityComponent(opacity: hovered ? 1 : 0)) }
    }

    func updateSlimePointer(atWindowPoint point: NSPoint?) {
        if slimeEnabled { requestRendering() }
        guard let point, let window, isHovered, leftTracker.origin == nil, rightTracker.origin == nil else {
            slimePointer = nil
            slime.setContact(nil)
            return
        }
        slimePointer = window.convertPoint(toScreen: point)
        slimePointerNeedsUpdate = true
    }

    private func refreshSlimeContact() {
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
        slime.setContact(CubeFacePicking.surfacePoint(origin: cube.convert(position: ray.origin, from: nil),
                                                     direction: cube.convert(direction: ray.direction, from: nil)))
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

    func beginPrimaryDrag(atScreenPoint point: NSPoint, moveOnly: Bool = false) {
        guard rightTracker.origin == nil else { return }
        requestRendering()
        updateSlimePointer(atWindowPoint: nil)
        leftMoveOnly = moveOnly
        leftTracker.start(at: [Float(point.x), Float(point.y)])
        panelOrigin = window?.frame.origin ?? .zero
        interactionChanged?(true)
    }
    override func mouseDragged(with event: NSEvent) {
        guard leftTracker.update(to: pointer(event)) else { return }
        window?.setFrameOrigin(NSPoint(x: panelOrigin.x + CGFloat(leftTracker.translation.x), y: panelOrigin.y + CGFloat(leftTracker.translation.y)))
        NSCursor.closedHand.set()
    }
    override func mouseUp(with event: NSEvent) {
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
