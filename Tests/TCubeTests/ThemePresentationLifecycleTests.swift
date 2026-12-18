import AppKit
import CubeCore
import Testing
@testable import TCube

@MainActor
private final class ThemeVisibilityPanel: NSPanel {
    var simulatedOcclusion: NSWindow.OcclusionState?
    override var occlusionState: NSWindow.OcclusionState { simulatedOcclusion ?? super.occlusionState }
}

@MainActor
struct ThemePresentationLifecycleTests {
    @Test func occludedFrozenSurfaceDefersThemesAndRecoversWithoutInput() throws {
        let (folder, model, view, window) = try fixture()
        let panel = try #require(window as? ThemeVisibilityPanel)
        let surface = CubeSurfaceView(cubeView: view, frameCapture: { _ in
            Issue.record("An occluded surface must not request a theme snapshot")
        })
        panel.contentView = surface
        surface.enableRenderingManagement()
        defer { panel.orderOut(nil); panel.contentView = nil; model.stopThemeCycle(); try? FileManager.default.removeItem(at: folder) }
        panel.orderFrontRegardless()
        panel.simulatedOcclusion = [.visible]
        _ = surface.resumeRendering(forInput: true)
        surface.retainDockingFrame(frame(.red))
        panel.simulatedOcclusion = []
        surface.synchronizeRenderingVisibility()
        let original = view.appliedAppearance
        for theme in [CubeThemePreset.ocean, .forest, .sunset] {
            model.change { $0.appearance = theme.appearance(glowIntensity: 0.7) }
            view.refreshAppearance()
            #expect(view.appliedAppearance == original)
            #expect(!surface.isThemeTransitioning)
        }
        panel.simulatedOcclusion = [.visible]
        surface.synchronizeRenderingVisibility()
        #expect(view.appliedAppearance == model.displayedAppearance)
        #expect(!surface.rendererDetached)
        #expect(view.animationUpdatesRunning)
    }

    @Test func hiddenThemeUpdatesWaitForVisibilityAndApplyOnlyTheLatestSelection() throws {
        for returnsToOriginal in [false, true] {
            let (folder, model, view, window) = try fixture()
            let surface = CubeSurfaceView(cubeView: view, frameCapture: { _ in
                Issue.record("A hidden theme change must not request a snapshot")
            })
            window.contentView = surface
            surface.enableRenderingManagement()
            defer { window.orderOut(nil); window.contentView = nil; model.stopThemeCycle(); try? FileManager.default.removeItem(at: folder) }
            let original = try #require(view.appliedAppearance)
            for theme in [CubeThemePreset.ocean, .forest, .sunset] {
                model.change { $0.appearance = theme.appearance(glowIntensity: 0.7) }
                view.refreshAppearance()
                #expect(view.appliedAppearance == original)
                #expect(!view.animationUpdatesRunning)
            }
            if returnsToOriginal {
                model.change { $0.appearance = original }
                view.refreshAppearance()
            }
            let latest = model.displayedAppearance
            #expect(view.appliedAppearance == original)
            window.orderFrontRegardless()
            #expect(surface.resumeRendering(forInput: true))
            #expect(view.appliedAppearance == latest)
        }
    }

