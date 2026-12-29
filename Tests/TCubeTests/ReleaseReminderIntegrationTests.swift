import Testing
import CubeCore
@testable import TCubeHost

@MainActor
struct ReleaseReminderIntegrationTests {
    @Test func unsignedBuildCanCheckForReleaseNoticesWithoutStartingAnInstaller() {
        let store = ReminderMemoryStore()
        let reminder = ReleaseReminderModel(currentVersion: "0.18.1", store: store,
            fetch: { throw ReleaseNoticeError.unavailable })
        let controller = LifecycleController(reminder: reminder, officialUpdatesEnabled: true)
        defer { controller.stop() }
        #expect(controller.canCheckForUpdates)
        #expect(!controller.automaticallyChecksForUpdates)
        #expect(!controller.updatesAvailable)
    }
}
