import AppKit
import CubeCore
import Testing
@testable import TCubeHost

@MainActor
@Suite(.serialized)
struct P2UXUpgradesTests {
    @Test func launchAllSkipsSelfHidingActionAndRunsRemainingSlots() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let model = AppModel(store: ConfigurationStore(url: dir.appendingPathComponent("configuration.json")))
        defer { model.stopThemeCycle() }

        model.add(BuiltInActionTarget.contentLibrary.item, to: .front, preferredSlot: 0)
        model.add(BuiltInActionTarget.hideCube.item, to: .front, preferredSlot: 1)
        model.add(BuiltInActionTarget.clipboardHistory.item, to: .front, preferredSlot: 2)
        model.add(BuiltInActionTarget.settings.item, to: .front, preferredSlot: 3)

        var dispatched: [BuiltInActionTarget] = []
        model.onBuiltInAction = { dispatched.append($0) }
        let count = model.launchAll(in: .front)
        #expect(count == 3)
        #expect(dispatched == [.contentLibrary, .clipboardHistory, .settings])
    }

    @Test func hoverControllerSummonNearPointerCentersAndClampsWithinScreen() {
        _ = NSApplication.shared
        let screen = NSRect(x: 0, y: 0, width: 1440, height: 900)
        let window = NSPanel(contentRect: NSRect(x: 100, y: 100, width: 164, height: 164),
                             styleMask: [.borderless], backing: .buffered, defer: false)
        let hover = CubeHoverController(window: window, settings: CubeHoverSettings(), screens: { [screen] })
        var saved: NSPoint?
        hover.onRestingPositionChange = { saved = $0 }

        hover.summonNear(point: NSPoint(x: 720, y: 450))
        #expect(hover.restingFrame.midX == 720)
        #expect(hover.restingFrame.midY == 450)
        #expect(saved == hover.restingFrame.origin)

        // Near edge gets clamped cleanly inside screen
        hover.summonNear(point: NSPoint(x: 10, y: 10))
        #expect(screen.contains(hover.restingFrame))
    }

    @Test func controlHoldSettingsPersistsSummonShortcutOptions() {
        let suite = "TCube.SummonShortcutTest.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }

        let settings = ControlHoldSettings(defaults: defaults)
        #expect(settings.summonShortcutEnabled == true)
        #expect(settings.summonNearPointer == false)

        settings.setSummonShortcutEnabled(false)
        settings.setSummonNearPointer(true)

        let reloaded = ControlHoldSettings(defaults: defaults)
        #expect(reloaded.summonShortcutEnabled == false)
        #expect(reloaded.summonNearPointer == true)
    }

    @Test func maintenanceDeleteBackupUpdatesPublishedBackupList() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let configURL = dir.appendingPathComponent("configuration.json")
        let model = AppModel(store: ConfigurationStore(url: configURL))
        defer { model.stopThemeCycle() }
        let maintenance = ConfigurationMaintenance(model: model)

        maintenance.createBackup()
        #expect(maintenance.backupFiles.count == 1)
        let created = try #require(maintenance.backupFiles.first)
        maintenance.deleteBackup(created)
        #expect(maintenance.backupFiles.isEmpty)
        #expect(maintenance.error == nil)
    }
}
