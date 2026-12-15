import AppKit
import CubeCore
import SwiftUI

private extension CollectibleRarity {
    var accentColor: Color {
        switch self {
        case .r: Color(red: 0.40, green: 0.84, blue: 1.0)
        case .sr: Color(red: 1.0, green: 0.56, blue: 0.18)
        case .ssr: Color(red: 0.68, green: 0.44, blue: 1.0)
        case .ur: Color(red: 1.0, green: 0.82, blue: 0.30)
        case .sp: Color(red: 1.0, green: 0.66, blue: 0.24)
        }
    }

    var secondaryColor: Color {
        switch self {
        case .r: Color(red: 0.84, green: 0.96, blue: 1.0)
        case .sr: Color(red: 1.0, green: 0.28, blue: 0.14)
        case .ssr: Color(red: 0.36, green: 0.92, blue: 1.0)
        case .ur: Color(red: 0.92, green: 0.54, blue: 1.0)
        case .sp: Color(red: 0.56, green: 0.36, blue: 1.0)
        }
    }

    var badgeGradient: LinearGradient {
        LinearGradient(
            colors: [accentColor, secondaryColor],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
    }

    var burstLabel: String {
        switch self {
        case .r: "极光晶格共鸣"
        case .sr: "聚变熔核觉醒"
        case .ssr: "高压电弧临界"
        case .ur: "星穹棱镜折射"
        case .sp: "视界奇点坍缩爆发"
        }
    }
}

/// Owned collectible themes card and gacha/codex entry embedded in Appearance settings.
struct CollectibleGalleryView: View {
    @ObservedObject var collectibles: CollectibleModel
    @State private var showsCeremonySheet = false
    @State private var showsCodexSheet = false

    private let ownedColumns = [GridItem(.adaptive(minimum: 150, maximum: 220), spacing: 10)]

    private var ownedSpecs: [CollectibleThemeSpec] {
        CollectibleCatalog.all.filter { collectibles.state.isOwned($0.id) }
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
                    LazyVGrid(columns: ownedColumns, spacing: 10) {
                        ForEach(ownedSpecs, id: \.id) { spec in
                            CollectibleTierCard(spec: spec, collectibles: collectibles)
                        }
                    }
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
                Text("通过星穹祈愿解锁 3D 科幻能量主题，静置自动 0Hz 省电")
                    .font(InterfaceTypography.detail)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            Button("主题图鉴") {
                showsCodexSheet = true
            }
            .buttonStyle(.bordered)
            .help("查看全部收藏主题并实时预览效果")

            Button("星穹祈愿") {
                showsCeremonySheet = true
            }
            .buttonStyle(.borderedProminent)
            .overlay(alignment: .topTrailing) {
                if !collectibles.isReadOnlyProtected && collectibles.drawTickets > 0 {
                    Circle()
                        .fill(Color(red: 1.0, green: 0.27, blue: 0.27))
                        .frame(width: 9, height: 9)
                        .overlay(
                            Circle()
                                .strokeBorder(Color(nsColor: .windowBackgroundColor), lineWidth: 1.5)
                        )
                        .offset(x: 3, y: -3)
                        .allowsHitTesting(false)
                        .accessibilityLabel("还有 \(collectibles.drawTickets) 次星穹祈愿机会")
                }
            }
            .help("开启星穹祈愿与查看剩余祈愿机会")
        }
    }

