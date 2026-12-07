import type { MenuItemConstructorOptions } from 'electron';
import type { InputDisplay } from '../native/display-input';
import { findMappingPort, resolveMappingPorts, type DisplayInputMapping } from '../shared/display-input';
import type { DisplayInputSnapshot } from './display-input-service';

export interface DisplayInputTrayActions {
    switchCode(identity: string, targetCode: number, portLabel: string): void;
    refresh(): void;
    openPanel(): void;
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

export function escapeTrayLabel(text: string): string {
    return text.replace(CONTROL_CHARS, '').replace(/&/g, '&&').trim();
}

function buildDisplayPortItems(
    display: InputDisplay,
    mapping: DisplayInputMapping | undefined,
    snapshot: DisplayInputSnapshot,
    actions: DisplayInputTrayActions,
    includePanelLink: boolean,
): MenuItemConstructorOptions[] {
    const isSwitching = Boolean(snapshot.switching);
    const isLoading = snapshot.status === 'loading';
    const items: MenuItemConstructorOptions[] = [];

    if (!mapping) {
        items.push({ label: '尚未校准输入代码（点击设置…）', click: () => actions.openPanel() });
        items.push({
            label: isLoading ? '正在刷新输入源…' : '刷新输入源状态',
            enabled: !isSwitching && !isLoading,
            click: () => actions.refresh(),
        });
        return items;
    }

    const ports = resolveMappingPorts(mapping);
    const activePort = findMappingPort(mapping, display.reading?.current);
    const matched = Boolean(activePort);
    const canSwitch = !isSwitching && !display.unavailable && matched;

    for (const port of ports) {
        const isActive = activePort?.code === port.code;
        const item: MenuItemConstructorOptions = matched
            ? {
                label: escapeTrayLabel(port.label),
                type: 'radio',
                checked: isActive,
                enabled: canSwitch,
                click: () => { if (!isActive) actions.switchCode(display.identity, port.code, port.label); },
            }
            : {
                label: escapeTrayLabel(port.label),
                type: 'normal',
                enabled: false,
            };
        items.push(item);
    }

    if (snapshot.switching?.identity === display.identity) {
        items.push({ label: `正在切换至 ${escapeTrayLabel(snapshot.switching.targetLabel)}…`, enabled: false });
    } else if (display.unavailable === 'identity') {
        items.push({ label: '无法唯一识别此显示器', enabled: false });
    } else if (display.unavailable === 'transport' || display.unavailable === 'ddc') {
        items.push({ label: '无法读取当前输入源', enabled: false });
    } else if (!activePort) {
        items.push({ label: '当前输入源尚未匹配已保存代码', enabled: false });
    }

    items.push({
        label: isLoading ? '正在刷新输入源…' : '刷新输入源状态',
        enabled: !isSwitching && !isLoading,
        click: () => actions.refresh(),
    });
    if (includePanelLink) {
        items.push({ label: '校准与亮度…', click: () => actions.openPanel() });
    }
    return items;
}

export function buildDisplayInputTrayItems(
    snapshot: DisplayInputSnapshot,
    actions: DisplayInputTrayActions,
): MenuItemConstructorOptions[] {
    if (snapshot.status === 'error' && /corrupt|unreadable/i.test(snapshot.lastError ?? '')) {
        return [
            { label: '显示器输入源配置无法读取（点击查看…）', click: () => actions.openPanel() },
            { type: 'separator' },
        ];
    }

    const visible = snapshot.displays.filter(display => !display.unavailable || Boolean(display.identity && snapshot.mappings[display.identity]));
    if (!visible.length) return [];

    if (visible.length === 1) {
        const display = visible[0];
        const mapping = display.identity ? snapshot.mappings[display.identity] : undefined;
        const name = escapeTrayLabel(display.name || '外接显示器');
        if (!mapping) {
            return [
                { label: `显示器输入源 · ${name}（点击校准…）`, click: () => actions.openPanel() },
                { type: 'separator' },
            ];
        }
        const isSwitchingThis = snapshot.switching?.identity === display.identity;
        const headerLabel = isSwitchingThis
            ? `显示器输入源 · 正在切换至 ${escapeTrayLabel(snapshot.switching!.targetLabel)}…`
            : `显示器输入源 · ${name}`;
        const body = buildDisplayPortItems(display, mapping, snapshot, actions, false)
            .filter(item => !isSwitchingThis || item.label !== `正在切换至 ${escapeTrayLabel(snapshot.switching!.targetLabel)}…`);
        return [
            { label: headerLabel, enabled: false },
            ...body,
            { type: 'separator' },
        ];
    }

    const items: MenuItemConstructorOptions[] = [{ label: '显示器输入源', enabled: false }];
    visible.forEach((display, index) => {
        const mapping = display.identity ? snapshot.mappings[display.identity] : undefined;
        const name = escapeTrayLabel(display.name || `显示器 ${index + 1}`);
        const activePort = findMappingPort(mapping, display.reading?.current);
        const suffix = snapshot.switching?.identity === display.identity
            ? '正在切换…'
            : !mapping
                ? '未校准'
                : activePort
                    ? `当前：${escapeTrayLabel(activePort.label)}`
                    : '未匹配';
        items.push({
            label: `${name}（${suffix}）`,
            submenu: buildDisplayPortItems(display, mapping, snapshot, actions, true),
        });
    });
    items.push({ type: 'separator' });
    return items;
}
