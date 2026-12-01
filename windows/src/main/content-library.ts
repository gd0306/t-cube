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
    importLibrary(raw: unknown, mode: 'merge' | 'replace'): Promise<{ library: SnippetLibrary; added: number; updated: number }> {
        const incoming = validateSnippetLibrary(raw);
        let added = 0, updated = 0;
        return this.store.update(library => {
            if (mode === 'replace') {
                library.items = incoming.items.map(item => structuredClone(item));
                added = incoming.items.length;
                return;
            }
            const byId = new Map(library.items.map((item, idx) => [item.id.toLowerCase(), idx]));
            for (const item of incoming.items) {
                const key = item.id.toLowerCase();
                const existingIndex = byId.get(key);
                if (existingIndex !== undefined) {
                    library.items[existingIndex] = structuredClone(item);
                    updated++;
                } else {
                    if (library.items.length >= SNIPPET_LIMITS.items) throw new Error(`内容数量超过上限（${SNIPPET_LIMITS.items} 条）。`);
                    const copy = structuredClone(item);
                    if (byId.has(copy.id.toLowerCase())) copy.id = randomUUID();
                    byId.set(copy.id.toLowerCase(), library.items.length);
                    library.items.push(copy);
                    added++;
                }
            }
        }).then(library => ({ library, added, updated }));
    }
}
