import { drawWebsiteGlobe, subscribe } from './util';
const container = document.querySelector<HTMLElement>('#icons')!;
const faceNameEl = document.querySelector<HTMLElement>('#face-name');
const launchAllBtn = document.querySelector<HTMLButtonElement>('#launch-all');
const emptyCtaEl = document.querySelector<HTMLElement>('#empty-cta');
const openSettingsBtn = document.querySelector<HTMLButtonElement>('#open-settings');
const hoverCaptionEl = document.querySelector<HTMLElement>('#hover-caption');
let currentHoverName = '';

function setHoverCaption(name: string) {
    currentHoverName = name;
    if (!hoverCaptionEl) return;
    if (name) {
        hoverCaptionEl.textContent = name;
        hoverCaptionEl.hidden = false;
    } else {
        hoverCaptionEl.hidden = true;
        hoverCaptionEl.textContent = '';
    }
}

const buttons = Array.from({ length: 4 }, () => {
    const button = document.createElement('button');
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
    button.append(img, title);
    button.addEventListener('pointerenter', () => { if (!button.disabled && button.dataset.itemName) setHoverCaption(button.dataset.itemName); });
    button.addEventListener('pointerleave', () => { if (currentHoverName === button.dataset.itemName) setHoverCaption(''); });
    button.addEventListener('focus', () => { if (!button.disabled && button.dataset.itemName) setHoverCaption(button.dataset.itemName); });
    button.addEventListener('blur', () => { if (currentHoverName === button.dataset.itemName) setHoverCaption(''); });
    container.append(button);
    return button;
});

if (openSettingsBtn) {
    openSettingsBtn.onclick = () => { void window.tcube.showSettings(); };
}

subscribe(({ state, icons }) => {
    const face = state.expandedFace;
    const group = face ? state.configuration.groups[face] : null;
    if (faceNameEl) faceNameEl.textContent = group?.name ?? '';
    const batchCount = group
        ? group.slots.filter(item => item !== null && !(item.kind === 'action' && item.path === 'tcube-action:hide-cube')).length
        : 0;
    const populatedCount = group ? group.slots.filter(Boolean).length : 0;
    if (launchAllBtn) {
        launchAllBtn.hidden = !face || batchCount < 2;
        launchAllBtn.onclick = face && batchCount >= 2 ? () => { void window.tcube.launchFace(face); } : null;
    }
    if (emptyCtaEl) emptyCtaEl.hidden = !face || populatedCount > 0;
    setHoverCaption('');
    buttons.forEach((button, slot) => {
        const item = group ? group.slots[slot] : null;
        button.disabled = !item;
        button.dataset.itemName = item?.name ?? '';
        button.setAttribute('aria-label', item?.name ?? '空');
        const title = button.querySelector<HTMLElement>('.website-title')!;
        title.hidden = item?.kind !== 'website';
        title.querySelector<HTMLElement>('.website-name')!.textContent = item?.kind === 'website' ? item.name.replace(/\s+/gu, ' ').trim() : '';
        button.title = item?.name ?? '';
        const img = button.querySelector('img')!;
        img.src = item ? (icons[item.id] ?? '') : '';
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
