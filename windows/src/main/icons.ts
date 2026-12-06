import { isURLTarget } from '../shared/shortcut-targets';
import { extractIconInWorker } from '../native/icon-service';
import { FACES } from '../shared/contracts';
import type { Configuration } from '../shared/contracts';
import { isLocalIconPath } from './targets';
import { loadWebsiteIcon, websiteOrigin } from './website-icons';

export class IconCache {
    private readonly cache = new Map<string, Promise<string | null>>();
    private readonly websites = new Map<string, { image: string | null; controller: AbortController }>();
    constructor(private readonly options: {
        websiteIcon?: (origin: string, signal: AbortSignal) => Promise<string | null>;
        onWebsiteIconChanged?: () => void;
    } = {}) {}

    private website(origin: string): string | null {
        let entry = this.websites.get(origin);
        if (!entry) {
            entry = { image: null, controller: new AbortController() };
            this.websites.set(origin, entry);
            const current = entry;
            const load = this.options.websiteIcon ?? ((url, signal) => loadWebsiteIcon(url, undefined, { signal }));
            void Promise.resolve().then(() => load(origin, current.controller.signal)).then(image => {
                if (this.websites.get(origin) !== current || current.controller.signal.aborted || !image) return;
                current.image = image;
                this.options.onWebsiteIconChanged?.();
            }).catch(() => { /* Keep the default icon and cache failures until removal. */ });
        }
        return entry.image;
    }
    private async load(target: string): Promise<string | null> {
        const { app, nativeImage } = await import('electron');
        try {
            const bitmap = await extractIconInWorker(target);
            if (bitmap) {
                // Shell extraction provides top-down premultiplied BGRA, Electron's bitmap format.
                const image = nativeImage.createFromBitmap(bitmap.pixels, { width: bitmap.width, height: bitmap.height, scaleFactor: 1 });
                if (!image.isEmpty()) return image.toDataURL();
            }
        } catch { /* A failed shell extension must not block the launcher. */ }
        try {
            const fallback = await app.getFileIcon(target, { size: 'large' });
            return fallback.isEmpty() ? null : fallback.toDataURL();
        } catch { return null; }
    }
    async forConfiguration(configuration: Configuration): Promise<Record<string, string>> {
        const allItems = FACES.flatMap(face => configuration.groups[face].slots)
            .filter(item => item !== null);
        const items = allItems.filter(item => !isURLTarget(item.kind) && isLocalIconPath(item.path, process.platform));
        const active = new Set(items.map(item => item.path.toLowerCase()));
        for (const key of this.cache.keys()) if (!active.has(key)) this.cache.delete(key);
        const activeOrigins = new Set(allItems.filter(item => item.kind === 'website')
            .map(item => websiteOrigin(item.path)).filter((origin): origin is string => origin !== null).slice(0, 64));
        for (const [origin, entry] of this.websites) if (!activeOrigins.has(origin)) {
            entry.controller.abort(); this.websites.delete(origin);
        }
        const icons: Record<string, string> = {};
        for (const item of allItems) {
            if (isURLTarget(item.kind)) {
                const origin = item.kind === 'website' ? websiteOrigin(item.path) : null;
                icons[item.id] = (origin && activeOrigins.has(origin) ? this.website(origin) : null) ?? shortcutIcon(item.kind, item.path);
            }
        }
        await Promise.all(items.map(async item => {
            const key = item.path.toLowerCase();
            let promise = this.cache.get(key);
            if (!promise) { promise = this.load(item.path); this.cache.set(key, promise); }
            const image = await promise;
            if (image) icons[item.id] = image;
        }));
        return icons;
    }
}

/** Bundled fallback artwork remains available while website images load or fail. */
function shortcutIcon(kind: string, path = ''): string {
    if (kind === 'action') {
        let fill = '#5B50C6';
        let drawing = '<rect x="19" y="16" width="26" height="34" rx="4"/><path d="M26 16v-3a6 6 0 0 1 12 0v3M25 27h14M25 35h14M25 43h9"/>';
        if (path.includes('snippet-library')) {
            fill = '#1B8A79';
            drawing = '<path d="M17 18h20a4 4 0 0 1 4 4v26H21a4 4 0 0 1-4-4V18Z"/><path d="M23 26h12M23 34h12M23 42h8M41 24h4a2 2 0 0 1 2 2v20a4 4 0 0 1-4 4H25"/>';
        } else if (path.includes('hide-cube')) {
            fill = '#516075';
            drawing = '<path d="M14 32s7-12 18-12 18 12 18 12-7 12-18 12-18-12-18-12Z"/><circle cx="32" cy="32" r="5"/><path d="M16 16l32 32"/>';
        } else if (path.includes('weekly-digest')) {
            fill = '#6D4AC9';
            drawing = '<rect x="16" y="18" width="32" height="30" rx="5"/><path d="M24 14v8M40 14v8M16 28h32M24 36h10M24 42h16"/>';
        }
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect x="2" y="2" width="60" height="60" rx="14" fill="${fill}"/><g fill="none" stroke="white" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">${drawing}</g></svg>`;
        return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    }
    const drawing = kind === 'website'
        ? '<circle cx="32" cy="32" r="19"/><ellipse cx="32" cy="32" rx="8" ry="19"/><path d="M13 32h38M17 22h30M17 42h30"/>'
        : '<path d="M27 12h10l2 7 7 4 7-2 5 9-5 5v8l-7 5-6-3-7 4-1 7H22l-2-7-7-4-6 3-5-9 5-5v-8l7-5 6 3 7-4z" transform="translate(4 -2) scale(.88)"/><circle cx="32" cy="32" r="8"/>';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect x="2" y="2" width="60" height="60" rx="14" fill="${kind === 'website' ? '#247AC2' : '#58687C'}"/><g fill="none" stroke="white" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">${drawing}</g></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
