import Foundation
import Testing
@testable import CubeCore

struct P1CoreUpgradesTests {
    @Test func templateResolvesBuiltInVariablesDefaultsAndOptionalFields() throws {
        let template = SnippetTemplate("{{日期}} {{time}} | {{称呼:您好}} {{客户}}，附：{{剪贴板}}{{备注:}}")
        #expect(template.hasBuiltInVariables)
        #expect(template.fields == [
            SnippetTemplateField(name: "称呼", defaultValue: "您好"),
            SnippetTemplateField(name: "客户", defaultValue: nil),
            SnippetTemplateField(name: "备注", defaultValue: "")
        ])
        #expect(template.variables == ["称呼", "客户", "备注"])

        let fixedDate = Date(timeIntervalSince1970: 1_764_558_000) // UTC 2025-12-01 03:00:00
        let utc = try #require(TimeZone(secondsFromGMT: 0))
        let renderedDefault = template.render(["客户": "王总"], now: fixedDate, clipboard: "项目链接", timeZone: utc)
        #expect(renderedDefault == "2025-12-01 03:00 | 您好 王总，附：项目链接")

        let renderedOverride = template.render(["称呼": "Hi", "客户": "Alice", "备注": "（加急）"], now: fixedDate, clipboard: "doc", timeZone: utc)
        #expect(renderedOverride == "2025-12-01 03:00 | Hi Alice，附：doc（加急）")
    }

    @Test func snippetLibraryMergeDeduplicatesAndReassignsCollidingFieldIDs() throws {
        let sharedID = UUID()
        let sharedFieldID = UUID()
        let existing = SnippetLibrary(items: [
            TextSnippet(id: sharedID, title: "已有", body: "原文", fields: [SnippetField(id: sharedFieldID, label: "A", value: "1")])
        ])
        let incoming = SnippetLibrary(items: [
            TextSnippet(id: sharedID, title: "重复跳过", body: "不会被覆盖"),
            TextSnippet(title: "新增条目", body: "新内容", fields: [SnippetField(id: sharedFieldID, label: "B", value: "2")])
        ])
        let merged = try existing.merging(incoming)
        #expect(merged.added == 1)
        #expect(merged.skipped == 1)
        #expect(merged.library.items.count == 2)
        #expect(merged.library.items[0].title == "已有")
        #expect(merged.library.items[1].title == "新增条目")
        #expect(merged.library.items[1].fields[0].id != sharedFieldID)
    }

    @Test func extendedClipboardTextActionsTransformAndValidateSafely() throws {
        #expect(try ClipboardTextAction.cleanWhitespace.apply(to: "\n  hello  \n\n\n  world \n") == "hello\n\nworld")
        #expect(try ClipboardTextAction.deduplicateLines.apply(to: "b\na\nb\nc\na") == "b\na\nc")
        #expect(try ClipboardTextAction.sortLines.apply(to: "item10\nitem2\nitem1") == "item1\nitem2\nitem10")
        #expect(try ClipboardTextAction.joinSingleLine.apply(to: "  first \n\n second \n  third ") == "first second third")

        let extracted = try ClipboardTextAction.extractURLs.apply(to: "文档在 https://example.com/a，镜像 https://example.com/a 和 http://localhost:8080/test.")
        #expect(extracted == "https://example.com/a\nhttp://localhost:8080/test")
        #expect(throws: ClipboardTextProcessingError.noURLFound) {
            try ClipboardTextAction.extractURLs.apply(to: "没有链接的普通文本")
        }

        let encoded = try ClipboardTextAction.base64Encode.apply(to: "T-Cube 你好")
        #expect(try ClipboardTextAction.base64Decode.apply(to: encoded) == "T-Cube 你好")
        #expect(throws: ClipboardTextProcessingError.invalidBase64) {
            try ClipboardTextAction.base64Decode.apply(to: "%%%not-base64%%%")
        }

        let formatted = try ClipboardTextAction.timestampConvert.apply(to: "1700000000")
        #expect(formatted.count == 19)
        let roundTripped = try ClipboardTextAction.timestampConvert.apply(to: formatted)
        #expect(roundTripped == "1700000000")
        let millisFormatted = try ClipboardTextAction.timestampConvert.apply(to: "1700000000500")
        #expect(millisFormatted.hasSuffix(".500"))
        #expect(throws: ClipboardTextProcessingError.invalidTimestamp) {
            try ClipboardTextAction.timestampConvert.apply(to: "not-a-timestamp")
        }
    }

    @Test func displayInputMultiPortMappingAndStoreRemovalRemainBackwardCompatible() throws {
        // Legacy JSON still decodes cleanly as 2 default ports
        let legacyJSON = Data(#"{"typeC":15,"hdmi":17}"#.utf8)
        let legacy = try JSONDecoder().decode(DisplayInputMapping.self, from: legacyJSON)
        #expect(legacy == DisplayInputMapping(typeC: 15, hdmi: 17))
        #expect(legacy.ports.map(\.label) == ["Type-C", "HDMI"])

        // 3 custom ports round-trip and reject duplicates
        let p1 = try #require(DisplayInputPort(label: "MacBook", code: 27))
        let p2 = try #require(DisplayInputPort(label: "台式机", code: 15))
        let p3 = try #require(DisplayInputPort(label: "Switch", code: 17))
        let custom = try #require(DisplayInputMapping(ports: [p1, p2, p3]))
        let encoded = try JSONEncoder().encode(custom)
        let decoded = try JSONDecoder().decode(DisplayInputMapping.self, from: encoded)
        #expect(decoded == custom)
        #expect(decoded.port(for: 17)?.label == "Switch")
        let dup1 = try #require(DisplayInputPort(label: "A", code: 15))
        let dup2 = try #require(DisplayInputPort(label: "B", code: 15))
        #expect(DisplayInputMapping(ports: [dup1, dup2]) == nil)

        // Store save and remove
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: temp) }
        let store = DisplayInputStore(url: temp.appendingPathComponent("display-inputs.json"))
        let uuid = UUID().uuidString
        try store.save(custom, for: uuid)
        #expect(try store.mapping(for: uuid) == custom)
        try store.remove(for: uuid)
        #expect(try store.mapping(for: uuid) == nil)
    }
}
