import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { ReleaseGuideEntry } from '../shared/release-guide';

export function parseSemver(raw: string): [number, number, number] | null {
    const cleaned = raw.trim().replace(/^v/i, '');
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(cleaned);
    if (!match) return null;
    return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareSemver(a: string, b: string): number {
    const pa = parseSemver(a);
    const pb = parseSemver(b);
    if (!pa || !pb) return a.localeCompare(b);
    for (let i = 0; i < 3; i++) {
        if (pa[i] !== pb[i]) return pa[i] - pb[i];
    }
    return 0;
}

/**
 * Centralized What's New guide catalog for Windows.
 * Append a new entry whenever a future release introduces user-facing features.
 * Bugfix-only releases without an entry will never pop up a guide window.
 */
export const RELEASE_GUIDE_CATALOG: readonly ReleaseGuideEntry[] = [
    {
        version: '0.31.0',
        badge: '新功能向导',
        heading: '语音直达与剪贴板预测',
        pages: [
            {
                id: 'voice-direct',
                icon: '🎙️',
                accentHex: '#2563EB',
                title: '长按立方体，开口直达一切',
                summary: '在立方体上原地长按左键约 0.4 秒唤起离线语音输入，松开左键即可自由说话，说完直接按回车立即执行（按 Esc 随时取消）。',
                tip: '试试说：“打开运维面” · “打开剪贴板” · “中英互译”',
            },
            {
                id: 'clipboard-predict',
                icon: '✨',
                accentHex: '#0D9488',
                title: '剪贴板内容实时预测',
                summary: '复制报错日志、英文段落、会议纪要或结构化信息后再长按立方体，浮层会在本地实时预测 3 个最可能的操作建议。',
                tip: '既可以照着胶囊说出来，也可以直接点一下立即执行',
            },
            {
                id: 'ad-hoc-ai-privacy',
                icon: '🪄',
                accentHex: '#7C3AED',
                title: '离线识别与隐私全程把关',
                summary: '语音转文字由本机离线模型完成（首次按需高速下载，不占安装包体积），自由口述处理剪贴板保留敏感凭证二次确认，也可在设置里按需开启「说完停顿自动执行」。',
                tip: '提示：可随时在「设置 → 启动与更新」重新查看本向导',
                actionTitle: '前往 AI 与语音设置',
                action: 'openAISettings',
            },
        ],
    },
];

export function latestReleaseGuide(
    currentVersion: string,
    entries: readonly ReleaseGuideEntry[] = RELEASE_GUIDE_CATALOG,
): ReleaseGuideEntry | null {
    if (!parseSemver(currentVersion)) return null;
    let best: ReleaseGuideEntry | null = null;
    for (const entry of entries) {
        if (!entry.pages.length || !parseSemver(entry.version)) continue;
        if (compareSemver(entry.version, currentVersion) > 0) continue;
        if (!best || compareSemver(entry.version, best.version) > 0) {
            best = entry;
        }
    }
    return best;
}

export function pendingReleaseGuide(
    currentVersion: string,
    lastSeenVersion: string | null,
    entries: readonly ReleaseGuideEntry[] = RELEASE_GUIDE_CATALOG,
): ReleaseGuideEntry | null {
    const latest = latestReleaseGuide(currentVersion, entries);
    if (!latest) return null;
    if (lastSeenVersion && parseSemver(lastSeenVersion) && compareSemver(latest.version, lastSeenVersion) <= 0) {
        return null;
    }
    return latest;
}

interface ReleaseGuideStateDocument {
    version: 1;
    lastSeenGuideVersion?: string;
}

export class ReleaseGuideStateStore {
    constructor(readonly filePath: string) {}

    async loadLastSeenVersion(): Promise<string | null> {
        try {
            const raw = await readFile(this.filePath, 'utf8');
            const parsed = JSON.parse(raw) as Partial<ReleaseGuideStateDocument>;
            if (typeof parsed?.lastSeenGuideVersion === 'string' && parseSemver(parsed.lastSeenGuideVersion)) {
                return parsed.lastSeenGuideVersion;
            }
            return null;
        } catch {
            return null;
        }
    }

    async saveLastSeenVersion(version: string): Promise<void> {
        if (!parseSemver(version)) return;
        const dir = path.dirname(this.filePath);
        await mkdir(dir, { recursive: true });
        const temp = path.join(dir, `.${path.basename(this.filePath)}.${randomUUID()}.tmp`);
        const doc: ReleaseGuideStateDocument = { version: 1, lastSeenGuideVersion: version };
        try {
            await writeFile(temp, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
            await rename(temp, this.filePath);
        } catch (error) {
            await rm(temp, { force: true }).catch(() => {});
            throw error;
        }
    }
}
