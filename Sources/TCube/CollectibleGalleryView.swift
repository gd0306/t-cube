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

/// Collection gallery card and gacha launch section embedded in Appearance settings.
struct CollectibleGalleryView: View {
    @ObservedObject var collectibles: CollectibleModel
    @State private var showsCeremonySheet = false

    private let columns = Array(repeating: GridItem(.flexible(), spacing: 10), count: 5)

    var body: some View {
        Section {
            VStack(alignment: .leading, spacing: 14) {
                headerRow
                if collectibles.isReadOnlyProtected || collectibles.loadErrorMessage != nil {
                    readOnlyBanner
                }
                galleryStatusRow
                LazyVGrid(columns: columns, spacing: 10) {
                    ForEach(CollectibleCatalog.all, id: \.id) { spec in
                        CollectibleTierCard(spec: spec, collectibles: collectibles)
                    }
                }
                footerActions
            }
            .padding(.vertical, 4)
        } header: {
            Text("星穹抽卡")
        }
        .sheet(isPresented: $showsCeremonySheet) {
            AstralGachaCeremonySheet(collectibles: collectibles)
        }
    }

    private var headerRow: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Image(systemName: "sparkles")
                        .foregroundStyle(Color(red: 0.56, green: 0.62, blue: 1.0))
                    Text("星穹抽卡 · 科幻收藏主题")
                        .font(.system(size: 14, weight: .semibold))
                }
                Text("通过抽卡解锁 5 档 3D 科幻能量主题，静置自动 0Hz 省电")
                    .font(InterfaceTypography.detail)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            ticketPill
            Button("开启星穹抽卡") {
                showsCeremonySheet = true
            }
            .buttonStyle(.borderedProminent)
            .disabled(collectibles.isReadOnlyProtected || collectibles.drawTickets == 0)
            .help(
                collectibles.isReadOnlyProtected
                    ? "收藏存档处于只读保护模式，请先处理异常文件"
                    : (collectibles.drawTickets > 0 ? "开启星穹抽卡揭晓仪式" : "当前暂无可用抽卡次数")
            )
        }
    }

    private var ticketPill: some View {
        let count = collectibles.drawTickets
        let hasTickets = count > 0
        return HStack(spacing: 5) {
            Image(systemName: hasTickets ? "ticket.fill" : "ticket")
                .font(.caption.weight(.semibold))
            Text(hasTickets ? "免费首抽 × \(count)" : "抽卡次数 × 0")
                .font(.system(size: 12, weight: .semibold).monospacedDigit())
        }
        .foregroundStyle(hasTickets ? Color.white : Color.secondary)
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(
            Capsule().fill(
                hasTickets
                    ? AnyShapeStyle(
                        LinearGradient(
                            colors: [
                                Color(red: 0.34, green: 0.62, blue: 1.0),
                                Color(red: 0.66, green: 0.40, blue: 1.0)
                            ],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                    )
                    : AnyShapeStyle(Color.secondary.opacity(0.14))
            )
        )
        .shadow(
            color: hasTickets ? Color(red: 0.45, green: 0.55, blue: 1.0).opacity(0.45) : .clear,
            radius: 6,
            y: 1
        )
        .accessibilityLabel(hasTickets ? "免费首抽 \(count) 次" : "当前抽卡次数为 0")
    }

    private var readOnlyBanner: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .foregroundStyle(.orange)
                Text(collectibles.isReadOnlyProtected ? "收藏存档处于只读保护模式" : "无法加载收藏存档")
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
                    Text("原文件未改动，仍可使用「试看 10 秒」体验效果")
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
            Text("收藏图鉴 (\(collectibles.state.ownedCount) / \(CollectibleCatalog.all.count))")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(.secondary)
            Spacer(minLength: 8)
            if let preview = collectibles.preview {
                let spec = CollectibleCatalog.spec(for: preview.theme)
                HStack(spacing: 6) {
                    Text("当前试看：\(spec.displayName)")
                        .font(InterfaceTypography.detail.weight(.medium))
                        .foregroundStyle(spec.rarity.accentColor)
                    Button("停止试看") {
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

private struct CollectibleTierCard: View {
    let spec: CollectibleThemeSpec
    @ObservedObject var collectibles: CollectibleModel

    private var isOwned: Bool {
        collectibles.state.isOwned(spec.id)
    }

    private var ownedCount: Int {
        collectibles.state.owned[spec.id.rawValue]?.count ?? 0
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
                    Text(ownedCount > 1 ? "×\(ownedCount)" : "已拥有")
                        .font(.system(size: 10, weight: .medium).monospacedDigit())
                        .foregroundStyle(spec.rarity.accentColor)
                } else {
                    Text("\(spec.dropWeight)%")
                        .font(.system(size: 10).monospacedDigit())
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
            Button("停止试看") {
                collectibles.previewTheme(nil)
            }
            .controlSize(.small)
            .buttonStyle(.borderedProminent)
            .tint(spec.rarity.accentColor)
            .frame(maxWidth: .infinity)
        } else {
            Button("试看 10 秒") {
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
        .frame(width: 480, height: 390)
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
                Text("抽取 5 档 3D 多层能量魔方主题，立即在桌面预览觉醒特效")
                    .font(.callout)
                    .foregroundStyle(.white.opacity(0.75))
                    .multilineTextAlignment(.center)
            }

            HStack(spacing: 8) {
                ForEach(CollectibleCatalog.all, id: \.id) { spec in
                    Text("\(spec.rarity.rawValue) \(spec.dropWeight)%")
                        .font(.system(size: 11, weight: .semibold).monospacedDigit())
                        .foregroundStyle(spec.rarity.accentColor)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .background(spec.rarity.accentColor.opacity(0.14), in: Capsule())
                }
            }

            if let errorMessage {
                Text(errorMessage)
                    .font(InterfaceTypography.detail)
                    .foregroundStyle(.red)
                    .multilineTextAlignment(.center)
            }

            Spacer(minLength: 4)

            HStack(spacing: 12) {
                Button("暂不开启") {
                    dismiss()
                }
                .buttonStyle(.bordered)
                .tint(.white.opacity(0.8))

                Button("消耗 1 次抽卡机会开启") {
                    startDraw()
                }
                .buttonStyle(.borderedProminent)
                .tint(Color(red: 0.42, green: 0.58, blue: 1.0))
                .disabled(collectibles.isDrawing || collectibles.drawTickets == 0 || collectibles.isReadOnlyProtected)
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

            Text("桌面立方体正在同步预览 3.4 秒觉醒特效")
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
            "半透科幻晶壳",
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
            let record = try collectibles.performDraw()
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
                withAnimation(.spring(response: 0.45, dampingFraction: 0.8)) {
                    phase = .revealed(record)
                }
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
