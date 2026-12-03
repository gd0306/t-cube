import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ClipboardHistory } from '../src/core/clipboard-history';
import { CLIPBOARD_HISTORY_LIMITS, CLIPBOARD_IMAGE_LIMITS } from '../src/shared/clipboard-history';
import { processClipboardText } from '../src/shared/clipboard-text-processing';

test('pin saturation rejects new clipboard text and accepts it again after unpinning', () => {
    const history = new ClipboardHistory();
    for (let index = 0; index < CLIPBOARD_HISTORY_LIMITS.entries; index++) {
        const text = `entry ${index}`;
        assert.equal(history.add(text), true);
        history.togglePin(history.snapshot().find(entry => entry.text === text)!.id);
    }
    const before = history.snapshot();
    assert.equal(history.add('new copy'), false);
    assert.deepEqual(history.snapshot(), before);
    history.togglePin(before[0].id);
    assert.equal(history.add('new copy'), true);
    assert.ok(history.snapshot().some(entry => entry.text === 'new copy'));
});

test('pin saturation rejects a new image without using bytes from the pinned budget', () => {
    const history = new ClipboardHistory();
    for (let index = 0; index < 4; index++) {
        const image = { png: Buffer.alloc(CLIPBOARD_IMAGE_LIMITS.itemBytes, index), width: 1, height: 1, thumbnail: String(index) };
        assert.equal(history.addImage(image), true);
        history.togglePin(history.imageSnapshot().find(entry => entry.thumbnail === image.thumbnail)!.id);
    }
    const before = history.imageSnapshot();
    assert.equal(history.addImage({ png: Buffer.from([7]), width: 1, height: 1, thumbnail: 'new' }), false);
    assert.deepEqual(history.imageSnapshot(), before);
});

test('timestamp conversion rejects invalid dates and round-trips early and fractional values', () => {
    const convert = (text: string) => processClipboardText(text, 'timestampConvert');
    for (const invalid of ['2026-02-30', '2026-02-30T12:00:00Z', '2026-12-01 24:01:00', '2026-12-01T00:00:00-99:00']) {
        assert.throws(() => convert(invalid), /无法识别/);
    }
    for (const timestamp of ['0', '946684800', '-0.500', '1700000000.500', '253402214400']) {
        assert.equal(convert(convert(timestamp)), timestamp);
    }
    assert.equal(convert('1969-12-31T23:59:59.500Z'), '-0.500');
    assert.equal(convert('2000-01-01T08:00:00+08:00'), '946684800');
});
