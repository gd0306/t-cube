import AppKit
import CubeCore
import SwiftUI

private extension CollectibleRarity {
    var accentColor: Color {
        switch self {
        case .r: Color(red: 0.24, green: 0.76, blue: 1.0)     // 苍蓝
        case .sr: Color(red: 0.70, green: 0.36, blue: 1.0)    // 幻紫
        case .ssr: Color(red: 1.0, green: 0.22, blue: 0.30)   // 绯红
        case .ur: Color(red: 1.0, green: 0.78, blue: 0.16)    // 鎏金
        case .sp: Color(red: 1.0, green: 0.56, blue: 0.86)    // 虹彩主辉
        }
    }

    var secondaryColor: Color {
        switch self {
        case .r: Color(red: 0.62, green: 0.94, blue: 1.0)
        case .sr: Color(red: 0.90, green: 0.72, blue: 1.0)
        case .ssr: Color(red: 1.0, green: 0.60, blue: 0.44)
        case .ur: Color(red: 1.0, green: 0.94, blue: 0.56)
        case .sp: Color(red: 0.38, green: 0.88, blue: 1.0)
        }
    }

    var badgeGradient: LinearGradient {
        if self == .sp {
            return LinearGradient(
                colors: [
                    Color(red: 1.0, green: 0.30, blue: 0.48),
                    Color(red: 1.0, green: 0.78, blue: 0.22),
                    Color(red: 0.22, green: 0.90, blue: 0.76),
                    Color(red: 0.58, green: 0.40, blue: 1.0)
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
        }
        return LinearGradient(
            colors: [accentColor, secondaryColor],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
    }

    var burstLabel: String {
        switch self {
        case .r: "苍蓝星辉共鸣"
        case .sr: "紫耀能场觉醒"
        case .ssr: "绯红临界爆发"
        case .ur: "鎏金天穹降临"
        case .sp: "神话星虹视界坍缩"
        }
    }
}

private enum CollectibleCardDensity {
    case comfortable // 1...3 owned
    case balanced    // 4...6 owned
    case compact     // 7...10 owned
    case dense       // 11...19 owned
    case codex       // 19-theme modal codex (4 columns)

    static func forOwnedCount(_ count: Int) -> CollectibleCardDensity {
        switch count {
        case ...3: return .comfortable
        case 4...6: return .balanced
        case 7...10: return .compact
        default: return .dense
        }
    }

    var columnCount: Int {
        switch self {
        case .comfortable, .balanced: return 3
        case .compact, .codex: return 4
        case .dense: return 5
        }
    }

    var gridSpacing: CGFloat {
        switch self {
        case .comfortable, .codex: return 10
        case .balanced, .compact: return 8
        case .dense: return 6
        }
    }

    var artworkSize: CGFloat {
        switch self {
        case .comfortable: return 58
        case .balanced: return 46
        case .compact: return 40
        case .dense: return 34
        case .codex: return 54
        }
    }

    var summaryLineLimit: Int {
        switch self {
        case .comfortable, .codex: return 2
        case .balanced: return 1
        case .compact, .dense: return 0
        }
    }

    var titleFontSize: CGFloat {
        switch self {
        case .comfortable, .codex: return 13
        case .balanced: return 12.5
        case .compact: return 12
        case .dense: return 11
        }
    }

    var cardPadding: CGFloat {
        switch self {
        case .comfortable, .codex: return 10
        case .balanced: return 9
        case .compact: return 8
        case .dense: return 6
        }
    }

    var cardSpacing: CGFloat {
        switch self {
        case .comfortable, .codex: return 7
        case .balanced: return 6
        case .compact: return 5
        case .dense: return 4
        }
    }

    var cornerRadius: CGFloat {
        switch self {
        case .dense: return 8
        case .compact: return 9
        default: return 10
        }
    }

    var usesMiniControl: Bool {
        self == .dense
    }
}

/// Owned collectible themes card and gacha/codex entry embedded in Appearance settings.
struct CollectibleGalleryView: View {
    @ObservedObject var collectibles: CollectibleModel
    @State private var showsCeremonySheet = false
    @State private var showsCodexSheet = false

    private var ownedSpecs: [CollectibleThemeSpec] {
        CollectibleCatalog.all.filter { collectibles.galleryState.isOwned($0.id) }
    }

    private var ownedDensity: CollectibleCardDensity {
        CollectibleCardDensity.forOwnedCount(ownedSpecs.count)
    }

    private var ownedColumns: [GridItem] {
        Array(repeating: GridItem(.flexible(), spacing: ownedDensity.gridSpacing), count: ownedDensity.columnCount)
    }

    var body: some View {
        Section {
            VStack(alignment: .leading, spacing: 14) {
                headerRow
                if collectibles.isReadOnlyProtected || collectibles.loadErrorMessage != nil {
                    readOnlyBanner
                }
                galleryStatusRow
                if ownedSpecs.isEmpty {
                    emptyOwnedPlaceholder
                } else {
                    LazyVGrid(columns: ownedColumns, spacing: ownedDensity.gridSpacing) {
                        ForEach(ownedSpecs, id: \.id) { spec in
                            CollectibleTierCard(spec: spec, collectibles: collectibles, density: ownedDensity)
                        }
                    }
                    .animation(.spring(response: 0.34, dampingFraction: 0.86), value: ownedSpecs.count)
                }
                if !ownedSpecs.isEmpty || collectibles.activePresentation != nil {
                    footerActions
                }
            }
            .padding(.vertical, 4)
        } header: {
            Text("星穹收藏")
        }
        .sheet(isPresented: $showsCeremonySheet) {
            AstralGachaCeremonySheet(collectibles: collectibles)
        }
        .sheet(isPresented: $showsCodexSheet) {
            CollectibleCodexSheet(collectibles: collectibles)
        }
    }

    private var headerRow: some View {
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Image(systemName: "sparkles")
                        .foregroundStyle(Color(red: 0.56, green: 0.62, blue: 1.0))
                    Text("星穹收藏主题")
                        .font(.system(size: 14, weight: .semibold))
                }
                Text("通过星穹祈愿解锁 3D 万象收藏主题，开启省电模式下静置时自动 0Hz 省电")
                    .font(InterfaceTypography.detail)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            Button("主题图鉴") {
                showsCodexSheet = true
            }
            .buttonStyle(.bordered)
            .help("查看全部收藏主题与解锁进度")

            Button("星穹祈愿") {
                showsCeremonySheet = true
            }
            .buttonStyle(.borderedProminent)
            .overlay(alignment: .topTrailing) {
                let galleryTickets = collectibles.isReadOnlyProtected ? 0 : max(0, collectibles.galleryState.drawTickets)
                if !collectibles.isReadOnlyProtected && (galleryTickets > 0 || collectibles.galleryState.hasResetFreeDraw) {
                    Circle()
                        .fill(Color(red: 1.0, green: 0.27, blue: 0.27))
                        .frame(width: 9, height: 9)
                        .overlay(
                            Circle()
                                .strokeBorder(Color(nsColor: .windowBackgroundColor), lineWidth: 1.5)
                        )
                        .offset(x: 3, y: -3)
                        .allowsHitTesting(false)
                        .accessibilityLabel("还有 \(galleryTickets + (collectibles.galleryState.hasResetFreeDraw ? 1 : 0)) 次星穹祈愿机会")
                }
            }
            .help("开启星穹祈愿与查看剩余祈愿机会")
        }
    }

    private var emptyOwnedPlaceholder: some View {
        HStack(spacing: 8) {
            Image(systemName: "cube.transparent")
                .foregroundStyle(.secondary)
            Text("暂未拥有收藏主题，点击「星穹祈愿」解锁，或在「主题图鉴」中浏览全部主题。")
                .font(InterfaceTypography.detail)
                .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 10)
                .fill(Color.secondary.opacity(0.06))
                .overlay(
                    RoundedRectangle(cornerRadius: 10)
                        .strokeBorder(Color.secondary.opacity(0.14), lineWidth: 1)
                )
        )
    }

    private var readOnlyBanner: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .foregroundStyle(.orange)
                Text(collectibles.isReadOnlyProtected ? "收藏存档处于只读保护模式" : "无法保存或读取收藏存档")
                    .font(.system(size: 13, weight: .semibold))
            }
            if let message = collectibles.loadErrorMessage {
                Text(message)
                    .font(InterfaceTypography.detail)
                    .foregroundStyle(.secondary)
            }
            Text(collectibles.storagePath)
                .font(InterfaceTypography.detail.monospaced())
                .foregroundStyle(.primary)
                .textSelection(.enabled)
            HStack(spacing: 8) {
                Button("在访达中显示") {
                    collectibles.revealStorageInFinder()
                }
                .controlSize(.small)
                Button("重新读取") {
                    collectibles.reload()
                }
                .controlSize(.small)
                Spacer(minLength: 0)
                if collectibles.isReadOnlyProtected {
                    Text("原文件未改动，修复后点击「重新读取」即可恢复")
                        .font(InterfaceTypography.detail)
                        .foregroundStyle(.secondary)
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 10)
                .fill(Color.orange.opacity(0.10))
                .overlay(
                    RoundedRectangle(cornerRadius: 10)
                        .strokeBorder(Color.orange.opacity(0.35), lineWidth: 1)
                )
        )
    }

    private var galleryStatusRow: some View {
        HStack(spacing: 8) {
            Text("已拥有主题 (\(ownedSpecs.count))")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(.secondary)
            Spacer(minLength: 8)
            activeStatusBadge
        }
    }

    @ViewBuilder
    private var activeStatusBadge: some View {
        if let equipped = collectibles.galleryState.effectiveEquippedThemeID {
            let spec = CollectibleCatalog.spec(for: equipped)
            Text("当前佩戴：\(spec.displayName)")
                .font(InterfaceTypography.detail.weight(.medium))
                .foregroundStyle(spec.rarity.accentColor)
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(spec.rarity.accentColor.opacity(0.14), in: Capsule())
        } else {
            Text("当前：经典外观")
                .font(InterfaceTypography.detail)
                .foregroundStyle(.secondary)
        }
    }

    private var footerActions: some View {
        let hasEquipped = collectibles.state.effectiveEquippedThemeID != nil && !collectibles.isReadOnlyProtected
        return HStack(spacing: 10) {
            Button("卸下收藏主题（恢复经典外观）") {
                collectibles.clearEquippedForClassicAppearance()
            }
            .disabled(!hasEquipped)

            Spacer(minLength: 8)

            Button("重播桌面觉醒特效") {
                collectibles.replayAwakening()
            }
            .disabled(collectibles.activePresentation == nil)
        }
    }
}

/// Dedicated modal codex showing all 19 collectible themes in a crisp 4-column scrollable gallery.
private struct CollectibleCodexSheet: View {
    @ObservedObject var collectibles: CollectibleModel
    @Environment(\.dismiss) private var dismiss

