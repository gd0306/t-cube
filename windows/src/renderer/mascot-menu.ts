import { isMascotMenuAction, type MascotMenuState } from '../shared/mascot';

const root = document.querySelector<HTMLElement>('#menu-root')!;
const titleEl = document.querySelector<HTMLElement>('#menu-title')!;
const sleepIconEl = document.querySelector<HTMLElement>('#sleep-icon')!;
const sleepLabelEl = document.querySelector<HTMLElement>('#sleep-label')!;

function applyMenuState(state: MascotMenuState): void {
    root.dataset.side = state.side === 'left' ? 'left' : 'right';
    if (state.sleeping) {
        titleEl.textContent = '呼噜…叫醒我？💤';
        sleepIconEl.textContent = '☀️';
        sleepLabelEl.textContent = '叫醒我';
    } else {
        titleEl.textContent = '来一起玩呀 ✨';
        sleepIconEl.textContent = '💤';
        sleepLabelEl.textContent = '哄睡觉';
    }
}

for (const btn of document.querySelectorAll<HTMLButtonElement>('button[data-action]')) {
    btn.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        const action = btn.dataset.action;
        if (!isMascotMenuAction(action)) return;
        void window.tcube.triggerMascotAction?.(action).catch(() => undefined);
    });
}

document.addEventListener('contextmenu', event => event.preventDefault());

window.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
        event.preventDefault();
        void window.tcube.closeMascotMenu?.().catch(() => undefined);
    }
});

window.tcube.onMascotMenuState?.(state => {
    applyMenuState(state);
});
