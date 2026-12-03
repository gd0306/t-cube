import Foundation
import Testing
import CubeCore

struct ClipboardAuditRegressionTests {
    @Test func pinSaturationRejectsNewClipboardTextWithoutEvictingAnything() throws {
        var history = ClipboardHistory()
        for index in 0..<ClipboardHistory.maximumEntryCount {
            let text = "entry \(index)"
            let recorded = history.record(text)
            #expect(recorded)
            let id = try #require(history.entries.first(where: { $0.text == text })?.id)
            let pinned = history.togglePin(id)
            #expect(pinned)
        }
        let previous = history.entries
        let rejected = history.record("new copy")
        #expect(!rejected)
        #expect(history.entries == previous)
        let unpinned = history.togglePin(previous[0].id)
        #expect(unpinned)
        let recorded = history.record("new copy")
        #expect(recorded)
        #expect(history.entries.contains(where: { $0.text == "new copy" }))
    }

    @Test func pinSaturationRejectsNewImageWhenOnlyPinnedImagesFillTheByteBudget() throws {
        var history = ClipboardHistory()
        for byte in 0..<4 {
            let data = Data(repeating: UInt8(byte), count: ClipboardHistory.maximumImageBytes)
            let recorded = history.recordImage(pngData: data, thumbnailPNG: Data([1]), width: 1, height: 1)
            #expect(recorded)
            let id = try #require(history.images.first(where: { $0.pngData == data })?.id)
            let pinned = history.toggleImagePin(id)
            #expect(pinned)
        }
        let previous = history.images
        let rejected = history.recordImage(pngData: Data([7]), thumbnailPNG: Data([1]), width: 1, height: 1)
        #expect(!rejected)
        #expect(history.images == previous)
    }

    @Test func timestampsRejectInvalidDatesAndRoundTripEarlyAndFractionalValues() throws {
        let convert = ClipboardTextAction.timestampConvert
        for invalid in ["2026-02-30", "2026-02-30T12:00:00Z", "2026-12-01 24:01:00", "2026-12-01T00:00:00-99:00"] {
            #expect(throws: ClipboardTextProcessingError.invalidTimestamp) { try convert.apply(to: invalid) }
        }
        for timestamp in ["0", "946684800", "-0.500", "1700000000.500", "253402214400"] {
            #expect(try convert.apply(to: convert.apply(to: timestamp)) == timestamp)
        }
        #expect(try convert.apply(to: "1969-12-31T23:59:59.500Z") == "-0.500")
        #expect(try convert.apply(to: "2000-01-01T08:00:00+08:00") == "946684800")
    }
}