    private func frame(_ color: NSColor) -> NSImage {
        NSImage(size: NSSize(width: 8, height: 8), flipped: false) { rect in color.setFill(); rect.fill(); return true }
    }
    private func fixture() throws -> (URL, AppModel, CubeView, NSPanel) {
        _ = NSApplication.shared
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let store = ConfigurationStore(url: folder.appendingPathComponent("configuration.json"))
        var config = CubeConfiguration(); config.autoRotatesWhenIdle = false
        try store.save(config)
        let model = AppModel(store: store), view = CubeView(model: model)
        view.idlePowerSavingEnabled = true
        let area = try #require(NSScreen.main?.visibleFrame)
        let window = ThemeVisibilityPanel(contentRect: NSRect(x: area.minX+20,y: area.minY+20,width:164,height:164), styleMask:[.borderless,.nonactivatingPanel],backing:.buffered,defer:false)
        window.isReleasedWhenClosed = false
        return (folder,model,view,window)
    }
    @Test func ordinaryResumeCannotDiscardPendingThemeAndOldCallbacksCannotReplaceNewerFrames() throws {
        let (folder,model,view,window) = try fixture()
        var captures: [(NSImage?) -> Void] = []
        let surface = CubeSurfaceView(cubeView:view,frameCapture:{captures.append($0)})
        window.contentView=surface; surface.enableRenderingManagement(); window.orderFrontRegardless()
        _ = surface.resumeRendering(forInput:true)
        defer {window.orderOut(nil);window.contentView=nil;model.stopThemeCycle();try? FileManager.default.removeItem(at:folder)}
        model.change {$0.appearance=CubeThemePreset.ocean.appearance(glowIntensity:0.7)}
        view.refreshAppearance()
        #expect(captures.count==1)
        _ = surface.resumeRendering()
        captures[0](frame(.red))
        #expect(view.appliedAppearance==model.displayedAppearance,"A visibility/setting wake must not drop the selected appearance")
        view.advanceAnimations(deltaTime:0.1,reducedMotion:false)
        view.advanceAnimations(deltaTime:0.1,reducedMotion:false)
        guard captures.count>1 else {Issue.record("New theme frame was never requested");return}
        let stale=captures[1]
        model.change {$0.appearance=CubeThemePreset.forest.appearance(glowIntensity:0.7)}
        view.refreshAppearance()
        stale(frame(.blue))
        #expect(!surface.rendererDetached,"A stale completion must not detach a newer preparation")
        #expect(view.appliedAppearance != CubeThemePreset.ocean.appearance(glowIntensity:0.7) || surface.isThemeTransitioning)
    }
    @Test func failedSnapshotsKeepAVisibleUsableLiveSurface() async throws {
        let (folder,model,view,window) = try fixture()
        var captures: [(NSImage?) -> Void] = []
        let surface=CubeSurfaceView(cubeView:view,frameCapture:{captures.append($0)})
        window.contentView=surface;surface.enableRenderingManagement();window.orderFrontRegardless()
        _ = surface.resumeRendering(forInput:true)
        defer {window.orderOut(nil);window.contentView=nil;model.stopThemeCycle();try? FileManager.default.removeItem(at:folder)}
        let deadline=Date().addingTimeInterval(3)
        while captures.isEmpty && Date()<deadline {try await Task.sleep(for:.milliseconds(30))}
        guard let initial=captures.first else {Issue.record("Initial idle frame was not requested");return}
        initial(nil)
        #expect(view.window===window)
        #expect(view.alphaValue==1)
        #expect(!surface.rendererDetached)
        _ = surface.resumeRendering(forInput:true)
        model.change {$0.appearance=CubeThemePreset.ocean.appearance(glowIntensity:0.7)}
        view.refreshAppearance()
        let old=try #require(captures.last);old(frame(.red))
        view.advanceAnimations(deltaTime:0.1,reducedMotion:false)
        view.advanceAnimations(deltaTime:0.1,reducedMotion:false)
        let target=try #require(captures.last);target(nil)
        #expect(view.window===window)
        #expect(view.alphaValue==1)
        #expect(!surface.hasFrozenFrame)
        #expect(!surface.isThemeTransitioning)
    }

    @Test func occludedOrHiddenPresentationDefersShellCreation() throws {
        // 1. Occluded surface: switching collectible themes 80 times creates zero CollectibleShells.
        do {
            let (folder, model, view, window) = try fixture()
            let panel = try #require(window as? ThemeVisibilityPanel)
            var captures: [(NSImage?) -> Void] = []
            let surface = CubeSurfaceView(cubeView: view, frameCapture: { captures.append($0) })
            panel.contentView = surface
            surface.enableRenderingManagement()
            defer { panel.orderOut(nil); panel.contentView = nil; model.stopThemeCycle(); try? FileManager.default.removeItem(at: folder) }

            panel.orderFrontRegardless()
            panel.simulatedOcclusion = [.visible]
            _ = surface.resumeRendering(forInput: true)
            panel.simulatedOcclusion = []
            surface.synchronizeRenderingVisibility()

            let baseline = CollectibleShell.creationCount
            let baselineCaptures = captures.count
            for index in 0..<80 {
                let theme = CollectibleThemeID.allCases[index % CollectibleThemeID.allCases.count]
                model.setActiveCollectiblePresentation(ActiveCollectiblePresentation(theme: theme, awakeningStart: 0))
                view.refreshAppearance()
                #expect(CollectibleShell.creationCount == baseline)
                #expect(captures.count == baselineCaptures)
                #expect(view.collectible == nil)
            }

            let latest = CollectibleThemeID.allCases[79 % CollectibleThemeID.allCases.count]
            panel.simulatedOcclusion = [.visible]
            surface.synchronizeRenderingVisibility()

            #expect(CollectibleShell.creationCount == baseline + 1)
            #expect(view.appliedCollectiblePresentation?.theme == latest)
            let activeShell = try #require(view.collectible)
            let settledSubmissions = activeShell.submissions
            for _ in 0..<8 {
                view.advanceAnimations(deltaTime: 1.0 / 30, reducedMotion: false)
            }
            #expect(activeShell.submissions == settledSubmissions, "Resting collectible must freeze with 0 extra Metal submissions")

            // Disposes immediately when occluded again, and when unequipped.
            panel.simulatedOcclusion = []
            surface.synchronizeRenderingVisibility()
            #expect(view.collectible == nil)

            panel.simulatedOcclusion = [.visible]
            surface.synchronizeRenderingVisibility()
            #expect(view.collectible != nil)

            model.setActiveCollectiblePresentation(nil)
            view.refreshAppearance()
            captures.popLast()?(frame(.red))
            #expect(view.collectible == nil)
        }

        // 2. Hidden window: switching collectible themes 80 times while hidden creates zero CollectibleShells.
        do {
            let (folder, model, view, window) = try fixture()
            let panel = try #require(window as? ThemeVisibilityPanel)
            let surface = CubeSurfaceView(cubeView: view, frameCapture: { _ in })
            panel.contentView = surface
            surface.enableRenderingManagement()
            defer { panel.orderOut(nil); panel.contentView = nil; model.stopThemeCycle(); try? FileManager.default.removeItem(at: folder) }

            let baseline = CollectibleShell.creationCount
            for index in 0..<80 {
                let theme = CollectibleThemeID.allCases[index % CollectibleThemeID.allCases.count]
                model.setActiveCollectiblePresentation(ActiveCollectiblePresentation(theme: theme, awakeningStart: 0))
                view.refreshAppearance()
                #expect(CollectibleShell.creationCount == baseline)
                #expect(view.collectible == nil)
            }

            panel.simulatedOcclusion = [.visible]
            panel.orderFrontRegardless()
            #expect(surface.resumeRendering(forInput: true))
            #expect(CollectibleShell.creationCount == baseline + 1)
            #expect(view.appliedCollectiblePresentation?.theme == CollectibleThemeID.allCases[79 % CollectibleThemeID.allCases.count])
            #expect(view.collectible != nil)
        }
    }

