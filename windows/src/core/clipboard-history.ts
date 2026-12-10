import { createHash, randomUUID } from 'node:crypto';
import { CLIPBOARD_HISTORY_LIMITS as LIMITS, CLIPBOARD_IMAGE_LIMITS as IMAGES, normalizeSourceDeviceName, type ClipboardCategorySource, type ClipboardImageEntry, type ClipboardHistoryEntry } from '../shared/clipboard-history';
import { normalizeClipboardCategory, type ArchivedClipboardEntry } from './ai-core';

/** Session-only clipboard ownership. No persistence or clipboard access belongs in this model. */
export class ClipboardHistory {
    private entries: Array<ClipboardHistoryEntry & { bytes: number }> = [];
    private bytes = 0;
    private images: Array<ClipboardImageEntry & {png: Buffer; digest: string}> = [];
    private blockedByPins = false;
    get recordingBlockedByPins(): boolean { return this.blockedByPins; }
    get totalImageBytes(): number { return this.images.reduce((total, image) => total + image.png.length, 0); }
    imageSnapshot(): ClipboardImageEntry[] {
        return [...this.images]
            .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)))
            .map(({id, copiedAt, width, height, thumbnail, pinned}) => pinned ? {id, copiedAt, width, height, thumbnail, pinned} : {id, copiedAt, width, height, thumbnail});
    }
    hasImage(id: string): boolean { return this.images.some(image => image.id === id); }
    image(id: string): HistoryImage | undefined { const image = this.images.find(entry => entry.id === id); return image ? {...image, png: Buffer.from(image.png)} : undefined; }
    addImage(image: HistoryImage): boolean {
        this.blockedByPins = false;
        if (!image.png.length || image.png.length > IMAGES.itemBytes || !Number.isInteger(image.width) || !Number.isInteger(image.height)
            || image.width < 1 || image.height < 1 || image.width * image.height > IMAGES.pixels || image.thumbnail.length > 128 * 1024) return false;
        const digest = createHash('sha256').update(image.png).digest('hex');
        const existing = this.images.find(entry => entry.digest === digest);
        if (!existing && (this.images.length >= IMAGES.entries || this.totalImageBytes + image.png.length > IMAGES.totalBytes)) {
            const pinned = this.images.filter(entry => entry.pinned);
            if (pinned.length >= IMAGES.entries || pinned.reduce((total, entry) => total + entry.png.length, image.png.length) > IMAGES.totalBytes) {
                this.blockedByPins = true;
                return false;
            }
        }
        if (existing) this.delete(existing.id);
        this.images.unshift({...image, png: Buffer.from(image.png), digest, id: existing?.id ?? randomUUID(), copiedAt: Date.now(), ...(existing?.pinned ? { pinned: true } : {})});
        while (this.images.length > IMAGES.entries || this.totalImageBytes > IMAGES.totalBytes) {
            const unpinned = this.images.map((item, index) => item.pinned ? -1 : index).filter(index => index >= 0).pop();
            if (unpinned !== undefined) this.images.splice(unpinned, 1);
            else this.images.pop();
        }
        return true;
    }
    get totalBytes(): number { return this.bytes; }
    snapshot(): ClipboardHistoryEntry[] {
        return [...this.entries]
            .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)))
            .map(({ id, text, copiedAt, pinned, category, categorySource, sourceDeviceName }) => ({
                id, text, copiedAt,
                ...(pinned ? { pinned } : {}),
                ...(category ? { category, ...(categorySource ? { categorySource } : {}) } : {}),
                ...(sourceDeviceName ? { sourceDeviceName } : {}),
            }));
    }
    add(text: string): boolean {
        return this.record(text);
    }
    record(text: string, copiedAt = Date.now(), sourceDeviceName?: string): boolean {
        this.blockedByPins = false;
        if (!text.trim() || text.includes('\0')) return false;
        const bytes = Buffer.byteLength(text, 'utf8');
        if (bytes > LIMITS.itemBytes) return false;
        const timestamp = Number.isFinite(copiedAt) ? copiedAt : Date.now();
        const normalizedSource = normalizeSourceDeviceName(sourceDeviceName);
        const existing = this.entries.find(entry => entry.text === text);
        if (!existing && (this.entries.length >= LIMITS.entries || this.bytes + bytes > LIMITS.totalBytes)) {
            const pinned = this.entries.filter(entry => entry.pinned);
            if (pinned.length >= LIMITS.entries || pinned.reduce((total, entry) => total + entry.bytes, bytes) > LIMITS.totalBytes) {
                this.blockedByPins = true;
                return false;
            }
        }
        if (existing) this.delete(existing.id);
        this.entries.unshift({
            id: existing?.id ?? randomUUID(), text, copiedAt: timestamp, bytes,
            ...(existing?.pinned ? { pinned: true } : {}),
            ...(existing?.category ? { category: existing.category, categorySource: existing.categorySource } : {}),
            ...(normalizedSource ? { sourceDeviceName: normalizedSource } : {}),
        });
        this.bytes += bytes;
        while (this.entries.length > LIMITS.entries || this.bytes > LIMITS.totalBytes) {
            const unpinned = this.entries.map((item, index) => item.pinned ? -1 : index).filter(index => index >= 0).pop();
            const removed = unpinned !== undefined ? this.entries.splice(unpinned, 1)[0] : this.entries.pop()!;
            this.bytes -= removed.bytes;
        }
        return true;
    }
    setCategory(id: string, category: string | null, source: ClipboardCategorySource | null): boolean {
        const entry = this.entries.find(item => item.id === id);
        if (!entry) return false;
        if (category) {
            entry.category = normalizeClipboardCategory(category);
            entry.categorySource = source ?? 'manual';
        } else {
            delete entry.category;
            delete entry.categorySource;
        }
        return true;
    }
    restoreArchived(archived: ArchivedClipboardEntry[]): void {
        this.entries = [];
        this.bytes = 0;
        const ordered = [...archived].sort((a, b) => {
            if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
            return b.capturedAt - a.capturedAt;
        });
        const seenIds = new Set<string>();
        for (const item of ordered) {
            if (this.entries.length >= LIMITS.entries) break;
            if (!item.text.trim() || item.text.includes('\0')) continue;
            const bytes = Buffer.byteLength(item.text, 'utf8');
            if (bytes > LIMITS.itemBytes || this.bytes + bytes > LIMITS.totalBytes) continue;
            if (seenIds.has(item.id)) continue;
            seenIds.add(item.id);
            const normalizedSource = normalizeSourceDeviceName(item.sourceDeviceName);
            this.entries.push({
                id: item.id,
                text: item.text,
                copiedAt: item.capturedAt,
                bytes,
                ...(item.isPinned ? { pinned: true } : {}),
                ...(item.category ? { category: item.category, categorySource: item.categorySource } : {}),
                ...(normalizedSource ? { sourceDeviceName: normalizedSource } : {}),
            });
            this.bytes += bytes;
        }
    }
    togglePin(id: string): boolean {
        const textEntry = this.entries.find(entry => entry.id === id);
        if (textEntry) { textEntry.pinned = !textEntry.pinned; return Boolean(textEntry.pinned); }
        const imageEntry = this.images.find(entry => entry.id === id);
        if (imageEntry) { imageEntry.pinned = !imageEntry.pinned; return Boolean(imageEntry.pinned); }
        throw new Error('此历史记录已删除或过期。');
    }
    edit(id: string, text: string): void {
        const entry = this.entries.find(entry => entry.id === id);
        if (!entry) throw new Error('此历史记录已删除或过期。');
        const bytes = Buffer.byteLength(text, 'utf8');
        if (!text.trim() || text.includes('\0') || bytes > LIMITS.itemBytes) throw new Error('文字不能为空，不能包含空字符，且最多 64 KiB。');
        if (this.bytes - entry.bytes + bytes > LIMITS.totalBytes) throw new Error('历史文字合计不能超过 2 MiB，请缩短文字或删除其他记录。');
        this.bytes += bytes - entry.bytes;
        entry.text = text; entry.bytes = bytes;
        delete entry.category; delete entry.categorySource;
    }
    delete(id: string): void {
        this.images = this.images.filter(image => image.id !== id);
        const index = this.entries.findIndex(entry => entry.id === id);
        if (index >= 0) this.bytes -= this.entries.splice(index, 1)[0].bytes;
    }
    clear(): void { this.entries = []; this.bytes = 0; this.images = []; }
}

export interface HistoryImage {png: Buffer; width: number; height: number; thumbnail: string}
