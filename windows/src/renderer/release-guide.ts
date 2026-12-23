import type { ReleaseGuideEntry } from '../shared/release-guide';

const app = document.getElementById('app') as HTMLElement;

let entry: ReleaseGuideEntry | null = null;
let pageIndex = 0;

function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function finish(): void {
    const version = entry?.version;
    if (!version) return;
    void window.tcube.completeReleaseGuide(version).catch(() => {});
}

function goPrevious(): void {
    if (pageIndex <= 0) return;
    pageIndex -= 1;
    render();
}

function goNextOrFinish(): void {
    if (!entry) return;
    if (pageIndex >= entry.pages.length - 1) {
        finish();
    } else {
        pageIndex += 1;
        render();
    }
}

function render(): void {
    app.replaceChildren();
    if (!entry || !entry.pages.length) return;
    const current = entry.pages[Math.min(pageIndex, entry.pages.length - 1)];
    const isLast = pageIndex >= entry.pages.length - 1;

    const header = el('div', 'guide-header');
    header.append(el('span', 'guide-badge', `✨ v${entry.version} ${entry.badge}`));
    const skipBtn = el('button', 'guide-skip', '跳过');
    skipBtn.type = 'button';
    skipBtn.onclick = finish;
    header.append(skipBtn);

    const body = el('div', 'guide-body');
    const iconRing = el('div', 'guide-icon-ring', current.icon);
    iconRing.style.background = `linear-gradient(135deg, ${current.accentHex}38, ${current.accentHex}14)`;
    iconRing.style.borderColor = `${current.accentHex}4d`;
    body.append(iconRing);

    body.append(el('h1', 'guide-title', current.title));
    body.append(el('p', 'guide-summary', current.summary));

    const tip = el('div', 'guide-tip', current.tip);
    tip.style.color = current.accentHex;
    tip.style.background = `${current.accentHex}1a`;
    body.append(tip);

    if (current.actionTitle && current.action) {
        const actionBtn = el('button', 'guide-action-btn', current.actionTitle);
        actionBtn.type = 'button';
        const actionKind = current.action;
        const version = entry.version;
        actionBtn.onclick = () => {
            void window.tcube.triggerReleaseGuideAction({ version, action: actionKind }).catch(() => {});
        };
        body.append(actionBtn);
    }

    const footer = el('div', 'guide-footer');
    const dots = el('div', 'guide-dots');
    entry.pages.forEach((_p, idx) => {
        const dot = el('button', idx === pageIndex ? 'guide-dot active' : 'guide-dot');
        dot.type = 'button';
        dot.setAttribute('aria-label', `第 ${idx + 1} 页`);
        dot.onclick = () => {
            pageIndex = idx;
            render();
        };
        dots.append(dot);
    });

    const nav = el('div', 'guide-nav');
    if (pageIndex > 0) {
        const prevBtn = el('button', 'guide-btn', '上一步');
        prevBtn.type = 'button';
        prevBtn.onclick = goPrevious;
        nav.append(prevBtn);
    }
    const nextBtn = el('button', 'guide-btn primary', isLast ? '开始使用' : '下一步');
    nextBtn.type = 'button';
    nextBtn.onclick = goNextOrFinish;
    nav.append(nextBtn);

    footer.append(dots, nav);
    app.append(header, body, footer);
}

window.addEventListener('keydown', (event) => {
    if (!entry) return;
    if (event.key === 'Escape') {
        event.preventDefault();
        finish();
        return;
    }
    if (event.key === 'ArrowLeft') {
        event.preventDefault();
        goPrevious();
        return;
    }
    if (event.key === 'ArrowRight' || (event.key === 'Enter' && !event.ctrlKey && !event.altKey && !event.metaKey)) {
        event.preventDefault();
        goNextOrFinish();
    }
});

window.tcube.onReleaseGuideOpened((next) => {
    entry = next;
    pageIndex = 0;
    render();
});

void window.tcube.getReleaseGuide().then((initial) => {
    if (!initial) return;
    entry = initial;
    pageIndex = 0;
    render();
}).catch(() => {});
