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
                Text("通过星穹抽卡解锁 3D 科幻能量主题，静置自动 0Hz 省电")
                    .font(InterfaceTypography.detail)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            Button("主题图鉴") {
                showsCodexSheet = true
            }
            .buttonStyle(.bordered)
            .help("查看全部收藏主题并实时预览效果")

            Button("开启星穹抽卡") {
                showsCeremonySheet = true
            }
            .buttonStyle(.borderedProminent)
            .help("开启星穹抽卡与查看剩余抽卡机会")
        }
    }

    private var emptyOwnedPlaceholder: some View {
        HStack(spacing: 8) {
            Image(systemName: "cube.transparent")
                .foregroundStyle(.secondary)
            Text("暂未拥有收藏主题，点击「开启星穹抽卡」解锁，或在「主题图鉴」中提前预览。")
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
        case converging(CollectibleDrawRecord)
        case revealed(CollectibleDrawRecord)
    }

    @ObservedObject var collectibles: CollectibleModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var envReduceMotion

    @State private var phase: CeremonyPhase = .ready
    @State private var convergenceProgress: CGFloat = 0
    @State private var burstScale: CGFloat = 0.65
    @State private var errorMessage: String?
    @State private var animationTask: Task<Void, Never>?
    @State private var didChooseAction = false

    private var reduceMotion: Bool {
        envReduceMotion || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    }

    private var drawButtonTitle: String {
        if collectibles.isStarterFreeDrawAvailable {
            return "免费开启首次星穹抽卡"
        }
        return "开启星穹抽卡"
    }

    var body: some View {
        ZStack {
            cosmicBackground
            VStack(spacing: 20) {
                switch phase {
                case .ready:
                    readyView
                case .converging(let record):
                    convergingView(for: record)
                case .revealed(let record):
                    revealedView(for: record)
                }
            }
            .padding(28)
        }
        .frame(width: 500, height: 400)
        .onDisappear {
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
            Color(red: 0.42, green: 0.54, blue: 1.0)
        case .converging(let record), .revealed(let record):
            record.rarity.accentColor
        }

        return ZStack {
            Color(red: 0.05, green: 0.06, blue: 0.11)
            RadialGradient(
                colors: [accent.opacity(0.32), Color.clear],
                center: .center,
                startRadius: 12,
                endRadius: 240
            )
        }
        .ignoresSafeArea()
    }

    private var readyView: some View {
        VStack(spacing: 18) {
            ZStack {
                Circle()
                    .strokeBorder(
                        LinearGradient(
                            colors: [
                                Color(red: 0.44, green: 0.78, blue: 1.0),
                                Color(red: 0.72, green: 0.46, blue: 1.0)
                            ],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        ),
                        lineWidth: 2
                    )
                    .frame(width: 82, height: 82)
                Image(systemName: "cube.transparent.fill")
                    .font(.system(size: 34))
                    .foregroundStyle(
                        LinearGradient(
                            colors: [.white, Color(red: 0.58, green: 0.84, blue: 1.0)],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    )
            }

            VStack(spacing: 6) {
                Text("星穹祈愿 · 科幻收藏池")
                    .font(.system(size: 20, weight: .bold))
                    .foregroundStyle(.white)
                Text("抽取 5 档 3D 多层能量魔方主题，揭晓时同步在桌面呈现觉醒特效")
                    .font(.callout)
                    .foregroundStyle(.white.opacity(0.75))
                    .multilineTextAlignment(.center)
            }

            HStack(spacing: 8) {
                ForEach(CollectibleCatalog.all, id: \.id) { spec in
                    Text(spec.rarity.rawValue)
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(spec.rarity.accentColor)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 3)
                        .background(spec.rarity.accentColor.opacity(0.14), in: Capsule())
                }
            }

            if let errorMessage {
                Text(errorMessage)
                    .font(InterfaceTypography.detail)
                    .foregroundStyle(.red)
                    .multilineTextAlignment(.center)
            } else if collectibles.isReadOnlyProtected {
                Text("收藏存档处于只读保护模式，请先处理异常文件后再抽卡")
                    .font(InterfaceTypography.detail)
                    .foregroundStyle(.orange)
                    .multilineTextAlignment(.center)
            } else if collectibles.drawTickets == 0 {
                Text("当前暂无可用抽卡机会，更多获取方式敬请期待")
                    .font(InterfaceTypography.detail)
                    .foregroundStyle(.white.opacity(0.62))
                    .multilineTextAlignment(.center)
            }

            Spacer(minLength: 4)

            HStack(spacing: 10) {
                Button("暂不开启") {
                    dismiss()
                }
                .buttonStyle(.bordered)
                .tint(.white.opacity(0.8))

                Button(drawButtonTitle) {
                    startDraw()
                }
                .buttonStyle(.borderedProminent)
                .tint(Color(red: 0.42, green: 0.58, blue: 1.0))
                .disabled(collectibles.isDrawing || collectibles.drawTickets == 0 || collectibles.isReadOnlyProtected)

                Text("剩余机会：\(collectibles.drawTickets)")
                    .font(.system(size: 12, weight: .semibold).monospacedDigit())
                    .foregroundStyle(collectibles.drawTickets > 0 ? Color.white.opacity(0.92) : Color.white.opacity(0.55))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Color.white.opacity(0.10), in: Capsule())
            }
        }
    }

    private func convergingView(for record: CollectibleDrawRecord) -> some View {
        let color = record.rarity.accentColor
        let secondary = record.rarity.secondaryColor
        return VStack(spacing: 24) {
            Spacer(minLength: 8)
            ZStack {
                Circle()
                    .strokeBorder(color.opacity(0.45), lineWidth: 2)
                    .frame(width: 150 * (1.2 - 0.5 * convergenceProgress), height: 150 * (1.2 - 0.5 * convergenceProgress))
                    .rotationEffect(.degrees(Double(convergenceProgress) * 240))

                Circle()
                    .strokeBorder(secondary.opacity(0.65), style: StrokeStyle(lineWidth: 2, dash: [8, 6]))
                    .frame(width: 112 * (1.15 - 0.35 * convergenceProgress), height: 112 * (1.15 - 0.35 * convergenceProgress))
                    .rotationEffect(.degrees(-Double(convergenceProgress) * 320))

                Circle()
                    .fill(
                        RadialGradient(
                            colors: [.white, color, secondary.opacity(0.1)],
                            center: .center,
                            startRadius: 4,
                            endRadius: 56
                        )
                    )
                    .frame(width: 78, height: 78)
                    .scaleEffect(burstScale)
            }
            .frame(height: 168)

            VStack(spacing: 6) {
                Text("星穹能量汇聚中…")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(.white)
                Text(record.rarity.burstLabel)
                    .font(.callout)
                    .foregroundStyle(color.opacity(0.9))
            }
            Spacer(minLength: 8)
        }
    }

    private func revealedView(for record: CollectibleDrawRecord) -> some View {
        let spec = CollectibleCatalog.spec(for: record.themeId)
        return VStack(spacing: 16) {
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

            VStack(spacing: 6) {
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

            Text("桌面立方体正在同步呈现觉醒特效")
                .font(InterfaceTypography.detail)
                .foregroundStyle(.white.opacity(0.62))

            Spacer(minLength: 4)

            HStack(spacing: 12) {
                Button("放入图鉴") {
                    didChooseAction = true
                    collectibles.previewTheme(nil)
                    dismiss()
                }
                .buttonStyle(.bordered)
                .tint(.white.opacity(0.85))

                Button("立即佩戴") {
                    didChooseAction = true
                    collectibles.equip(record.themeId)
                    dismiss()
                }
                .buttonStyle(.borderedProminent)
                .tint(spec.rarity.accentColor)
            }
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

    private func startDraw() {
        guard case .ready = phase, !collectibles.isDrawing else { return }
        errorMessage = nil
        do {
            // Persist ticket deduction & ownership before any reveal animation plays (anti-SL).
            let record = try collectibles.performDraw(previewImmediately: reduceMotion)
            if reduceMotion {
                phase = .revealed(record)
                return
            }

            phase = .converging(record)
            convergenceProgress = 0
            burstScale = 0.65
            withAnimation(.easeInOut(duration: 2.0)) {
                convergenceProgress = 1.0
            }
            withAnimation(.easeOut(duration: 0.6).delay(2.0)) {
                burstScale = 1.15
            }

            animationTask?.cancel()
            animationTask = Task { @MainActor in
                do {
                    try await Task.sleep(for: .seconds(2.6))
                } catch {
                    return
                }
                guard !Task.isCancelled else { return }
                collectibles.previewTheme(record.themeId)
                withAnimation(.spring(response: 0.45, dampingFraction: 0.8)) {
                    phase = .revealed(record)
                }
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
