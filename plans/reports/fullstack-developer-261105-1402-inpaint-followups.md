# Inpaint follow-ups (2026-11-05)

`npm test`: 29 files, 357 tests pass (22 new, in `tests/inpaint-composite-panel.test.js`; one assertion rewritten in `tests/inpaint-layer.test.js`). `npm run build` passes. Browser-verified in headless Chromium on port 5198 (5199 was held by the other agent's server and left untouched); my server is stopped and 5198 is confirmed free.

## 1. Copy ảnh and the panel thumbnail show the composite (done)

- `src/inpaint.js`: the panel is now drawn by a new `_paintPanel(referenceLayer)` from `_compositeRegion(x, y, w, h)`. That method draws every visible layer with opacity > 0, bottom to top, with its opacity and blend mode, through `MaskCompositor.resolve(layer)` from `layer-mask.js`. This is the same draw the renderer, the exporter and merge-down use, so enabled masks apply and disabled ones are ignored. Only the selection bbox is read from each layer (`drawImage(src, x, y, w, h, 0, 0, w, h)`), and the rect/polygon/raster-mask clipping is unchanged.
- `_extractToPanel` is now `_paintPanel` plus `isActive` plus the recent-selections record, so selection, refine, revisit and undo/redo refresh all use the composite.
- `_finishCommit` repaints the panel from the composite instead of putting the patch ImageData. This applies to both the layer and the destructive commit. As a result `buildPatchLayerImages` no longer returns `shown` (it had no other user) and the old `panelImage` parameter is gone.
- `copyToClipboard` repaints from the composite right before writing, so a layer hidden, a mask toggled or an opacity changed after the thumbnail was drawn is reflected in the copy. It still needs an active selection.
- One behaviour change to be aware of: with the selected layer hidden, the thumbnail now shows the other visible layers, not the hidden layer's raw pixels (that is "what the user sees").
- The composite scratch canvases are created per call and released; nothing new is held in memory. The renderer's private scratch is not touched.

## 2. Second Áp dụng with an Inpaint layer selected (already correct; cap text improved)

- Behavior was already right. A selection inside the previous patch box, committed while `Inpaint 1` is selected, creates `Inpaint 2` directly above it, selects it, and records one undo step whose undo reselects `Inpaint 1`. Names come from `nextInpaintLayerName` (highest + 1), so removing a middle layer never reuses a name. No code change was needed there; tests now pin it.
- Cap math checked: `estimateLayerStackBytes` counts one canvas per layer plus one per mask, all document-sized (layers and masks are document-sized by contract), and the check adds `estimateRgbaBytes(2, w, h)` for the new layer and its mask. With stacked layers at 5000x5000 (100 MB per canvas): 2 base layers, then Inpaint 1..4 are allowed (the fourth lands exactly on 1.00 GB, which is allowed since the test is `>`), and the fifth is refused at 1.20 GB. The test asserts this stepwise.
- The memory warning now includes the running count: "Không thể tạo thêm layer Inpaint (đang có N layer Inpaint): cần khoảng X GB bộ nhớ layer (giới hạn 1.00 GB). ..." via a new `countInpaintLayers`, which counts only generated `Inpaint N` names. The fallback to a destructive commit is unchanged.
- The estimate does not count layers detached on the redo stack; those are charged to the history estimate instead.

## 3. Semi-transparent patch: no exact fix exists, documented only

The destructive commit computes a premultiplied lerp, `orig*(1-b) + patch*pa*b`, so where the patch is transparent (pa = 0) and b = 1 it erases the original. A layer plus mask composites with source-over, `below*(1-pa*b) + patch*pa*b`, which can only add coverage, never erase what is below. The two agree exactly when the patch is opaque. When it is not, they differ by `below*(b - pa*b)`. Folding the patch alpha into the mask (`m = pa*b`, opaque patch) does not close the gap (the erase term is still missing), and it would break the contract that mask alpha equals the shared feather, which the edge ramp verification and tests rely on. So I did not implement anything.

In practice the difference does not arise for the normal flow: pasted AI images are opaque, and the alpha that selection clipping zeroes sits where b = 0. A test now pins the opaque case: `_applyWithFeathering` and the layer-over-backdrop formula agree within one level.

## 4. Chromium verification (`/tmp/inpaint-followup/verify-composite.cjs`)

800x600 red background, selection (200,200)-(400,350), feather 10, blue patch, option ON. The system clipboard was replaced in the page by a stub that decodes the PNG blob.

| Check | Result |
|-------|--------|
| After commit | Layers `*Inpaint 1`, `Background (test)` |
| Thumbnail | 200x150. Corner pixel (255,0,0) (patch hidden by mask), edge pixel (127,0,128) (feather blend), center (0,0,255). Old behavior would have shown pure blue at the corner. |
| Thumbnail vs main canvas | Max channel difference 13 inside the box, excluding a 4 px border. The main canvas carries the selection outline and an 8% tint, which account for it (the pre-paste baseline shows 20). |
| Copy ảnh | Same size and same sampled pixels as the thumbnail (exact match). |
| Background hidden, then Copy ảnh | Corner (0,0,0,0), center (0,0,255,255): the copy follows visibility. |
| Undo | Layers back to `*Background (test)`; thumbnail back to plain red. |
| Page errors | None. |

## Files

- `src/inpaint.js`: `_paintPanel`, `_compositeRegion`, `countInpaintLayers`, cap warning text, `copyToClipboard` refresh, `_finishCommit` and `buildPatchLayerImages` simplification.
- `tests/inpaint-composite-panel.test.js` (new), `tests/inpaint-layer.test.js` (one test updated). No tests copied into `plans/`.
- No change to `selection-mask-ops.js`, `index.html`, `style.css` or `main.js`.
- Script: `/tmp/inpaint-followup/verify-composite.cjs`.

## Not covered / open

- The thumbnail does not refresh live when visibility, opacity or mask changes (only on selection, refine, revisit, undo/redo and Copy ảnh). Copy is always fresh; a live thumbnail would need a hook in the layers-panel/mask files that I may not edit.
- Pixel-level composite correctness is verified only in Chromium; the jsdom canvas mock cannot composite, so unit tests assert the draw calls (order, rects, alpha, blend mode, mask scratch).
- Linked masks still do not follow layer moves (unchanged, from 2a).

Status: DONE
Summary: Copy ảnh and the panel thumbnail now use the visible-layers-through-masks composite of the selection box (Chromium-verified), the second-commit and cap math were already correct and now report the running Inpaint count and have tests, and the semi-transparent patch mismatch has no exact fix (documented). 357 tests and the build pass.
Concerns/Blockers: The panel thumbnail only refreshes on selection, refine, revisit, undo/redo and Copy (a live refresh on visibility or mask edits would need changes in files outside my ownership).
