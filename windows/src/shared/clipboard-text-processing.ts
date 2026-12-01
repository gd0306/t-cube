import { CLIPBOARD_HISTORY_LIMITS } from './clipboard-history';

export const CLIPBOARD_TEXT_ACTIONS = {
    original: '原文（纯文本）', cleanWhitespace: '一键整理空白', trimLines: '去除每行首尾空白',
    collapseBlankLines: '合并连续空行', deduplicateLines: '按行去重', sortLines: '按行排序',
    joinSingleLine: '合并为单行', uppercase: '转为大写', lowercase: '转为小写',
    jsonPretty: 'JSON 格式化', jsonCompact: 'JSON 压缩',
    urlEncode: 'URL 编码（参数值）', urlDecode: 'URL 解码',
    base64Encode: 'Base64 编码', base64Decode: 'Base64 解码',
    extractURLs: '提取链接（URL）', timestampConvert: '时间戳 ↔ 日期',
} as const;
export type ClipboardTextAction = keyof typeof CLIPBOARD_TEXT_ACTIONS;
const encoder = new TextEncoder();
const limit = CLIPBOARD_HISTORY_LIMITS.itemBytes;
const invalidJSON = () => new Error('JSON 格式不正确或嵌套超过 128 层；原文保持不变。');

/** Formatting preserves every non-whitespace token, including huge numbers and duplicate keys. */
function formatJSON(source: string, pretty: boolean): string {
    let index = 0, size = 0;
    const output: string[] = [];
    function emit(text: string) {
        size += encoder.encode(text).length;
        if (size > limit) throw new Error('处理结果超过 64 KiB，请减少内容；原文保持不变。');
        output.push(text);
    }
    function whitespace() { while (index < source.length && /[\t\n\r ]/.test(source[index])) index++; }
    function take(char: string): boolean { whitespace(); if (source[index] !== char) return false; index++; return true; }
    function line(depth: number) { if (pretty) emit('\n' + '  '.repeat(depth)); }
    function string() {
        if (source[index] !== '"') throw invalidJSON();
        const start = index++;
        while (index < source.length) {
            const char = source[index++];
            if (char === '"') { emit(source.slice(start, index)); return; }
            if (char.charCodeAt(0) < 32) throw invalidJSON();
            if (char === '\\') {
                const escape = source[index++];
                if (escape === 'u') {
                    if (!/^[0-9a-fA-F]{4}$/.test(source.slice(index, index + 4))) throw invalidJSON();
                    index += 4;
                } else if (!escape || !'"/\\bfnrt'.includes(escape)) throw invalidJSON();
            }
        }
        throw invalidJSON();
    }
    function value(depth: number) {
        whitespace();
        if (depth > 128 || index >= source.length) throw invalidJSON();
        const char = source[index];
        if (char === '{' || char === '[') {
            const object = char === '{', close = object ? '}' : ']';
            index++; emit(char);
            if (take(close)) { emit(close); return; }
            line(depth + 1);
            while (true) {
                if (object) { whitespace(); string(); if (!take(':')) throw invalidJSON(); emit(pretty ? ': ' : ':'); }
                value(depth + 1);
                if (take(close)) { line(depth); emit(close); return; }
                if (!take(',')) throw invalidJSON();
                emit(','); line(depth + 1);
            }
        } else if (char === '"') string();
        else {
            const start = index;
            while (index < source.length && !/[\t\n\r ,\]}]/.test(source[index])) index++;
            const token = source.slice(start, index);
            if (!/^(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)$/.test(token)) throw invalidJSON();
            emit(token);
        }
    }
    value(0); whitespace();
    if (index !== source.length) throw invalidJSON();
    return output.join('');
}

