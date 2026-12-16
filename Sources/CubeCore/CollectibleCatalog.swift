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

/// Identifiers for the sixteen collectible cube themes (6 R, 4 SR, 3 SSR, 2 UR, 1 SP).
public enum CollectibleThemeID: String, Codable, CaseIterable, Hashable, Sendable {
    // R (6)
    case quantumFrost
    case emeraldVine
    case sakuraMist
    case abyssalTide
    case amberHoney
    case cloudMochi

    // SR (4)
    case fusionCore
    case floraHeart
    case coralPearl
    case starlightPlush

    // SSR (3)
    case arcOverdrive
    case sylvanBloom
    case leviathanSurge

    // UR (2)
    case astralPrism
    case celestialSakura

    // SP (1)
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

/// Standard Astral Pool catalog (16 themes, 10,000 basis-point weights: R 76.2%, SR 19.0%, SSR 4.05%, UR 0.6%, SP 0.15%).
public enum CollectibleCatalog {
    public static let all: [CollectibleThemeSpec] = [
        // MARK: - R Tier (6 × 1270 = 7620 / 76.2%)
        CollectibleThemeSpec(
            id: .quantumFrost,
            rarity: .r,
            displayName: "量子冰晶",
            englishName: "Quantum Frost",
            summary: "高透冰蓝菲涅尔晶壳与冷白极光霜纹，清冽通透的晶体质感。",
            dropWeight: 1270,
            hasInnerCore: false,
            hasOrbitalRings: false,
            hasParticles: false,
            hasFloatingWings: false
        ),
        CollectibleThemeSpec(
            id: .emeraldVine,
            rarity: .r,
            displayName: "森语藤蔓",
            englishName: "Emerald Vine",
            summary: "晨露翡翠琉璃晶壳，流动银绿叶脉暗纹与林间丁达尔柔光。",
            dropWeight: 1270,
            hasInnerCore: false,
            hasOrbitalRings: false,
            hasParticles: false,
            hasFloatingWings: false
        ),
        CollectibleThemeSpec(
            id: .sakuraMist,
            rarity: .r,
            displayName: "樱雾琉璃",
            englishName: "Sakura Mist",
            summary: "柔粉霞光磨砂琉璃晶壳，拂过花瓣水釉流纹与温润珍珠高光。",
            dropWeight: 1270,
            hasInnerCore: false,
            hasOrbitalRings: false,
            hasParticles: false,
            hasFloatingWings: false
        ),
        CollectibleThemeSpec(
            id: .abyssalTide,
            rarity: .r,
            displayName: "深海潮汐",
            englishName: "Abyssal Tide",
            summary: "湛蓝深海蓝宝石晶壳，表面水波焦散流纹与海蓝宝石折射边光。",
            dropWeight: 1270,
            hasInnerCore: false,
            hasOrbitalRings: false,
            hasParticles: false,
            hasFloatingWings: false
        ),
        CollectibleThemeSpec(
            id: .amberHoney,
            rarity: .r,
            displayName: "琥珀蜜糖",
            englishName: "Amber Honey",
            summary: "温润蜂蜜琥珀玻璃晶壳，柔和金糖流光与香槟奶油柔焦光泽。",
            dropWeight: 1270,
            hasInnerCore: false,
            hasOrbitalRings: false,
            hasParticles: false,
            hasFloatingWings: false
        ),
        CollectibleThemeSpec(
            id: .cloudMochi,
            rarity: .r,
            displayName: "云朵麻薯",
            englishName: "Cloud Mochi",
            summary: "奶油云白虹彩柔光晶壳，马卡龙淡粉与晴蓝边缘折射，软萌治愈。",
            dropWeight: 1270,
            hasInnerCore: false,
            hasOrbitalRings: false,
            hasParticles: false,
            hasFloatingWings: false
        ),

        // MARK: - SR Tier (4 × 475 = 1900 / 19.0%)
        CollectibleThemeSpec(
            id: .fusionCore,
            rarity: .sr,
            displayName: "聚变熔核",
            englishName: "Fusion Core",
            summary: "半透暗曜黑晶外壳内嵌悬浮炽橙聚变八面体核与内层热晕。",
            dropWeight: 475,
            hasInnerCore: true,
            hasOrbitalRings: false,
            hasParticles: false,
            hasFloatingWings: false
        ),
        CollectibleThemeSpec(
            id: .floraHeart,
            rarity: .sr,
            displayName: "花灵秘核",
            englishName: "Flora Heart",
            summary: "碧玉森晶壳内嵌绽放的粉金花蕊晶核，散发温润春林暖光晕。",
            dropWeight: 475,
            hasInnerCore: true,
            hasOrbitalRings: false,
            hasParticles: false,
            hasFloatingWings: false
        ),
        CollectibleThemeSpec(
            id: .coralPearl,
            rarity: .sr,
            displayName: "珊瑚潮珠",
            englishName: "Coral Pearl",
            summary: "碧波珊瑚海晶壳内嵌悬浮虹彩深海珍珠核，伴随微蓝潮汐内晕。",
            dropWeight: 475,
            hasInnerCore: true,
            hasOrbitalRings: false,
            hasParticles: false,
            hasFloatingWings: false
        ),
        CollectibleThemeSpec(
            id: .starlightPlush,
            rarity: .sr,
            displayName: "星糖团子",
            englishName: "Starlight Plush",
            summary: "梦幻薰衣草果冻晶壳内嵌悬浮星冠菱晶核与柔和糖霜光晕。",
            dropWeight: 475,
            hasInnerCore: true,
            hasOrbitalRings: false,
            hasParticles: false,
            hasFloatingWings: false
        ),

        // MARK: - SSR Tier (3 × 135 = 405 / 4.05%)
        CollectibleThemeSpec(
            id: .arcOverdrive,
            rarity: .ssr,
            displayName: "雷霆超载",
            englishName: "Arc Overdrive",
            summary: "双环交叉高压电弧核、倾斜外溢电离光环与悬浮雷电微粒。",
            dropWeight: 135,
            hasInnerCore: true,
            hasOrbitalRings: true,
            hasParticles: true,
            hasFloatingWings: false
        ),
        CollectibleThemeSpec(
            id: .sylvanBloom,
            rarity: .ssr,
            displayName: "森罗花境",
            englishName: "Sylvan Bloom",
            summary: "翠玉秘境晶壳、内嵌黄金生命晶核、外绕翡翠光环与飘散萤火花尘。",
            dropWeight: 135,
            hasInnerCore: true,
            hasOrbitalRings: true,
            hasParticles: true,
            hasFloatingWings: false
        ),
        CollectibleThemeSpec(
            id: .leviathanSurge,
            rarity: .ssr,
            displayName: "沧澜涡流",
            englishName: "Leviathan Surge",
            summary: "深渊海蓝晶壳、内嵌海神双环漩涡核、潮汐激流光环与荧光海泡微粒。",
            dropWeight: 135,
            hasInnerCore: true,
            hasOrbitalRings: true,
            hasParticles: true,
            hasFloatingWings: false
        ),

        // MARK: - UR Tier (2 × 30 = 60 / 0.6%)
        CollectibleThemeSpec(
            id: .astralPrism,
            rarity: .ur,
            displayName: "星穹棱镜",
            englishName: "Astral Prism",
            summary: "星芒棱晶核、全息色散晶壳、双轴星轨光环与璀璨流光星屑。",
            dropWeight: 30,
            hasInnerCore: true,
            hasOrbitalRings: true,
            hasParticles: true,
            hasFloatingWings: false
        ),
        CollectibleThemeSpec(
            id: .celestialSakura,
            rarity: .ur,
            displayName: "天穹绯樱",
            englishName: "Celestial Sakura",
            summary: "绯紫月华全息晶壳、琉璃月轮花心核、双轴绯金花环与漫天樱雪星尘。",
            dropWeight: 30,
            hasInnerCore: true,
            hasOrbitalRings: true,
            hasParticles: true,
            hasFloatingWings: false
        ),

        // MARK: - SP Tier (1 × 15 = 15 / 0.15%)
        CollectibleThemeSpec(
            id: .eventHorizon,
            rarity: .sp,
            displayName: "视界奇点",
            englishName: "Event Horizon",
            summary: "黑洞奇点球与吸积盘、双层星轨、四枚浮游翼与引力旋涡星尘。",
            dropWeight: 15,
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