    private let columns = Array(repeating: GridItem(.flexible(), spacing: 10), count: 4)

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .center, spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("主题图鉴")
                        .font(.system(size: 18, weight: .semibold))
                    Text("已收录 \(collectibles.galleryState.ownedCount) / \(CollectibleCatalog.all.count) · 通过「星穹祈愿」收集解锁更多主题")
                        .font(InterfaceTypography.detail)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                Button("完成") {
                    dismiss()
                }
                .keyboardShortcut(.cancelAction)
            }

            ScrollView {
                LazyVGrid(columns: columns, spacing: 10) {
                    ForEach(CollectibleCatalog.all, id: \.id) { spec in
                        CollectibleTierCard(spec: spec, collectibles: collectibles, density: .codex)
                    }
                }
                .padding(.vertical, 2)
                .padding(.trailing, 4)
            }
            .frame(maxHeight: 540)
        }
        .padding(20)
        .frame(width: 780)
    }
}

private struct CollectibleTierCard: View {
    let spec: CollectibleThemeSpec
    @ObservedObject var collectibles: CollectibleModel
    let density: CollectibleCardDensity

    private var ownership: CollectibleOwnership? {
        collectibles.galleryState.owned[spec.id.rawValue]
    }

    private var isOwned: Bool {
        collectibles.galleryState.isOwned(spec.id)
    }

    private var ownedCount: Int {
        ownership?.count ?? 0
    }

    private var editionBadge: String? {
        guard let serial = ownership?.serialNumber else { return nil }
        if let limit = ownership?.editionLimit {
            return String(format: "#%02d/%d", serial, limit)
        }
        return String(format: "#%02d", serial)
    }

    private var isEquipped: Bool {
        collectibles.galleryState.effectiveEquippedThemeID == spec.id
    }

    private var compactMetaText: String {
        if let editionBadge {
            return editionBadge
        }
        if ownedCount > 1 {
            return "×\(ownedCount)"
        }
        return density == .dense ? "✓" : "已拥有"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: density.cardSpacing) {
            HStack(spacing: 4) {
                Text(spec.rarity.rawValue)
                    .font(.system(size: density == .dense ? 9 : 10, weight: .bold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, density == .dense ? 5 : 6)
                    .padding(.vertical, density == .dense ? 1.5 : 2)
                    .background(spec.rarity.badgeGradient, in: Capsule())
                Spacer(minLength: 0)
                if isOwned {
                    Text(compactMetaText)
                        .font(.system(size: density == .dense ? 9.5 : 10, weight: .medium).monospacedDigit())
                        .foregroundStyle(spec.rarity.accentColor)
                        .lineLimit(1)
                } else {
                    Text("未拥有")
                        .font(.system(size: 10))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }

            HStack {
                Spacer(minLength: 0)
                CollectibleThemeArtworkView(
                    spec: spec,
                    size: density.artworkSize,
                    showAura: isOwned
                )
                .opacity(isOwned ? 1.0 : 0.72)
                Spacer(minLength: 0)
            }

            VStack(alignment: density.summaryLineLimit == 0 ? .center : .leading, spacing: 2) {
                Text(spec.displayName)
                    .font(.system(size: density.titleFontSize, weight: .semibold))
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: density.summaryLineLimit == 0 ? .center : .leading)
                    .foregroundStyle(isOwned ? .primary : .secondary)

                if density.summaryLineLimit > 0 {
                    Text(spec.summary)
                        .font(.system(size: 10))
                        .foregroundStyle(.secondary)
                        .lineLimit(density.summaryLineLimit)
                        .frame(
                            height: density.summaryLineLimit == 2 ? 27 : 14,
                            alignment: .topLeading
                        )
                }
            }

            Spacer(minLength: 0)

            actionButton
        }
        .padding(density.cardPadding)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .background(
            RoundedRectangle(cornerRadius: density.cornerRadius)
                .fill(cardFill)
                .overlay(
                    RoundedRectangle(cornerRadius: density.cornerRadius)
                        .strokeBorder(borderColor, lineWidth: isEquipped ? 1.5 : 1)
                )
        )
        .help("\(spec.displayName)（\(spec.englishName)）：\(spec.summary)")
    }

    private var cardFill: Color {
        if isEquipped {
            return spec.rarity.accentColor.opacity(0.14)
        }
        if isOwned {
            return spec.rarity.accentColor.opacity(0.06)
        }
        return Color.secondary.opacity(0.05)
    }

    private var borderColor: Color {
        if isEquipped {
            return spec.rarity.accentColor.opacity(0.85)
        }
        if isOwned {
            return spec.rarity.accentColor.opacity(0.32)
        }
        return Color.secondary.opacity(0.18)
    }

    @ViewBuilder
    private var actionButton: some View {
        let controlSize: ControlSize = density.usesMiniControl ? .mini : .small
        if isOwned {
            if isEquipped {
                Button("已佩戴") {}
                    .controlSize(controlSize)
                    .buttonStyle(.borderedProminent)
                    .tint(spec.rarity.accentColor)
                    .disabled(true)
                    .frame(maxWidth: .infinity)
            } else {
                Button("佩戴") {
                    collectibles.equip(spec.id)
                }
                .controlSize(controlSize)
                .buttonStyle(.bordered)
                .disabled(collectibles.isReadOnlyProtected)
                .frame(maxWidth: .infinity)
            }
        } else {
            Button("未解锁") {}
                .controlSize(controlSize)
                .buttonStyle(.bordered)
                .disabled(true)
                .frame(maxWidth: .infinity)
        }
    }
}

/// Cached loader for bundled 3D collectible theme preview PNGs.
@MainActor
private enum CollectiblePreviewImageCache {
    private static var cache: [CollectibleThemeID: NSImage] = [:]

    static func image(for themeID: CollectibleThemeID) -> NSImage? {
        if let existing = cache[themeID] {
            return existing
        }
        let filename = themeID.rawValue
        let candidateURLs: [URL?] = [
            Bundle.main.url(forResource: filename, withExtension: "png", subdirectory: "CollectiblePreviews"),
            Bundle.main.resourceURL?
                .appendingPathComponent("CollectiblePreviews", isDirectory: true)
                .appendingPathComponent("\(filename).png"),
            URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
                .appendingPathComponent("Resources/CollectiblePreviews/\(filename).png")
        ]
        for url in candidateURLs.compactMap({ $0 }) {
            if let loaded = NSImage(contentsOf: url) {
                cache[themeID] = loaded
                return loaded
            }
        }
        return nil
    }
}

/// Renders a theme's real bundled 3D preview image with a soft rarity aura (falls back gracefully in bare unit tests).
private struct CollectibleThemeArtworkView: View {
    let spec: CollectibleThemeSpec
    let size: CGFloat
    var showAura: Bool = true

    var body: some View {
        ZStack {
            if showAura {
                Circle()
                    .fill(
                        RadialGradient(
                            colors: [spec.rarity.accentColor.opacity(0.38), spec.rarity.secondaryColor.opacity(0.12), Color.clear],
                            center: .center,
                            startRadius: size * 0.08,
                            endRadius: size * 0.62
                        )
                    )
                    .frame(width: size * 1.18, height: size * 1.18)
            }
            if let nsImage = CollectiblePreviewImageCache.image(for: spec.id) {
                Image(nsImage: nsImage)
                    .resizable()
                    .interpolation(.high)
                    .aspectRatio(contentMode: .fit)
                    .frame(width: size, height: size)
            } else {
                RoundedRectangle(cornerRadius: size * 0.24, style: .continuous)
                    .fill(spec.rarity.badgeGradient.opacity(0.55))
                    .frame(width: size * 0.68, height: size * 0.68)
                    .overlay(
                        Image(systemName: "cube.transparent")
                            .font(.system(size: size * 0.30, weight: .light))
                            .foregroundStyle(.white.opacity(0.92))
                    )
            }
        }
        .frame(width: size, height: size)
    }
}

/// Color tier driving the chest-opening light beam ceremony:
/// R -> blue, SR -> purple, SSR -> red, UR -> gold, SP -> mythic rainbow spectrum.
private enum GachaCeremonyLightTier: Equatable {
    case blue
    case purple
    case red
    case gold
    case rainbow

    init(highestRarity: CollectibleRarity) {
        switch highestRarity {
        case .r:
            self = .blue
        case .sr:
            self = .purple
        case .ssr:
            self = .red
        case .ur:
            self = .gold
        case .sp:
            self = .rainbow
        }
    }

    /// Total opening animation duration scales up per tier so every single rung gets satisfying anticipation.
    var totalDuration: Double {
        switch self {
        case .blue: return 3.60
        case .purple: return 4.60
        case .red: return 5.60
        case .gold: return 6.60
        case .rainbow: return 7.60
        }
    }

    var climaxFlashDelayMs: Int {
        Int(((totalDuration - 0.34) * 1000.0).rounded())
    }

    /// Normalized progress marks `[sealed->blue, blue->purple, ...]` for sequential ladder escalation.
    var escalationMarks: [Double] {
        switch self {
        case .blue: return [0.20]
        case .purple: return [0.16, 0.46]
        case .red: return [0.14, 0.36, 0.58]
        case .gold: return [0.12, 0.30, 0.47, 0.65]
        case .rainbow: return [0.10, 0.24, 0.38, 0.52, 0.68]
        }
    }

    var openStartProgress: Double {
        switch self {
        case .blue: return 0.78
        case .purple: return 0.80
        case .red: return 0.82
        case .gold: return 0.84
        case .rainbow: return 0.86
        }
    }
}

/// Deep-space gacha reveal sheet embedded inside the Settings window.
private struct AstralGachaCeremonySheet: View {
    private enum CeremonyPhase {
        case ready
        case converging(
            count: Int,
            tier: GachaCeremonyLightTier,
            startedAt: Date,
            records: [CollectibleDrawRecord],
            newThemeIDs: Set<CollectibleThemeID>,
            selectedIndex: Int
        )
        case revealed(records: [CollectibleDrawRecord], newThemeIDs: Set<CollectibleThemeID>, selectedIndex: Int)
    }

    @ObservedObject var collectibles: CollectibleModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var envReduceMotion

    @State private var phase: CeremonyPhase = .ready
    @State private var flashOpacity: Double = 0
    @State private var flashTier: GachaCeremonyLightTier = .blue
    @State private var errorMessage: String?
    @State private var animationTask: Task<Void, Never>?
    @State private var showcaseIndex: Int = CollectibleCatalog.all.count - 1 // Start spotlight on SP Event Horizon, then cycle smoothly.
    @State private var showcaseTask: Task<Void, Never>?

    private var reduceMotion: Bool {
        envReduceMotion || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    }

    private var drawButtonTitle: String {
        if collectibles.isStarterFreeDrawAvailable {
            return "免费开启首次星穹祈愿"
        }
        return "开启星穹祈愿"
    }

    private var canDismiss: Bool {
        switch phase {
        case .ready, .revealed:
            return !collectibles.isDrawing
        case .converging:
            return false
        }
    }