    private var emptyOwnedPlaceholder: some View {
        HStack(spacing: 8) {
            Image(systemName: "cube.transparent")
                .foregroundStyle(.secondary)
            Text("暂未拥有收藏主题，点击「星穹祈愿」解锁，或在「主题图鉴」中提前预览。")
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
                    Text("原文件未改动，仍可在「主题图鉴」中使用「预览」体验效果")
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
        if let preview = collectibles.preview {
            let spec = CollectibleCatalog.spec(for: preview.theme)
            HStack(spacing: 6) {
                Text("当前预览：\(spec.displayName)")
                    .font(InterfaceTypography.detail.weight(.medium))
                    .foregroundStyle(spec.rarity.accentColor)
                Button("停止预览") {
                    collectibles.previewTheme(nil)
                }
                .controlSize(.mini)
            }
        } else if let equipped = collectibles.state.effectiveEquippedThemeID {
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
        let hasPreview = collectibles.preview != nil
        return HStack(spacing: 10) {
            Button("卸下收藏主题（恢复经典外观）") {
                collectibles.clearEquippedForClassicAppearance()
            }
            .disabled(!hasEquipped && !hasPreview)

            Spacer(minLength: 8)

            Button("重播桌面觉醒特效") {
                collectibles.replayAwakening()
            }
            .disabled(collectibles.activePresentation == nil)
        }
    }
}

/// Dedicated modal codex showing all 5 collectible tiers with preview and equip controls.
private struct CollectibleCodexSheet: View {
    @ObservedObject var collectibles: CollectibleModel
    @Environment(\.dismiss) private var dismiss

    private let columns = Array(repeating: GridItem(.flexible(), spacing: 10), count: 5)

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .center, spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("主题图鉴")
                        .font(.system(size: 18, weight: .semibold))
                    Text("已收录 \(collectibles.state.ownedCount) / \(CollectibleCatalog.all.count) · 未拥有主题可点击「预览」在桌面体验效果")
                        .font(InterfaceTypography.detail)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                if let preview = collectibles.preview {
                    let spec = CollectibleCatalog.spec(for: preview.theme)
                    HStack(spacing: 6) {
                        Text("当前预览：\(spec.displayName)")
                            .font(InterfaceTypography.detail.weight(.medium))
                            .foregroundStyle(spec.rarity.accentColor)
                        Button("停止预览") {
                            collectibles.previewTheme(nil)
                        }
                        .controlSize(.small)
                    }
                }
                Button("完成") {
                    dismiss()
                }
                .keyboardShortcut(.cancelAction)
            }

            LazyVGrid(columns: columns, spacing: 10) {
                ForEach(CollectibleCatalog.all, id: \.id) { spec in
                    CollectibleTierCard(spec: spec, collectibles: collectibles)
                }
            }
        }
        .padding(22)
        .frame(width: 760)
    }
}

private struct CollectibleTierCard: View {
    let spec: CollectibleThemeSpec
    @ObservedObject var collectibles: CollectibleModel

    private var ownership: CollectibleOwnership? {
        collectibles.state.owned[spec.id.rawValue]
    }

    private var isOwned: Bool {
        collectibles.state.isOwned(spec.id)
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
        collectibles.state.effectiveEquippedThemeID == spec.id
    }

    private var isPreviewing: Bool {
        collectibles.preview?.theme == spec.id
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 4) {
                Text(spec.rarity.rawValue)
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(spec.rarity.badgeGradient, in: Capsule())
                Spacer(minLength: 0)
                if isOwned {
                    Text(editionBadge ?? (ownedCount > 1 ? "×\(ownedCount)" : "已拥有"))
                        .font(.system(size: 10, weight: .medium).monospacedDigit())
                        .foregroundStyle(spec.rarity.accentColor)
                } else {
                    Text("未拥有")
                        .font(.system(size: 10))
                        .foregroundStyle(.secondary)
                }
            }

            VStack(alignment: .leading, spacing: 2) {
                Text(spec.displayName)
                    .font(.system(size: 13, weight: .semibold))
                    .lineLimit(1)
                    .foregroundStyle(isOwned || isPreviewing ? .primary : .secondary)
                Text(spec.summary)
                    .font(.system(size: 10))
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                    .frame(height: 28, alignment: .topLeading)
            }

            Spacer(minLength: 0)

