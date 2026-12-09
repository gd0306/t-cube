import CubeCore
import Foundation
import Testing

struct AIActionTargetTests {
    @Test func uriRoundTripsBuiltInAndCanonicalizesCustomUUID() {
        for target in AIActionTarget.builtInCases {
            #expect(AIActionTarget.match(target.url) == target)
            #expect(BuiltInActionTarget.match(target.url) == nil)
        }

        let id = UUID()
        let custom = AIActionTarget.custom(id)
        #expect(AIActionTarget.match(custom.url) == custom)

        let lowerURL = URL(string: "tcube://action/ai/custom/\(id.uuidString.lowercased())")!
        #expect(AIActionTarget.match(lowerURL) == custom)
        #expect(AIActionTarget.match(lowerURL)?.url.absoluteString == "tcube://action/ai/custom/\(id.uuidString)")
    }

    @Test func rejectsMalformedAIActionURIs() {
        let invalid = [
            "tcube://action/ai/unknown",
            "tcube://action/ai/custom/not-a-uuid",
            "tcube://action/ai/translate/",
            "tcube://action/ai//translate",
            "tcube://action/ai/translate?foo=1",
            "tcube://action/ai/translate?",
            "tcube://action/ai/translate#frag",
            "tcube://action/ai/translate#",
            "tcube://user@action/ai/translate",
            "tcube://action:8080/ai/translate",
            "https://action/ai/translate",
            "tcube://action/ai/custom/\(UUID().uuidString)/extra"
        ]
        for raw in invalid {
            if let url = URL(string: raw) {
                #expect(AIActionTarget.match(url) == nil, "Expected nil for \(raw)")
            }
        }
    }

    @Test func faceGroupAllowsFourDistinctAIActionsAndDeduplicatesCaseInsensitiveCustomUUID() throws {
        var config = CubeConfiguration()
        for target in AIActionTarget.communicationFacePreset {
            try config.add(target.item(), to: .front)
        }
        #expect(config.group(for: .front).slots.compactMap { $0 }.count == 4)

        let id = UUID()
        let upper = LauncherItem(url: URL(string: "tcube://action/ai/custom/\(id.uuidString)")!, name: "通报 A", kind: .action)
        let lower = LauncherItem(url: URL(string: "tcube://action/ai/custom/\(id.uuidString.lowercased())")!, name: "通报 B", kind: .action)
        try config.add(upper, to: .right)
        #expect(throws: ConfigurationError.duplicateItem) {
            try config.add(lower, to: .right)
        }
    }

    @Test func batchLaunchSkipsAIActionsAndHideCubeOnly() throws {
        for target in AIActionTarget.builtInCases {
            #expect(target.item().isBatchLaunchable == false)
        }
        #expect(AIActionTarget.custom(UUID()).item(title: "故障通报").isBatchLaunchable == false)
        #expect(BuiltInActionTarget.hideCube.item.isBatchLaunchable == false)
        #expect(BuiltInActionTarget.clipboardHistory.item.isBatchLaunchable == true)
        #expect(try WebsiteTarget.item(title: "Example", address: "https://example.com").isBatchLaunchable == true)
    }

    @Test func atomicReplaceGroupSucceedsWhenPresetActionAlreadyOccupiesAnotherSlot() throws {
        var config = CubeConfiguration()
        // Place captureTemplate in slot 0 before applying preset (where it belongs in slot 3).
        try config.place(AIActionTarget.captureTemplate.item(), to: .front, slot: 0)
        try config.replaceGroup(.front, name: "沟通面", slots: AIActionTarget.communicationFacePreset.map { $0.item() })

        let group = config.group(for: .front)
        #expect(group.name == "沟通面")
        #expect(group.slots.compactMap { $0 }.map(\.name) == ["中英互译", "润色改写", "提取待办", "整理成模板"])
    }
}