    private var isMultiReveal: Bool {
        if case .revealed(let records, _, _) = phase, records.count > 1 {
            return true
        }
        return false
    }

    private var showcaseSpec: CollectibleThemeSpec {
        let all = CollectibleCatalog.all
        return all[(showcaseIndex % all.count + all.count) % all.count]
    }

    var body: some View {
        ZStack {
            cosmicBackground
            VStack(spacing: 12) {
                switch phase {
                case .ready:
                    readyView
                case .converging(let count, let tier, let startedAt, _, _, _):
                    AstralReliquaryOpeningStageView(
                        count: count,
                        tier: tier,
                        startedAt: startedAt,
                        reduceMotion: reduceMotion
                    )
                case .revealed(let records, let newThemeIDs, let selectedIndex):
                    revealedView(records: records, newThemeIDs: newThemeIDs, selectedIndex: selectedIndex)
                }
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 20)

            if flashOpacity > 0.001 {
                ceremonyFlashOverlay
                    .opacity(flashOpacity)
                    .ignoresSafeArea()
                    .allowsHitTesting(false)
            }
        }
        .overlay(alignment: .bottomTrailing) {
            if case .converging(_, _, _, let records, let newThemeIDs, let selectedIndex) = phase {
                Button {
                    skipOpeningAnimation(records: records, newThemeIDs: newThemeIDs, selectedIndex: selectedIndex)
                } label: {
                    HStack(spacing: 5) {
                        Text("跳过动画")
                            .font(.system(size: 12.5, weight: .semibold))
                        Image(systemName: "forward.end.fill")
                            .font(.system(size: 10.5, weight: .bold))
                    }
                    .foregroundStyle(.white.opacity(0.90))
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(Color.white.opacity(0.14), in: Capsule())
                    .overlay(
                        Capsule()
                            .strokeBorder(Color.white.opacity(0.24), lineWidth: 1)
                    )
                }
                .buttonStyle(.plain)
                .padding(.trailing, 18)
                .padding(.bottom, 16)
            }
        }
        .overlay(alignment: .topTrailing) {
            if canDismiss {
                Button {
                    dismiss()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundStyle(.white.opacity(0.82))
                        .frame(width: 28, height: 28)
                        .background(Color.white.opacity(0.12), in: Circle())
                        .overlay(
                            Circle()
                                .strokeBorder(Color.white.opacity(0.18), lineWidth: 1)
                        )
                }
                .buttonStyle(.plain)
                .keyboardShortcut(.cancelAction)
                .accessibilityLabel("关闭")
                .padding(14)
            }
        }
        .frame(width: isMultiReveal ? 660 : 540, height: isMultiReveal ? 510 : 470)
        .animation(reduceMotion ? nil : .spring(response: 0.36, dampingFraction: 0.86), value: isMultiReveal)
        .onAppear {
            startShowcaseLoopIfNeeded()
            collectibles.markGrantBadgeSeen()
            Task { @MainActor in
                _ = await collectibles.syncRemoteGrants(silent: true, markSeenImmediately: true)
            }
        }
        .onDisappear {
            showcaseTask?.cancel()
            animationTask?.cancel()
            collectibles.commitCeremonyGalleryReveal()
        }
    }

