import {
    COLLECTIBLE_RARITIES,
    COLLECTIBLE_THEME_IDS,
    type CollectibleRarity,
    type CollectibleThemeId,
    type CollectibleThemeSpec,
} from '../shared/collectibles';

export const COLLECTIBLE_CATALOG: readonly CollectibleThemeSpec[] = [
    // R Tier (6 × 5080 = 30480 / 76.2%)
    {
        id: 'quantumFrost',
        rarity: 'R',
        displayName: '量子冰晶',
        englishName: 'Quantum Frost',
        summary: '高透冰蓝菲涅尔晶壳与冷白极光霜纹，清冽通透的晶体质感。',
        dropWeight: 5080,
        hasInnerCore: false,
        hasOrbitalRings: false,
        hasParticles: false,
        hasFloatingWings: false,
    },
    {
        id: 'emeraldVine',
        rarity: 'R',
        displayName: '森语藤蔓',
        englishName: 'Emerald Vine',
        summary: '晨露翡翠琉璃晶壳，流动银绿叶脉暗纹与林间丁达尔柔光。',
        dropWeight: 5080,
        hasInnerCore: false,
        hasOrbitalRings: false,
        hasParticles: false,
        hasFloatingWings: false,
    },
    {
        id: 'sakuraMist',
        rarity: 'R',
        displayName: '樱雾琉璃',
        englishName: 'Sakura Mist',
        summary: '柔粉霞光磨砂琉璃晶壳，拂过花瓣水釉流纹与温润珍珠高光。',
        dropWeight: 5080,
        hasInnerCore: false,
        hasOrbitalRings: false,
        hasParticles: false,
        hasFloatingWings: false,
    },
    {
        id: 'abyssalTide',
        rarity: 'R',
        displayName: '深海潮汐',
        englishName: 'Abyssal Tide',
        summary: '湛蓝深海蓝宝石晶壳，表面水波焦散流纹与海蓝宝石折射边光。',
        dropWeight: 5080,
        hasInnerCore: false,
        hasOrbitalRings: false,
        hasParticles: false,
        hasFloatingWings: false,
    },
    {
        id: 'amberHoney',
        rarity: 'R',
        displayName: '琥珀蜜糖',
        englishName: 'Amber Honey',
        summary: '温润蜂蜜琥珀玻璃晶壳，柔和金糖流光与香槟奶油柔焦光泽。',
        dropWeight: 5080,
        hasInnerCore: false,
        hasOrbitalRings: false,
        hasParticles: false,
        hasFloatingWings: false,
    },
    {
        id: 'cloudMochi',
        rarity: 'R',
        displayName: '云朵麻薯',
        englishName: 'Cloud Mochi',
        summary: '奶油云白虹彩柔光晶壳，马卡龙淡粉与晴蓝边缘折射，软萌治愈。',
        dropWeight: 5080,
        hasInnerCore: false,
        hasOrbitalRings: false,
        hasParticles: false,
        hasFloatingWings: false,
    },

    // SR Tier (5 × 1520 = 7600 / 19.0%)
    {
        id: 'fusionCore',
        rarity: 'SR',
        displayName: '聚变熔核',
        englishName: 'Fusion Core',
        summary: '半透暗曜黑晶外壳内嵌悬浮炽橙聚变八面体核与内层热晕。',
        dropWeight: 1520,
        hasInnerCore: true,
        hasOrbitalRings: false,
        hasParticles: false,
        hasFloatingWings: false,
    },
    {
        id: 'floraHeart',
        rarity: 'SR',
        displayName: '花灵秘核',
        englishName: 'Flora Heart',
        summary: '碧玉森晶壳内嵌绽放的粉金花蕊晶核，散发温润春林暖光晕。',
        dropWeight: 1520,
        hasInnerCore: true,
        hasOrbitalRings: false,
        hasParticles: false,
        hasFloatingWings: false,
    },
    {
        id: 'coralPearl',
        rarity: 'SR',
        displayName: '珊瑚潮珠',
        englishName: 'Coral Pearl',
        summary: '碧波珊瑚海晶壳内嵌悬浮虹彩深海珍珠核，伴随微蓝潮汐内晕。',
        dropWeight: 1520,
        hasInnerCore: true,
        hasOrbitalRings: false,
        hasParticles: false,
        hasFloatingWings: false,
    },
    {
        id: 'starlightPlush',
        rarity: 'SR',
        displayName: '星糖团子',
        englishName: 'Starlight Plush',
        summary: '梦幻薰衣草果冻晶壳内嵌悬浮星冠菱晶核与柔和糖霜光晕。',
        dropWeight: 1520,
        hasInnerCore: true,
        hasOrbitalRings: false,
        hasParticles: false,
        hasFloatingWings: false,
    },
    {
        id: 'frostmoonRelic',
        rarity: 'SR',
        displayName: '霜月银魄',
        englishName: 'Frostmoon Relic',
        summary: '寒月银白晶壳流淌清冷冰蓝霜纹，内嵌秘银月魄棱晶核与冷辉月晕。',
        dropWeight: 1520,
        hasInnerCore: true,
        hasOrbitalRings: false,
        hasParticles: false,
        hasFloatingWings: false,
    },

    // SSR Tier (4 × 405 = 1620 / 4.05%)
    {
        id: 'arcOverdrive',
        rarity: 'SSR',
        displayName: '雷霆超载',
        englishName: 'Arc Overdrive',
        summary: '双环交叉高压电弧核、倾斜外溢电离光环与悬浮雷电微粒。',
        dropWeight: 405,
        hasInnerCore: true,
        hasOrbitalRings: true,
        hasParticles: true,
        hasFloatingWings: false,
    },
    {
        id: 'sylvanBloom',
        rarity: 'SSR',
        displayName: '森罗花境',
        englishName: 'Sylvan Bloom',
        summary: '翠玉秘境晶壳、内嵌黄金生命晶核、外绕翡翠光环与飘散萤火花尘。',
        dropWeight: 405,
        hasInnerCore: true,
        hasOrbitalRings: true,
        hasParticles: true,
        hasFloatingWings: false,
    },
    {
        id: 'leviathanSurge',
        rarity: 'SSR',
        displayName: '沧澜涡流',
        englishName: 'Leviathan Surge',
        summary: '深渊海蓝晶壳、内嵌海神双环漩涡核、潮汐激流光环与荧光海泡微粒。',
        dropWeight: 405,
        hasInnerCore: true,
        hasOrbitalRings: true,
        hasParticles: true,
        hasFloatingWings: false,
    },
    {
        id: 'crimsonPhoenix',
        rarity: 'SSR',
        displayName: '焚天赤羽',
        englishName: 'Crimson Phoenix',
        summary: '暗曜绯红晶壳涌动赤金熔脉、内嵌炽焰双环凤心核、日珥赤金光环与火星余烬。',
        dropWeight: 405,
        hasInnerCore: true,
        hasOrbitalRings: true,
        hasParticles: true,
        hasFloatingWings: false,
    },

    // UR Tier (3 × 80 = 240 / 0.6%)
    {
        id: 'astralPrism',
        rarity: 'UR',
        displayName: '星穹棱镜',
        englishName: 'Astral Prism',
        summary: '星芒棱晶核、全息色散晶壳、双轴星轨光环与璀璨流光星屑。',
        dropWeight: 80,
        hasInnerCore: true,
        hasOrbitalRings: true,
        hasParticles: true,
        hasFloatingWings: false,
    },
    {
        id: 'celestialSakura',
        rarity: 'UR',
        displayName: '天穹绯樱',
        englishName: 'Celestial Sakura',
        summary: '绯紫月华全息晶壳、琉璃月轮花心核、双轴绯金花环与漫天樱雪星尘。',
        dropWeight: 80,
        hasInnerCore: true,
        hasOrbitalRings: true,
        hasParticles: true,
        hasFloatingWings: false,
    },
    {
        id: 'solarisCrown',
        rarity: 'UR',
        displayName: '鎏金日冕',
        englishName: 'Solaris Crown',
        summary: '圣殿铂金钻彩全息晶壳、耀金太阳星芒核、铂金×鎏金双轴日冕环与金辉星雨。',
        dropWeight: 80,
        hasInnerCore: true,
        hasOrbitalRings: true,
        hasParticles: true,
        hasFloatingWings: false,
    },

    // SP Tier (1 × 60 = 60 / 0.15%)
    {
        id: 'eventHorizon',
        rarity: 'SP',
        displayName: '视界奇点',
        englishName: 'Event Horizon',
        summary: '黑洞奇点球与吸积盘、双层星轨、四枚浮游翼与引力旋涡星尘。',
        dropWeight: 60,
        hasInnerCore: true,
        hasOrbitalRings: true,
        hasParticles: true,
        hasFloatingWings: true,
    },
] as const;

