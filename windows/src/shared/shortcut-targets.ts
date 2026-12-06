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
