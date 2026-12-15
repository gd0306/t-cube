import {
    COLLECTIBLE_RARITIES,
    COLLECTIBLE_THEME_IDS,
    type CollectibleRarity,
    type CollectibleThemeId,
    type CollectibleThemeSpec,
} from '../shared/collectibles';

export const COLLECTIBLE_CATALOG: readonly CollectibleThemeSpec[] = [
    {
        id: 'quantumFrost',
        rarity: 'R',
        displayName: '量子冰晶',
        englishName: 'Quantum Frost',
        summary: '高透冰蓝菲涅尔晶壳与冷白棱边电路纹，清脆冰蓝觉醒扫光。',
        dropWeight: 600,
        hasInnerCore: false,
        hasOrbitalRings: false,
        hasParticles: false,
        hasFloatingWings: false,
    },
    {
        id: 'fusionCore',
        rarity: 'SR',
        displayName: '聚变熔核',
        englishName: 'Fusion Core',
        summary: '半透暗曜黑晶外壳内嵌悬浮炽橙聚变八面体核与内层热晕。',
        dropWeight: 250,
        hasInnerCore: true,
        hasOrbitalRings: false,
        hasParticles: false,
        hasFloatingWings: false,
    },
    {
        id: 'arcOverdrive',
        rarity: 'SSR',
        displayName: '雷霆超载',
        englishName: 'Arc Overdrive',
        summary: '双环交叉高压电弧核、倾斜外溢电离光环与悬浮雷电微粒。',
        dropWeight: 100,
        hasInnerCore: true,
        hasOrbitalRings: true,
        hasParticles: true,
        hasFloatingWings: false,
    },
    {
        id: 'astralPrism',
        rarity: 'UR',
        displayName: '星穹棱镜',
        englishName: 'Astral Prism',
        summary: '星芒棱晶核、全息色散晶壳、双轴星轨光环与流光星屑。',
        dropWeight: 40,
        hasInnerCore: true,
        hasOrbitalRings: true,
        hasParticles: true,
        hasFloatingWings: false,
    },
    {
        id: 'eventHorizon',
        rarity: 'SP',
        displayName: '视界奇点',
        englishName: 'Event Horizon',
        summary: '黑洞奇点球与吸积盘、双层星轨、四枚浮游翼与引力旋涡星尘。',
        dropWeight: 10,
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

function defaultCryptoRoll(maxExclusive: number): number {
    const limit = Math.floor(0x1_0000_0000 / maxExclusive) * maxExclusive;
    const buffer = new Uint32Array(1);
    while (true) {
        globalThis.crypto.getRandomValues(buffer);
        if (buffer[0] < limit) return buffer[0] % maxExclusive;
    }
}

export function drawCollectibleSpec(roller: (maxExclusive: number) => number = defaultCryptoRoll): CollectibleThemeSpec {
    const roll = roller(TOTAL_DROP_WEIGHT);
    return collectibleSpecForRoll(roll);
}
