import Foundation
import Testing
import CubeCore
@testable import TCubeHost

@Test @MainActor func importedUnknownExtensionUsesClassicAppearanceAndLeavesOtherFilesAlone() throws {
    defer { AppDistribution.configure(.community) }
    let registry = try TCubeHostBootstrap.prepareRegistry(distribution: .community, extensions: [])
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let url = dir.appendingPathComponent("configuration.json")
    let sibling = dir.appendingPathComponent("extension-state.json")
    let bytes = Data("keep this opaque state".utf8)
    try bytes.write(to: sibling)
    var config = CubeConfiguration()
    config.scale = 1.25
    var json = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(config)) as? [String: Any])
    json["equippedThemeId"] = "external-theme"
    try JSONSerialization.data(withJSONObject: json).write(to: url)
    let model = AppModel(store: ConfigurationStore(url: url))
    defer { model.stopThemeCycle() }
    registry.connect(model)
    #expect(model.configuration.scale == 1.25)
    #expect(model.configuration.appearance == config.appearance)
    #expect(!model.hasExtensionLayer)
    #expect(model.extensionStyle?() == nil)
    #expect(registry.lifecycleViews().isEmpty)
    #expect(registry.menuItems().isEmpty)
    model.change { $0.scale = 1 }
    #expect(try Data(contentsOf: sibling) == bytes)
}
