import Foundation
import Testing
@testable import CubeCore

struct P0CoreUpgradesTests {
    @Test func renameItemUpdatesOnlyDisplayNameAndRejectsBlankNames() throws {
        var config = CubeConfiguration()
        let original = try WebsiteTarget.item(title: "旧标题", address: "https://example.com/docs")
        try config.add(original, to: .front)
        try config.renameItem(in: .front, slot: 0, to: "  新标题  ")
        let updated = try #require(config.group(for: .front).slots[0])
        #expect(updated.name == "新标题")
        #expect(updated.url == original.url)
        #expect(updated.id == original.id)
        #expect(updated.kind == original.kind)

        let snapshot = config
        #expect(throws: ConfigurationError.invalidName) {
            try config.renameItem(in: .front, slot: 0, to: "   ")
        }
        #expect(throws: ConfigurationError.emptySlot) {
            try config.renameItem(in: .front, slot: 1, to: "有效名称")
        }
        #expect(config == snapshot)
    }

    @Test func moveItemAcrossFacesMovesSwapsAndRollsBackAtomicallyOnError() throws {
        var config = CubeConfiguration()
        let first = try WebsiteTarget.item(title: "文档", address: "https://example.com/1")
        let second = try WebsiteTarget.item(title: "仓库", address: "https://example.com/2")
        try config.add(first, to: .front)
        try config.add(second, to: .right)

        // Move to first empty slot on another face
        try config.moveItem(from: .front, slot: 0, to: .right)
        #expect(config.group(for: .front).slots[0] == nil)
        #expect(config.group(for: .right).slots[0] == second)
        #expect(config.group(for: .right).slots[1] == first)

        // Swap across faces when target slot is occupied
        let third = try WebsiteTarget.item(title: "仪表盘", address: "https://example.com/3")
        try config.add(third, to: .front)
        try config.moveItem(from: .front, slot: 0, to: .right, slot: 0)
        #expect(config.group(for: .front).slots[0] == second)
        #expect(config.group(for: .right).slots[0] == third)

        // Duplicate rejection keeps configuration unchanged
        let dup = try WebsiteTarget.item(title: "仓库重复", address: "https://example.com/2")
        try config.add(dup, to: .left)
        let before = config
        #expect(throws: ConfigurationError.duplicateItem) {
            try config.moveItem(from: .left, slot: 0, to: .front)
        }
        #expect(config == before)
    }

    @Test func builtInActionsValidateAndSurviveRoundTrips() throws {
        var config = CubeConfiguration()
        let faces: [CubeFace] = [.bottom, .top, .front, .back, .left, .right]
        for (index, action) in BuiltInActionTarget.allCases.enumerated() {
            try config.add(action.item, to: faces[index / 4])
        }
        let encoded = try JSONEncoder().encode(config)
        let decoded = try JSONDecoder().decode(CubeConfiguration.self, from: encoded)
        #expect(decoded == config)

        let unknown = LauncherItem(url: URL(string: "tcube://action/unknown")!, name: "未知", kind: .action)
        #expect(throws: ConfigurationError.invalidItem) {
            try config.add(unknown, to: .right)
        }
    }

    @Test func websiteAddressNormalizationAddsHttpsForBareDomains() {
        #expect(WebsiteTarget.normalizedAddress("github.com/gd0306/t-cube") == "https://github.com/gd0306/t-cube")
        #expect(WebsiteTarget.normalizedAddress("  example.com  ") == "https://example.com")
        #expect(WebsiteTarget.normalizedAddress("http://localhost:3000") == "http://localhost:3000")
        #expect(WebsiteTarget.normalizedAddress("https://already.valid") == "https://already.valid")
        #expect(WebsiteTarget.normalizedAddress("not a url") == "not a url")
    }

    @Test func pinnedClipboardEntriesStayAheadAndSurviveEviction() {
        var history = ClipboardHistory()
        let base = Date(timeIntervalSince1970: 1_000)
        history.record("pinned-secret", at: base)
        let pinnedID = history.entries[0].id
        #expect(history.togglePin(pinnedID) == true)
        #expect(history.entries[0].isPinned)

        for index in 1...105 {
            history.record("entry-\(index)", at: base.addingTimeInterval(Double(index)))
        }
        #expect(history.entries.count == ClipboardHistory.maximumEntryCount)
        #expect(history.entries.first?.id == pinnedID)
        #expect(history.entries.first?.isPinned == true)
        // Re-editing preserves pin state
        #expect(history.updateText(id: pinnedID, text: "pinned-updated") == true)
        #expect(history.entries.first?.isPinned == true)
        #expect(history.entries.first?.text == "pinned-updated")
    }

    @Test func pinnedClipboardImagesStayAheadAndSurviveEviction() {
        var history = ClipboardHistory()
        let base = Date(timeIntervalSince1970: 2_000)
        let thumb = Data([1, 2, 3])
        #expect(history.recordImage(pngData: Data([10, 20]), thumbnailPNG: thumb, width: 10, height: 10, at: base) == true)
        let pinnedID = history.images[0].id
        #expect(history.toggleImagePin(pinnedID) == true)
        for index in 1...12 {
            #expect(history.recordImage(pngData: Data([UInt8(index), 99]), thumbnailPNG: thumb, width: 10, height: 10, at: base.addingTimeInterval(Double(index))) == true)
        }
        #expect(history.images.count == ClipboardHistory.maximumImageCount)
        #expect(history.images.first?.id == pinnedID)
        #expect(history.images.first?.isPinned == true)
    }

    @Test func controlHoldGestureRespectsConfigurableDuration() {
        var fast = ControlHoldGesture(duration: 0.5)
        #expect(fast.update(controlHeld: false, interrupted: false, at: 0) == false)
        #expect(fast.update(controlHeld: true, interrupted: false, at: 0.1) == false)
        #expect(fast.update(controlHeld: true, interrupted: false, at: 0.4) == false)
        #expect(fast.update(controlHeld: true, interrupted: false, at: 0.59) == false)
        #expect(fast.update(controlHeld: true, interrupted: false, at: 0.6) == true)

        var slow = ControlHoldGesture(duration: 1.5)
        #expect(slow.update(controlHeld: false, interrupted: false, at: 0) == false)
        #expect(slow.update(controlHeld: true, interrupted: false, at: 0.1) == false)
        for step in [0.4, 0.8, 1.2, 1.55] {
            #expect(slow.update(controlHeld: true, interrupted: false, at: step) == false)
        }
        #expect(slow.update(controlHeld: true, interrupted: false, at: 1.6) == true)
    }
}
