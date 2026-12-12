/** Built-in Windows settings pages. Renderer selection and host validation share this allowlist. */
export const SYSTEM_SETTINGS = [
    { id: 'wifi', name: 'Wi-Fi', uri: 'ms-settings:network-wifi' },
    { id: 'bluetooth', name: '蓝牙', uri: 'ms-settings:bluetooth' },
    { id: 'network', name: '网络', uri: 'ms-settings:network-status' },
    { id: 'display', name: '显示', uri: 'ms-settings:display' },
    { id: 'sound', name: '声音', uri: 'ms-settings:sound' },
    { id: 'battery', name: '电池与电源', uri: 'ms-settings:batterysaver' },
    { id: 'appearance', name: '个性化外观', uri: 'ms-settings:personalization' },
    { id: 'notifications', name: '通知', uri: 'ms-settings:notifications' },
    { id: 'privacy', name: '隐私', uri: 'ms-settings:privacy' },
    { id: 'accessibility', name: '辅助功能', uri: 'ms-settings:easeofaccess' },
    { id: 'keyboard', name: '键盘', uri: 'ms-settings:easeofaccess-keyboard' },
    { id: 'storage', name: '存储空间', uri: 'ms-settings:storagesense' },
    { id: 'startup', name: '启动应用', uri: 'ms-settings:startupapps' },
] as const;

export const BUILT_IN_ACTIONS = [
    { id: 'clipboardHistory', name: '剪贴板历史', uri: 'tcube-action:clipboard-history' },
    { id: 'snippetLibrary', name: '常用内容库', uri: 'tcube-action:snippet-library' },
    { id: 'weeklyDigest', name: '每周汇总', uri: 'tcube-action:weekly-digest' },
    { id: 'hideCube', name: '隐藏立方体', uri: 'tcube-action:hide-cube' },
] as const;
export type BuiltInActionId = typeof BUILT_IN_ACTIONS[number]['id'];

export const AI_ACTIONS = [
    { id: 'translate', name: '中英互译', uri: 'tcube-action:ai/translate' },
    { id: 'polish', name: '润色改写', uri: 'tcube-action:ai/polish' },
    { id: 'summarize', name: '提炼要点', uri: 'tcube-action:ai/summarize' },
    { id: 'extractActions', name: '提取待办', uri: 'tcube-action:ai/extract-actions' },
    { id: 'analyzeLog', name: '分析日志', uri: 'tcube-action:ai/analyze-log' },
    { id: 'incidentBrief', name: '故障通报', uri: 'tcube-action:ai/incident-brief' },
    { id: 'outline', name: '拟写大纲', uri: 'tcube-action:ai/outline' },
    { id: 'captureTemplate', name: '整理成模板', uri: 'tcube-action:ai/capture-template' },
] as const;
export type BuiltInCubeAIActionId = typeof AI_ACTIONS[number]['id'];

export const AI_WORK_FACES = [
    { id: 'office', name: '办公面', actions: ['summarize', 'extractActions', 'polish', 'captureTemplate'] },
    { id: 'operations', name: '运维面', actions: ['analyzeLog', 'incidentBrief', 'extractActions', 'summarize'] },
    { id: 'writing', name: '写作面', actions: ['outline', 'polish', 'summarize', 'translate'] },
    { id: 'communication', name: '沟通面', actions: ['translate', 'polish', 'extractActions', 'captureTemplate'] },
] as const satisfies readonly { id: string; name: string; actions: readonly [
    BuiltInCubeAIActionId, BuiltInCubeAIActionId, BuiltInCubeAIActionId, BuiltInCubeAIActionId,
] }[];
export type AIWorkFaceID = typeof AI_WORK_FACES[number]['id'];

export type CubeAIActionTarget =
    | { kind: 'builtIn'; actionId: BuiltInCubeAIActionId; name: string; uri: string }
    | { kind: 'custom'; customActionId: string; name: string; uri: string };

const CUSTOM_ACTION_ID_RE = /^[0-9a-zA-Z_-]{1,64}$/;

export function customAIActionURI(customActionId: string): string {
    const trimmed = customActionId.trim();
    if (!CUSTOM_ACTION_ID_RE.test(trimmed)) throw new Error('Invalid custom AI action ID');
    return `tcube-action:ai/custom/${trimmed.toLowerCase()}`;
}

export function matchAIActionTarget(value: string): CubeAIActionTarget | null {
    if (typeof value !== 'string' || !value || value.length > 160 || /[\s?#\\\x00-\x1f\x7f]/.test(value)) return null;
    const builtIn = AI_ACTIONS.find(entry => entry.uri === value);
    if (builtIn) {
        return { kind: 'builtIn', actionId: builtIn.id, name: builtIn.name, uri: builtIn.uri };
    }
    const prefix = 'tcube-action:ai/custom/';
    if (value.startsWith(prefix)) {
        const rawId = value.slice(prefix.length);
        if (!rawId || rawId.includes('/') || !CUSTOM_ACTION_ID_RE.test(rawId)) return null;
        const normalized = rawId.toLowerCase();
        return { kind: 'custom', customActionId: normalized, name: '自定义 AI 指令', uri: `${prefix}${normalized}` };
    }
    return null;
}

export function canonicalActionURI(value: string): string {
    const builtIn = BUILT_IN_ACTIONS.find(entry => entry.uri === value || entry.id === value);
    if (builtIn) return builtIn.uri;
    const ai = matchAIActionTarget(value);
    if (ai) return ai.uri;
    throw new Error('Invalid built-in action');
}

export function isBatchLaunchableItem(item: { kind: string; path: string }): boolean {
    if (item.kind !== 'action') return true;
    if (item.path === 'tcube-action:hide-cube') return false;
    if (matchAIActionTarget(item.path) !== null) return false;
    return true;
}

export function websiteURL(value: string): URL {
    if (typeof value !== 'string' || value.length > 8192 || /[\s\\\x00-\x1f\x7f]/.test(value)) throw new Error('Invalid website URL');
    const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
    if (!authority || authority.includes('@')) throw new Error('Invalid website URL');
    let url: URL;
    try { url = new URL(value); } catch { throw new Error('Invalid website URL'); }
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) throw new Error('Invalid website URL');
    return url;
}
export function systemSettingsTarget(value: string): typeof SYSTEM_SETTINGS[number] {
    const page = SYSTEM_SETTINGS.find(page => page.uri === value);
    if (!page) throw new Error('Invalid system settings target');
    return page;
}
export function builtInActionTarget(value: string): typeof BUILT_IN_ACTIONS[number] {
    const action = BUILT_IN_ACTIONS.find(entry => entry.uri === value || entry.id === value);
    if (!action) throw new Error('Invalid built-in action');
    return action;
}
export function isURLTarget(kind: string): boolean { return kind === 'website' || kind === 'systemSettings' || kind === 'action'; }
