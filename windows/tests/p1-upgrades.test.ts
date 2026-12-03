import assert from 'node:assert/strict';
import test from 'node:test';
import { renderTemplate, templateFields, templateVariables } from '../src/core/snippet-template';
import { processClipboardText } from '../src/shared/clipboard-text-processing';
import { runDisplayInputJob, type DisplayInputDriver } from '../src/native/display-input';
import { handleDisplayInputRequest } from '../src/main/display-input-ipc';

test('template supports built-in dynamic variables, defaults and optional fields', () => {
    const text = '{{日期}} {{time}} | {{称呼:您好}} {{客户}} {{剪贴板}}{{备注:}}';
    assert.deepEqual(templateVariables(text), ['称呼', '客户', '备注']);
    assert.deepEqual(templateFields(text), [
        { name: '称呼', defaultValue: '您好', optional: true },
        { name: '客户', defaultValue: undefined, optional: false },
        { name: '备注', defaultValue: '', optional: true },
    ]);
    const now = new Date(2026, 11, 1, 9, 5, 0);
    assert.equal(renderTemplate(text, { 客户: '王总' }, { now, clipboard: '链接' }), '2026-12-01 09:05 | 您好 王总 链接');
    assert.equal(renderTemplate(text, { 称呼: 'Hi', 客户: 'Alex', 备注: '!' }, { now, clipboard: 'URL' }), '2026-12-01 09:05 | Hi Alex URL!');
});

test('extended clipboard text tools handle whitespace, lines, URLs, Base64 and timestamps', () => {
    assert.equal(processClipboardText('\n  a \n\n\n b  \n', 'cleanWhitespace'), 'a\n\nb');
    assert.equal(processClipboardText('b\na\nb\nc', 'deduplicateLines'), 'b\na\nc');
    assert.equal(processClipboardText('item10\nitem2\nitem1', 'sortLines'), 'item1\nitem2\nitem10');
    assert.equal(processClipboardText(' hello \n\n world ', 'joinSingleLine'), 'hello world');
    assert.equal(processClipboardText('见 https://a.test/1，以及 https://a.test/1 和 http://b.test.', 'extractURLs'), 'https://a.test/1\nhttp://b.test');
    assert.throws(() => processClipboardText('纯文本无链接', 'extractURLs'));

    const encoded = processClipboardText('T-Cube 你好', 'base64Encode');
    assert.equal(processClipboardText(encoded, 'base64Decode'), 'T-Cube 你好');
    assert.throws(() => processClipboardText('%%%bad%%%', 'base64Decode'));

    const dateStr = processClipboardText('1700000000', 'timestampConvert');
    assert.match(dateStr, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    assert.equal(processClipboardText(dateStr, 'timestampConvert'), '1700000000');
    assert.throws(() => processClipboardText('not-a-date', 'timestampConvert'));
});

test('Windows DDC/CI driver reads and writes VCP 0x10 brightness and validates IPC requests', async () => {
    const id = '\\\\?\\DISPLAY#DEL1234#5&123456&0&UID256#{e6f07b5f-ee97-4a90-b076-33f57bf4eaa7}';
    let currentBrightness = 40;
    const destroyed: number[] = [];
    const driver: DisplayInputDriver<number> = {
        enumerate: () => [{ identity: id, name: 'Dell U2723QE', handles: [1] }],
        read: () => ({ current: 15, maximum: 255 }),
        write: () => true,
        readBrightness: () => ({ current: currentBrightness, maximum: 100 }),
        writeBrightness: (_handle, value) => { currentBrightness = value; return true; },
        destroy: handle => { destroyed.push(handle); },
        delay: () => {},
    };

    const listed = await runDisplayInputJob(driver, { kind: 'list' });
    assert.equal(listed.status, 'listed');
    assert.deepEqual(listed.displays[0].brightness, { current: 40, maximum: 100 });

    const updated = await runDisplayInputJob(driver, { kind: 'brightness', identity: id, percent: 75 });
    assert.equal(updated.status, 'brightness-confirmed');
    assert.deepEqual(updated.brightness, { current: 75, maximum: 100 });
    assert.deepEqual(destroyed, [1, 1]);

    // IPC validation
    let called: [string, number] | null = null;
    const service = {
        list: async () => ({}),
        save: async () => {},
        switch: async () => ({}),
        brightness: async (identity: string, percent: number) => { called = [identity, percent]; return { ok: true }; },
        close: () => {},
    };
    await handleDisplayInputRequest('brightness', true, { identity: id, percent: 60 }, service);
    assert.deepEqual(called, [id.toLowerCase(), 60]);
    await assert.rejects(() => handleDisplayInputRequest('brightness', true, { identity: id, percent: 101 }, service));
    await assert.rejects(() => handleDisplayInputRequest('brightness', false, { identity: id, percent: 50 }, service));
});