    @Test func awakeningReplacesDetachedPowerSavingFrameAfterWarmup() throws {
        guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else { return }
        let (folder, model, view, window) = try fixture()
        defer { window.orderOut(nil); window.contentView = nil; model.stopThemeCycle(); try? FileManager.default.removeItem(at: folder) }
        let panel = try #require(window as? ThemeVisibilityPanel)
        panel.simulatedOcclusion = [.visible]
        let image = frame(.red)
        let surface = CubeSurfaceView(cubeView: view, frameCapture: { $0(image) })
        panel.contentView = surface
        surface.enableRenderingManagement()
        panel.orderFrontRegardless()
        #expect(surface.resumeRendering())
        for _ in 0..<2 { view.advanceAnimations(deltaTime: 1.0 / 30, reducedMotion: false) }
        try #require(surface.rendererDetached && surface.hasFrozenFrame)

        model.setActiveCollectiblePresentation(.init(theme: .eventHorizon, awakeningStart: ProcessInfo.processInfo.systemUptime))
        view.refreshAppearance()
        #expect(view.requiresContinuousRendering)
        #expect(surface.hasFrozenFrame)
        for _ in 0..<2 { view.advanceAnimations(deltaTime: 1.0 / 30, reducedMotion: false) }
        #expect(!surface.hasFrozenFrame)
        #expect(view.alphaValue == 1)
        #expect(view.collectibleTime > 0)
    }

    @Test func postAwakeningFreezeDefersStaticCaptureUntilRestingFrameRenders() async throws {
        let (folder, model, view, window) = try fixture()
        defer { window.orderOut(nil); window.contentView = nil; model.stopThemeCycle(); try? FileManager.default.removeItem(at: folder) }

        view.idlePowerSavingEnabled = true
        var staticRequests = 0
        view.staticFrameRequested = { staticRequests += 1 }

        let started = ProcessInfo.processInfo.systemUptime
        model.setActiveCollectiblePresentation(
            ActiveCollectiblePresentation(theme: .eventHorizon, awakeningStart: started - 2.75, isPreview: false)
        )
        window.contentView = view
        window.orderFrontRegardless()
        view.refreshAppearance()
        view.suspendAnimationUpdates()

        // While awakening is active, collectibleTime advances and no static freeze is requested.
        view.advanceAnimations(deltaTime: 1.0 / 30, reducedMotion: false)
        let timeBeforeFreeze = view.collectibleTime
        #expect(timeBeforeFreeze > 0)
        #expect(staticRequests == 0)
        let activeShell = try #require(view.collectible)

        // Wait until both keepRenderingUntil (0.65s) and the 3.4s awakening have completed.
        try await Task.sleep(for: .milliseconds(720))

        // First tick after awakening completes preserves collectibleTime in-place (no snap back to 0),
        // commits the settled phase=1 frame, and defers staticFrameRequested for 2 prepared frames.
        let beforeFreezeSubmissions = activeShell.submissions
        view.advanceAnimations(deltaTime: 1.0 / 30, reducedMotion: false)
        #expect(view.collectibleTime == timeBeforeFreeze)
        #expect(activeShell.submissions == beforeFreezeSubmissions + 1)
        #expect(staticRequests == 0, "Must not snapshot immediately in the same tick that commits the settled frame")

        // Next 2 warmup frames pass with 0 extra Metal submissions before firing staticFrameRequested.
        view.advanceAnimations(deltaTime: 1.0 / 30, reducedMotion: false)
        #expect(activeShell.submissions == beforeFreezeSubmissions + 1)
        #expect(staticRequests == 0)

        view.advanceAnimations(deltaTime: 1.0 / 30, reducedMotion: false)
        #expect(activeShell.submissions == beforeFreezeSubmissions + 1)
        #expect(staticRequests == 0)

        view.advanceAnimations(deltaTime: 1.0 / 30, reducedMotion: false)
        #expect(activeShell.submissions == beforeFreezeSubmissions + 1)
        #expect(staticRequests == 1)
    }
}
