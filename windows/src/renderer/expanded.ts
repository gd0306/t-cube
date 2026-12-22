import { drawWebsiteGlobe, subscribe } from './util';
import { isBatchLaunchableItem } from '../shared/shortcut-targets';
import type { CollectibleRarity, CollectibleThemeId } from '../shared/collectibles';

const THEME_RARITY: Record<CollectibleThemeId, CollectibleRarity> = {
    quantumFrost: 'R',
    emeraldVine: 'R',
    sakuraMist: 'R',
    abyssalTide: 'R',
    amberHoney: 'R',
    cloudMochi: 'R',
    fusionCore: 'SR',
    floraHeart: 'SR',
    coralPearl: 'SR',
    starlightPlush: 'SR',
    frostmoonRelic: 'SR',
    arcOverdrive: 'SSR',
    sylvanBloom: 'SSR',
    leviathanSurge: 'SSR',
    crimsonPhoenix: 'SSR',
    astralPrism: 'UR',
    celestialSakura: 'UR',
    solarisCrown: 'UR',
    eventHorizon: 'SP',
};

const panelEl = document.querySelector<HTMLElement>('.panel');
const container = document.querySelector<HTMLElement>('#icons')!;
const faceNameEl = document.querySelector<HTMLElement>('#face-name');
const launchAllBtn = document.querySelector<HTMLButtonElement>('#launch-all');
const emptyCtaEl = document.querySelector<HTMLElement>('#empty-cta');
const openSettingsBtn = document.querySelector<HTMLButtonElement>('#open-settings');

const buttons = Array.from({ length: 4 }, () => {
    const button = document.createElement('button');
    button.type = 'button';
    const img = document.createElement('img');
    img.alt = '';
    const title = document.createElement('span');
    title.className = 'website-title';
    title.hidden = true;
    const globe = document.createElement('canvas');
    globe.className = 'website-globe'; globe.width = globe.height = 32;
    globe.setAttribute('aria-hidden', 'true');
    drawWebsiteGlobe(globe.getContext('2d')!, 0, 0, 32);
    const name = document.createElement('span'); name.className = 'website-name';
    title.append(globe, name);
    const itemLabel = document.createElement('span');
    itemLabel.className = 'item-label';
    itemLabel.hidden = true;
    button.append(img, title, itemLabel);
    container.append(button);
    return button;
});

if (openSettingsBtn) {
    openSettingsBtn.onclick = () => { void window.tcube.showSettings(); };
}

let renderedKey = '';

subscribe(({ state, icons }) => {
    const face = state.expandedFace;
    const group = face ? state.configuration.groups[face] : null;
    const slotIcons = group ? group.slots.map(item => (item ? icons[item.id] ?? '' : '')) : [];
    const activeTheme = state.collectible?.theme ?? null;
    const nextKey = JSON.stringify([face, group, slotIcons, activeTheme]);
    if (nextKey === renderedKey) return;
    renderedKey = nextKey;

    if (panelEl) {
        if (activeTheme) {
            panelEl.dataset.collectibleTheme = activeTheme;
            panelEl.dataset.collectibleRarity = THEME_RARITY[activeTheme];
        } else {
            delete panelEl.dataset.collectibleTheme;
            delete panelEl.dataset.collectibleRarity;
        }
    }

    if (faceNameEl) faceNameEl.textContent = group?.name ?? '';
    const batchCount = group
        ? group.slots.filter(item => item !== null && isBatchLaunchableItem(item)).length
        : 0;
    const populatedCount = group ? group.slots.filter(Boolean).length : 0;
    if (launchAllBtn) {
        launchAllBtn.hidden = !face || batchCount < 2;
        launchAllBtn.onclick = face && batchCount >= 2 ? () => { void window.tcube.launchFace(face); } : null;
    }
    if (emptyCtaEl) emptyCtaEl.hidden = !face || populatedCount > 0;

    buttons.forEach((button, slot) => {
        const item = group ? group.slots[slot] : null;
        const cleanName = item ? item.name.replace(/\s+/gu, ' ').trim() : '';
        button.disabled = !item;
        button.setAttribute('aria-label', cleanName || '空');
        button.title = cleanName;
        const title = button.querySelector<HTMLElement>('.website-title')!;
        const itemLabel = button.querySelector<HTMLElement>('.item-label')!;
        const isWebsite = item?.kind === 'website';
        title.hidden = !isWebsite;
        title.querySelector<HTMLElement>('.website-name')!.textContent = isWebsite ? cleanName : '';
        itemLabel.hidden = !item || isWebsite;
        itemLabel.textContent = item && !isWebsite ? cleanName : '';
        const img = button.querySelector('img')!;
        const src = slotIcons[slot] ?? '';
        if (img.getAttribute('src') !== src) img.src = src;
        button.onclick =
            item && face
                ? () => {
                      void window.tcube.launch({ face, slot });
                  }
                : null;
    });
});
document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') void window.tcube.closeExpanded();
});