export function processClipboardText(source: string, action: ClipboardTextAction): string {
    if (!source.trim() || source.includes('\0') || encoder.encode(source).length > limit) throw new Error('文字为空、含空字符或超过 64 KiB。');
    let result: string;
    const lines = () => source.replace(/\r\n?/g, '\n').split('\n');
    switch (action) {
        case 'original': result = source; break;
        case 'cleanWhitespace': {
            let previousBlank = false;
            result = lines().map(line => line.trim()).filter(line => { const blank = !line, keep = !blank || !previousBlank; previousBlank = blank; return keep; }).join('\n').replace(/^\n+|\n+$/g, '');
            break;
        }
        case 'trimLines': result = lines().map(line => line.trim()).join('\n'); break;
        case 'collapseBlankLines': {
            let previousBlank = false;
            result = lines().filter(line => { const blank = !line.trim(), keep = !blank || !previousBlank; previousBlank = blank; return keep; }).join('\n'); break;
        }
        case 'deduplicateLines': {
            const seen = new Set<string>();
            result = lines().filter(line => { if (seen.has(line)) return false; seen.add(line); return true; }).join('\n');
            break;
        }
        case 'sortLines': result = lines().sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).join('\n'); break;
        case 'joinSingleLine': result = lines().map(line => line.trim()).filter(Boolean).join(' '); break;
        case 'uppercase': result = source.toUpperCase(); break;
        case 'lowercase': result = source.toLowerCase(); break;
        case 'jsonPretty': case 'jsonCompact': result = formatJSON(source, action === 'jsonPretty'); break;
        case 'urlEncode': case 'urlDecode':
            try { result = action === 'urlEncode' ? encodeURIComponent(source).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase()) : decodeURIComponent(source); }
            catch { throw new Error('URL 编码不完整或不是有效的 UTF-8；原文保持不变。'); }
            break;
        case 'base64Encode': {
            const bytes = encoder.encode(source);
            let binary = '';
            for (const byte of bytes) binary += String.fromCharCode(byte);
            result = btoa(binary);
            break;
        }
        case 'base64Decode': {
            const compact = source.replace(/\s+/g, '');
            if (!compact || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 === 1) {
                throw new Error('不是有效的 Base64 或 UTF-8 文本；原文保持不变。');
            }
            try {
                const binary = atob(compact);
                const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
                result = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            } catch {
                throw new Error('不是有效的 Base64 或 UTF-8 文本；原文保持不变。');
            }
            break;
        }
        case 'extractURLs': {
            const matches = source.match(/https?:\/\/[^\s<>()[\]"'，。；、！？）】》]+/gi) ?? [];
            const seen = new Set<string>();
            const urls: string[] = [];
            for (const raw of matches) {
                const cleaned = raw.replace(/[.,;:!?]+$/g, '');
                if (cleaned && !seen.has(cleaned)) { seen.add(cleaned); urls.push(cleaned); }
            }
            if (!urls.length) throw new Error('文本中未找到 HTTP 或 HTTPS 链接。');
            result = urls.join('\n');
            break;
        }
        case 'timestampConvert': {
            const trimmed = source.trim();
            const pad2 = (n: number) => String(n).padStart(2, '0');
            const pad3 = (n: number) => String(n).padStart(3, '0');
            if (/^-?\d{10}$/.test(trimmed)) {
                const d = new Date(Number(trimmed) * 1000);
                result = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
            } else if (/^-?\d{13}$/.test(trimmed)) {
                const d = new Date(Number(trimmed));
                result = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${pad3(d.getMilliseconds())}`;
            } else {
                const normalized = trimmed.replace(/\//g, '-');
                const localMatch = normalized.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
                let parsed: Date | null = null;
                if (localMatch) {
                    const [, y, m, d, hh = '0', mm = '0', ss = '0'] = localMatch;
                    parsed = new Date(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss));
                } else {
                    const d = new Date(trimmed);
                    if (!Number.isNaN(d.getTime())) parsed = d;
                }
                if (!parsed || Number.isNaN(parsed.getTime())) {
                    throw new Error('无法识别为 Unix 时间戳（10/13 位）或常见日期格式（如 2026-12-01 10:30:00）。');
                }
                result = String(Math.floor(parsed.getTime() / 1000));
            }
            break;
        }
        default: throw new Error('未知的文字处理操作。');
    }
    if (encoder.encode(result).length > limit) throw new Error('处理结果超过 64 KiB，请减少内容；原文保持不变。');
    if (!result.trim() || result.includes('\0')) throw new Error('处理结果为空或含空字符；原文保持不变。');
    return result;
}

export function clipboardTextNotice(source: string, action: ClipboardTextAction, result: string): string | undefined {
    if (action === 'original') return;
    if (source === result) {
        if (action === 'urlEncode') return '内容不含需要转义的字符，无需 URL 编码。';
        if (action === 'urlDecode') return '原内容没有需要解码的百分号编码，内容保持原样。';
        if (action === 'jsonPretty' || action === 'jsonCompact') return '内容已符合所选 JSON 格式，无需修改。';
        return '处理结果与原文相同，无需修改。';
    }
    if (action === 'urlEncode' && /%[0-9a-fA-F]{2}/.test(source)) return '内容含 %XX 序列，再编码会将 % 编为 %25，请确认预览。';
}