            actionButton
        }
        .padding(10)
        .frame(maxWidth: .infinity, minHeight: 118, alignment: .topLeading)
        .background(
            RoundedRectangle(cornerRadius: 10)
                .fill(cardFill)
                .overlay(
                    RoundedRectangle(cornerRadius: 10)
                        .strokeBorder(borderColor, lineWidth: isEquipped || isPreviewing ? 1.5 : 1)
                )
        )
        .help("\(spec.displayName)（\(spec.englishName)）：\(spec.summary)")
    }

    private var cardFill: Color {
        if isEquipped || isPreviewing {
            return spec.rarity.accentColor.opacity(0.14)
        }
        if isOwned {
            return spec.rarity.accentColor.opacity(0.06)
        }
        return Color.secondary.opacity(0.05)
    }

    private var borderColor: Color {
        if isEquipped || isPreviewing {
            return spec.rarity.accentColor.opacity(0.85)
        }
        if isOwned {
            return spec.rarity.accentColor.opacity(0.32)
        }
        return Color.secondary.opacity(0.18)
    }

    @ViewBuilder
    private var actionButton: some View {
        if isOwned {
            if isEquipped {
                Button("已佩戴") {}
                    .controlSize(.small)
                    .buttonStyle(.borderedProminent)
                    .tint(spec.rarity.accentColor)
                    .disabled(true)
                    .frame(maxWidth: .infinity)
            } else {
                Button("佩戴") {
                    collectibles.equip(spec.id)
                }
                .controlSize(.small)
                .buttonStyle(.bordered)
                .disabled(collectibles.isReadOnlyProtected)
                .frame(maxWidth: .infinity)
            }
        } else if isPreviewing {
            Button("停止预览") {
                collectibles.previewTheme(nil)
            }
            .controlSize(.small)
            .buttonStyle(.borderedProminent)
            .tint(spec.rarity.accentColor)
            .frame(maxWidth: .infinity)
        } else {
            Button("预览") {
                collectibles.previewTheme(spec.id)
            }
            .controlSize(.small)
            .buttonStyle(.bordered)
            .frame(maxWidth: .infinity)
        }
    }
}

/// Deep-space gacha reveal sheet embedded inside the Settings window.
private struct AstralGachaCeremonySheet: View {
    private enum CeremonyPhase {
        case ready
        case converging(count: Int)
        case revealed(records: [CollectibleDrawRecord], selectedIndex: Int)
    }

    @ObservedObject var collectibles: CollectibleModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var envReduceMotion

    @State private var phase: CeremonyPhase = .ready
    @State private var convergenceProgress: CGFloat = 0
    @State private var burstScale: CGFloat = 0.65
    @State private var flashOpacity: Double = 0
    @State private var errorMessage: String?
    @State private var animationTask: Task<Void, Never>?
    @State private var didChooseAction = false
    @State private var showcaseIndex: Int = 4 // Start spotlight on SP Event Horizon, then cycle smoothly.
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

    private var showcaseSpec: CollectibleThemeSpec {
        let all = CollectibleCatalog.all
        return all[(showcaseIndex % all.count + all.count) % all.count]
    }