export const TOTAL_DROP_WEIGHT = COLLECTIBLE_CATALOG.reduce((total, spec) => total + spec.dropWeight, 0);

const SPECS_BY_ID: Record<CollectibleThemeId, CollectibleThemeSpec> = Object.fromEntries(
    COLLECTIBLE_CATALOG.map(spec => [spec.id, spec]),
) as Record<CollectibleThemeId, CollectibleThemeSpec>;

const RARITY_SET = new Set<string>(COLLECTIBLE_RARITIES);
const THEME_ID_SET = new Set<string>(COLLECTIBLE_THEME_IDS);

export function isCollectibleRarity(value: unknown): value is CollectibleRarity {
    return typeof value === 'string' && RARITY_SET.has(value);
}

export function isCollectibleThemeId(value: unknown): value is CollectibleThemeId {
    return typeof value === 'string' && THEME_ID_SET.has(value);
}

export function collectibleSpec(id: CollectibleThemeId): CollectibleThemeSpec {
    return SPECS_BY_ID[id];
}

export function collectibleSpecForRoll(roll: number): CollectibleThemeSpec {
    if (!Number.isFinite(roll)) throw new Error('Invalid collectible roll');
    const integer = Math.trunc(roll);
    const clampedRoll = ((integer % TOTAL_DROP_WEIGHT) + TOTAL_DROP_WEIGHT) % TOTAL_DROP_WEIGHT;
    let cumulative = 0;
    for (const spec of COLLECTIBLE_CATALOG) {
        cumulative += spec.dropWeight;
        if (clampedRoll < cumulative) return spec;
    }
    return COLLECTIBLE_CATALOG[COLLECTIBLE_CATALOG.length - 1];
}

export function drawCollectibleSpec(roll: (maxExclusive: number) => number): CollectibleThemeSpec {
    const value = roll(TOTAL_DROP_WEIGHT);
    if (!Number.isSafeInteger(value) || value < 0 || value >= TOTAL_DROP_WEIGHT) {
        throw new Error(`Collectible roll out of range: ${value}`);
    }
    return collectibleSpecForRoll(value);
}
