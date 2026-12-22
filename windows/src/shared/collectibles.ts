import type { RemoteGrantSyncResult } from './device-identity';

export const COLLECTIBLE_RARITIES = ['R', 'SR', 'SSR', 'UR', 'SP'] as const;
export type CollectibleRarity = typeof COLLECTIBLE_RARITIES[number];

export const COLLECTIBLE_RARITY_ORDER: Record<CollectibleRarity, number> = {
    R: 0,
    SR: 1,
    SSR: 2,
    UR: 3,
    SP: 4,
};

export function compareCollectibleRarity(lhs: CollectibleRarity, rhs: CollectibleRarity): number {
    return COLLECTIBLE_RARITY_ORDER[lhs] - COLLECTIBLE_RARITY_ORDER[rhs];
}

export const COLLECTIBLE_THEME_IDS = [
    // R (6)
    'quantumFrost',
    'emeraldVine',
    'sakuraMist',
    'abyssalTide',
    'amberHoney',
    'cloudMochi',
    // SR (5)
    'fusionCore',
    'floraHeart',
    'coralPearl',
    'starlightPlush',
    'frostmoonRelic',
    // SSR (4)
    'arcOverdrive',
    'sylvanBloom',
    'leviathanSurge',
    'crimsonPhoenix',
    // UR (3)
    'astralPrism',
    'celestialSakura',
    'solarisCrown',
    // SP (1)
    'eventHorizon',
] as const;
export type CollectibleThemeId = typeof COLLECTIBLE_THEME_IDS[number];

export interface CollectibleThemeSpec {
    id: CollectibleThemeId;
    rarity: CollectibleRarity;
    displayName: string;
    englishName: string;
    summary: string;
    dropWeight: number;
    hasInnerCore: boolean;
    hasOrbitalRings: boolean;
    hasParticles: boolean;
    hasFloatingWings: boolean;
}

export interface CollectiblePresentation {
    theme: CollectibleThemeId;
    startedAt: number;
    isPreview: boolean;
}

export interface StarterGrantRecord {
    issued: boolean;
    grantId: string | null;
    issuedAt: string | null;
}

export interface CollectibleOwnership {
    firstObtainedAt: string;
    count: number;
    /** Reserved for future limited-edition numbered releases (e.g. SP #01/50). */
    serialNumber?: number;
    editionLimit?: number;
}

export interface CollectibleStats {
    totalDraws: number;
    pityCounter: number;
}

export interface CollectibleDrawRecord {
    id: string;
    themeId: CollectibleThemeId;
    rarity: CollectibleRarity;
    source: string;
    drawnAt: string;
}

export interface CollectibleState {
    version: 1;
    starterGrant: StarterGrantRecord;
    drawTickets: number;
    resetFreeDrawPending?: boolean;
    equippedThemeId: CollectibleThemeId | null;
    owned: Partial<Record<CollectibleThemeId, CollectibleOwnership>>;
    stats: CollectibleStats;
    history: CollectibleDrawRecord[];
    appliedGrantIds?: string[];
    hasUnseenGrantBadge?: boolean;
}

export interface CollectibleSnapshot {
    state: CollectibleState;
    readOnlyError: string | null;
    storagePath: string;
    effectiveEquippedThemeId: CollectibleThemeId | null;
    deviceId?: string;
}

export interface CollectibleDrawResult {
    snapshot: CollectibleSnapshot;
    record: CollectibleDrawRecord;
}

export interface CollectibleBatchDrawResult {
    snapshot: CollectibleSnapshot;
    records: CollectibleDrawRecord[];
}

export interface CollectibleBridge {
    getCollectibles(): Promise<CollectibleSnapshot>;
    drawCollectible(): Promise<CollectibleDrawResult>;
    drawCollectibleBatch?(count: number): Promise<CollectibleBatchDrawResult>;
    equipCollectible(themeId: CollectibleThemeId | null): Promise<CollectibleSnapshot>;
    previewCollectible(themeId: CollectibleThemeId | null): Promise<void>;
    replayCollectibleAwakening(): Promise<void>;
    reloadCollectibles(): Promise<CollectibleSnapshot>;
    revealCollectiblesFile(): Promise<void>;
    copyDeviceId?(): Promise<string>;
    syncCollectibleGrants?(): Promise<RemoteGrantSyncResult>;
    markCollectibleGrantBadgeSeen?(): Promise<CollectibleSnapshot>;
    onCollectibles(callback: (snapshot: CollectibleSnapshot) => void): () => void;
}

export function createEmptyCollectibleState(): CollectibleState {
    return {
        version: 1,
        starterGrant: { issued: false, grantId: null, issuedAt: null },
        drawTickets: 0,
        equippedThemeId: null,
        owned: {},
        stats: { totalDraws: 0, pityCounter: 0 },
        history: [],
        appliedGrantIds: [],
        hasUnseenGrantBadge: false,
    };
}

// Starter tickets already include the first draw. After a reset it is separate.
export function ticketCost(state: CollectibleState, count: number): number {
    return count > 0 && state.resetFreeDrawPending && state.stats.totalDraws === 0
        ? count - 1 : count;
}

export function isCollectibleOwned(state: CollectibleState, themeId: CollectibleThemeId): boolean {
    return (state.owned[themeId]?.count ?? 0) > 0;
}

export function resolveEffectiveEquippedThemeId(state: CollectibleState): CollectibleThemeId | null {
    if (!state.equippedThemeId) return null;
    return isCollectibleOwned(state, state.equippedThemeId) ? state.equippedThemeId : null;
}