    @ViewBuilder
    private var ceremonyFlashOverlay: some View {
        switch flashTier {
        case .blue:
            RadialGradient(
                colors: [Color.white, Color(red: 0.56, green: 0.88, blue: 1.0), Color(red: 0.24, green: 0.56, blue: 1.0)],
                center: .center,
                startRadius: 20,
                endRadius: 420
            )
        case .purple:
            RadialGradient(
                colors: [Color.white, Color(red: 0.84, green: 0.62, blue: 1.0), Color(red: 0.56, green: 0.22, blue: 1.0)],
                center: .center,
                startRadius: 20,
                endRadius: 420
            )
        case .red:
            RadialGradient(
                colors: [Color.white, Color(red: 1.0, green: 0.56, blue: 0.44), Color(red: 0.96, green: 0.16, blue: 0.28)],
                center: .center,
                startRadius: 22,
                endRadius: 430
            )
        case .gold:
            RadialGradient(
                colors: [Color.white, Color(red: 1.0, green: 0.90, blue: 0.45), Color(red: 1.0, green: 0.62, blue: 0.12)],
                center: .center,
                startRadius: 24,
                endRadius: 440
            )
        case .rainbow:
            LinearGradient(
                colors: [
                    Color(red: 1.0, green: 0.42, blue: 0.62),
                    Color(red: 1.0, green: 0.86, blue: 0.36),
                    Color.white,
                    Color(red: 0.34, green: 0.96, blue: 0.88),
                    Color(red: 0.64, green: 0.46, blue: 1.0)
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
        }
    }

    private func skipOpeningAnimation(
        records: [CollectibleDrawRecord],
        newThemeIDs: Set<CollectibleThemeID>,
        selectedIndex: Int
    ) {
        animationTask?.cancel()
        animationTask = nil
        flashOpacity = 0
        collectibles.commitCeremonyGalleryReveal()
        withAnimation(reduceMotion ? nil : .spring(response: 0.32, dampingFraction: 0.86)) {
            phase = .revealed(records: records, newThemeIDs: newThemeIDs, selectedIndex: selectedIndex)
        }
    }

    @ViewBuilder
    private var cosmicBackground: some View {
        switch phase {
        case .ready:
            let accent = showcaseSpec.rarity.accentColor
            ZStack {
                Color(red: 0.04, green: 0.05, blue: 0.10)
                RadialGradient(
                    colors: [accent.opacity(0.32), Color.clear],
                    center: .center,
                    startRadius: 12,
                    endRadius: 270
                )
                .animation(reduceMotion ? nil : .easeInOut(duration: 0.55), value: accent)
            }
            .ignoresSafeArea()
        case .converging:
            ZStack {
                Color(red: 0.03, green: 0.04, blue: 0.09)
                RadialGradient(
                    colors: [Color(red: 0.10, green: 0.13, blue: 0.24).opacity(0.35), Color.clear],
                    center: .center,
                    startRadius: 12,
                    endRadius: 290
                )
            }
            .ignoresSafeArea()
        case .revealed(let records, _, let selectedIndex):
            let rarity = records[min(max(0, selectedIndex), max(0, records.count - 1))].rarity
            GachaRevealBackdropView(
                rarity: rarity,
                isMulti: records.count > 1,
                reduceMotion: reduceMotion
            )
            .ignoresSafeArea()
        }
    }

    private var readyView: some View {
        VStack(spacing: 14) {
            Text("星穹祈愿 · 万象收藏池")
                .font(.system(size: 20, weight: .bold))
                .foregroundStyle(.white)
                .padding(.top, 2)

            GachaPoolShowcaseView(
                activeIndex: showcaseIndex,
                reduceMotion: reduceMotion,
                onSelect: { index in
                    withAnimation(reduceMotion ? nil : .spring(response: 0.5, dampingFraction: 0.82)) {
                        showcaseIndex = index
                    }
                    restartShowcaseLoop()
                }
            )
            .frame(maxWidth: .infinity)
            .frame(height: 266)

            if let errorMessage {
                Text(errorMessage)
                    .font(InterfaceTypography.detail)
                    .foregroundStyle(.red)
                    .multilineTextAlignment(.center)
            } else if collectibles.isReadOnlyProtected {
                Text("收藏存档处于只读保护模式，请先处理异常文件")
                    .font(InterfaceTypography.detail)
                    .foregroundStyle(.orange)
                    .multilineTextAlignment(.center)
            }

            Spacer(minLength: 2)

            HStack(spacing: 10) {
                Button(drawButtonTitle) {
                    startDraw(count: 1)
                }
                .buttonStyle(.borderedProminent)
                .tint(Color(red: 0.42, green: 0.58, blue: 1.0))
                .disabled(collectibles.isDrawing || collectibles.drawTickets < collectibles.state.ticketCost(for: 1) || collectibles.isReadOnlyProtected)

                if collectibles.drawTickets >= collectibles.state.ticketCost(for: 10) {
                    Button(collectibles.state.hasResetFreeDraw ? "十连祈愿（含免费首抽）" : "十连祈愿") {
                        startDraw(count: 10)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(Color(red: 0.62, green: 0.44, blue: 1.0))
                    .disabled(collectibles.isDrawing || collectibles.isReadOnlyProtected)
                }

                Text("剩余机会：\(collectibles.drawTickets)")
                    .font(.system(size: 12, weight: .semibold).monospacedDigit())
                    .foregroundStyle(collectibles.drawTickets > 0 ? Color.white.opacity(0.92) : Color.white.opacity(0.55))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Color.white.opacity(0.10), in: Capsule())
            }
        }
    }

    private func startShowcaseLoopIfNeeded() {
        guard !reduceMotion, showcaseTask == nil else { return }
        showcaseTask = Task { @MainActor in
            while !Task.isCancelled {
                do {
                    try await Task.sleep(for: .seconds(2.2))
                } catch {
                    return
                }
                guard !Task.isCancelled else { return }
                if case .ready = phase {
                    withAnimation(.spring(response: 0.55, dampingFraction: 0.82)) {
                        showcaseIndex = (showcaseIndex + 1) % CollectibleCatalog.all.count
                    }
                }
            }
        }
    }

    private func restartShowcaseLoop() {
        showcaseTask?.cancel()
        showcaseTask = nil
        startShowcaseLoopIfNeeded()
    }

    private func revealedView(
        records: [CollectibleDrawRecord],
        newThemeIDs: Set<CollectibleThemeID>,
        selectedIndex: Int
    ) -> some View {
        let safeIndex = min(max(0, selectedIndex), max(0, records.count - 1))
        let activeRecord = records[safeIndex]
        let activeSpec = CollectibleCatalog.spec(for: activeRecord.themeId)
        let isAlreadyEquipped = collectibles.state.effectiveEquippedThemeID == activeRecord.themeId

        return VStack(spacing: 10) {
            if records.count == 1 {
                singleRevealBody(spec: activeSpec, isNew: newThemeIDs.contains(activeSpec.id), isEquipped: isAlreadyEquipped)
            } else {
                multiRevealBody(
                    records: records,
                    newThemeIDs: newThemeIDs,
                    selectedIndex: safeIndex,
                    activeSpec: activeSpec,
                    isEquipped: isAlreadyEquipped
                )
            }

            if let errorMessage {
                Text(errorMessage)
                    .font(InterfaceTypography.detail)
                    .foregroundStyle(.red)
                    .multilineTextAlignment(.center)
            }

            Spacer(minLength: 2)

            VStack(spacing: 10) {
                if !isAlreadyEquipped {
                    Button("替换") {
                        collectibles.equip(activeRecord.themeId)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(activeSpec.rarity.accentColor)
                    .disabled(collectibles.isDrawing || collectibles.isReadOnlyProtected)
                    .help("将当前桌面外观替换为「\(activeSpec.displayName)」")
                }

                HStack(spacing: 10) {
                    Button("再抽 1 次") {
                        startDraw(count: 1)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(Color(red: 0.42, green: 0.58, blue: 1.0))
                    .disabled(collectibles.isDrawing || collectibles.drawTickets < collectibles.state.ticketCost(for: 1) || collectibles.isReadOnlyProtected)

                    if collectibles.drawTickets >= collectibles.state.ticketCost(for: 10) {
                        Button("再抽 10 次") {
                            startDraw(count: 10)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(Color(red: 0.62, green: 0.44, blue: 1.0))
                        .disabled(collectibles.isDrawing || collectibles.isReadOnlyProtected)
                    }

                    Text("剩余机会：\(collectibles.drawTickets)")
                        .font(.system(size: 12, weight: .semibold).monospacedDigit())
                        .foregroundStyle(collectibles.drawTickets > 0 ? Color.white.opacity(0.92) : Color.white.opacity(0.55))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Color.white.opacity(0.10), in: Capsule())
                }
            }
        }
    }

    private func singleRevealBody(spec: CollectibleThemeSpec, isNew: Bool, isEquipped: Bool) -> some View {
        VStack(spacing: 8) {
            HStack(spacing: 8) {
                Text(spec.rarity.rawValue)
                    .font(.system(size: 13, weight: .heavy))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 11)
                    .padding(.vertical, 3)
                    .background(spec.rarity.badgeGradient, in: Capsule())
                Text(spec.rarity.burstLabel)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(spec.rarity.accentColor)
            }
            .padding(.top, 2)

            VStack(spacing: 2) {
                Text(spec.displayName)
                    .font(.system(size: 22, weight: .bold))
                    .foregroundStyle(.white)
                Text(spec.englishName)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(.white.opacity(0.62))
            }

            // Static 3D theme artwork centerpiece with top-right NEW / 已拥有 badge.
            ZStack {
                Circle()
                    .strokeBorder(
                        LinearGradient(
                            colors: [spec.rarity.accentColor.opacity(0.62), spec.rarity.secondaryColor.opacity(0.24), spec.rarity.accentColor.opacity(0.48)],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        ),
                        lineWidth: 1.4
                    )
                    .frame(width: 152, height: 152)
                CollectibleThemeArtworkView(spec: spec, size: 146)
            }
            .overlay(alignment: .topTrailing) {
                if isNew {
                    Text("NEW")
                        .font(.system(size: 10, weight: .black))
                        .foregroundStyle(Color(red: 0.16, green: 0.11, blue: 0.02))
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2.5)
                        .background(Color(red: 1.0, green: 0.84, blue: 0.34), in: Capsule())
                        .shadow(color: .black.opacity(0.35), radius: 4, y: 1)
                        .offset(x: 6, y: -2)
                } else {
                    Text("已拥有")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(Color.white.opacity(0.94))
                        .padding(.horizontal, 7.5)
                        .padding(.vertical, 2.5)
                        .background(Color(red: 0.08, green: 0.10, blue: 0.18).opacity(0.84), in: Capsule())
                        .overlay(
                            Capsule()
                                .strokeBorder(Color.white.opacity(0.34), lineWidth: 1)
                        )
                        .shadow(color: .black.opacity(0.40), radius: 4, y: 1)
                        .offset(x: 10, y: -2)
                }
            }
            .frame(height: 158)

            Text(spec.summary)
                .font(.system(size: 12))
                .foregroundStyle(.white.opacity(0.86))
                .multilineTextAlignment(.center)
                .lineLimit(2)
                .padding(.horizontal, 20)

            featureTags(for: spec)

            Text(isEquipped ? "已自动收入图鉴 · 当前已佩戴此主题" : "已自动收入图鉴")
                .font(.system(size: 11))
                .foregroundStyle(.white.opacity(0.60))
        }
    }

    private func multiRevealBody(
        records: [CollectibleDrawRecord],
        newThemeIDs: Set<CollectibleThemeID>,
        selectedIndex: Int,
        activeSpec: CollectibleThemeSpec,
        isEquipped: Bool
    ) -> some View {
        let columns = Array(repeating: GridItem(.flexible(), spacing: 10), count: 5)
        var seenNewShown = Set<CollectibleThemeID>()
        let cardIsNewFlags: [Bool] = records.map { rec in
            if newThemeIDs.contains(rec.themeId) && !seenNewShown.contains(rec.themeId) {
                seenNewShown.insert(rec.themeId)
                return true
            }
            return false
        }

        return VStack(spacing: 12) {
            VStack(spacing: 4) {
                HStack(spacing: 8) {
                    Text("十连星穹祈愿结果")
                        .font(.system(size: 18, weight: .bold))
                        .foregroundStyle(.white)
                    Text(activeSpec.rarity.rawValue)
                        .font(.system(size: 11, weight: .heavy))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 2)
                        .background(activeSpec.rarity.badgeGradient, in: Capsule())
                    Text(activeSpec.displayName)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(activeSpec.rarity.accentColor)
                    if isEquipped {
                        Text("当前已佩戴")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(.white.opacity(0.85))
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(Color.white.opacity(0.14), in: Capsule())
                    }
                }
                Text(activeSpec.summary)
                    .font(.system(size: 11.5))
                    .foregroundStyle(.white.opacity(0.68))
                    .lineLimit(1)
            }
            .padding(.top, 2)

            LazyVGrid(columns: columns, spacing: 10) {
                ForEach(Array(records.enumerated()), id: \.offset) { idx, record in
                    let spec = CollectibleCatalog.spec(for: record.themeId)
                    let isSelected = idx == selectedIndex
                    let isHighTier = spec.rarity >= .ssr
                    Button {
                        phase = .revealed(records: records, newThemeIDs: newThemeIDs, selectedIndex: idx)
                    } label: {
                        VStack(spacing: 4) {
                            HStack(spacing: 4) {
                                Text(spec.rarity.rawValue)
                                    .font(.system(size: 9.5, weight: .heavy))
                                    .foregroundStyle(.white)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 1.5)
                                    .background(spec.rarity.badgeGradient, in: Capsule())
                                Spacer(minLength: 0)
                            }
                            CollectibleThemeArtworkView(spec: spec, size: 70, showAura: isHighTier || isSelected)
                                .frame(maxWidth: .infinity)
                                .overlay(alignment: .topTrailing) {
                                    if cardIsNewFlags[idx] {
                                        Text("NEW")
                                            .font(.system(size: 8.5, weight: .black))
                                            .foregroundStyle(Color(red: 0.16, green: 0.11, blue: 0.02))
                                            .padding(.horizontal, 5)
                                            .padding(.vertical, 1.5)
                                            .background(Color(red: 1.0, green: 0.84, blue: 0.34), in: Capsule())
                                            .shadow(color: .black.opacity(0.35), radius: 2, y: 1)
                                            .offset(x: 2, y: -3)
                                    } else {
                                        Text("已拥有")
                                            .font(.system(size: 8.5, weight: .semibold))
                                            .foregroundStyle(Color.white.opacity(0.94))
                                            .padding(.horizontal, 5)
                                            .padding(.vertical, 1.5)
                                            .background(Color(red: 0.07, green: 0.09, blue: 0.16).opacity(0.86), in: Capsule())
                                            .overlay(
                                                Capsule()
                                                    .strokeBorder(Color.white.opacity(0.32), lineWidth: 0.8)
                                            )
                                            .shadow(color: .black.opacity(0.38), radius: 2, y: 1)
                                            .offset(x: 2, y: -3)
                                    }
                                }
                            Text(spec.displayName)
                                .font(.system(size: 11.5, weight: .semibold))
                                .foregroundStyle(.white.opacity(0.95))
                                .lineLimit(1)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 8)
                        .background(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .fill(
                                    LinearGradient(
                                        colors: [
                                            spec.rarity.accentColor.opacity(isSelected ? 0.26 : (isHighTier ? 0.16 : 0.09)),
                                            Color(red: 0.07, green: 0.09, blue: 0.16).opacity(0.92)
                                        ],
                                        startPoint: .top,
                                        endPoint: .bottom
                                    )
                                )
                                .overlay(
                                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                                        .strokeBorder(
                                            isSelected
                                                ? spec.rarity.accentColor
                                                : spec.rarity.accentColor.opacity(isHighTier ? 0.55 : 0.26),
                                            lineWidth: isSelected ? 2 : 1
                                        )
                                )
                        )
                        .shadow(color: isSelected ? spec.rarity.accentColor.opacity(0.42) : .clear, radius: 10)
                    }
                    .buttonStyle(.plain)
                }
            }

            Text("全部主题已自动收入图鉴 · 选中卡片后可点击下方「替换」更换桌面外观")
                .font(.system(size: 11))
                .foregroundStyle(.white.opacity(0.56))
        }
    }

    @ViewBuilder
    private func featureTags(for spec: CollectibleThemeSpec) -> some View {
        let tags: [String] = [
            "软玻璃光学晶壳",
            spec.hasInnerCore ? "内部 3D 能量核" : nil,
            spec.hasOrbitalRings ? "外溢轨道光环" : nil,
            spec.hasParticles ? "悬浮星尘粒子" : nil,
            spec.hasFloatingWings ? "四枚浮游光翼" : nil
        ].compactMap { $0 }

        HStack(spacing: 6) {
            ForEach(tags, id: \.self) { tag in
                Text(tag)
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(.white.opacity(0.9))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(spec.rarity.accentColor.opacity(0.18), in: Capsule())
            }
        }
    }

    private func startDraw(count: Int) {
        switch phase {
        case .ready, .revealed:
            break
        case .converging:
            return
        }
        guard !collectibles.isDrawing else { return }
        errorMessage = nil
        do {
            // Snapshot owned set before drawing so newly unlocked themes show a crisp NEW badge.
            let previouslyOwned = Set(CollectibleThemeID.allCases.filter { collectibles.state.isOwned($0) })

            // Freeze the background gallery while the opening animation plays so results aren't spoiled behind the sheet.
            if !reduceMotion {
                collectibles.beginCeremonyGalleryMask()
            }

            // Never alter or preview the desktop cube automatically on draw — only when the user clicks「替换」.
            let records = try collectibles.performDraws(count: count, previewImmediately: false)
            let newThemes = Set(records.map(\.themeId).filter { !previouslyOwned.contains($0) })
            let bestIndex = records.enumerated()
                .max(by: { $0.element.rarity < $1.element.rarity })?.offset ?? 0
            let highestRarity = records[bestIndex].rarity
            let ceremonyTier = GachaCeremonyLightTier(highestRarity: highestRarity)

            if reduceMotion {
                collectibles.commitCeremonyGalleryReveal()
                phase = .revealed(records: records, newThemeIDs: newThemes, selectedIndex: bestIndex)
                return
            }

            let startedAt = Date()
            flashTier = ceremonyTier
            phase = .converging(
                count: count,
                tier: ceremonyTier,
                startedAt: startedAt,
                records: records,
                newThemeIDs: newThemes,
                selectedIndex: bestIndex
            )
            flashOpacity = 0

            animationTask?.cancel()
            animationTask = Task { @MainActor in
                do {
                    try await Task.sleep(for: .milliseconds(ceremonyTier.climaxFlashDelayMs))
                } catch {
                    return
                }
                guard !Task.isCancelled else { return }
                let targetFlash: Double = switch ceremonyTier {
                case .blue: 0.78
                case .purple: 0.82
                case .red: 0.88
                case .gold: 0.92
                case .rainbow: 0.96
                }
                withAnimation(.easeIn(duration: 0.34)) {
                    flashOpacity = targetFlash
                }
                do {
                    try await Task.sleep(for: .milliseconds(340))
                } catch {
                    return
                }
                guard !Task.isCancelled else { return }
                collectibles.commitCeremonyGalleryReveal()
                withAnimation(.spring(response: 0.44, dampingFraction: 0.82)) {
                    phase = .revealed(records: records, newThemeIDs: newThemes, selectedIndex: bestIndex)
                }
                withAnimation(.easeOut(duration: 0.42)) {
                    flashOpacity = 0
                }
            }
        } catch {
            collectibles.commitCeremonyGalleryReveal()
            errorMessage = error.localizedDescription
        }
    }
}

