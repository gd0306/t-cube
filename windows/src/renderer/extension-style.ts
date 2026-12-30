import type { Snapshot } from '../shared/contracts';
export function extensionStyle(_state: Snapshot['state']): { theme: string; rarity: string } | undefined {
    return undefined;
}
