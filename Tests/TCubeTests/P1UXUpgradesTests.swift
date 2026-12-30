import AppKit
import CubeCore
import Testing
@testable import TCubeHost

private final class RecordingBrightnessHardware: DisplayBrightnessHardware, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: Double]
    private var writtenValues: [String: Double] = [:]
    init(_ initial: [String: Double]) { values = initial }
    var written: [String: Double] { lock.withLock { writtenValues } }
    func read(_ target: DisplayBrightnessTarget) async throws -> DisplayBrightnessSample {
        guard let v = lock.withLock({ values[target.uuid] }) else { throw DisplayBrightnessFailure.unsupported }
        return .init(fraction: v, backend: target.isBuiltIn ? .native : .ddc)
    }
    func write(_ fraction: Double, to target: DisplayBrightnessTarget, using backend: DisplayBrightnessBackend) async throws -> DisplayBrightnessSample {
        lock.withLock { values[target.uuid] = fraction; writtenValues[target.uuid] = fraction }
        return .init(fraction: fraction, backend: backend)
    }
}

@MainActor
@Suite(.serialized)
struct P1UXUpgradesTests {
    @Test func snippetLibraryModelExportsAndMergesOrReplacesPortableJSON() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = SnippetStore(url: dir.appendingPathComponent("content-library.json"))
        let model = SnippetLibraryModel(store: store)

        #expect(model.save(TextSnippet(title: "本地条目", group: "工作", body: "原内容")))
        let exported = try model.exportLibraryData()

        let incomingLib = SnippetLibrary(items: [
            model.items[0],
            TextSnippet(title: "来自 Windows", group: "跨平台", body: "Hello {{日期}}")
        ])
        let incomingData = try JSONEncoder().encode(incomingLib)

        // Merge keeps original and appends new
        #expect(model.importLibrary(from: incomingData, replace: false))
        #expect(model.items.count == 2)
        #expect(model.status.contains("新增 1 条"))

        // Replace restores exported 1-item snapshot
        #expect(model.importLibrary(from: exported, replace: true))
        #expect(model.items.count == 1)
        #expect(model.items[0].title == "本地条目")
    }

    @Test func brightnessControllerSetAllFractionsUpdatesOnlyControllableScreens() async throws {
        let builtIn = DisplayBrightnessTarget(id: 1, uuid: "builtin", name: "内建", isBuiltIn: true)
        let external = DisplayBrightnessTarget(id: 2, uuid: "external", name: "外接", isBuiltIn: false)
        let unsupported = DisplayBrightnessTarget(id: 3, uuid: "unsupported", name: "不支持", isBuiltIn: false)
        let hw = RecordingBrightnessHardware(["builtin": 0.4, "external": 0.5])
        let controller = DisplayBrightnessController(
            hardware: hw,
            targets: { [builtIn, external, unsupported] },
            debounce: { try await Task.sleep(for: .milliseconds(10)) })
        defer { controller.stop() }

        controller.beginTracking()
        for _ in 0..<100 {
            if !controller.rows.isEmpty && !controller.rows.contains(where: \.isLoading) { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        controller.setAllFractions(0.25)
        for _ in 0..<100 {
            if hw.written["builtin"] != nil && hw.written["external"] != nil { break }
            try await Task.sleep(for: .milliseconds(10))
        }

        #expect(hw.written["builtin"] == 0.25)
        #expect(hw.written["external"] == 0.25)
        #expect(hw.written["unsupported"] == nil)
    }

    @Test func portableLibraryCanImportItsOwnArchiveAboveTwoMiB() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let sourceStore = SnippetStore(url: dir.appendingPathComponent("source.json"))
        let library = SnippetLibrary(items: (0..<9).map { index in
            TextSnippet(title: "Item \(index)", body: String(repeating: "a", count: 250_000))
        })
        try sourceStore.save(library)
        let exported = try SnippetLibraryModel(store: sourceStore).exportLibraryData()
        #expect(exported.count > 2 * 1024 * 1024)
        let destination = SnippetLibraryModel(store: SnippetStore(url: dir.appendingPathComponent("destination.json")))

        #expect(destination.importLibrary(from: exported, replace: true))
        #expect(destination.library == library)
    }

    @Test func oversizedLegacySnippetStaysEditableLocallyButCannotClaimPortableExport() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = SnippetStore(url: dir.appendingPathComponent("content-library.json"))
        var legacy = TextSnippet(title: "Legacy", body: String(repeating: "😀", count: 131_073))
        try store.save(SnippetLibrary(items: [legacy]))
        let model = SnippetLibraryModel(store: store)
        legacy.title = "Edited locally"

        #expect(model.save(legacy))
        #expect(throws: (any Error).self) { try model.exportLibraryData() }
        #expect(try store.load().items == [legacy])
    }

    @Test func displayInputMenuRowAndSetupSupportThreeCustomPorts() throws {
        _ = NSApplication.shared
        let target = DisplayBrightnessTarget(id: 2, uuid: UUID().uuidString, name: "Studio", isBuiltIn: false)
        let p1 = try #require(DisplayInputPort(label: "MacBook", code: 27))
        let p2 = try #require(DisplayInputPort(label: "台式机", code: 15))
        let p3 = try #require(DisplayInputPort(label: "Switch", code: 17))
        let mapping = try #require(DisplayInputMapping(ports: [p1, p2, p3]))
        var switchedCodes: [UInt16] = []
        let rowView = DisplayInputMenuRow(
            row: .init(target: target, mapping: mapping, current: 27, busy: false),
            change: { _, _ in },
            changeCode: { _, code in switchedCodes.append(code) },
            configure: { _ in },
            reload: {})
        let control = try #require(rowView.subviews.compactMap { $0 as? NSSegmentedControl }.first)
        #expect(control.segmentCount == 3)
        #expect(control.label(forSegment: 0) == "MacBook")
        #expect(control.label(forSegment: 2) == "Switch")
        #expect(control.selectedSegment == 0)

        control.selectedSegment = 2
        NSApp.sendAction(control.action!, to: control.target, from: control)
        #expect(switchedCodes == [17])

        // Setup view round-trip for 3 ports
        let setup = DisplayInputSetupView(row: .init(target: target, mapping: mapping, current: 27, busy: false), onHelp: {})
        #expect(setup.labelFields[0].stringValue == "MacBook")
        #expect(setup.codeFields[2].stringValue == "17")
        #expect(setup.buildMapping() == mapping)
    }
}
