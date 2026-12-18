import assert from 'node:assert/strict';
import test from 'node:test';
import { refreshWidgetInput, showInactiveWithInputRefresh } from '../src/main/widget-input-refresh';

function fixture() {
    return {
        visible: true, destroyed: false,
        frame: { x: -250, y: 170, width: 108, height: 108 },
        size: [108, 108], changes: [] as number[][],
        showInactive() { this.visible = true; },
        isVisible() { return this.visible; },
        isDestroyed() { return this.destroyed; },
        getSize() { assert(!this.destroyed); return this.size; },
        // Electron BaseWindow.SetSize clamps against the current minimum.
        setSize(w: number, h: number) {
            this.setBounds({width: Math.max(w, this.size[0]), height: Math.max(h, this.size[1])});
        },
        setBounds({width, height}: {width: number; height: number}) {
            assert(!this.destroyed);
            if (this.size[0] === width && this.size[1] === height) return;
            this.size = [width, height];
            this.changes.push(this.size);
        },
    };
}

test('fixed-size Windows widget gets two real changes after popup dismissal', () => {
    const widget = fixture();
    refreshWidgetInput(widget, () => widget.frame, restore => restore());
    assert.deepEqual(widget.changes, [[110,110], [108,108]]);
});

test('fractional DPI rounding does not accumulate or prevent restoration', () => {
    const widget = fixture();
    for (let n = 0; n < 10; n++) {
        refreshWidgetInput(widget, () => widget.frame, restore => {
            widget.size = [111,110];
            restore();
        });
        assert.deepEqual(widget.size, [108,108]);
    }
});

test('new host frames, destruction and initial invisibility take precedence', () => {
    const widget = fixture();
    refreshWidgetInput(widget, () => widget.frame, restore => {
        widget.frame = { ...widget.frame, width: 426, height: 426 };
        widget.setBounds(widget.frame);
        restore();
    });
    assert.deepEqual(widget.size, [426,426]);
    widget.visible = false;
    refreshWidgetInput(widget, () => widget.frame, () => assert.fail());
    widget.visible = true;
    refreshWidgetInput(widget, () => widget.frame, restore => { widget.destroyed = true; restore(); });
    refreshWidgetInput(widget, () => widget.frame, () => assert.fail());
    assert.equal(widget.changes.length, 3);
});

test('edge reveals refresh once per hidden-to-visible transition on either side', async () => {
    const widget = fixture();
    for (const x of [-1920, 1812]) {
        widget.frame = { ...widget.frame, x };
        widget.visible = false;
        widget.changes.length = 0;
        const show = () => showInactiveWithInputRefresh(widget, () => widget.frame, () => true);
        show();
        show();
        assert(widget.visible);
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.deepEqual(widget.changes, [[110,110], [108,108]]);
        assert.equal(widget.frame.x, x);
    }
});

test('edge reveal yields to immediate zoom, another hide, shutdown or an active gesture', async () => {
    for (const reason of ['zoom', 'hide', 'shutdown', 'drag']) {
        const widget = fixture();
        widget.visible = false;
        showInactiveWithInputRefresh(widget, () => widget.frame, () => reason !== 'drag');
        if (reason === 'zoom') widget.frame = { ...widget.frame, width: 426, height: 426 };
        if (reason === 'hide') widget.visible = false;
        if (reason === 'shutdown') widget.destroyed = true;
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.deepEqual(widget.changes, [], reason);
    }
});
