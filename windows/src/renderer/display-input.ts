import { DEFAULT_PORT_LABELS, findMappingPort, resolveMappingPorts, validInputCode, type DisplayInputMapping, type DisplayInputPort } from '../shared/display-input';
import type { InputResult, InputDisplay } from '../native/display-input';

interface Bridge {
    list(): Promise<{ result: InputResult; mappings: Record<string, DisplayInputMapping> }>;
    save(identity: string, mapping: DisplayInputMapping): Promise<void>;
    remove(identity: string): Promise<void>;
    switch(identity: string, target: 'typeC' | 'hdmi' | number): Promise<InputResult>;
    brightness(identity: string, percent: number): Promise<InputResult>;
    close(): Promise<void>;
    onDisplaysChanged(callback: () => void): void;
}

const bridge = (window as unknown as { displayInput: Bridge }).displayInput;
const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const select = get<HTMLSelectElement>('display'), source = get<HTMLFieldSetElement>('source'), current = get('current'), status = get('status');
const selectionThumb = source.querySelector<HTMLSpanElement>('.source-selection')!;
const brightnessInput = get<HTMLInputElement>('brightness'), brightnessValue = get('brightness-value');
const brightnessPresets = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-brightness-preset]'));
const code = get('code');
const labelFields = Array.from(document.querySelectorAll<HTMLInputElement>('[data-port-label]'));
const codeFields = Array.from(document.querySelectorAll<HTMLInputElement>('[data-port-code]'));
const refreshButton = get<HTMLButtonElement>('refresh'), saveButton = get<HTMLButtonElement>('save'), removeButton = get<HTMLButtonElement>('remove');

let displays: InputDisplay[] = [], mappings: Record<string, DisplayInputMapping> = {}, busy = false, generation = 0;
let renderedPortSignature = '';

function message(error: unknown): string {
    const text = String(error);
    if (/corrupt|unreadable/i.test(text)) return '输入源设置文件无法读取，请先备份并修复 display-inputs.json。';
    if (/may have been sent/i.test(text)) return '显示器状态已变化；指令可能已发送，请查看显示器。';
    if (/cancelled/i.test(text)) return '显示器操作已取消。';
    if (/Current source|not calibrated/i.test(text)) return '当前输入源无法读取或未设置，请刷新并检查代码。';
    if (/ambiguous|unavailable/i.test(text)) return '无法唯一识别此显示器，请刷新并检查连接。';
    return `操作失败：${text}`;
}

function selected() { return select.value === '' ? undefined : displays[Number(select.value)]; }

function renderPortButtons(ports: DisplayInputPort[], activeCode: number | null) {
    const signature = JSON.stringify(ports);
    if (signature !== renderedPortSignature) {
        renderedPortSignature = signature;
        const labels = ports.map(port => {
            const label = document.createElement('label');
            const input = document.createElement('input');
            input.type = 'radio';
            input.name = 'input-source';
            input.value = String(port.code);
            const span = document.createElement('span');
            span.textContent = port.label;
            span.title = `${port.label}（代码 ${port.code}）`;
            label.append(input, span);
            return label;
        });
        source.replaceChildren(selectionThumb, ...labels);
    }
    const activeIndex = activeCode === null ? -1 : ports.findIndex(port => port.code === activeCode);
    source.style.setProperty('--port-count', String(ports.length));
    source.style.setProperty('--selected-index', String(Math.max(0, activeIndex)));
    source.dataset.hasSelection = String(activeIndex >= 0);
    const radios = Array.from(source.querySelectorAll<HTMLInputElement>('input[type=radio]'));
    for (const radio of radios) {
        radio.checked = activeCode !== null && Number(radio.value) === activeCode;
    }
}

