import type { Rect, Size } from '../shared/contracts';

export const CUBE_AI_PANEL_SIZE: Size = { width: 420, height: 460 };
export const CUBE_AI_PANEL_GAP = 12;
export const CUBE_AI_PANEL_MARGIN = 12;

/** Places the floating AI result card beside the cube without covering it when space permits. */
export function cubeAIActionPanelBounds(
    cubeFrame: Rect,
    workArea: Rect,
    panelSize: Size = CUBE_AI_PANEL_SIZE,
): Rect {
    const maxWidth = Math.max(1, workArea.width - CUBE_AI_PANEL_MARGIN * 2);
    const maxHeight = Math.max(1, workArea.height - CUBE_AI_PANEL_MARGIN * 2);
    const width = Math.min(panelSize.width, maxWidth);
    const height = Math.min(panelSize.height, maxHeight);

    const minX = workArea.x + CUBE_AI_PANEL_MARGIN;
    const maxX = workArea.x + workArea.width - width - CUBE_AI_PANEL_MARGIN;
    const rightX = cubeFrame.x + cubeFrame.width + CUBE_AI_PANEL_GAP;
    const leftX = cubeFrame.x - width - CUBE_AI_PANEL_GAP;

    const minY = workArea.y + CUBE_AI_PANEL_MARGIN;
    const maxY = workArea.y + workArea.height - height - CUBE_AI_PANEL_MARGIN;
    let idealY = cubeFrame.y + cubeFrame.height / 2 - height / 2;
    let x: number;
    if (rightX <= maxX) {
        x = Math.max(minX, rightX);
    } else if (leftX >= minX) {
        x = Math.min(maxX, leftX);
    } else {
        x = Math.max(minX, Math.min(cubeFrame.x + cubeFrame.width / 2 - width / 2, maxX));
        const below = cubeFrame.y + cubeFrame.height + CUBE_AI_PANEL_GAP;
        const above = cubeFrame.y - height - CUBE_AI_PANEL_GAP;
        if (below <= maxY) idealY = below;
        else if (above >= minY) idealY = above;
    }

    const y = Math.max(minY, Math.min(idealY, maxY));

    return {
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(width),
        height: Math.round(height),
    };
}
