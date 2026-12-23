import CubeCore
import Foundation
import Testing

struct ReleaseGuideTests {
    private let sampleCatalog: [ReleaseGuideEntry] = [
        ReleaseGuideEntry(
            version: ReleaseVersion("0.30.2")!,
            badge: "新功能向导",
            heading: "语音直达与剪贴板预测",
            pages: [
                ReleaseGuidePage(
                    id: "p1",
                    symbol: "mic.fill",
                    accentHex: "#2563EB",
                    title: "语音直达",
                    summary: "长按立方体说话。",
                    tip: "试试说打开运维面"
                ),
                ReleaseGuidePage(
                    id: "p2",
                    symbol: "wand.and.stars",
                    accentHex: "#7C3AED",
                    title: "隐私保护",
                    summary: "敏感凭证二次确认。",
                    tip: "随时重看",
                    actionTitle: "前往设置",
                    action: .openAISettings
                )
            ]
        ),
        ReleaseGuideEntry(
            version: ReleaseVersion("0.31.0")!,
            badge: "新功能向导",
            heading: "下一版功能",
            pages: [
                ReleaseGuidePage(
                    id: "p3",
                    symbol: "sparkles",
                    accentHex: "#0D9488",
                    title: "未来亮点",
                    summary: "仅在 0.31.0 及以上出现。",
                    tip: "预览"
                )
            ]
        )
    ]

    @Test func latestGuideSelectsNewestEligibleVersionAndIgnoresFutureEntries() {
        let v0302 = ReleaseGuidePlanner.latestGuide(
            for: ReleaseVersion("0.30.2")!,
            in: sampleCatalog
        )
        #expect(v0302?.version == ReleaseVersion("0.30.2")!)

        let v0303 = ReleaseGuidePlanner.latestGuide(
            for: ReleaseVersion("0.30.3")!,
            in: sampleCatalog
        )
        #expect(v0303?.version == ReleaseVersion("0.30.2")!)

        let v0299 = ReleaseGuidePlanner.latestGuide(
            for: ReleaseVersion("0.29.9")!,
            in: sampleCatalog
        )
        #expect(v0299 == nil)
    }

    @Test func pendingGuideShowsOncePerFeatureReleaseAndSkipsPatchReleases() {
        let v0302 = ReleaseVersion("0.30.2")!
        let v0303 = ReleaseVersion("0.30.3")!
        let v0310 = ReleaseVersion("0.31.0")!

        // Fresh install or upgrade from older version sees 0.30.2 guide.
        #expect(ReleaseGuidePlanner.pendingGuide(currentVersion: v0302, lastSeenVersion: nil, in: sampleCatalog)?.version == v0302)
        #expect(ReleaseGuidePlanner.pendingGuide(currentVersion: v0302, lastSeenVersion: ReleaseVersion("0.30.1")!, in: sampleCatalog)?.version == v0302)

        // Already seen 0.30.2 -> never shows again on 0.30.2 or bugfix patch 0.30.3.
        #expect(ReleaseGuidePlanner.pendingGuide(currentVersion: v0302, lastSeenVersion: v0302, in: sampleCatalog) == nil)
        #expect(ReleaseGuidePlanner.pendingGuide(currentVersion: v0303, lastSeenVersion: v0302, in: sampleCatalog) == nil)

        // Upgrading to 0.31.0 (which adds a new guide entry) shows 0.31.0 once.
        #expect(ReleaseGuidePlanner.pendingGuide(currentVersion: v0310, lastSeenVersion: v0302, in: sampleCatalog)?.version == v0310)
        #expect(ReleaseGuidePlanner.pendingGuide(currentVersion: v0310, lastSeenVersion: v0310, in: sampleCatalog) == nil)
    }

    @Test func defaultCatalogIncludes0310VoiceGuide() {
        let guide = ReleaseGuidePlanner.latestGuide(for: ReleaseVersion("0.31.0")!)
        #expect(guide != nil)
        #expect(guide?.version == ReleaseVersion("0.31.0")!)
        #expect((guide?.pages.count ?? 0) >= 3)
        #expect(guide?.pages.last?.action == .openAISettings)
    }

    @Test func stateStorePersistsAndToleratesCorruptFiles() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("tcube-guide-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appendingPathComponent("release-guide-state.json")
        let store = ReleaseGuideStateStore(url: file)

        #expect(store.loadLastSeenVersion() == nil)
        try store.saveLastSeenVersion(ReleaseVersion("0.30.2")!)
        #expect(store.loadLastSeenVersion() == ReleaseVersion("0.30.2")!)

        try "{corrupt json".write(to: file, atomically: true, encoding: .utf8)
        #expect(store.loadLastSeenVersion() == nil)
    }
}