/// Reveal backdrop matched to ceremony light color:
/// R -> calm blue, SR -> calm purple, SSR -> animated crimson ember cosmos,
/// UR -> animated sovereign gold temple rays, SP -> animated full-spectrum mythic rainbow nebula.
private struct GachaRevealBackdropView: View {
    let rarity: CollectibleRarity
    let isMulti: Bool
    let reduceMotion: Bool

    private func rainbowColor(hue: Double, alpha: Double = 1.0) -> Color {
        let wrapped = hue.truncatingRemainder(dividingBy: 1.0)
        return Color(hue: wrapped < 0 ? wrapped + 1.0 : wrapped, saturation: 0.86, brightness: 1.0, opacity: alpha)
    }

    var body: some View {
        let isAnimated = rarity >= .ssr && !reduceMotion
        if isAnimated {
            TimelineView(.animation(minimumInterval: 1.0 / 30.0)) { context in
                animatedBackdrop(time: context.date.timeIntervalSinceReferenceDate)
            }
        } else {
            staticBackdrop
        }
    }

    private var staticBackdrop: some View {
        ZStack {
            switch rarity {
            case .r:
                Color(red: 0.03, green: 0.07, blue: 0.14)
                RadialGradient(
                    colors: [Color(red: 0.16, green: 0.66, blue: 1.0).opacity(0.46), Color(red: 0.06, green: 0.24, blue: 0.52).opacity(0.24), .clear],
                    center: .center,
                    startRadius: 16,
                    endRadius: isMulti ? 380 : 300
                )
            case .sr:
                Color(red: 0.07, green: 0.03, blue: 0.14)
                RadialGradient(
                    colors: [Color(red: 0.68, green: 0.30, blue: 1.0).opacity(0.46), Color(red: 0.30, green: 0.12, blue: 0.54).opacity(0.24), .clear],
                    center: .center,
                    startRadius: 16,
                    endRadius: isMulti ? 380 : 300
                )
            case .ssr:
                Color(red: 0.13, green: 0.03, blue: 0.05)
                RadialGradient(
                    colors: [Color(red: 1.0, green: 0.20, blue: 0.28).opacity(0.48), Color(red: 0.54, green: 0.08, blue: 0.12).opacity(0.26), .clear],
                    center: .center,
                    startRadius: 16,
                    endRadius: isMulti ? 390 : 310
                )
            case .ur:
                Color(red: 0.12, green: 0.08, blue: 0.02)
                RadialGradient(
                    colors: [Color(red: 1.0, green: 0.78, blue: 0.16).opacity(0.48), Color(red: 0.56, green: 0.34, blue: 0.04).opacity(0.26), .clear],
                    center: .center,
                    startRadius: 16,
                    endRadius: isMulti ? 390 : 310
                )
            case .sp:
                Color(red: 0.05, green: 0.04, blue: 0.11)
                AngularGradient(
                    colors: [
                        Color(red: 1.0, green: 0.28, blue: 0.44).opacity(0.30),
                        Color(red: 1.0, green: 0.80, blue: 0.22).opacity(0.30),
                        Color(red: 0.22, green: 0.92, blue: 0.68).opacity(0.30),
                        Color(red: 0.26, green: 0.74, blue: 1.0).opacity(0.30),
                        Color(red: 0.68, green: 0.38, blue: 1.0).opacity(0.30),
                        Color(red: 1.0, green: 0.28, blue: 0.44).opacity(0.30)
                    ],
                    center: .center
                )
            }
        }
    }

    private func animatedBackdrop(time t: Double) -> some View {
        Canvas { ctx, size in
            let cx = size.width * 0.5
            let cy = size.height * 0.44
            let maxR = max(size.width, size.height) * 0.78
            let breathe = 0.5 + 0.5 * sin(t * (rarity == .sp ? 2.1 : (rarity == .ur ? 1.7 : 1.5)))

            // Deep base color matched to ceremony tier
            let baseColor: Color = switch rarity {
            case .ssr: Color(red: 0.11, green: 0.025, blue: 0.045)
            case .ur: Color(red: 0.10, green: 0.07, blue: 0.02)
            default: Color(red: 0.05, green: 0.04, blue: 0.11)
            }
            ctx.fill(Path(CGRect(origin: .zero, size: size)), with: .color(baseColor))

            // 1. Breathing radial aura
            let auraR = maxR * (0.76 + 0.12 * breathe)
            let auraRect = CGRect(x: cx - auraR, y: cy - auraR, width: auraR * 2, height: auraR * 2)
            let auraColors: [Color] = switch rarity {
            case .ssr:
                [
                    Color(red: 1.0, green: 0.20, blue: 0.28).opacity(0.46 + 0.14 * breathe),
                    Color(red: 0.86, green: 0.14, blue: 0.18).opacity(0.22),
                    .clear
                ]
            case .ur:
                [
                    Color(red: 1.0, green: 0.78, blue: 0.16).opacity(0.48 + 0.14 * breathe),
                    Color(red: 0.96, green: 0.52, blue: 0.08).opacity(0.22),
                    .clear
                ]
            default:
                [
                    rainbowColor(hue: t * 0.14, alpha: 0.44 + 0.14 * breathe),
                    rainbowColor(hue: t * 0.14 + 0.30, alpha: 0.26),
                    rainbowColor(hue: t * 0.14 + 0.62, alpha: 0.14),
                    .clear
                ]
            }
            ctx.fill(
                Path(ellipseIn: auraRect),
                with: .radialGradient(Gradient(colors: auraColors), center: CGPoint(x: cx, y: cy), startRadius: 12, endRadius: auraR)
            )

            // 2. Rotating atmospheric light beams
            let rayCount = rarity == .sp ? 14 : (rarity == .ur ? 12 : 10)
            let raySpeed = rarity == .sp ? 0.28 : (rarity == .ur ? 0.20 : 0.16)
            for i in 0..<rayCount {
                let angle = Double(i) * (.pi * 2.0 / Double(rayCount)) + t * raySpeed * (i % 2 == 0 ? 1 : -0.65)
                let spread = rarity == .sp ? 0.13 : 0.11
                var ray = Path()
                ray.move(to: CGPoint(x: cx, y: cy))
                ray.addLine(to: CGPoint(x: cx + cos(angle - spread) * maxR, y: cy + sin(angle - spread) * maxR))
                ray.addLine(to: CGPoint(x: cx + cos(angle + spread) * maxR, y: cy + sin(angle + spread) * maxR))
                ray.closeSubpath()
                let rayColor: Color = switch rarity {
                case .ssr:
                    (i % 2 == 0 ? Color(red: 1.0, green: 0.26, blue: 0.32) : Color(red: 1.0, green: 0.56, blue: 0.36)).opacity(0.14 + 0.05 * breathe)
                case .ur:
                    (i % 2 == 0 ? Color(red: 1.0, green: 0.82, blue: 0.24) : Color(red: 1.0, green: 0.94, blue: 0.56)).opacity(0.15 + 0.05 * breathe)
                default:
                    rainbowColor(hue: Double(i) / Double(rayCount) + t * 0.18, alpha: 0.18 + 0.05 * breathe)
                }
                ctx.fill(
                    ray,
                    with: .radialGradient(Gradient(colors: [rayColor, .clear]), center: CGPoint(x: cx, y: cy), startRadius: 18, endRadius: maxR)
                )
            }

            // 3. Drifting luminous embers / golden motes / rainbow stardust
            let moteCount = rarity == .sp ? 36 : (rarity == .ur ? 28 : 24)
            for i in 0..<moteCount {
                let seed = Double(i)
                let speed = 0.11 + (seed.truncatingRemainder(dividingBy: 5.0)) * 0.032
                let localT = (t * speed + (seed * 0.19).truncatingRemainder(dividingBy: 1.0)).truncatingRemainder(dividingBy: 1.0)
                let xBase = ((seed * 0.37 + 0.07).truncatingRemainder(dividingBy: 1.0)) * size.width
                let mx = xBase + sin(t * 1.4 + seed * 1.9) * 18.0
                let my = size.height * (1.06 - localT * 1.12)
                let fade = sin(localT * .pi)
                let r = (i % 3 == 0 ? 2.6 : 1.7) * (0.65 + 0.35 * fade)
                let moteColor: Color = switch rarity {
                case .ssr:
                    (i % 3 == 0 ? Color(red: 1.0, green: 0.82, blue: 0.64) : Color(red: 1.0, green: 0.34, blue: 0.38)).opacity(fade * 0.72)
                case .ur:
                    (i % 3 == 0 ? Color.white : Color(red: 1.0, green: 0.84, blue: 0.30)).opacity(fade * 0.76)
                default:
                    rainbowColor(hue: seed * 0.11 + t * 0.25, alpha: fade * 0.82)
                }
                ctx.fill(Path(ellipseIn: CGRect(x: mx - r, y: my - r, width: r * 2, height: r * 2)), with: .color(moteColor))
            }
        }
    }
}

/// 60fps Abyssal Reliquary Chest opening ceremony with sequential ladder escalation:
/// Always starts at Blue (R), then climbs step-by-step (Blue -> Purple -> Red -> Gold -> Rainbow)
/// with accelerating pulse/flicker tempo at each rung.
private struct AstralReliquaryOpeningStageView: View {
    let count: Int
    let tier: GachaCeremonyLightTier
    let startedAt: Date
    let reduceMotion: Bool

    private var totalDuration: Double { tier.totalDuration }

    private func rainbowColor(hue: Double, alpha: Double = 1.0) -> Color {
        let wrapped = hue.truncatingRemainder(dividingBy: 1.0)
        return Color(hue: wrapped < 0 ? wrapped + 1.0 : wrapped, saturation: 0.88, brightness: 1.0, opacity: alpha)
    }