function render(preserveFields = false) {
    const display = selected(), mapping = display && mappings[display.identity], reading = display?.reading;
    const canConfigure = Boolean(display && display.unavailable !== 'identity' && display.unavailable !== 'transport');
    const b = display?.brightness;
    const brightnessAvailable = Boolean(canConfigure && b && b.maximum > 0);
    const brightnessPercent = brightnessAvailable && b ? Math.round((b.current / b.maximum) * 100) : null;

    brightnessInput.disabled = busy || !brightnessAvailable;
    for (const preset of brightnessPresets) preset.disabled = busy || !brightnessAvailable;
    if (brightnessPercent !== null) {
        brightnessInput.value = String(brightnessPercent);
        brightnessValue.textContent = `${brightnessPercent}%`;
    } else {
        brightnessValue.textContent = display ? '无法读取' : '—';
    }

    select.disabled = busy || !displays.length;
    refreshButton.disabled = busy;
    saveButton.disabled = busy || !canConfigure;
    removeButton.disabled = busy || !display || !mapping;
    for (const input of [...labelFields, ...codeFields]) input.disabled = busy || !canConfigure;

    const ports: DisplayInputPort[] = mapping
        ? resolveMappingPorts(mapping)
        : [{ label: 'Type-C', code: 0 }, { label: 'HDMI', code: 1 }];
    const activePort = findMappingPort(mapping, reading?.current);

    current.textContent = !display
        ? (displays.length ? '请选择要控制的显示器。' : '未检测到显示器，请检查连接后刷新。')
        : activePort
            ? `当前输入源：${activePort.label}`
            : reading
                ? '当前输入源尚未匹配。'
                : '无法读取当前输入源。';
    code.textContent = reading ? `当前代码：${reading.current}（十进制）` : '当前代码未知。';

    renderPortButtons(ports, activePort ? activePort.code : null);
    source.disabled = busy || !canConfigure || !mapping || !activePort;
    source.setAttribute('aria-busy', String(busy));

    if (!preserveFields) {
        const savedPorts = mapping ? resolveMappingPorts(mapping) : [];
        for (let index = 0; index < 4; index++) {
            const port = savedPorts[index];
            labelFields[index].value = port ? port.label : (index < 2 ? DEFAULT_PORT_LABELS[index] : '');
            codeFields[index].value = port ? String(port.code) : '';
        }
    }

    status.textContent = source.disabled ? '请先设置至少两路不同的输入代码，并激活其中一个输入源。' : '选择要切换的输入源（也可直接在托盘右键菜单切换）。';
    if (display?.unavailable === 'identity') status.textContent = '无法唯一识别此显示器；请检查连接后刷新。';
    if (display?.unavailable === 'transport') status.textContent = '此连接没有可用的 DDC 通道；请尝试直连并查看获取代码帮助。';
    if (display?.unavailable === 'ddc') status.textContent = '无法读取输入代码；请开启显示器 DDC/CI，并查看获取代码帮助。';
}

function buildMappingFromForm(): DisplayInputMapping | null {
    const ports: DisplayInputPort[] = [];
    for (let index = 0; index < 4; index++) {
        const rawLabel = labelFields[index].value.trim();
        const rawCode = codeFields[index].value.trim();
        if (index >= 2 && !rawLabel && !rawCode) continue;
        if (!rawCode || !/^\d+$/.test(rawCode)) return null;
        const parsedCode = Number(rawCode);
        if (!validInputCode(parsedCode)) return null;
        const label = rawLabel || (index === 0 ? 'Type-C' : index === 1 ? 'HDMI' : `端口 ${index + 1}`);
        if ([...label].length > 24 || /[\u0000-\u001f\u007f]/.test(label)) return null;
        ports.push({ label, code: parsedCode });
    }
    if (ports.length < 2 || ports.length > 4) return null;
    if (new Set(ports.map(port => port.code)).size !== ports.length) return null;
    return { typeC: ports[0].code, hdmi: ports[1].code, ports };
}

async function refresh() {
    const prior = selected()?.identity, initial = generation === 0;
    const token = ++generation; busy = true; render(); status.textContent = '正在读取显示器…';
    try {
        const response = await bridge.list(); if (token !== generation) return;
        if (response.result.status !== 'listed') throw new Error('显示器返回了意外结果');
        displays = response.result.displays; mappings = response.mappings;
        const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = '请选择显示器';
        select.replaceChildren(placeholder, ...displays.map((display, index) => { const option = document.createElement('option'); option.value = String(index); option.textContent = display.name || `显示器 ${index + 1}`; return option; }));
        const matches = displays.flatMap((display, index) => display.identity && display.identity === prior && display.unavailable !== 'identity' ? [index] : []);
        select.value = matches.length === 1 ? String(matches[0]) : initial && displays.length === 1 ? '0' : '';
    } catch (error) { if (token === generation) { displays = []; select.replaceChildren(); busy = false; render(); status.textContent = message(error); } return; }
    if (token === generation) { busy = false; render(); }
}

