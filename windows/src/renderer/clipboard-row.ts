import { normalizeSourceDeviceName, type ClipboardHistoryEntry } from '../shared/clipboard-history';

const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

export function formatTextRow(button: HTMLButtonElement, entry: ClipboardHistoryEntry, style: 'quick' | 'history') {
    const label = document.createElement('span');
    label.className = 'clip-label';
    label.textContent = button.textContent;
    const metadata = document.createElement('span');
    metadata.className = 'clip-info';
    metadata.append(clock.format(entry.copiedAt));
    const device = normalizeSourceDeviceName(entry.sourceDeviceName);
    for (const [kind, value] of [['cat', entry.category], ['device', device]]) {
        if (!value) continue;
        const badge = document.createElement('span');
        badge.className = `${style}-${kind}-badge`;
        badge.textContent = value;
        badge.title = kind === 'device' ? `来自设备：${value}` : value;
        metadata.append(badge);
    }
    button.replaceChildren(label, metadata);
}

const icons = {
    pin: 'M8 3h8l-1 7 4 4H5l4-4Z M12 14v7',
    unpin: 'M8 3h8l-1 7 4 4H5l4-4 M12 14v7 M3 3l18 18',
    edit: 'm15 5 4 4M4 20l5-1L21 7l-4-4L5 15Z',
    delete: 'M4 6h16 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7',
    send: 'M21 3 3 10l8 3 3 8Z M11 13 21 3',
    close: 'm6 6 12 12 M6 18 18 6',
};

export function iconButton(button: HTMLButtonElement, icon: keyof typeof icons): HTMLButtonElement {
    button.title = button.textContent ?? '';
    button.setAttribute('aria-label', button.title);
    button.classList.add('clip-icon', 'clip-' + icon);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', icons[icon]);
    svg.append(path);
    button.replaceChildren(svg);
    return button;
}
