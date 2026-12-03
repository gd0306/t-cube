const pattern = /\{\{([^{}\r\n]+)\}\}/g;

export interface TemplateField {
    name: string;
    defaultValue?: string;
    optional: boolean;
}

type BuiltInKind = 'date' | 'time' | 'datetime' | 'clipboard';

function parseToken(raw: string): { builtIn: BuiltInKind } | { name: string; defaultValue?: string } | null {
    if (!raw.trim()) return null;
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'date' || normalized === '日期') return { builtIn: 'date' };
    if (normalized === 'time' || normalized === '时间') return { builtIn: 'time' };
    if (normalized === 'datetime' || normalized === '日期时间') return { builtIn: 'datetime' };
    if (normalized === 'clipboard' || normalized === '剪贴板') return { builtIn: 'clipboard' };
    const colon = raw.search(/[:：]/);
    if (colon > 0) {
        const name = raw.slice(0, colon);
        if (name.trim()) return { name, defaultValue: raw.slice(colon + 1) };
    }
    return { name: raw };
}

function pad(n: number): string {
    return String(n).padStart(2, '0');
}

function formatBuiltIn(kind: BuiltInKind, now: Date, clipboard: string): string {
    if (kind === 'clipboard') return clipboard;
    const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const time = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
    if (kind === 'date') return date;
    if (kind === 'time') return time;
    return `${date} ${time}`;
}

export function templateFields(text: string): TemplateField[] {
    const fields: TemplateField[] = [];
    const indexByName = new Map<string, number>();
    for (const match of text.matchAll(pattern)) {
        const parsed = parseToken(match[1]);
        if (!parsed || 'builtIn' in parsed) continue;
        const existing = indexByName.get(parsed.name);
        if (existing === undefined) {
            indexByName.set(parsed.name, fields.length);
            fields.push({ name: parsed.name, defaultValue: parsed.defaultValue, optional: parsed.defaultValue !== undefined });
        } else if (parsed.defaultValue !== undefined && fields[existing].defaultValue === undefined) {
            fields[existing] = { name: parsed.name, defaultValue: parsed.defaultValue, optional: true };
        }
    }
    return fields;
}

export function templateVariables(text: string): string[] {
    return templateFields(text).map(field => field.name);
}

export function templateUsesClipboard(text: string): boolean {
    for (const match of text.matchAll(pattern)) {
        const token = parseToken(match[1]);
        if (token && 'builtIn' in token && token.builtIn === 'clipboard') return true;
    }
    return false;
}

export function renderTemplate(text: string, values: Record<string, string>, options?: { now?: Date; clipboard?: string }): string {
    const now = options?.now ?? new Date();
    const clipboard = options?.clipboard ?? '';
    return text.replace(pattern, (match, raw: string) => {
        if (Object.hasOwn(values, raw)) return values[raw];
        const parsed = parseToken(raw);
        if (!parsed) return match;
        if ('builtIn' in parsed) return formatBuiltIn(parsed.builtIn, now, clipboard);
        if (Object.hasOwn(values, parsed.name)) return values[parsed.name];
        if (parsed.defaultValue !== undefined) return parsed.defaultValue;
        return match;
    });
}
