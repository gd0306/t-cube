import { CLIPBOARD_TEXT_ACTIONS, processClipboardText, type ClipboardTextAction } from '../shared/clipboard-text-processing';
import { ClipboardHistory, type HistoryImage } from '../core/clipboard-history';
import { ClipboardArchive, type ArchivedClipboardEntry } from '../core/ai-core';
import type { ClipboardArchiveStore } from '../core/ai-stores';
import { mergeHistoryText, type ClipboardCategorySource, type ClipboardHistoryEntry, type ClipboardMergeRequest, type ClipboardHistoryState } from '../shared/clipboard-history';
export interface ClipboardHistoryReader { sequence(): number | null; read(isCurrent: () => boolean): Promise<string | HistoryImage | {skippedImage:string} | null> }
export type HistoryScheduler = (callback: () => void, milliseconds: number) => () => void;
const schedulePolling: HistoryScheduler = (callback, milliseconds) => {
    const timer = setInterval(callback, milliseconds); timer.unref(); return () => clearInterval(timer);
};

export const OWN_WRITE_ECHO_WINDOW_MS = 2500;
export function normalizeClipboardLineEndings(text: string): string {
    return text.replace(/\r\n?/g, '\n');
}

/** Sequence-first opt-in recorder. Epochs invalidate reads spanning privacy/lifecycle changes. */
export class ClipboardHistoryRecorder {
    private readonly history = new ClipboardHistory();
    private enabled = false;
    private imageNotice: string | undefined;
    private recordingNotice: string | undefined;
    private disposed = false;
    private generation = 0;
    private lastSequence: number | null = null;
    private reading = false;
    private ownWrites = 0;
    private recentOwnWrite: { normalizedText: string; expiresAt: number } | null = null;
    private stopTimer: (() => void) | undefined;
    private archiveStore: ClipboardArchiveStore | null = null;
    private archiveEnabled = false;
    private archive = new ClipboardArchive();
    private archiveWriteChain: Promise<void> = Promise.resolve();
    private pendingArchiveSave?: ClipboardArchive;
    private onArchiveCleared?: () => void;
    private onNewTextRecorded: ((entry: ClipboardHistoryEntry) => void) | undefined;
    private readonly newTextListeners = new Set<(entry: ClipboardHistoryEntry) => void>();
    private readonly enabledListeners = new Set<(enabled: boolean) => void>();
    constructor(private readonly reader: ClipboardHistoryReader, private readonly changed: (state: ClipboardHistoryState) => void,
                private readonly schedule: HistoryScheduler = schedulePolling, private readonly now: () => number = Date.now) {}
    get state(): ClipboardHistoryState { return { isEnabled: this.enabled, entries: this.history.snapshot(), totalBytes: this.history.totalBytes, images: this.history.imageSnapshot(), totalImageBytes: this.history.totalImageBytes, imageNotice: this.imageNotice, recordingNotice: this.recordingNotice, archiveEnabled: this.archiveEnabled }; }
    setNewTextListener(listener: ((entry: ClipboardHistoryEntry) => void) | undefined, onArchiveCleared?: () => void): void {
        this.onNewTextRecorded = listener;
        this.onArchiveCleared = onArchiveCleared;
    }
    addNewTextListener(listener: (entry: ClipboardHistoryEntry) => void): () => void {
        this.newTextListeners.add(listener);
        return () => { this.newTextListeners.delete(listener); };
    }
    addEnabledListener(listener: (enabled: boolean) => void): () => void {
        this.enabledListeners.add(listener);
        return () => { this.enabledListeners.delete(listener); };
    }
    async attachArchive(store: ClipboardArchiveStore, enabled: boolean): Promise<void> {
        this.archiveStore = store;
        if (enabled) {
            try {
                const loaded = await store.load(Date.now());
                this.archive = new ClipboardArchive(loaded);
                this.archiveEnabled = true;
                if (!this.history.snapshot().length) this.history.restoreArchived(this.archive.snapshot());
            } catch (error) {
                this.archiveEnabled = false;
                this.archive = new ClipboardArchive();
                this.publish();
                throw error;
            }
        } else {
            this.archiveEnabled = false;
            this.archive = new ClipboardArchive();
        }
        this.publish();
    }
    async setArchiveEnabled(enabled: boolean, clearExisting: boolean): Promise<void> {
        if (enabled) {
            await this.whenArchiveIdle();
            const loaded = this.archiveStore ? await this.archiveStore.load(Date.now()) : [];
            const nextArchive = new ClipboardArchive(loaded);
            const current = this.history.snapshot();
            for (let i = current.length - 1; i >= 0; i--) {
                const e = current[i];
                nextArchive.record({ id: e.id, text: e.text, capturedAt: e.copiedAt, isPinned: Boolean(e.pinned), category: e.category, categorySource: e.categorySource, sourceDeviceName: e.sourceDeviceName });
            }
            nextArchive.pruneExpired(Date.now());
            this.archive = nextArchive;
            this.archiveEnabled = true;
            if (!current.length) this.history.restoreArchived(this.archive.snapshot());
            await this.persistArchiveNow();
        } else {
            this.archiveEnabled = false;
            this.archive = new ClipboardArchive();
            if (clearExisting && this.archiveStore) {
                await this.clearArchiveOnly();
            }
        }
        this.publish();
    }
    async clearArchiveOnly(): Promise<void> {
        this.onArchiveCleared?.();
        this.pendingArchiveSave = undefined;
        this.archive = new ClipboardArchive();
        const store = this.archiveStore;
        const next = this.archiveWriteChain.catch(() => {}).then(async () => {
            if (store) await store.removeFile();
        });
        this.archiveWriteChain = next.catch(() => {});
        await next;
    }
    getArchivedEntries(now = Date.now()): ArchivedClipboardEntry[] {
        if (!this.archiveEnabled) return [];
        this.archive.pruneExpired(now);
        return this.archive.snapshot();
    }
    async whenArchiveIdle(): Promise<void> {
        await this.archiveWriteChain.catch(() => {});
    }
    private queueArchiveSave(): void {
        if (!this.archiveEnabled || !this.archiveStore || this.pendingArchiveSave === this.archive) return;
        // Capture the latest snapshot when the write starts, not once per queued edit.
        const archive = this.archive;
        this.pendingArchiveSave = archive;
        const store = this.archiveStore;
        this.archiveWriteChain = this.archiveWriteChain
            .then(() => {
                if (this.pendingArchiveSave !== archive) return;
                this.pendingArchiveSave = undefined;
                return store.save(archive.snapshot());
            })
            .catch(() => { /* Keep memory state intact if archive disk save fails. */ });
    }
    private async persistArchiveNow(): Promise<void> {
        if (!this.archiveStore) return;
        const snapshot = this.archive.snapshot();
        const store = this.archiveStore;
        const next = this.archiveWriteChain.catch(() => {}).then(() => store.save(snapshot));
        this.archiveWriteChain = next.catch(() => {});
        await next;
    }
    setEnabled(enabled: boolean): void {
        if (this.disposed || this.enabled === enabled) return;
        this.generation++; this.enabled = enabled;
        this.stopTimer?.(); this.stopTimer = undefined;
        this.lastSequence = this.sequence();
        if (!enabled) this.recentOwnWrite = null;
        if (enabled) this.stopTimer = this.schedule(() => { void this.poll(); }, 500);
        this.publish();
        for (const listener of this.enabledListeners) listener(enabled);
    }
    private sequence(): number | null { try { return this.reader.sequence(); } catch { return null; } }
    async poll(): Promise<void> {
        if (!this.enabled || this.disposed || this.reading || this.ownWrites) return;
        const sequence = this.sequence();
        if (sequence === null || sequence === this.lastSequence) return;
        const first = this.lastSequence === null;
        this.lastSequence = sequence;
        if (first) return;
        const generation = this.generation;
        this.reading = true;
        try {
            const isCurrent = () => this.enabled && !this.disposed && generation === this.generation && this.ownWrites === 0 && this.sequence() === sequence;
            const text = await this.reader.read(isCurrent);
            if (!isCurrent()) return;
            if (text && typeof text === 'object' && 'skippedImage' in text) { this.imageNotice = text.skippedImage.slice(0,160); this.publish(); }
            else if (text !== null) {
                const isText = typeof text === 'string';
                if (isText) {
                    if (this.isRecentOwnWrite(text)) return;
                    this.recentOwnWrite = null;
                } else {
                    this.recentOwnWrite = null;
                }
                if (isText ? this.history.add(text) : this.history.addImage(text)) {
                    this.imageNotice = undefined;
                    this.recordingNotice = undefined;
                    if (isText) {
                        const recorded = this.history.snapshot().find(entry => entry.text === text);
                        if (recorded) {
                            if (this.archiveEnabled && this.archive.record({
                                id: recorded.id, text: recorded.text, capturedAt: recorded.copiedAt,
                                isPinned: Boolean(recorded.pinned), category: recorded.category, categorySource: recorded.categorySource,
                            })) {
                                this.queueArchiveSave();
                            }
                            this.onNewTextRecorded?.(recorded);
                            for (const listener of this.newTextListeners) listener(recorded);
                        }
                    }
                    this.publish();
                } else if (this.history.recordingBlockedByPins) {
                    this.recordingNotice = `本次${isText ? '文字' : '图片'}未记录：置顶记录占用过多容量，请先取消部分置顶。`;
                    this.publish();
                }
            }
        } catch { /* A busy/unavailable clipboard is skipped without logging its content. */ }
        finally { this.reading = false; }
    }
    private isRecentOwnWrite(text: string): boolean {
        if (!this.recentOwnWrite) return false;
        const now = this.now();
        if (now > this.recentOwnWrite.expiresAt) {
            this.recentOwnWrite = null;
            return false;
        }
        return normalizeClipboardLineEndings(text) === this.recentOwnWrite.normalizedText;
    }
    async performOwnWrite<T>(write: () => Promise<T>, suppressedText?: string): Promise<T> {
        this.generation++; this.ownWrites++;
        const normalized = suppressedText && suppressedText.length > 0 ? normalizeClipboardLineEndings(suppressedText) : null;
        this.recentOwnWrite = normalized ? { normalizedText: normalized, expiresAt: this.now() + OWN_WRITE_ECHO_WINDOW_MS } : null;
        try { return await write(); }
        finally {
            this.ownWrites--;
            this.lastSequence = this.sequence();
            if (normalized) {
                this.recentOwnWrite = { normalizedText: normalized, expiresAt: this.now() + OWN_WRITE_ECHO_WINDOW_MS };
            }
        }
    }
    recordRemoteText(text: string, sourceDeviceName: string, copiedAt = Date.now()): boolean {
        if (!this.enabled || this.disposed) return false;
        if (!this.history.record(text, copiedAt, sourceDeviceName)) {
            if (this.history.recordingBlockedByPins) {
                this.recordingNotice = '本次文字未记录：置顶记录占用过多容量，请先取消部分置顶。';
                this.publish();
            }
            return false;
        }
        this.imageNotice = undefined;
        this.recordingNotice = undefined;
        const recorded = this.history.snapshot().find(entry => entry.text === text);
        if (recorded && this.archiveEnabled && this.archive.record({
            id: recorded.id,
            text: recorded.text,
            capturedAt: recorded.copiedAt,
            isPinned: Boolean(recorded.pinned),
            category: recorded.category,
            categorySource: recorded.categorySource,
            sourceDeviceName: recorded.sourceDeviceName,
        })) {
            this.queueArchiveSave();
        }
        this.publish();
        return true;
    }
    edit(id: string, text: string): void {
        this.history.edit(id, text);
        if (this.archiveEnabled) { this.archive.updateText(id, text); this.queueArchiveSave(); }
        this.publish();
    }
    togglePin(id: string): boolean {
        const pinned = this.history.togglePin(id);
        if (!pinned) this.recordingNotice = undefined;
        if (this.archiveEnabled) { this.archive.setPinned(id, pinned); this.queueArchiveSave(); }
        this.publish();
        return pinned;
    }
    setCategory(id: string, category: string | null, source: ClipboardCategorySource | null): void {
        const updated = this.history.setCategory(id, category, source);
        let archiveUpdated = false;
        if (this.archiveEnabled) {
            archiveUpdated = this.archive.setCategory(id, category, source);
            if (archiveUpdated) this.queueArchiveSave();
        }
        if (updated || archiveUpdated) this.publish();
    }
    applyAICategories(assignments: ReadonlyMap<string, string>, originalTexts: ReadonlyMap<string, string>): number {
        if (!assignments.size) return 0;
        let applied = 0;
        let archiveChanged = false;
        for (const entry of this.history.snapshot()) {
            const category = assignments.get(entry.id);
            if (!category || entry.category || entry.sourceDeviceName || entry.text !== originalTexts.get(entry.id)) continue;
            if (!this.history.setCategory(entry.id, category, 'ai')) continue;
            applied++;
            if (this.archiveEnabled && this.archive.setCategory(entry.id, category, 'ai')) archiveChanged = true;
        }
        if (archiveChanged) this.queueArchiveSave();
        if (applied) this.publish();
        return applied;
    }
    delete(id: string): void {
        this.history.delete(id);
        this.recordingNotice = undefined;
        if (this.archiveEnabled) { this.archive.delete(id); this.queueArchiveSave(); }
        this.publish();
    }
    clear(): void {
        this.generation++; this.lastSequence = this.sequence();
        this.recentOwnWrite = null;
        this.history.clear();
        if (this.archiveEnabled) {
            void this.clearArchiveOnly().catch(() => {});
        }
        this.imageNotice = undefined; this.recordingNotice = undefined;
        this.publish();
    }
    text(id: string): string {
        const entry = this.history.snapshot().find(entry => entry.id === id);
        if (!entry) throw new Error('此历史记录已删除或过期。');
        return entry.text;
    }
    hasImage(id: string): boolean { return this.history.hasImage(id); }
    image(id: string): HistoryImage | undefined { return this.history.image(id); }
    merge(request: ClipboardMergeRequest): string {
        const ids = new Set(request.ids);
        if (!ids.size || ids.size !== request.ids.length || ids.size > 100) throw new Error('Invalid merge selection');
        const entries = this.history.snapshot().filter(entry => ids.has(entry.id));
        if (entries.length !== ids.size) throw new Error('此历史记录已删除或过期。');
        return mergeHistoryText(entries.map(entry => entry.text), request);
    }
    dispose(): void {
        this.generation++; this.enabled = false; this.disposed = true;
        this.recentOwnWrite = null;
        this.setNewTextListener(undefined);
        this.newTextListeners.clear();
        this.enabledListeners.clear();
        this.stopTimer?.(); this.stopTimer = undefined; this.history.clear();
    }
    private publish(): void { if (!this.disposed) this.changed(this.state); }
}