    /// Stage code: 0 = sealed, 1 = blue (R), 2 = purple (SR), 3 = red (SSR), 4 = gold (UR), 5 = rainbow (SP).
    /// Walks strictly rung-by-rung from blue up to the drawn tier.
    private func activeStage(at p: Double) -> Int {
        let marks = tier.escalationMarks
        var stage = 0
        for (idx, mark) in marks.enumerated() where p >= mark {
            stage = idx + 1
        }
        return stage
    }

    /// Moderately accelerating tempo factor as light climbs from blue -> purple -> red -> gold -> rainbow.
    private func stageTempo(for stage: Int) -> Double {
        switch stage {
        case 0: return 0.75
        case 1: return 1.00
        case 2: return 1.32
        case 3: return 1.68
        case 4: return 2.08
        default: return 2.55
        }
    }

    private func stageCaption(at p: Double) -> (title: String, subtitle: String, tint: Color) {
        switch activeStage(at: p) {
        case 0:
            return (
                count > 1 ? "十连星穹秘匣降临…" : "星穹秘匣降临…",
                "封印正在松动，静候灵光破壳",
                Color.white.opacity(0.84)
            )
        case 1:
            return (
                "苍蓝星芒破封而出…",
                count > 1 ? "十道星辉汇聚秘匣裂隙" : "晶辉正从秘匣裂隙涌出",
                Color(red: 0.48, green: 0.86, blue: 1.0)
            )
        case 2:
            return (
                "紫耀秘光涌现！",
                "能量脉动加速，紫韵流光破茧升腾",
                Color(red: 0.82, green: 0.58, blue: 1.0)
            )
        case 3:
            return (
                "绯红炽光爆发！",
                "高能临界突破，赤红光柱震彻苍穹",
                Color(red: 1.0, green: 0.44, blue: 0.48)
            )
        case 4:
            return (
                "璀璨金光降临！",
                "稀世封印碎裂，鎏金光柱冲天而起",
                Color(red: 1.0, green: 0.86, blue: 0.34)
            )
        default:
            return (
                "神话彩光降临！！",
                "维度奇点撕裂苍穹，至臻星虹喷涌而出",
                Color(red: 1.0, green: 0.72, blue: 0.94)
            )
        }
    }

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 60, paused: reduceMotion)) { context in
            let elapsed = max(0, context.date.timeIntervalSince(startedAt))
            let p = min(1.0, elapsed / totalDuration)
            let stage = activeStage(at: p)
            let isRainbow = stage == 5
            let caption = stageCaption(at: p)
            let tempo = stageTempo(for: stage)
            let marks = tier.escalationMarks
            let blueStart = marks.first ?? 0.20
            let openStart = tier.openStartProgress

            VStack(spacing: 10) {
                Canvas { ctx, size in
                    let cx = size.width * 0.5
                    let cy = size.height * 0.54
                    let maxR = min(size.width, size.height) * 0.50

                    let crackP = max(0.0, min(1.0, (p - blueStart) / max(0.01, openStart - blueStart)))
                    let openP = max(0.0, min(1.0, (p - openStart) / max(0.01, 1.0 - openStart)))

                    // Moderately accelerating heartbeat/flicker wave per tier rung
                    let flickerFreq = 2.2 * tempo
                    let flickerWave = 0.5 + 0.5 * sin(elapsed * flickerFreq * .pi * 2.0)
                    let flickerBoost = stage == 0 ? 1.0 : (0.76 + 0.34 * flickerWave)

                    let shakeAmp: Double = {
                        if p < blueStart { return 0.8 * (p / max(0.01, blueStart)) }
                        if p < openStart + 0.02 {
                            let base = 1.8 + 4.4 * crackP
                            return base * (0.85 + 0.32 * tempo)
                        }
                        return 0
                    }()
                    let jitterX = sin(elapsed * (46.0 + 18.0 * tempo)) * shakeAmp
                    let jitterY = cos(elapsed * (38.0 + 15.0 * tempo)) * shakeAmp * 0.65

                    let primaryColor: Color = switch stage {
                    case 0: Color(red: 0.54, green: 0.62, blue: 1.0)
                    case 1: Color(red: 0.24, green: 0.76, blue: 1.0)
                    case 2: Color(red: 0.70, green: 0.36, blue: 1.0)
                    case 3: Color(red: 1.0, green: 0.22, blue: 0.30)
                    case 4: Color(red: 1.0, green: 0.78, blue: 0.16)
                    default: rainbowColor(hue: elapsed * 0.65)
                    }
                    let secondaryColor: Color = switch stage {
                    case 0: Color(red: 0.74, green: 0.64, blue: 1.0)
                    case 1: Color(red: 0.62, green: 0.94, blue: 1.0)
                    case 2: Color(red: 0.90, green: 0.72, blue: 1.0)
                    case 3: Color(red: 1.0, green: 0.62, blue: 0.46)
                    case 4: Color(red: 1.0, green: 0.94, blue: 0.56)
                    default: rainbowColor(hue: elapsed * 0.65 + 0.36)
                    }

                    // 1. Expanding pulsing deep-space radial aura behind chest
                    let auraR = maxR * (0.72 + 0.52 * crackP + 0.65 * openP) * (0.94 + 0.10 * flickerWave)
                    let auraRect = CGRect(x: cx - auraR, y: cy - auraR, width: auraR * 2, height: auraR * 2)
                    let auraColors: [Color] = isRainbow
                        ? [
                            rainbowColor(hue: elapsed * 0.55, alpha: min(0.95, (0.56 + 0.32 * openP) * flickerBoost)),
                            rainbowColor(hue: elapsed * 0.55 + 0.28, alpha: 0.34 * flickerBoost),
                            rainbowColor(hue: elapsed * 0.55 + 0.58, alpha: 0.16),
                            .clear
                        ]
                        : [
                            primaryColor.opacity(min(0.92, (0.24 + 0.38 * crackP + 0.30 * openP) * flickerBoost)),
                            secondaryColor.opacity(min(0.65, (0.14 + 0.22 * crackP) * flickerBoost)),
                            .clear
                        ]
                    ctx.fill(
                        Path(ellipseIn: auraRect),
                        with: .radialGradient(Gradient(colors: auraColors), center: CGPoint(x: cx, y: cy), startRadius: 6, endRadius: auraR)
                    )

                    // 2. Rotating volumetric god-rays accelerating smoothly per rung
                    if p >= blueStart {
                        let rayCount = isRainbow ? 16 : (stage == 4 ? 14 : (stage == 3 ? 12 : (stage == 2 ? 10 : 8)))
                        let rayBaseAlpha = isRainbow ? 0.38 : (stage == 4 ? 0.34 : (stage == 3 ? 0.30 : (stage == 2 ? 0.24 : 0.19)))
                        let rayAlpha = min(0.85, rayBaseAlpha * (0.40 + 0.60 * crackP + 0.45 * openP) * flickerBoost)
                        let rayLen = maxR * (1.25 + 0.75 * openP)
                        let spinSpeed = 0.28 * tempo
                        for i in 0..<rayCount {
                            let angle = Double(i) * (.pi * 2.0 / Double(rayCount)) + elapsed * spinSpeed * (i % 2 == 0 ? 1 : -0.65)
                            let spread = isRainbow ? 0.11 : (stage >= 3 ? 0.095 : 0.08)
                            var ray = Path()
                            ray.move(to: CGPoint(x: cx, y: cy))
                            ray.addLine(to: CGPoint(x: cx + cos(angle - spread) * rayLen, y: cy + sin(angle - spread) * rayLen))
                            ray.addLine(to: CGPoint(x: cx + cos(angle + spread) * rayLen, y: cy + sin(angle + spread) * rayLen))
                            ray.closeSubpath()
                            let rayColor = isRainbow
                                ? rainbowColor(hue: Double(i) / Double(rayCount) + elapsed * 0.52, alpha: rayAlpha)
                                : (i % 2 == 0 ? primaryColor.opacity(rayAlpha) : secondaryColor.opacity(rayAlpha * 0.85))
                            ctx.fill(
                                ray,
                                with: .radialGradient(
                                    Gradient(colors: [rayColor, .clear]),
                                    center: CGPoint(x: cx, y: cy),
                                    startRadius: 8,
                                    endRadius: rayLen
                                )
                            )
                        }
                    }

                    // 3. Towering Abyssal Sky Pillar pulsing faster with every tier upgrade
                    if p >= blueStart + 0.01 {
                        let pillarGrow = min(1.0, (p - blueStart) / 0.12)
                        let tierWidth: Double = switch stage {
                        case 5: 56.0
                        case 4: 48.0
                        case 3: 41.0
                        case 2: 35.0
                        default: 28.0
                        }
                        let baseHalfW = tierWidth * pillarGrow * (0.90 + 0.16 * flickerWave) + 76.0 * openP
                        let outerRect = CGRect(x: cx - baseHalfW * 1.9, y: 0, width: baseHalfW * 3.8, height: size.height)
                        let midRect = CGRect(x: cx - baseHalfW, y: 0, width: baseHalfW * 2.0, height: size.height)
                        let coreRect = CGRect(x: cx - baseHalfW * 0.36, y: 0, width: baseHalfW * 0.72, height: size.height)

                        if isRainbow {
                            let spectrum = (0...6).map { idx in
                                rainbowColor(hue: Double(idx) / 6.0 - elapsed * 1.05, alpha: min(0.95, (0.62 * pillarGrow + 0.25 * openP) * flickerBoost))
                            }
                            ctx.fill(
                                Path(outerRect),
                                with: .linearGradient(
                                    Gradient(colors: [.clear, rainbowColor(hue: elapsed * 0.65, alpha: 0.36 * flickerBoost), rainbowColor(hue: elapsed * 0.65 + 0.45, alpha: 0.36 * flickerBoost), .clear]),
                                    startPoint: CGPoint(x: outerRect.minX, y: cy),
                                    endPoint: CGPoint(x: outerRect.maxX, y: cy)
                                )
                            )
                            ctx.fill(
                                Path(midRect),
                                with: .linearGradient(
                                    Gradient(colors: spectrum),
                                    startPoint: CGPoint(x: cx, y: 0),
                                    endPoint: CGPoint(x: cx, y: size.height)
                                )
                            )
                            ctx.fill(
                                Path(coreRect),
                                with: .linearGradient(
                                    Gradient(colors: [.clear, .white.opacity(0.94), .clear]),
                                    startPoint: CGPoint(x: coreRect.minX, y: cy),
                                    endPoint: CGPoint(x: coreRect.maxX, y: cy)
                                )
                            )
                        } else {
                            ctx.fill(
                                Path(outerRect),
                                with: .linearGradient(
                                    Gradient(colors: [.clear, primaryColor.opacity(min(0.85, (0.34 * pillarGrow + 0.22 * openP) * flickerBoost)), .clear]),
                                    startPoint: CGPoint(x: outerRect.minX, y: cy),
                                    endPoint: CGPoint(x: outerRect.maxX, y: cy)
                                )
                            )
                            ctx.fill(
                                Path(midRect),
                                with: .linearGradient(
                                    Gradient(colors: [.clear, primaryColor.opacity(min(0.95, 0.76 * pillarGrow * flickerBoost)), secondaryColor.opacity(min(0.98, 0.90 * pillarGrow * flickerBoost)), primaryColor.opacity(min(0.95, 0.76 * pillarGrow * flickerBoost)), .clear]),
                                    startPoint: CGPoint(x: midRect.minX, y: cy),
                                    endPoint: CGPoint(x: midRect.maxX, y: cy)
                                )
                            )
                            ctx.fill(
                                Path(coreRect),
                                with: .linearGradient(
                                    Gradient(colors: [.clear, .white.opacity(min(0.96, 0.88 * pillarGrow * flickerBoost)), .clear]),
                                    startPoint: CGPoint(x: coreRect.minX, y: cy),
                                    endPoint: CGPoint(x: coreRect.maxX, y: cy)
                                )
                            )
                        }
                    }

                    // 4. Orbiting arcane sealing rings accelerating per rung
                    let ringFade = max(0.0, 1.0 - openP * 1.4)
                    if ringFade > 0.01 {
                        for rIdx in 0..<2 {
                            let rx = (rIdx == 0 ? 116.0 : 88.0) * (1.0 - 0.12 * crackP + 0.32 * openP)
                            let ry = rx * (rIdx == 0 ? 0.36 : 0.44)
                            let tilt = rIdx == 0 ? 0.26 : -0.34
                            let dash: [CGFloat] = rIdx == 0 ? [12, 8] : [5, 7]
                            let ringColor = isRainbow
                                ? rainbowColor(hue: elapsed * 0.75 + Double(rIdx) * 0.45, alpha: 0.82 * ringFade)
                                : (rIdx == 0 ? primaryColor.opacity(0.76 * ringFade) : secondaryColor.opacity(0.72 * ringFade))
                            var ringCtx = ctx
                            ringCtx.translateBy(x: cx, y: cy + 8)
                            ringCtx.rotate(by: .radians(tilt + sin(elapsed * 1.4 * tempo + Double(rIdx)) * 0.07))
                            let ellipse = Path(ellipseIn: CGRect(x: -rx, y: -ry, width: rx * 2, height: ry * 2))
                            ringCtx.stroke(
                                ellipse,
                                with: .color(ringColor),
                                style: StrokeStyle(lineWidth: rIdx == 0 ? 2.2 : 1.6, dash: dash, dashPhase: CGFloat(elapsed * tempo * (rIdx == 0 ? 58 : -76)))
                            )
                        }
                    }

                    // 5. Crackling lightning arcs for SSR (Red), UR (Gold), and SP (Mythic Rainbow)
                    if stage >= 3 && openP < 0.85 {
                        let boltCount = isRainbow ? 6 : (stage == 4 ? 5 : 4)
                        let stepBucket = Int(elapsed * (12.0 * tempo))
                        for b in 0..<boltCount {
                            let seed = Double((b + 1) * 37 + stepBucket * 13)
                            let baseAngle = (Double(b) / Double(boltCount)) * .pi * 2.0 + sin(seed) * 0.45
                            var bolt = Path()
                            bolt.move(to: CGPoint(x: cx + jitterX, y: cy + jitterY))
                            for seg in 1...4 {
                                let dist = Double(seg) * (24.0 + 18.0 * crackP)
                                let perp = baseAngle + .pi * 0.5
                                let zig = sin(seed * 1.7 + Double(seg) * 3.1) * (10.0 + 8.0 * crackP)
                                bolt.addLine(to: CGPoint(
                                    x: cx + cos(baseAngle) * dist + cos(perp) * zig,
                                    y: cy + sin(baseAngle) * dist + sin(perp) * zig
                                ))
                            }
                            let boltColor: Color = isRainbow
                                ? rainbowColor(hue: Double(b) / Double(boltCount) + elapsed * 1.1, alpha: 0.92)
                                : (stage == 4
                                    ? Color(red: 1.0, green: 0.93, blue: 0.55).opacity(0.92)
                                    : Color(red: 1.0, green: 0.62, blue: 0.56).opacity(0.90))
                            ctx.stroke(bolt, with: .color(boltColor), style: StrokeStyle(lineWidth: 2.0, lineCap: .round, lineJoin: .round))
                        }
                    }

                    // 6. 3D Isometric Faceted Astral Reliquary Chest (星穹秘匣)
                    let chestAlpha = max(0.0, 1.0 - openP * 1.55)
                    if chestAlpha > 0.01 {
                        let bob = p < blueStart ? sin(elapsed * 3.2) * 4.0 : 0.0
                        let bx = cx + jitterX
                        let by = cy + 12.0 + bob + jitterY
                        let w = 52.0 * (1.0 + 0.08 * crackP + 0.16 * openP)
                        let h = 28.0 * (1.0 + 0.06 * crackP)
                        let depth = 46.0
                        let lidLift = 10.0 * pow(crackP, 1.6) + 52.0 * pow(openP, 1.2)

                        var leftBase = Path()
                        leftBase.move(to: CGPoint(x: bx - w, y: by))
                        leftBase.addLine(to: CGPoint(x: bx, y: by + h))
                        leftBase.addLine(to: CGPoint(x: bx, y: by + h + depth))
                        leftBase.addLine(to: CGPoint(x: bx - w, y: by + depth))
                        leftBase.closeSubpath()

                        var rightBase = Path()
                        rightBase.move(to: CGPoint(x: bx + w, y: by))
                        rightBase.addLine(to: CGPoint(x: bx, y: by + h))
                        rightBase.addLine(to: CGPoint(x: bx, y: by + h + depth))
                        rightBase.addLine(to: CGPoint(x: bx + w, y: by + depth))
                        rightBase.closeSubpath()

                        ctx.fill(leftBase, with: .linearGradient(
                            Gradient(colors: [Color(red: 0.12, green: 0.15, blue: 0.25).opacity(chestAlpha), Color(red: 0.06, green: 0.08, blue: 0.15).opacity(chestAlpha)]),
                            startPoint: CGPoint(x: bx - w, y: by),
                            endPoint: CGPoint(x: bx, y: by + h + depth)
                        ))
                        ctx.fill(rightBase, with: .linearGradient(
                            Gradient(colors: [Color(red: 0.16, green: 0.20, blue: 0.32).opacity(chestAlpha), Color(red: 0.08, green: 0.10, blue: 0.19).opacity(chestAlpha)]),
                            startPoint: CGPoint(x: bx + w, y: by),
                            endPoint: CGPoint(x: bx, y: by + h + depth)
                        ))

                        let trimColor = stage == 0
                            ? Color(red: 0.66, green: 0.74, blue: 0.96).opacity(0.65 * chestAlpha)
                            : primaryColor.opacity(0.92 * chestAlpha)
                        ctx.stroke(leftBase, with: .color(trimColor), lineWidth: 1.6)
                        ctx.stroke(rightBase, with: .color(trimColor), lineWidth: 1.6)

                        if crackP > 0.02 || openP > 0.01 {
                            var innerGlow = Path()
                            innerGlow.move(to: CGPoint(x: bx - w * 0.96, y: by - lidLift * 0.35))
                            innerGlow.addLine(to: CGPoint(x: bx, y: by + h - lidLift * 0.25))
                            innerGlow.addLine(to: CGPoint(x: bx + w * 0.96, y: by - lidLift * 0.35))
                            innerGlow.addLine(to: CGPoint(x: bx, y: by - h * 0.85 - lidLift * 0.45))
                            innerGlow.closeSubpath()
                            ctx.fill(innerGlow, with: .color(Color.white.opacity(min(1.0, 0.72 + 0.28 * crackP) * chestAlpha)))
                            ctx.stroke(innerGlow, with: .color(primaryColor.opacity(0.95 * chestAlpha)), lineWidth: 3.5)
                        }

                        let lidY = by - lidLift
                        var lidTop = Path()
                        lidTop.move(to: CGPoint(x: bx, y: lidY - h - 14))
                        lidTop.addLine(to: CGPoint(x: bx + w, y: lidY - 14))
                        lidTop.addLine(to: CGPoint(x: bx, y: lidY + h - 14))
                        lidTop.addLine(to: CGPoint(x: bx - w, y: lidY - 14))
                        lidTop.closeSubpath()

                        var lidLeft = Path()
                        lidLeft.move(to: CGPoint(x: bx - w, y: lidY - 14))
                        lidLeft.addLine(to: CGPoint(x: bx, y: lidY + h - 14))
                        lidLeft.addLine(to: CGPoint(x: bx, y: lidY + h))
                        lidLeft.addLine(to: CGPoint(x: bx - w, y: lidY))
                        lidLeft.closeSubpath()

                        var lidRight = Path()
                        lidRight.move(to: CGPoint(x: bx + w, y: lidY - 14))
                        lidRight.addLine(to: CGPoint(x: bx, y: lidY + h - 14))
                        lidRight.addLine(to: CGPoint(x: bx, y: lidY + h))
                        lidRight.addLine(to: CGPoint(x: bx + w, y: lidY))
                        lidRight.closeSubpath()

                        ctx.fill(lidTop, with: .linearGradient(
                            Gradient(colors: [Color(red: 0.24, green: 0.29, blue: 0.44).opacity(chestAlpha), Color(red: 0.13, green: 0.17, blue: 0.28).opacity(chestAlpha)]),
                            startPoint: CGPoint(x: bx, y: lidY - h - 14),
                            endPoint: CGPoint(x: bx, y: lidY + h - 14)
                        ))
                        ctx.fill(lidLeft, with: .color(Color(red: 0.15, green: 0.19, blue: 0.30).opacity(chestAlpha)))
                        ctx.fill(lidRight, with: .color(Color(red: 0.20, green: 0.25, blue: 0.38).opacity(chestAlpha)))
                        ctx.stroke(lidTop, with: .color(trimColor), lineWidth: 1.8)
                        ctx.stroke(lidLeft, with: .color(trimColor), lineWidth: 1.5)
                        ctx.stroke(lidRight, with: .color(trimColor), lineWidth: 1.5)

                        let lockY = by + h + 4.0 - lidLift * 0.28
                        let lockR = 9.0 + 3.0 * crackP
                        var crest = Path()
                        crest.move(to: CGPoint(x: bx, y: lockY - lockR))
                        crest.addLine(to: CGPoint(x: bx + lockR * 0.78, y: lockY))
                        crest.addLine(to: CGPoint(x: bx, y: lockY + lockR))
                        crest.addLine(to: CGPoint(x: bx - lockR * 0.78, y: lockY))
                        crest.closeSubpath()
                        ctx.fill(crest, with: .color(stage == 0 ? Color.white.opacity(0.85 * chestAlpha) : primaryColor.opacity(chestAlpha)))
                        ctx.stroke(crest, with: .color(Color.white.opacity(0.95 * chestAlpha)), lineWidth: 1.4)
                    }

                    // 7. Rising luminous energy shards accelerating with tier escalation
                    let sparkCount = count > 1 ? 48 : 34
                    for i in 0..<sparkCount {
                        let seed = Double(i)
                        let speed = (0.50 + (seed.truncatingRemainder(dividingBy: 5.0)) * 0.16) * (0.72 + 0.38 * tempo)
                        let localT = (elapsed * speed + (seed * 0.23).truncatingRemainder(dividingBy: 1.0)).truncatingRemainder(dividingBy: 1.0)
                        let spreadX = sin(seed * 2.91) * (p < blueStart ? 96.0 : (isRainbow ? 168.0 : 134.0))
                        let sx = cx + spreadX * (0.45 + 0.55 * localT) + sin(elapsed * 3.0 * tempo + seed) * 10.0
                        let sy = cy + 68.0 - localT * (size.height * 0.88)
                        let sparkR = (i % 4 == 0 ? 3.4 : 2.1) * sin(localT * .pi)
                        if sparkR > 0.25 {
                            let sparkColor: Color = isRainbow
                                ? rainbowColor(hue: seed * 0.13 + elapsed * 0.6, alpha: sin(localT * .pi) * 0.95)
                                : (i % 3 == 0 ? Color.white.opacity(sin(localT * .pi) * 0.92) : primaryColor.opacity(sin(localT * .pi) * 0.90))
                            var diamond = Path()
                            diamond.move(to: CGPoint(x: sx, y: sy - sparkR * 1.5))
                            diamond.addLine(to: CGPoint(x: sx + sparkR, y: sy))
                            diamond.addLine(to: CGPoint(x: sx, y: sy + sparkR * 1.5))
                            diamond.addLine(to: CGPoint(x: sx - sparkR, y: sy))
                            diamond.closeSubpath()
                            ctx.fill(diamond, with: .color(sparkColor))
                        }
                    }

                    // 8. Sequential rung-escalation snap shockwaves + brief color flare pulse
                    for (mIdx, tMark) in marks.enumerated() {
                        let wp = (p - tMark) / 0.11
                        if wp > 0 && wp < 1 {
                            let wr = maxR * (0.12 + 1.20 * wp)
                            let wRect = CGRect(x: cx - wr, y: cy - wr, width: wr * 2, height: wr * 2)
                            let ringColor = isRainbow
                                ? rainbowColor(hue: elapsed * 0.7 + tMark, alpha: (1.0 - wp) * 0.92)
                                : primaryColor.opacity((1.0 - wp) * 0.88)
                            ctx.stroke(Path(ellipseIn: wRect), with: .color(ringColor), lineWidth: 3.4 * (1.0 - wp) + 0.8)

                            // Subtle upgrade flash pulse on each higher-rung jump (purple, red, gold, rainbow)
                            if mIdx > 0 && wp < 0.45 {
                                let pulseAlpha = (1.0 - wp / 0.45) * 0.22
                                ctx.fill(Path(CGRect(origin: .zero, size: size)), with: .color(primaryColor.opacity(pulseAlpha)))
                            }
                        }
                    }

                    // 9. Act 3 Climax: triple shockwave + blazing starburst cross-flare
                    if openP > 0.01 {
                        for waveIdx in 0..<3 {
                            let wp = max(0.0, min(1.0, openP * 1.45 - Double(waveIdx) * 0.22))
                            if wp > 0 {
                                let wr = maxR * (0.14 + 1.32 * wp)
                                let wRect = CGRect(x: cx - wr, y: cy - wr, width: wr * 2, height: wr * 2)
                                let ringColor = isRainbow
                                    ? rainbowColor(hue: elapsed * 0.8 + Double(waveIdx) * 0.28, alpha: (1.0 - wp) * 0.92)
                                    : (waveIdx == 0 ? Color.white.opacity((1.0 - wp) * 0.90) : primaryColor.opacity((1.0 - wp) * 0.82))
                                ctx.stroke(Path(ellipseIn: wRect), with: .color(ringColor), lineWidth: 3.4 * (1.0 - wp) + 0.6)
                            }
                        }

                        let flareLen = maxR * (0.55 + 1.45 * openP)
                        let flareThin = 3.0 + 7.5 * openP
                        let hRect = CGRect(x: cx - flareLen, y: cy - flareThin / 2, width: flareLen * 2, height: flareThin)
                        let vRect = CGRect(x: cx - flareThin / 2, y: cy - flareLen * 0.85, width: flareThin, height: flareLen * 1.70)
                        ctx.fill(
                            Path(ellipseIn: hRect),
                            with: .linearGradient(
                                Gradient(colors: [.clear, primaryColor.opacity(0.95 * openP), .white.opacity(openP), primaryColor.opacity(0.95 * openP), .clear]),
                                startPoint: CGPoint(x: hRect.minX, y: cy),
                                endPoint: CGPoint(x: hRect.maxX, y: cy)
                            )
                        )
                        ctx.fill(
                            Path(ellipseIn: vRect),
                            with: .linearGradient(
                                Gradient(colors: [.clear, secondaryColor.opacity(0.92 * openP), .white.opacity(openP), secondaryColor.opacity(0.92 * openP), .clear]),
                                startPoint: CGPoint(x: cx, y: vRect.minY),
                                endPoint: CGPoint(x: cx, y: vRect.maxY)
                            )
                        )

                        let sunR = 26.0 + 95.0 * pow(openP, 1.4)
                        let sunRect = CGRect(x: cx - sunR, y: cy - sunR, width: sunR * 2, height: sunR * 2)
                        ctx.fill(
                            Path(ellipseIn: sunRect),
                            with: .radialGradient(
                                Gradient(colors: [.white, secondaryColor.opacity(0.95), primaryColor.opacity(0.45), .clear]),
                                center: CGPoint(x: cx, y: cy),
                                startRadius: 4,
                                endRadius: sunR
                            )
                        )
                    }
                }
                .frame(width: 480, height: 320)

                VStack(spacing: 4) {
                    Text(caption.title)
                        .font(.system(size: 18, weight: .bold))
                        .foregroundStyle(caption.tint)
                    Text(caption.subtitle)
                        .font(.callout)
                        .foregroundStyle(Color.white.opacity(0.74))
                }
                .padding(.bottom, 6)
            }
        }
    }
}

