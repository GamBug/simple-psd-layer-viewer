# Inpaint fixes (2026-11-05)

`npm test`: 16 files, 135 tests pass (27 new). `npm run build`: passes. Browser checks used headless Chromium on port 5199; the server was stopped and the port verified free.

Status key: **Browser** = reproduced in headless Chromium after the fix. **Code+unit** = covered by unit tests or code reading only.

## Fixed

| # | Fix | Verification |
|---|-----|--------------|
| 1 | `CanvasRenderer.invalidateRect()` plus a `ResizeObserver` on the canvas and its parent. `selectTool` also invalidates. | Browser: canvas top moves 192 -> 211 on R; a drag from (100,100) now records `@ (100, 100)`. Before the fix it recorded y=119. Unit tests added. |
| 2 | Panel gets `Dán (Ctrl+V)`, `Áp dụng (Enter)` and `Hủy (Esc)` buttons plus a step line "1. Chọn vùng → 2. Dán ảnh → 3. Áp dụng" with the current step highlighted. Paste is disabled without a selection. Apply and Cancel appear only while a placement is pending. Enter applies. Esc cancels only the preview and keeps the selection; Esc with nothing pending clears the selection. | Browser: Enter commits, Esc keeps the selection (panel back at step 2), a second Esc clears it, and the Apply and Cancel buttons work. Shortcut tests added. The Paste button reads `navigator.clipboard.read()` and re-dispatches a `paste` event into the existing `file-intake` path. That path needs a real clipboard permission, so **it was not browser-tested**. |
| 3 | `selectTool` commits a pending placement and shows the toast "Đã áp dụng ảnh inpaint vào layer." | Browser: pressing V while pending commits the red-magenta pixel and the tool switches. |
| 4 | Lasso feather. `buildFeatherMask` ramps the blend from 0 at the polygon outline to 1 about `r` px inside. Rect feather is unchanged. | Browser: white on black, feather 10, R channel across the outline is `0, 24, 90, 144, 182, 207, 219, 223, 224`, a ramp of about 14 px. The audit measured a 1 px hard cut. Unit tests added. |
| 5 | AI Select edge contours. `traceMaskContours` pads the mask with empty cells before blur and trace, then removes the padding. A fully filled mask now yields the crop rectangle. | Code+unit: a circle touching all 4 edges gives an area ratio within 3% of the real mask. The AI model itself was **not run**. |
| 6 | AI Select race. `_aiToken` is bumped per run and in `clearSelection`. A result is dropped if the selection object, selected layer or pending state changed. `aiAutoSelect` returns `null` for a dropped result and `main.js` shows an info toast. The redundant catch was removed. | Code+unit: `_isAiRunStale` is tested. There was no browser or real-AI run. |
| 7 | Undo and redo now refresh the panel via `inpaint.refreshPanel()` from `onPixelsChanged`. `inpaintHistory` is capped at 30 (`INPAINT_HISTORY_LIMIT`) and consecutive duplicates are skipped. The list is relabelled "Vùng chọn gần đây". | Unit tests for the cap and dedupe. Browser: the undo path ran and produced no errors, but the thumbnail was not inspected. |
| 8 | Committing onto a hidden layer shows a warning toast ("Layer đang bị ẩn..."). The pixels are still applied and undoable. | Code+unit only. |
| 10 | `clearSelection` resets `_isSelecting` and `_startPos`. | Browser: Esc mid-drag then release leaves no selection or panel. Unit test added. |
| 11 | Handle hit threshold is `6 / zoom` canvas px (`placementHitThreshold`), and the grab zone around the box uses the same margin. The router passes `renderer.zoomScale`. | Unit tests. It is 6 px at 100% zoom, as before. Not browser-tested at low zoom. |
| 12 | **No change.** Ctrl+V with no selection creating a new layer is an intended feature (`pasteAsNewLayer`, and the empty-canvas text advertises it). | n/a |
| 13 | All `alert()` calls in the Inpaint panel flow in `main.js` are now `showToast`. The panel labels and tooltips are Vietnamese. `#inpaint-history` scrolls (`max-height: 180px`). I added `.toast-message.warning`. | Browser: with the sidebar scrolled to the end, the Clear button is at y=697 of 900. The sidebar was already scrollable. |
| 15 | `_applyWithFeathering` takes the already-read `beforeData` and returns the written `ImageData`, so the panel reuses it. This saves 2 `getImageData` calls per commit. The blur worker was skipped as instructed. | Code only. |

## Additional fix found during browser testing

Toasts had `pointer-events: auto` and sat over the new Apply and Cancel buttons at the bottom right. A click on the toast committed the placement, so Cancel did not cancel. Toasts are now `pointer-events: none`, and the capture-phase "click outside commits" handler ignores `#inpaint-flow`. After the fix, Cancel was browser-verified.

## Open, not changed (per lead)

- **9**: an AI image with a different aspect is still stretched to the selection size.
- **14**: switching to a non-selection tool still clears the selection.
- **8, alphaLock**: inpaint commit still ignores `alphaLock`.
- Not done: the report's idea of disabling Copy Img, AI Select and Copy Pos while there is no selection. They still show a toast.
- The "click ra ngoài để xác nhận" toast text lives in `file-intake.js`, which I may not edit. It is still accurate.
- The feather slider still lives only in the tool options bar, not in the Inpaint panel.
- Very thin lasso strokes (thinner than about 2x the feather radius) reach a low blend. Set feather to 0 for those.

## Files changed

- `src/inpaint.js`, `src/main.js`, `src/canvas-pointer-router.js`, `src/shortcuts.js`, `src/canvas-renderer.js`, `index.html`, `src/style.css`
- New tests: `tests/inpaint-fixes.test.js`. Appended tests: `tests/canvas-renderer.test.js`, `tests/shortcuts.test.js`.
- Browser scripts are in `/tmp/inpaint-audit/` (`verify.cjs`, `verify2.cjs`).
- No tests were copied into `plans/`.
