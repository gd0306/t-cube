import { normalizeSourceDeviceName, type ClipboardHistoryEntry } from '../shared/clipboard-history';

const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

const DEVICE_ICON_PATH = 'M4 6.5A1.5 1.5 0 0 1 5.5 5h13A1.5 1.5 0 0 1 20 6.5V16H4V6.5ZM2 18.5h20';

export function createDeviceBadge(deviceName: string, style: 'quick' | 'history'): HTMLSpanElement {
    const badge = document.createElement('span');
    badge.className = `${style}-device-badge`;
    badge.title = `来自设备：${deviceName}`;
    badge.setAttribute('aria-label', `来自设备：${deviceName}`);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'clip-device-icon');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', DEVICE_ICON_PATH);
    svg.append(path);
    const text = document.createElement('span');
    text.className = 'clip-device-name';
    text.textContent = deviceName;
    badge.append(svg, text);
    return badge;
}

export function formatTextRow(button: HTMLButtonElement, entry: ClipboardHistoryEntry, style: 'quick' | 'history') {
    const label = document.createElement('span');
    label.className = 'clip-label';
    label.textContent = button.textContent;
    const metadata = document.createElement('span');
    metadata.className = 'clip-info';
    metadata.append(clock.format(entry.copiedAt));
    if (entry.category) {
        const cat = document.createElement('span');
        cat.className = `${style}-cat-badge`;
        cat.textContent = entry.category;
        cat.title = entry.category;
        metadata.append(cat);
    }
    const device = normalizeSourceDeviceName(entry.sourceDeviceName);
    if (device) {
        metadata.append(createDeviceBadge(device, style));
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
