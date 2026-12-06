import { CLIPBOARD_TEXT_ACTIONS, type ClipboardTextAction } from '../shared/clipboard-text-processing';
import { BUILT_IN_AI_TEXT_ACTIONS, type AICustomTextAction, type BuiltInAITextActionId } from '../shared/ai-assistant';

export type AITextToolSelection =
    | { kind: 'builtIn'; id: BuiltInAITextActionId; title: string }
    | { kind: 'custom'; id: string; title: string };

export interface ClipboardTextToolsAIOptions {
    customActions: AICustomTextAction[];
    chooseAI: (selection: AITextToolSelection) => void;
}

/** Per-record native menu. Choosing a tool only opens a preview. */
export function clipboardTextTools(
    disabled: boolean,
    choose: (action: ClipboardTextAction) => void,
    ai?: ClipboardTextToolsAIOptions,
): HTMLSelectElement {
    const select = document.createElement('select');
    select.className = 'clipboard-text-tools';
    select.setAttribute('aria-label', '快捷处理文字');
    select.title = '快捷处理文字，先预览再复制或编辑';
    select.disabled = disabled;
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = '处理…';
    select.append(placeholder);

    const localGroup = ai ? document.createElement('optgroup') : null;
    if (localGroup) localGroup.label = '本地文字处理';
    for (const [action, title] of Object.entries(CLIPBOARD_TEXT_ACTIONS)) {
        const option = document.createElement('option');
        option.value = `local:${action}`;
        option.textContent = title;
        (localGroup ?? select).append(option);
    }
    if (localGroup) select.append(localGroup);

    if (ai) {
        const aiGroup = document.createElement('optgroup');
        aiGroup.label = 'AI 快捷处理';
        for (const item of BUILT_IN_AI_TEXT_ACTIONS) {
            const option = document.createElement('option');
            option.value = `ai:builtin:${item.id}`;
            option.textContent = `✦ ${item.title}`;
            aiGroup.append(option);
        }
        for (const custom of ai.customActions) {
            const option = document.createElement('option');
            option.value = `ai:custom:${custom.id}`;
            option.textContent = `✦ ${custom.title}`;
            aiGroup.append(option);
        }
        select.append(aiGroup);
    }

    select.onchange = () => {
        const raw = select.value;
        select.value = '';
        if (!raw) return;
        if (raw.startsWith('local:')) {
            choose(raw.slice(6) as ClipboardTextAction);
            return;
        }
        if (ai && raw.startsWith('ai:builtin:')) {
            const id = raw.slice(11) as BuiltInAITextActionId;
            const title = BUILT_IN_AI_TEXT_ACTIONS.find(a => a.id === id)?.title ?? 'AI 处理';
            ai.chooseAI({ kind: 'builtIn', id, title });
            return;
        }
        if (ai && raw.startsWith('ai:custom:')) {
            const id = raw.slice(10);
            const title = ai.customActions.find(a => a.id === id)?.title ?? 'AI 处理';
            ai.chooseAI({ kind: 'custom', id, title });
        }
    };
    return select;
}
