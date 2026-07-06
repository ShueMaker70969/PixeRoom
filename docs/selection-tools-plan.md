# Selection Tools Implementation Plan

This document records the agreed local selection-tool behavior for the pixel art room app.

## Product Decisions

- Selection state is local to each participant and is not synchronized to the room.
- Selection changes are local UI state and are not Undo/Redo entries.
- Selection remains active across tool changes and drawing until Esc clears it or a selection tool replaces it.
- Committed pixel changes inside a selection, including finalized selection moves, are Undo/Redo entries in the participant's personal history.
- Finalized selection moves are pixel change batches and use the same last-write-wins conflict rule as drawing operations.
- If a selection exists, pixel-changing tools are masked to the selected cells only.
- The mask applies to pencil, tone, eraser, bucket, line, rectangle, circle, and selection move.
- The mask does not apply to eyedropper, selection tools, zoom, or pan.

## Selection Tools

- Rectangular marquee: drag to select a rectangle.
- Elliptical marquee: drag to select an ellipse.
- Lasso: drag a freehand path; mouseup closes the path and commits the selection.
- Polygonal lasso: click vertices; double-click or Enter closes the polygon and commits the selection.
- Magic wand: click a source pixel and select pixels within threshold.

## Selection Combination

- Normal left operation: replace the current selection.
- Shift + left operation: add to the current selection.
- Right operation: remove from the current selection.
- Esc: clear the committed selection, or cancel the in-progress lasso/polygonal lasso.

## Magic Wand

- Threshold is a 0-100 slider.
- 0 means exact match only.
- 100 means broad color tolerance.
- Matching uses RGBA distance so alpha differences matter.
- Mode is controlled in the top parameter area:
  - Entire canvas: select every matching pixel on the canvas.
  - Contiguous: select only the matching region connected to the clicked pixel.

## Selection Move

- When a selection exists and a selection tool is active, dragging inside the selected cells starts selection move.
- Dragging outside the selected cells starts a new selection with the active selection tool.
- Move is cut-style: source pixels become transparent cells on commit.
- The moved pixels are placed at the destination on commit.
- Pixels moved outside the canvas are discarded on commit.
- The selection remains at the destination after commit.
- The move commit is one personal Undo/Redo operation.

## Shortcuts

- Rectangular marquee: M
- Elliptical marquee: Shift+M
- Lasso: Q
- Polygonal lasso: Shift+Q
- Magic wand: W

## Rendering

- Render selected-cell boundaries as marching ants: alternating black and white dotted outline with animation.
- Render in canvas screen space so the outline follows zoom and pan without changing the underlying pixel data.
- For arbitrary masks, draw only outer edges where a selected cell touches an unselected/out-of-board neighbor.

## Implementation Outline

1. Add selection tool modes and shortcut routing.
2. Add a local selection mask state, preferably as a compact index set or boolean array keyed by canvas index.
3. Add selection builders for rectangle, ellipse, lasso polygon fill, polygonal lasso fill, and magic wand.
4. Add selection combination helpers for replace, add, and subtract.
5. Filter all pixel-changing commit point lists through the selection mask when a selection exists.
6. Add move capture, preview, commit, and Undo/Redo integration.
7. Add marching-ants rendering and a timer/frame counter for animation.
8. Add smoke tests for masking, selection move, magic wand modes, shortcuts, and Undo/Redo boundaries.