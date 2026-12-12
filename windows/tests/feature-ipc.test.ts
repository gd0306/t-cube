import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerFeatureIPC,FEATURE_ROLES} from '../src/main/feature-ipc';
import {FEATURE_CHANNELS as C} from '../src/shared/feature-channels';
import type {WindowRole} from '../src/main/ipc';
test('content and privileged file/system operations authorize role and main frame before invocation',async()=>{
    const handlers=new Map<string,(event:any,value?:unknown)=>Promise<unknown>>();let role:WindowRole|null='widget',restoring=false,calls=0;
    const operations=Object.fromEntries(Object.keys(FEATURE_ROLES).map(name=>[name,()=>{calls++;return name;}]));
    registerFeatureIPC({handle:(name,operation)=>{handlers.set(name,operation);}},()=>role,operations,()=>restoring,()=>{});
    const frame={},event={sender:{id:1,mainFrame:frame},senderFrame:frame};
    await assert.rejects(handlers.get(C.getLibrary)!(event),/Not authorized/);
    await assert.rejects(handlers.get(C.confirmImportBackup)!(event,'token'),/Not authorized/);
    assert.equal(calls,0);
    role='settings';
    await assert.rejects(handlers.get(C.setLoginEnabled)!({...event,senderFrame:{}},true),/Not authorized/);
    restoring=true;
    await assert.rejects(handlers.get(C.setLoginEnabled)!(event,true),/恢复/);
    assert.equal(calls,0);
    restoring=false;
    assert.equal(await handlers.get(C.getMaintenanceState)!(event),'getMaintenanceState');
    role='library';assert.equal(await handlers.get(C.getLibrary)!(event),'getLibrary');
    await assert.rejects(handlers.get(C.exportBackup)!(event),/Not authorized/);
    await assert.rejects(handlers.get(C.saveSnippet)!(event,'x'.repeat(8*1024*1024+1)),/请求过大/);
    assert.equal(calls,2);
});

test('clipboard history reads and mutations are library-only and reject child frames', async () => {
    const handlers = new Map<string, (event: any, value?: unknown) => Promise<unknown>>();
    let role: WindowRole = 'settings', calls = 0;
    const operations = Object.fromEntries(Object.keys(FEATURE_ROLES).map(name => [name, () => { calls++; }]));
    registerFeatureIPC({ handle: (channel, operation) => handlers.set(channel, operation) }, () => role, operations, () => false, () => {});
    const frame = {}, event = { sender: { id: 1, mainFrame: frame }, senderFrame: frame };
    for (const channel of [C.useClipboardHistoryText, C.getClipboardHistory, C.setClipboardHistoryEnabled, C.deleteClipboardHistoryEntry, C.clearClipboardHistory, C.useClipboardHistoryEntry, C.getClipboardHistoryImage, C.previewClipboardHistoryMerge, C.useClipboardHistoryMerge]) {
        assert.ok(handlers.has(channel));
        await assert.rejects(handlers.get(channel)!(event), /authorized/);
        role = 'library'; await assert.rejects(handlers.get(channel)!({ ...event, senderFrame: {} }), /authorized/);
        role = 'settings';
    }
    assert.equal(calls, 0);
});

test('quick history can use its captured target but cannot access library paste operations', async () => {
    const handlers = new Map<string, (event: any, value?: unknown) => Promise<unknown>>();
    let calls = 0;
    const operations=Object.fromEntries(Object.keys(FEATURE_ROLES).map(name=>[name,()=>{calls++;return name;}]));
    registerFeatureIPC({handle:(channel,operation)=>handlers.set(channel,operation)},()=> 'clipboard-quick',operations,()=>false,()=>{});
    const frame={},event={sender:{id:1,mainFrame:frame},senderFrame:frame};
    for(const channel of [C.editClipboardHistoryEntry,C.copyClipboardQuickEntry,C.pasteClipboardQuickEntry,C.dismissClipboardQuick,C.getClipboardHistory,C.setClipboardHistoryEnabled,C.deleteClipboardHistoryEntry,C.showClipboardHistory]) {
        assert.ok(await handlers.get(channel)!(event));
        await assert.rejects(handlers.get(channel)!({...event,senderFrame:{}}),/authorized/);
    }
    assert.equal(calls,8);
    for(const channel of [C.useClipboardHistoryText,C.getLibrary,C.saveSnippet,C.useClipboardHistoryEntry,C.useClipboardHistoryMerge,C.captureClipboard,C.exportBackup,C.setLoginEnabled]) await assert.rejects(handlers.get(channel)!(event),/authorized/);
    assert.equal(calls,8);
});

test('feature IPC rejections return to the caller without broadcasting global errors to settings or widget', async () => {
    const handlers = new Map<string, (event: any, value?: unknown) => Promise<unknown>>();
    const reported: unknown[] = [];
    let role: WindowRole = 'cube-ai';
    const operations = Object.fromEntries(Object.keys(FEATURE_ROLES).map(name => [name, () => name]));
    operations.runDirectAITextAction = () => {
        throw new Error('SENSITIVE_CONFIRM_REQUIRED:检测到可能包含密钥、令牌或敏感凭证。确定要发送到当前配置的 AI 模型吗？');
    };
    operations.runAITextAction = () => {
        throw new Error('模型请求超时，请检查网络连接。');
    };
    operations.saveAIProfile = () => {
        throw new Error('请填写模型名称。');
    };
    registerFeatureIPC(
        { handle: (channel, operation) => handlers.set(channel, operation) },
        () => role,
        operations,
        () => false,
        error => reported.push(error),
    );
    const frame = {}, event = { sender: { id: 1, mainFrame: frame }, senderFrame: frame };

    await assert.rejects(handlers.get(C.runDirectAITextAction)!(event, { text: 'sk-123' }), /SENSITIVE_CONFIRM_REQUIRED:/);
    role = 'library';
    await assert.rejects(handlers.get(C.runAITextAction)!(event, { id: '1', builtInAction: 'translate' }), /模型请求超时/);
    role = 'settings';
    await assert.rejects(handlers.get(C.saveAIProfile)!(event, {}), /请填写模型名称/);

    assert.deepEqual(reported, []);
});

test('a hidden AI card cannot read or send text but can hand off its result to the library', async () => {
    const handlers = new Map<string, (event: any, value?: unknown) => Promise<unknown>>();
    const operations = Object.fromEntries(Object.keys(FEATURE_ROLES).map(name => [name, () => name]));
    let visible = false;
    registerFeatureIPC({ handle: (channel, operation) => handlers.set(channel, operation) },
        () => 'cube-ai', operations, () => false, undefined, () => visible);
    const frame = {}, event = { sender: { id: 1, mainFrame: frame }, senderFrame: frame };
    for (const channel of [C.readCubeAIClipboard, C.runDirectAITextAction, C.generateStructuredSnippet]) {
        await assert.rejects(handlers.get(channel)!(event), /Not authorized/);
    }
    assert.equal(await handlers.get(C.showLibrary)!(event), 'showLibrary');
    visible = true;
    assert.equal(await handlers.get(C.runDirectAITextAction)!(event), 'runDirectAITextAction');
});