select.addEventListener('change', () => render());
refreshButton.addEventListener('click', () => void refresh());
get('close').addEventListener('click', () => void bridge.close());

saveButton.addEventListener('click', () => void (async () => {
    const display = selected(); if (!display || busy || saveButton.disabled) return;
    const mapping = buildMappingFromForm();
    if (!mapping) {
        status.textContent = '请填写至少两路不同的 0–65535 整数代码，且端口名称不超过 24 字。';
        return;
    }
    const token = generation;
    busy = true; render(true); status.textContent = '正在保存代码…';
    try { await bridge.save(display.identity, mapping); if (token === generation) await refresh(); }
    catch (error) { if (token === generation) { busy = false; render(true); status.textContent = message(error); } }
})());

removeButton.addEventListener('click', () => void (async () => {
    const display = selected(); if (!display || busy || removeButton.disabled) return;
    const token = generation;
    busy = true; render(true); status.textContent = '正在清除映射…';
    try { await bridge.remove(display.identity); if (token === generation) await refresh(); }
    catch (error) { if (token === generation) { busy = false; render(true); status.textContent = message(error); } }
})());

source.addEventListener('change', event => void (async () => {
    const option = event.target;
    const display = selected(), mapping = display && mappings[display.identity];
    if (!(option instanceof HTMLInputElement) || option.type !== 'radio' || !display || !mapping || busy || source.disabled) return;
    const targetCode = Number(option.value);
    if (!validInputCode(targetCode) || !findMappingPort(mapping, targetCode)) return;
    if (display.reading?.current === targetCode) { render(); return; }
    const token = generation;
    busy = true; render(); status.textContent = '正在发送切换指令…';
    try {
        const result = await bridge.switch(display.identity, targetCode); if (token !== generation) return; busy = false;
        if (result.status === 'confirmed' || result.status === 'no-op' || result.status === 'not-applied') display.reading = result.reading;
        else display.reading = null;
        render();
        status.textContent = result.status === 'confirmed' ? '输入源已切换。' : result.status === 'no-op' ? '当前已使用此输入源。' : result.status === 'not-applied' ? '显示器没有切换输入源。' : '切换请求未确认，可能已执行；请查看画面。';
    } catch (error) { if (token === generation) { busy = false; display.reading = null; render(true); status.textContent = message(error); } }
})());

async function applyBrightness(percent: number) {
    const display = selected();
    if (!display || busy || brightnessInput.disabled) return;
    const clamped = Math.max(0, Math.min(100, Math.round(percent)));
    const token = generation;
    busy = true; render(true); status.textContent = `正在调节亮度至 ${clamped}%…`;
    try {
        const result = await bridge.brightness(display.identity, clamped);
        if (token !== generation) return;
        busy = false;
        if (result.status === 'brightness-unconfirmed') {
            display.brightness = null;
            render(true);
            status.textContent = '已发送调节指令，但无法确认亮度。请刷新显示器。';
            return;
        }
        if (result.status !== 'brightness-confirmed' && result.status !== 'brightness-mismatch') throw new Error('显示器返回了意外结果');
        display.brightness = result.brightness;
        const actual = Math.round((result.brightness.current / result.brightness.maximum) * 100);
        render(true);
        status.textContent = result.status === 'brightness-confirmed'
            ? `已确认显示器亮度为 ${actual}%。`
            : `目标亮度 ${clamped}%，显示器回读为 ${actual}%。`;
    } catch (error) {
        if (token === generation) { busy = false; render(true); status.textContent = message(error); }
    }
}

brightnessInput.addEventListener('input', () => { brightnessValue.textContent = `${brightnessInput.value}%`; });
brightnessInput.addEventListener('change', () => { void applyBrightness(Number(brightnessInput.value)); });
for (const preset of brightnessPresets) {
    preset.addEventListener('click', () => {
        const value = Number(preset.dataset.brightnessPreset);
        if (Number.isFinite(value)) void applyBrightness(value);
    });
}
document.addEventListener('keydown', event => { if (event.key === 'Escape') void bridge.close(); });
bridge.onDisplaysChanged(() => { void refresh(); });
void refresh();
