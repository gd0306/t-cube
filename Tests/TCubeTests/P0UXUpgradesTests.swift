import AppKit
import CubeCore
import Testing
@testable import TCubeHost

private struct MockInputHW: DisplayInputHardware {
    func read(_ target: DisplayBrightnessTarget) async throws -> UInt16 { 15 }
    func write(_ value: UInt16, target: DisplayBrightnessTarget, mapping: DisplayInputMapping) async throws -> DisplayInputOutcome { .confirmed(value) }
}

private struct MockBrightnessHW: DisplayBrightnessHardware {
    func read(_ target: DisplayBrightnessTarget) async throws -> DisplayBrightnessSample { .init(fraction: 0.5, backend: .native) }
    func write(_ fraction: Double, to target: DisplayBrightnessTarget, using backend: DisplayBrightnessBackend) async throws -> DisplayBrightnessSample { .init(fraction: fraction, backend: backend) }
}

@MainActor
@Suite(.serialized)
struct P0UXUpgradesTests {
    @Test func faceExpansionFlipsToRightWhenCubeIsNearLeftEdge() {
        let screen = NSRect(x: 0, y: 0, width: 1440, height: 900)
        let size = NSSize(width: 248, height: 272)

        // Cube near left edge -> panel flips to right of cube
        let leftCube = NSRect(x: 10, y: 400, width: 164, height: 164)
        let flippedOrigin = FaceExpansionController.preferredOrigin(
            source: leftCube, anchor: NSRect(x: 90, y: 480, width: 2, height: 2), size: size, screens: [screen])
        #expect(flippedOrigin.x == leftCube.maxX + 12)

        // Cube on right side -> panel opens to left of cube
        let rightCube = NSRect(x: 1100, y: 400, width: 164, height: 164)
        let normalOrigin = FaceExpansionController.preferredOrigin(
            source: rightCube, anchor: NSRect(x: 1180, y: 480, width: 2, height: 2), size: size, screens: [screen])
        #expect(normalOrigin.x == rightCube.minX - size.width - 12)
    }

    @Test func displayInputMenuHidesWhenNoExternalDisplayAndKeepsOrderOnBrightnessRebuild() throws {
        _ = NSApplication.shared
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: temp) }
        let store = DisplayInputStore(url: temp.appendingPathComponent("display-inputs.json"))
        let builtIn = DisplayBrightnessTarget(id: 1, uuid: "builtin", name: "内建显示器", isBuiltIn: true)
        let external = DisplayBrightnessTarget(id: 2, uuid: "external", name: "外接显示器", isBuiltIn: false)

        // Case 1: Built-in only -> input menu inserts nothing even when menu opens
        let builtInMenu = NSMenu()
        let existing = NSMenuItem(title: "隐藏立方体", action: nil, keyEquivalent: "")
        builtInMenu.addItem(existing)
        let inputOnlyBuiltIn = DisplayInputMenu(menu: builtInMenu, controller: DisplayInputController(hardware: MockInputHW(), targets: { [builtIn] }, store: store))
        defer { inputOnlyBuiltIn.stop() }
        inputOnlyBuiltIn.beginTracking()
        #expect(builtInMenu.items.count == 1)
        #expect(builtInMenu.items.first === existing)

        // Case 2: External connected + brightness menu rebuilds -> input stays above brightness
        final class TargetsBox: @unchecked Sendable {
            var items: [DisplayBrightnessTarget]
            init(_ items: [DisplayBrightnessTarget]) { self.items = items }
        }
        let dualMenu = NSMenu()
        dualMenu.addItem(NSMenuItem(title: "隐藏立方体", action: nil, keyEquivalent: ""))
        let brightnessTargets = TargetsBox([builtIn])
        let brightnessController = DisplayBrightnessController(hardware: MockBrightnessHW(), targets: { brightnessTargets.items })
        let brightnessMenu = DisplayBrightnessMenu(menu: dualMenu, controller: brightnessController)
        let inputMenu = DisplayInputMenu(menu: dualMenu, controller: DisplayInputController(hardware: MockInputHW(), targets: { [builtIn, external] }, store: store))
        defer { inputMenu.stop(); brightnessMenu.stop() }
        brightnessMenu.beginTracking()
        inputMenu.beginTracking()

        // Trigger a rebuild of brightness section (simulating display plug/unplug)
        brightnessTargets.items = [builtIn, external]
        brightnessController.screenParametersChanged()

        let inputIndex = try #require(dualMenu.items.firstIndex(where: { $0.title == "显示器输入源" }))
        let brightnessIndex = try #require(dualMenu.items.firstIndex(where: { $0.title == "显示器亮度" }))
        #expect(inputIndex < brightnessIndex)
    }

    @Test func quickPanelKeyboardNavigationSupportsCopyAndDirectPaste() throws {
        _ = NSApplication.shared
        let board = NSPasteboard(name: .init("TCubeQuickKeyNav-\(UUID().uuidString)"))
        defer { board.releaseGlobally() }
        let history = ClipboardHistoryModel(pasteboard: board, schedulesPolling: false)
        var copied: [String] = []
        var pasted: [String] = []
        let quick = ClipboardQuickController(
            history: history,
            copyText: { copied.append($0); return true },
            copyImage: { _ in true },
            openManager: {},
            pasteText: { pasted.append($0); return true })
        defer { quick.stop(); history.shutdown() }

        history.enable()
        board.clearContents(); board.setString("first-item", forType: .string); history.poll()
        board.clearContents(); board.setString("second-item", forType: .string); history.poll()

        quick.show()
        #expect(quick.selectedID == history.entries[0].id)
        quick.moveSelection(by: 1)
        #expect(quick.selectedID == history.entries[1].id)
        #expect(quick.activateSelected(paste: true))
        #expect(pasted == ["first-item"])
        #expect(copied.isEmpty)

        quick.show()
        #expect(quick.activateSelected(paste: false))
        #expect(copied == ["second-item"])
    }

    @Test func builtInActionSlotDispatchesToHandlerAndHasValidIcon() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let model = AppModel(store: ConfigurationStore(url: dir.appendingPathComponent("configuration.json")))
        defer { model.stopThemeCycle() }

        var triggered: [BuiltInActionTarget] = []
        model.onBuiltInAction = { triggered.append($0) }
        let item = BuiltInActionTarget.clipboardHistory.item
        model.add(item, to: .front, preferredSlot: 0)
        #expect(LauncherService.icon(for: item).isValid)
        model.launch(slot: 0, face: .front)
        #expect(triggered == [.clipboardHistory])
    }

    @Test func controlHoldSettingsPersistsEnabledAndDuration() {
        let suiteName = "TCube.ControlHoldSettingsTest.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let settings = ControlHoldSettings(defaults: defaults)
        #expect(settings.isEnabled == true)
        #expect(settings.durationSeconds == 1.0)
        settings.setEnabled(false)
        settings.setDuration(0.5)

        let reloaded = ControlHoldSettings(defaults: defaults)
        #expect(reloaded.isEnabled == false)
        #expect(reloaded.durationSeconds == 0.5)
    }
}