/** Renderer requests name a history ID; the host owns the text and existing paste authority. */
export function clipboardHistoryOperations(recorder: ClipboardHistoryRecorder,
    use: (request: { text: string; paste: boolean }) => Promise<{ status: string }>,
    imageUse?: (image: HistoryImage, paste: boolean) => Promise<{status: string}>, imagePreview?: (image: HistoryImage, current: () => boolean) => string | null | Promise<string | null>): Record<string, (value?: unknown) => unknown> {
    function empty(value: unknown): void { if (value !== undefined) throw new Error('Invalid history request'); }
    function id(value: unknown): string {
        if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw new Error('Invalid history ID');
        return value;
    }
    function merge(value: unknown, withPaste = false): ClipboardMergeRequest & {paste?: boolean} {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid merge request');
        const request = value as Record<string, unknown>;
        if (Object.keys(request).some(key => !['ids', 'trimLines', 'collapseBlankLines', ...(withPaste ? ['paste'] : [])].includes(key))
            || !Array.isArray(request.ids) || request.ids.length > 100 || typeof request.trimLines !== 'boolean' || typeof request.collapseBlankLines !== 'boolean'
            || (withPaste && typeof request.paste !== 'boolean')) throw new Error('Invalid merge request');
        return {ids: request.ids.map(id), trimLines: request.trimLines, collapseBlankLines: request.collapseBlankLines, paste: request.paste as boolean | undefined};
    }
    function validAction(action: unknown): action is ClipboardTextAction {
        return typeof action === 'string' && Object.hasOwn(CLIPBOARD_TEXT_ACTIONS, action);
    }
    return {
        useClipboardHistoryText: value => {
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid text processing request');
            const request = value as Record<string, unknown>;
            if (Object.keys(request).some(key => !['id', 'action', 'paste', 'sourceText', 'editedText'].includes(key)) || !validAction(request.action) || typeof request.paste !== 'boolean') throw new Error('Invalid text processing request');
            const source = recorder.text(id(request.id));
            if (request.sourceText !== undefined && (typeof request.sourceText !== 'string' || request.sourceText !== source)) throw new Error('原记录已修改，请重新生成预览。');
            if (request.editedText !== undefined && (typeof request.editedText !== 'string' || typeof request.sourceText !== 'string')) throw new Error('Invalid edited processing preview');
            const output = request.editedText === undefined ? processClipboardText(source, request.action) : processClipboardText(request.editedText as string, 'original');
            return use({text: output, paste: request.paste});
        },
        previewClipboardHistoryMerge: value => recorder.merge(merge(value)),
        useClipboardHistoryMerge: value => { const request = merge(value, true); return use({text: recorder.merge(request), paste: request.paste!}); },
        getClipboardHistoryImage: value => { const selectedId=id(value),image=recorder.image(selectedId); if (!image || !imagePreview) throw new Error('Image unavailable'); const preview=imagePreview(image,()=>recorder.hasImage(selectedId)); return preview instanceof Promise ? preview.then(value=>recorder.hasImage(selectedId)?value:null) : preview; },
        editClipboardHistoryEntry: value => {
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid history edit');
            const request = value as Record<string, unknown>;
            if (Object.keys(request).some(key => !['id', 'text', 'expectedText'].includes(key)) || typeof request.text !== 'string') throw new Error('Invalid history edit');
            const selectedId = id(request.id);
            if (request.expectedText !== undefined && (typeof request.expectedText !== 'string' || recorder.text(selectedId) !== request.expectedText)) throw new Error('原记录已修改，请重新生成预览。');
            recorder.edit(selectedId, request.text);
        },
        getClipboardHistory: value => { empty(value); return recorder.state; },
        setClipboardHistoryEnabled: value => { if (typeof value !== 'boolean') throw new Error('Invalid history preference'); recorder.setEnabled(value); },
        togglePinClipboardEntry: value => { recorder.togglePin(id(value)); },
        deleteClipboardHistoryEntry: value => recorder.delete(id(value)),
        clearClipboardHistory: value => { empty(value); recorder.clear(); },
        useClipboardHistoryEntry: value => {
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid history request');
            const request = value as Record<string, unknown>;
            if (Object.keys(request).some(key => !['id', 'paste'].includes(key)) || typeof request.paste !== 'boolean') throw new Error('Invalid history request');
            const selectedId = id(request.id), image = recorder.image(selectedId);
            if (image) { if (!imageUse) throw new Error('Image unavailable'); return imageUse(image, request.paste); }
            return use({ text: recorder.text(selectedId), paste: request.paste });
        },
    };
}