    var body: some View {
        ZStack {
            cosmicBackground
            VStack(spacing: 14) {
                switch phase {
                case .ready:
                    readyView
                case .converging(let count):
                    convergingView(count: count)
                case .revealed(let records, let selectedIndex):
                    revealedView(records: records, selectedIndex: selectedIndex)
                }
            }
            .padding(.horizontal, 26)
            .padding(.vertical, 22)

            if flashOpacity > 0.001 {
                Color.white
                    .opacity(flashOpacity)
                    .ignoresSafeArea()
                    .allowsHitTesting(false)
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
        .frame(width: 530, height: 430)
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
            if !didChooseAction {
                switch phase {
                case .converging, .revealed:
                    collectibles.previewTheme(nil)
                case .ready:
                    break
                }
            }
        }
    }

    private var cosmicBackground: some View {
        let accent: Color = switch phase {
        case .ready:
            showcaseSpec.rarity.accentColor
        case .converging:
            // Neutral cosmic starlight during suspense convergence — never spoil result rarity early!
            Color(red: 0.48, green: 0.58, blue: 1.0)
        case .revealed(let records, let selectedIndex):
            records[min(max(0, selectedIndex), max(0, records.count - 1))].rarity.accentColor
        }

        return ZStack {
            Color(red: 0.05, green: 0.06, blue: 0.11)
            RadialGradient(
                colors: [accent.opacity(0.30), Color.clear],
                center: .center,
                startRadius: 12,
                endRadius: 260
            )
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.6), value: accent)
        }
        .ignoresSafeArea()
    }

    private var readyView: some View {
        VStack(spacing: 14) {
            Text("星穹祈愿 · 科幻收藏池")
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
            .frame(height: 236)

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
                .disabled(collectibles.isDrawing || collectibles.drawTickets < 1 || collectibles.isReadOnlyProtected)

                if collectibles.drawTickets >= 10 {
                    Button("十连祈愿") {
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

    private func convergingView(count: Int) -> some View {
        // Mystery starlight palette: completely independent of the drawn rarity until reveal!
        let primary = Color(red: 0.56, green: 0.72, blue: 1.0)
        let secondary = Color(red: 0.74, green: 0.52, blue: 1.0)
        let shimmer = Color(red: 0.62, green: 0.94, blue: 1.0)

        return VStack(spacing: 24) {
            Spacer(minLength: 8)
            ZStack {
                Circle()
                    .strokeBorder(
                        AngularGradient(
                            colors: [primary.opacity(0.15), shimmer.opacity(0.85), secondary.opacity(0.55), primary.opacity(0.15)],
                            center: .center
                        ),
                        lineWidth: 2.5
                    )
                    .frame(width: 164 * (1.22 - 0.54 * convergenceProgress), height: 164 * (1.22 - 0.54 * convergenceProgress))
                    .rotationEffect(.degrees(Double(convergenceProgress) * 320))

                Circle()
                    .strokeBorder(secondary.opacity(0.70), style: StrokeStyle(lineWidth: 2, dash: [8, 6]))
                    .frame(width: 118 * (1.16 - 0.42 * convergenceProgress), height: 118 * (1.16 - 0.42 * convergenceProgress))
                    .rotationEffect(.degrees(-Double(convergenceProgress) * 420))

                Circle()
                    .strokeBorder(shimmer.opacity(0.45), style: StrokeStyle(lineWidth: 1.5, dash: [3, 7]))
                    .frame(width: 84 * (1.10 - 0.25 * convergenceProgress), height: 84 * (1.10 - 0.25 * convergenceProgress))
                    .rotationEffect(.degrees(Double(convergenceProgress) * 520))

                Circle()
                    .fill(
                        RadialGradient(
                            colors: [.white, shimmer.opacity(0.95), primary.opacity(0.45), secondary.opacity(0.05)],
                            center: .center,
                            startRadius: 3,
                            endRadius: 56
                        )
                    )
                    .frame(width: 74, height: 74)
                    .scaleEffect(burstScale)
                    .shadow(color: primary.opacity(0.85), radius: 20)
            }
            .frame(height: 176)

            VStack(spacing: 6) {
                Text(count > 1 ? "十连星穹能量汇聚中…" : "星穹能量汇聚中…")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(.white)
                Text(count > 1 ? "十道星轨同时共鸣，即将揭晓" : "命运星轨共鸣，即将揭晓")
                    .font(.callout)
                    .foregroundStyle(Color.white.opacity(0.72))
            }
            Spacer(minLength: 8)
        }
    }

    private func revealedView(records: [CollectibleDrawRecord], selectedIndex: Int) -> some View {
        let safeIndex = min(max(0, selectedIndex), max(0, records.count - 1))
        let activeRecord = records[safeIndex]
        let activeSpec = CollectibleCatalog.spec(for: activeRecord.themeId)
        let isAlreadyEquipped = collectibles.state.effectiveEquippedThemeID == activeRecord.themeId

        return VStack(spacing: 12) {
            if records.count == 1 {
                singleRevealBody(spec: activeSpec)
            } else {
                multiRevealBody(records: records, selectedIndex: safeIndex, activeSpec: activeSpec)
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
                        didChooseAction = true
                        collectibles.equip(activeRecord.themeId)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(activeSpec.rarity.accentColor)
                    .disabled(collectibles.isDrawing || collectibles.isReadOnlyProtected)
                    .help("将当前外观替换为「\(activeSpec.displayName)」")
                }

                HStack(spacing: 10) {
                    Button("再抽 1 次") {
                        startDraw(count: 1)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(Color(red: 0.42, green: 0.58, blue: 1.0))
                    .disabled(collectibles.isDrawing || collectibles.drawTickets < 1 || collectibles.isReadOnlyProtected)

                    if collectibles.drawTickets >= 10 {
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

    private func singleRevealBody(spec: CollectibleThemeSpec) -> some View {
        VStack(spacing: 12) {
            HStack(spacing: 8) {
                Text(spec.rarity.rawValue)
                    .font(.system(size: 14, weight: .heavy))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 4)
                    .background(spec.rarity.badgeGradient, in: Capsule())
                Text(spec.rarity.burstLabel)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(spec.rarity.accentColor)
            }
            .padding(.top, 4)

            VStack(spacing: 5) {
                Text(spec.displayName)
                    .font(.system(size: 26, weight: .bold))
                    .foregroundStyle(.white)
                Text(spec.englishName)
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(.white.opacity(0.68))
            }

            Text(spec.summary)
                .font(.callout)
                .foregroundStyle(.white.opacity(0.88))
                .multilineTextAlignment(.center)
                .padding(.horizontal, 16)

            featureTags(for: spec)

            Text(collectibles.state.effectiveEquippedThemeID == spec.id
                 ? "已自动收入图鉴 · 当前已佩戴此主题"
                 : "已自动收入图鉴 · 桌面立方体同步预览")
                .font(InterfaceTypography.detail)
                .foregroundStyle(.white.opacity(0.64))
        }
    }

    private func multiRevealBody(
        records: [CollectibleDrawRecord],
        selectedIndex: Int,
        activeSpec: CollectibleThemeSpec
    ) -> some View {
        let columns = Array(repeating: GridItem(.flexible(), spacing: 8), count: 5)
        return VStack(spacing: 10) {
            HStack(spacing: 8) {
                Text("十连星穹祈愿结果")
                    .font(.system(size: 17, weight: .bold))
                    .foregroundStyle(.white)
                Text(activeSpec.rarity.rawValue)
                    .font(.system(size: 11, weight: .heavy))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 2)
                    .background(activeSpec.rarity.badgeGradient, in: Capsule())
                Text(activeSpec.displayName)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(activeSpec.rarity.accentColor)
            }
            .padding(.top, 2)

            LazyVGrid(columns: columns, spacing: 8) {
                ForEach(Array(records.enumerated()), id: \.offset) { idx, record in
                    let spec = CollectibleCatalog.spec(for: record.themeId)
                    let isSelected = idx == selectedIndex
                    Button {
                        phase = .revealed(records: records, selectedIndex: idx)
                        collectibles.previewTheme(record.themeId)
                    } label: {
                        VStack(spacing: 5) {
                            Text(spec.rarity.rawValue)
                                .font(.system(size: 10, weight: .heavy))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 2)
                                .background(spec.rarity.badgeGradient, in: Capsule())
                            Text(spec.displayName)
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(.white.opacity(0.95))
                                .lineLimit(1)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 10)
                        .padding(.horizontal, 4)
                        .background(
                            RoundedRectangle(cornerRadius: 10)
                                .fill(spec.rarity.accentColor.opacity(isSelected ? 0.28 : 0.11))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 10)
                                        .strokeBorder(
                                            isSelected ? spec.rarity.accentColor : spec.rarity.accentColor.opacity(0.32),
                                            lineWidth: isSelected ? 1.8 : 1
                                        )
                                )
                        )
                    }
                    .buttonStyle(.plain)
                }
            }

            Text(collectibles.state.effectiveEquippedThemeID == activeSpec.id
                 ? "全部主题已自动收入图鉴 · 当前已佩戴「\(activeSpec.displayName)」"
                 : "全部主题已自动收入图鉴 · 点击卡片可预览并替换")
                .font(InterfaceTypography.detail)
                .foregroundStyle(.white.opacity(0.64))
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
                    .font(.system(size: 11, weight: .medium))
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
            // Clear any previous desktop preview before converging so nothing spoils or lingers.
            collectibles.previewTheme(nil)
            didChooseAction = false
            // Persist ticket deduction & ownership before any reveal animation plays (anti-SL).
            let records = try collectibles.performDraws(count: count, previewImmediately: false)
            let bestIndex = records.enumerated()
                .max(by: { $0.element.rarity < $1.element.rarity })?.offset ?? 0
            let spotlightTheme = records[bestIndex].themeId

            if reduceMotion {
                collectibles.previewTheme(spotlightTheme)
                phase = .revealed(records: records, selectedIndex: bestIndex)
                return
            }

            phase = .converging(count: count)
            convergenceProgress = 0
            burstScale = 0.60
            flashOpacity = 0
            withAnimation(.easeInOut(duration: 1.25)) {
                convergenceProgress = 1.0
            }
            withAnimation(.easeOut(duration: 0.35).delay(1.25)) {
                burstScale = 1.35
                flashOpacity = 0.55
            }

            animationTask?.cancel()
            animationTask = Task { @MainActor in
                do {
                    try await Task.sleep(for: .milliseconds(1600))
                } catch {
                    return
                }
                guard !Task.isCancelled else { return }
                collectibles.previewTheme(spotlightTheme)
                withAnimation(.spring(response: 0.42, dampingFraction: 0.82)) {
                    phase = .revealed(records: records, selectedIndex: bestIndex)
                }
                withAnimation(.easeOut(duration: 0.35)) {
                    flashOpacity = 0
                }
            }
        } catch {
            errorMessage = error.localizedDescription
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

            HStack(spacing: 7) {
                ForEach(Array(specs.enumerated()), id: \.element.id) { index, spec in
                    let isSelected = index == ((activeIndex % specs.count + specs.count) % specs.count)
                    Button {
                        onSelect(index)
                    } label: {
                        Capsule()
                            .fill(isSelected ? spec.rarity.accentColor : Color.white.opacity(0.24))
                            .frame(width: isSelected ? 22 : 7, height: 7)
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
            // Soft outer aura
            Circle()
                .fill(
                    RadialGradient(
                        colors: [primary.opacity(featured ? 0.42 : 0.22), Color.clear],
                        center: .center,
                        startRadius: 8,
                        endRadius: 68
                    )
                )
                .frame(width: 132, height: 132)

            // Outer tilted orbital rings for SSR / UR / SP
            if spec.hasOrbitalRings {
                Ellipse()
                    .strokeBorder(
                        LinearGradient(colors: [primary, secondary.opacity(0.35), primary], startPoint: .leading, endPoint: .trailing),
                        lineWidth: 1.8
                    )
                    .frame(width: 112, height: 36)
                    .rotationEffect(.degrees(26 + spin * 18))
            }
            if spec.id == .astralPrism || spec.id == .eventHorizon {
                Ellipse()
                    .strokeBorder(
                        LinearGradient(colors: [secondary, primary.opacity(0.30), secondary], startPoint: .top, endPoint: .bottom),
                        lineWidth: 1.5
                    )
                    .frame(width: 108, height: 34)
                    .rotationEffect(.degrees(-34 - spin * 14))
            }

            // Soft-glass rounded cube silhouette body
            RoundedRectangle(cornerRadius: 26, style: .continuous)
                .fill(
                    RadialGradient(
                        colors: spec.id == .eventHorizon
                            ? [Color(red: 0.06, green: 0.04, blue: 0.14).opacity(0.92), primary.opacity(0.28)]
                            : [primary.opacity(0.36), secondary.opacity(0.22), Color(red: 0.08, green: 0.10, blue: 0.18).opacity(0.75)],
                        center: .topLeading,
                        startRadius: 6,
                        endRadius: 56
                    )
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 26, style: .continuous)
                        .strokeBorder(
                            LinearGradient(
                                colors: [.white.opacity(0.72), primary.opacity(0.75), secondary.opacity(0.45)],
                                startPoint: .topLeading,
                                endPoint: .bottomTrailing
                            ),
                            lineWidth: 1.6
                        )
                )
                .frame(width: 74, height: 74)
                .rotationEffect(.degrees(12 + sin(spin * 1.1) * 4))
                .shadow(color: primary.opacity(featured ? 0.50 : 0.20), radius: 14)

            // Tier-specific inner core emblem
            switch spec.id {
            case .quantumFrost:
                Image(systemName: "snowflake")
                    .font(.system(size: 24, weight: .light))
                    .foregroundStyle(Color.white.opacity(0.90))
                    .rotationEffect(.degrees(spin * 15))
            case .fusionCore:
                RoundedRectangle(cornerRadius: 4)
                    .fill(
                        LinearGradient(colors: [.yellow, .orange, Color(red: 0.9, green: 0.25, blue: 0.05)], startPoint: .topLeading, endPoint: .bottomTrailing)
                    )
                    .frame(width: 24, height: 24)
                    .rotationEffect(.degrees(45 + spin * 28))
                    .shadow(color: .orange.opacity(0.8), radius: 8)
            case .arcOverdrive:
                ZStack {
                    Circle()
                        .fill(RadialGradient(colors: [.white, secondary, primary.opacity(0.2)], center: .center, startRadius: 2, endRadius: 18))
                        .frame(width: 30, height: 30)
                    Circle()
                        .strokeBorder(secondary.opacity(0.85), lineWidth: 1.5)
                        .frame(width: 44, height: 22)
                        .rotationEffect(.degrees(spin * 55))
                }
            case .astralPrism:
                Image(systemName: "sparkle")
                    .font(.system(size: 28, weight: .semibold))
                    .foregroundStyle(
                        LinearGradient(colors: [.white, primary, secondary, .cyan], startPoint: .topLeading, endPoint: .bottomTrailing)
                    )
                    .rotationEffect(.degrees(spin * 24))
                    .shadow(color: primary.opacity(0.75), radius: 8)
            case .eventHorizon:
                ZStack {
                    Circle()
                        .fill(Color.black)
                        .frame(width: 28, height: 28)
                        .overlay(Circle().strokeBorder(primary, lineWidth: 2))
                        .shadow(color: primary.opacity(0.9), radius: 8)
                    Ellipse()
                        .strokeBorder(LinearGradient(colors: [primary, .white, secondary], startPoint: .leading, endPoint: .trailing), lineWidth: 1.6)
                        .frame(width: 50, height: 14)
                        .rotationEffect(.degrees(-16))
                    // 4 miniature floating wings at corners
                    ForEach(0..<4, id: \.self) { wing in
                        let angle = Double(wing) * (.pi / 2) + .pi / 4
                        Capsule()
                            .fill(LinearGradient(colors: [.white, secondary], startPoint: .top, endPoint: .bottom))
                            .frame(width: 5, height: 14)
                            .rotationEffect(.radians(angle + .pi / 2))
                            .offset(
                                x: cos(angle) * 52,
                                y: sin(angle) * 52 + sin(spin * 2.4 + Double(wing)) * 2.5
                            )
                    }
                }
            }
        }
        .frame(width: 136, height: 136)
    }
}
