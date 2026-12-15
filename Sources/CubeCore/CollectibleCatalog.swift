import Foundation

/// Five-tier collectible rarity ladder ordered strictly from `R` to `SP`.
public enum CollectibleRarity: String, Codable, CaseIterable, Comparable, Sendable {
    case r = "R"
    case sr = "SR"
    case ssr = "SSR"
    case ur = "UR"
    case sp = "SP"

    private var sortOrder: Int {
        switch self {
        case .r: 0
        case .sr: 1
        case .ssr: 2
        case .ur: 3
        case .sp: 4
        }
    }

    public static func < (lhs: CollectibleRarity, rhs: CollectibleRarity) -> Bool {
        lhs.sortOrder < rhs.sortOrder
    }
}

/// Identifiers for the five sci-fi collectible cube themes.
public enum CollectibleThemeID: String, Codable, CaseIterable, Hashable, Sendable {
    case quantumFrost
    case fusionCore
    case arcOverdrive
    case astralPrism
    case eventHorizon
}

/// Static catalog metadata and 3D layer capability flags for a collectible theme.
public struct CollectibleThemeSpec: Equatable, Sendable {
    public let id: CollectibleThemeID
    public let rarity: CollectibleRarity
    public let displayName: String
    public let englishName: String
    public let summary: String
    public let dropWeight: Int
    public let hasInnerCore: Bool
    public let hasOrbitalRings: Bool
    public let hasParticles: Bool
    public let hasFloatingWings: Bool

    public init(
        id: CollectibleThemeID,
        rarity: CollectibleRarity,
        displayName: String,
        englishName: String,
        summary: String,
        dropWeight: Int,
        hasInnerCore: Bool,
        hasOrbitalRings: Bool,
        hasParticles: Bool,
        hasFloatingWings: Bool
    ) {
        self.id = id
        self.rarity = rarity
        self.displayName = displayName
        self.englishName = englishName
        self.summary = summary
        self.dropWeight = dropWeight
        self.hasInnerCore = hasInnerCore
        self.hasOrbitalRings = hasOrbitalRings
        self.hasParticles = hasParticles
        self.hasFloatingWings = hasFloatingWings
    }
}

/// Standard Astral Pool catalog and weighted draw selector.
public enum CollectibleCatalog {
    public static let all: [CollectibleThemeSpec] = [
        CollectibleThemeSpec(
            id: .quantumFrost,
            rarity: .r,
            displayName: "量子冰晶",
            englishName: "Quantum Frost",
            summary: "高透冰蓝菲涅尔晶壳与冷白棱边电路纹，清脆冰蓝觉醒扫光。",
            dropWeight: 600,
            hasInnerCore: false,
            hasOrbitalRings: false,
            hasParticles: false,
            hasFloatingWings: false
        ),
        CollectibleThemeSpec(
            id: .fusionCore,
            rarity: .sr,
            displayName: "聚变熔核",
            englishName: "Fusion Core",
            summary: "半透暗曜黑晶外壳内嵌悬浮炽橙聚变八面体核与内层热晕。",
            dropWeight: 250,
            hasInnerCore: true,
            hasOrbitalRings: false,
            hasParticles: false,
            hasFloatingWings: false
        ),
        CollectibleThemeSpec(
            id: .arcOverdrive,
            rarity: .ssr,
            displayName: "雷霆超载",
            englishName: "Arc Overdrive",
            summary: "双环交叉高压电弧核、倾斜外溢电离光环与悬浮雷电微粒。",
            dropWeight: 100,
            hasInnerCore: true,
            hasOrbitalRings: true,
            hasParticles: true,
            hasFloatingWings: false
        ),
        CollectibleThemeSpec(
            id: .astralPrism,
            rarity: .ur,
            displayName: "星穹棱镜",
            englishName: "Astral Prism",
            summary: "星芒棱晶核、全息色散晶壳、双轴星轨光环与流光星屑。",
            dropWeight: 40,
            hasInnerCore: true,
            hasOrbitalRings: true,
            hasParticles: true,
            hasFloatingWings: false
        ),
        CollectibleThemeSpec(
            id: .eventHorizon,
            rarity: .sp,
            displayName: "视界奇点",
            englishName: "Event Horizon",
            summary: "黑洞奇点球与吸积盘、双层星轨、四枚浮游翼与引力旋涡星尘。",
            dropWeight: 10,
            hasInnerCore: true,
            hasOrbitalRings: true,
            hasParticles: true,
            hasFloatingWings: true
        )
    ]

    public static let totalDropWeight: Int = all.reduce(0) { $0 + $1.dropWeight }

    private static let specsByID: [CollectibleThemeID: CollectibleThemeSpec] = Dictionary(
        uniqueKeysWithValues: all.map { ($0.id, $0) }
    )

    public static func spec(for id: CollectibleThemeID) -> CollectibleThemeSpec {
        // Every enum case is guaranteed to exist in `all`.
        specsByID[id]!
    }

    public static func spec(forRoll roll: Int) -> CollectibleThemeSpec {
        let clampedRoll = ((roll % totalDropWeight) + totalDropWeight) % totalDropWeight
        var cumulative = 0
        for spec in all {
            cumulative += spec.dropWeight
            if clampedRoll < cumulative {
                return spec
            }
        }
        return all[all.count - 1]
    }

    public static func draw(using generator: inout some RandomNumberGenerator) -> CollectibleThemeSpec {
        let roll = Int.random(in: 0..<totalDropWeight, using: &generator)
        return spec(forRoll: roll)
    }

    public static func draw() -> CollectibleThemeSpec {
        var generator = SystemRandomNumberGenerator()
        return draw(using: &generator)
    }
}
