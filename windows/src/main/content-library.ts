import { randomUUID } from 'node:crypto';
import type { SnippetLibrary, TextSnippet } from '../shared/productivity';
import type { SnippetPersistence } from '../core/snippet-store';
import { SNIPPET_LIMITS, validateSnippetId, validateSnippetLibrary } from '../core/snippet-library';
export class ContentLibraryService {
    constructor(readonly store: SnippetPersistence) {}
    get(): Promise<SnippetLibrary> { return this.store.load(); }
    reload(): Promise<SnippetLibrary> { return this.store.reload(); }
    save(snippet: TextSnippet): Promise<SnippetLibrary> {
        const validated = validateSnippetLibrary({ version: 1, items: [snippet] }).items[0];
        validated.title = validated.title.trim(); validated.group = validated.group.trim();
        return this.store.update(library => {
            const index = library.items.findIndex(item => item.id.toLowerCase() === validated.id.toLowerCase());
            if (index < 0) library.items.push(validated); else library.items[index] = validated;
        });
    }
    delete(id: string): Promise<SnippetLibrary> {
        validateSnippetId(id);
        return this.store.update(library => { library.items = library.items.filter(item => item.id.toLowerCase() !== id.toLowerCase()); });
    }
    move(request: { id: string; neighborId: string }): Promise<SnippetLibrary> {
        validateSnippetId(request.id); validateSnippetId(request.neighborId);
        return this.store.update(library => {
            const source = library.items.findIndex(item => item.id === request.id), destination = library.items.findIndex(item => item.id === request.neighborId);
            if (source < 0 || destination < 0 || source === destination || library.items[source].isFavorite !== library.items[destination].isFavorite) return;
            [library.items[source], library.items[destination]] = [library.items[destination], library.items[source]];
        });
    }
    async applyGroupUpdates(updates: Record<string, string>): Promise<{ library: SnippetLibrary; updated: number }> {
        const normalized = new Map<string, string>();
        for (const [id, rawGroup] of Object.entries(updates)) {
            validateSnippetId(id);
            const trimmed = rawGroup.trim().slice(0, 32);
            if (trimmed) normalized.set(id.toLowerCase(), trimmed);
        }
        if (!normalized.size) return { library: await this.store.load(), updated: 0 };
        let updated = 0;
        const nowISO = new Date().toISOString();
        const library = await this.store.update(lib => {
            for (const item of lib.items) {
                const nextGroup = normalized.get(item.id.toLowerCase());
                if (nextGroup && item.group !== nextGroup) {
                    item.group = nextGroup;
                    item.updatedAt = nowISO;
                    updated++;
                }
            }
        });
        return { library, updated };
    }
    importLibrary(raw: unknown, mode: 'merge' | 'replace'): Promise<{ library: SnippetLibrary; added: number; skipped: number }> {
        const incoming = validateSnippetLibrary(raw);
        let added = 0, skipped = 0;
        return this.store.update(library => {
            if (mode === 'replace') {
                library.items = incoming.items.map(item => structuredClone(item));
                added = incoming.items.length;
                return;
            }
            const ids = new Set(library.items.map(item => item.id.toLowerCase()));
            const fieldIds = new Set(library.items.flatMap(item => item.fields.map(field => field.id.toLowerCase())));
            for (const item of incoming.items) {
                const key = item.id.toLowerCase();
                if (ids.has(key)) {
                    skipped++;
                    continue;
                }
                if (library.items.length >= SNIPPET_LIMITS.items) throw new Error(`内容数量超过上限（${SNIPPET_LIMITS.items} 条）。`);
                const copy = structuredClone(item);
                for (const field of copy.fields) {
                    if (fieldIds.has(field.id.toLowerCase())) field.id = randomUUID();
                    fieldIds.add(field.id.toLowerCase());
                }
                ids.add(key);
                library.items.push(copy);
                added++;
            }
        }).then(library => ({ library, added, skipped }));
    }
}
