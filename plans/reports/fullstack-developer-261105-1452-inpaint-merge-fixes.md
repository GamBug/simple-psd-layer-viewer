# Inpaint / Merge Down fixes (F4, F5, F6, F8, F11)

Date: 2026-11-05. `npm test`: 35 files, 528 tests pass. `npm run build`: passes. Browser-verified in headless Chromium on dev port 5198 (server stopped, port confirmed free). Script: `/tmp/wsr-fix/verify.cjs` (outside the project).

## Fixed

| # | Change | Files | Verification |
|---|--------|-------|--------------|
| F4 | The document-level click-outside rule no longer fires for `#btn-clear-inpaint`, `#btn-shortcuts-help`, anything inside `.modal-overlay`, non-primary buttons, or Space-pan. "Bỏ chọn" now reaches its own click handler (`clearSelection`, which cancels the preview), so it behaves like Ctrl+D. Opening and closing the help dialog changes nothing. | `src/canvas-pointer-router.js` | Browser: Bỏ chọn leaves layers unchanged, canvas stays black, pending false, selection null. Help open and close keep pending true and create no layer. A toolbar click still commits. Unit tests added. |
| F5 | Global Enter ignores focus on `button`, `a[href]`, `summary` and `[role=button]`, so the native activation runs. Enter with no such focus still applies. Escape on a button still cancels. | `src/shortcuts.js` (new export `isNativeEnterTarget`) | Browser: Enter on `#btn-cancel-inpaint` cancels, creates no layer and keeps the selection. Enter without focus applies. Unit tests added. |
| F6 | Decision: Merge Down is not offered when the upper or lower layer is hidden. `mergeDown()` returns null, changes nothing, records no undo step and shows the toast "Không gộp được layer đang ẩn. Hãy bật hiển thị cả hai layer rồi gộp lại." Two visible layers merge exactly as before, in one undo step. Reason: skipping would silently delete hidden content, and baking it would reveal it. `LayerManager` gets a `notify` property (default `showToast`, no-op without `#toast-container`), the same pattern as `InpaintManager`. | `src/layer-manager.js` | Browser: with a hidden red Top over black, Merge leaves the layers unchanged, the canvas pixel stays black, the toast appears and the undo count is unchanged. When visible, it merges to red with one added undo step. Unit tests added (upper hidden, lower hidden, both hidden, visible case). |
| F8 | `refreshPanel()` (called by `main.js` after every undo/redo) cancels a pending placement whose target layer no longer exists. It keeps the selection, refreshes the thumbnail and toasts "Layer đích đã bị xóa nên ảnh đã dán bị hủy." `commitPendingPlacement()` uses the same helper for its missing-layer branch. `commitPlacement()` in the router also calls `updateInpaintPanel()` when a refused commit leaves nothing pending. | `src/inpaint.js`, `src/canvas-pointer-router.js` | Browser: after Ctrl+Z removed the target, pending false, Apply/Cancel hidden, panel back to step 2, selection kept, toast shown. Unit tests added, including undo of a creation, redo of a deletion, and an unrelated undo that leaves the placement alone. |
| F11 | `MaskCompositor` gained `resolveRegion(layer, x, y, w, h)` (a w*h scratch instead of a document-sized one; unmasked layers return their own canvas with an offset) and `release()`. `_compositeRegion` now uses one reused region canvas plus one region compositor. `clearSelection()` releases both. Draw order, alpha, blend and mask math are unchanged, so pixels are the same. | `src/layer-mask.js`, `src/inpaint.js` | Browser (1200x900 doc with a mask): the first selection creates two 150x100 canvases, further refreshes create none, the panel pixel is correct, and the region canvas is null after Ctrl+D. Unit tests assert region-sized canvases, reuse, release, and the exact drawImage sequence and arguments. |

Existing tests touched: `tests/inpaint-fixes.test.js` (the refreshPanel test now gives its pending placement a real layer id, since an id-less pending placement now counts as orphaned) and a comment in `tests/inpaint-composite-panel.test.js`. New or extended tests: `canvas-pointer-router`, `shortcuts`, `layer-manager`, `layer-mask`, and the new `inpaint-pending-lifecycle.test.js`. The jsdom canvas mock cannot compare pixels, so the "same pixel behavior" claim rests on the draw-sequence assertions plus the browser check, not a pixel diff.

## Open items

- `main.js` (not edited by me, suggestions only):
  - `btn-merge` handler: call `inpaint.clearSelection()` and `updateInpaintPanel()` only when `mergeDown()` returned a layer. A refused merge currently still clears the selection and any pending preview.
  - The Bỏ chọn tooltip says "(Esc)", but Esc only cancels the preview when one is pending. Optional wording tweak.
- Merge Down onto a hidden layer is now refused. If the product prefers Photoshop-style discard of hidden content, that is a policy change in `mergeDown()` only.
- F7 (Merge Down with a non-normal blend below) is untouched, as instructed. The new hidden check runs first and does not change the F7 behavior.
- F3, F7, F10 were not touched.
- The other agent's new "unsaved changes" confirm on New Project made my script's repeated `newProject` calls dismiss silently. I worked around it by relaunching the browser per scenario. No impact on the code.
- `dist/` was rebuilt by `npm run build`.

Status: DONE
Summary: F4, F5, F6, F8 and F11 are fixed with tests, and all but F4's tooltip wording are browser-verified. `npm test` (528) and `npm run build` pass.
Concerns/Blockers: Only `main.js` follow-up is the merge-button handler clearing the selection on a refused merge (see Open items).