/// Animated 5-tier Star-Dome prize pool showcase cycling smoothly in the gacha modal.
private struct GachaPoolShowcaseView: View {
    let activeIndex: Int
    let reduceMotion: Bool
    let onSelect: (Int) -> Void

    private let specs = CollectibleCatalog.all

    private func cyclicOffset(for index: Int) -> Int {
        let count = specs.count
        var diff = (index - activeIndex) % count
        if diff > count / 2 { diff -= count }
        if diff < -count / 2 { diff += count }
        return diff
    }

    var body: some View {
        let activeSpec = specs[(activeIndex % specs.count + specs.count) % specs.count]
        VStack(spacing: 12) {
            TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { context in
                let t = reduceMotion ? 0.0 : context.date.timeIntervalSinceReferenceDate
                ZStack {
                    // Ambient rotating orbital star-track
                    Circle()
                        .strokeBorder(
                            AngularGradient(
                                colors: [
                                    activeSpec.rarity.accentColor.opacity(0.05),
                                    activeSpec.rarity.accentColor.opacity(0.42),
                                    activeSpec.rarity.secondaryColor.opacity(0.18),
                                    activeSpec.rarity.accentColor.opacity(0.05)
                                ],
                                center: .center
                            ),
                            lineWidth: 1.5
                        )
                        .frame(width: 158, height: 158)
                        .rotationEffect(.degrees(t * 22))

                    Circle()
                        .strokeBorder(
                            activeSpec.rarity.secondaryColor.opacity(0.22),
                            style: StrokeStyle(lineWidth: 1, dash: [5, 7])
                        )
                        .frame(width: 184, height: 184)
                        .rotationEffect(.degrees(-t * 14))

                    ForEach(Array(specs.enumerated()), id: \.element.id) { index, spec in
                        let offset = cyclicOffset(for: index)
                        let isCenter = offset == 0
                        let visible = abs(offset) <= 1
                        GachaPoolOrbView(spec: spec, time: t, featured: isCenter, reduceMotion: reduceMotion)
                            .scaleEffect(isCenter ? 1.0 : 0.58)
                            .opacity(isCenter ? 1.0 : (visible ? 0.42 : 0.0))
                            .offset(x: CGFloat(offset) * 142, y: isCenter ? sin(t * 2.2) * 3.5 : 8)
                            .zIndex(isCenter ? 3 : (visible ? 1 : 0))
                            .onTapGesture {
                                onSelect(index)
                            }
                    }
                }
                .frame(height: 162)
            }

            HStack(spacing: 7) {
                Text(activeSpec.rarity.rawValue)
                    .font(.system(size: 11, weight: .heavy))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 2)
                    .background(activeSpec.rarity.badgeGradient, in: Capsule())
                Text(activeSpec.displayName)
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(.white.opacity(0.95))
            }
            .id(activeSpec.id)
            .transition(.opacity)

            HStack(spacing: 5) {
                ForEach(Array(specs.enumerated()), id: \.element.id) { index, spec in
                    let isSelected = index == ((activeIndex % specs.count + specs.count) % specs.count)
                    Button {
                        onSelect(index)
                    } label: {
                        Capsule()
                            .fill(isSelected ? spec.rarity.accentColor : Color.white.opacity(0.24))
                            .frame(width: isSelected ? 16 : 5, height: 5)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(spec.rarity.rawValue) \(spec.displayName)")
                }
            }
        }
    }
}

private struct GachaPoolOrbView: View {
    let spec: CollectibleThemeSpec
    let time: Double
    let featured: Bool
    let reduceMotion: Bool

    var body: some View {
        let primary = spec.rarity.accentColor
        let secondary = spec.rarity.secondaryColor
        let spin = reduceMotion ? 0.0 : time

        ZStack {
            Circle()
                .fill(
                    RadialGradient(
                        colors: [primary.opacity(featured ? 0.42 : 0.22), Color.clear],
                        center: .center,
                        startRadius: 10,
                        endRadius: 76
                    )
                )
                .frame(width: 148, height: 148)

            Circle()
                .strokeBorder(
                    LinearGradient(
                        colors: [primary.opacity(featured ? 0.65 : 0.28), secondary.opacity(0.20), primary.opacity(0.45)],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    lineWidth: featured ? 1.5 : 1.0
                )
                .frame(width: 126, height: 126)
                .rotationEffect(.degrees(spin * 16))

            CollectibleThemeArtworkView(spec: spec, size: 122, showAura: false)
                .shadow(color: primary.opacity(featured ? 0.48 : 0.18), radius: 12)
        }
        .frame(width: 148, height: 148)
    }
}
