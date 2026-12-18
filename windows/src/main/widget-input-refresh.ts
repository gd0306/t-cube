import type { BrowserWindow, Rectangle } from 'electron';

type Widget = Pick<BrowserWindow, 'isVisible' | 'isDestroyed' | 'setBounds'>;

// Windows can stop delivering mouse-down to the non-activating widget after
// its popup hides. Recreate the bounds transition observed on hover zoom.
// Electron 45 clamps setSize to the previous minimum for fixed-size windows.
// setBounds updates those constraints, including on the way back down.
export function refreshWidgetInput(
    widget: Widget,
    currentFrame: () => Rectangle,
    schedule: (restore: () => void) => void = restore => { setTimeout(restore, 50).unref(); },
): void {
    if (widget.isDestroyed() || !widget.isVisible()) return;
    const frame = currentFrame();
    widget.setBounds({
        x: frame.x - 1, y: frame.y - 1, width: frame.width + 2, height: frame.height + 2,
    }, false);
    schedule(() => {
        // Each host move or zoom replaces the frame. Avoid comparing native
        // readback sizes, which can vary by one DIP on fractional-scale screens.
        if (!widget.isDestroyed() && currentFrame() === frame) widget.setBounds(frame, false);
    });
}

// Edge collapse hides the widget itself. Unlike popup dismissal, restoring
// with showInactive alone does not update the transparent window's bounds.
export function showInactiveWithInputRefresh(
    widget: Widget & Pick<BrowserWindow, 'showInactive'>,
    currentFrame: () => Rectangle,
    canRefresh: () => boolean,
): void {
    const restoring = !widget.isVisible();
    widget.showInactive();
    if (!restoring) return;
    const frame = currentFrame();
    setImmediate(() => {
        // A real hover zoom in the same tick already resized the window.
        if (widget.isDestroyed() || !canRefresh() || currentFrame() !== frame) return;
        refreshWidgetInput(widget, currentFrame);
    });
}
