import CubeCore
import Foundation
import Testing
@testable import TCubeHost

@MainActor
@Suite(.serialized)
struct ReleaseGuideControllerTests {
    private func makeTempStore() -> (URL, ReleaseGuideStateStore) {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("tcube-guide-ctrl-\(UUID().uuidString)")
        let store = ReleaseGuideStateStore(url: dir.appendingPathComponent("release-guide-state.json"))
        return (dir, store)
    }

    @Test func paginationDismissalPersistsVersionAndPreventsReShowing() {
        let (dir, store) = makeTempStore()
        defer { try? FileManager.default.removeItem(at: dir) }

        let controller = ReleaseGuideController(store: store)
        let version = ReleaseVersion("0.31.0")!
        var finishedCalls = 0

        let presented = controller.presentIfNeeded(currentVersion: version, presentWindow: false) {
            finishedCalls += 1
        }
        #expect(presented)
        #expect(controller.pageIndex == 0)
        #expect(controller.isFirstPage)
        #expect(!controller.isLastPage)

        // Boundary check on first page
        controller.goPrevious()
        #expect(controller.pageIndex == 0)

        // Advance through all pages
        let totalPages = controller.entry?.pages.count ?? 0
        #expect(totalPages == 3)
        controller.goNextOrFinish()
        #expect(controller.pageIndex == 1)
        controller.goPrevious()
        #expect(controller.pageIndex == 0)
        controller.goNextOrFinish()
        controller.goNextOrFinish()
        #expect(controller.isLastPage)

        // Next on last page completes and persists version
        controller.goNextOrFinish()
        #expect(finishedCalls == 1)
        #expect(store.loadLastSeenVersion() == version)

        // Subsequent launch on same version or bugfix patch does not auto-present
        #expect(!controller.presentIfNeeded(currentVersion: version, presentWindow: false))
        #expect(!controller.presentIfNeeded(currentVersion: ReleaseVersion("0.31.1")!, presentWindow: false))

        // Manual replay from Settings always opens the latest guide at page 0
        let replayed = controller.presentLatest(currentVersion: version, presentWindow: false)
        #expect(replayed)
        #expect(controller.pageIndex == 0)
    }

    @Test func pageActionMarksSeenSkipsCompletionCallbackAndFiresAction() {
        let (dir, store) = makeTempStore()
        defer { try? FileManager.default.removeItem(at: dir) }

        let controller = ReleaseGuideController(store: store)
        let version = ReleaseVersion("0.31.0")!
        var finishedCalls = 0
        var receivedActions: [ReleaseGuideAction] = []
        controller.onAction = { receivedActions.append($0) }

        #expect(controller.presentIfNeeded(currentVersion: version, presentWindow: false) {
            finishedCalls += 1
        })

        controller.triggerPageAction(.openAISettings)
        #expect(receivedActions == [.openAISettings])
        #expect(finishedCalls == 0)
        #expect(store.loadLastSeenVersion() == version)
    }

    @Test func presentedPanelMatchesHostingBoundsWithoutAutoresizingDoubling() {
        let (dir, store) = makeTempStore()
        defer { try? FileManager.default.removeItem(at: dir) }

        let controller = ReleaseGuideController(store: store)
        defer { controller.stop() }
        let version = ReleaseVersion("0.31.0")!

        #expect(controller.presentLatest(currentVersion: version, presentWindow: true))
        let contentBounds = controller.panelContentBoundsForTesting
        let hostingFrame = controller.hostingFrameForTesting
        #expect(contentBounds == NSRect(x: 0, y: 0, width: 520, height: 448))
        #expect(hostingFrame == contentBounds)
    }
}
