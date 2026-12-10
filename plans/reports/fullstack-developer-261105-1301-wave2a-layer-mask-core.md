# Wave 2a: layer mask core

Result: non-destructive raster layer masks work end to end (data model, manager API, renderer, painting hook, undo/redo, PSD round trip, memory accounting). `npm test`: 26 files, 314 tests pass (217 before). `npm run build` passes. No new dependencies. `src/inpaint.js`, `src/style.css`, `index.html` untouched.

## Design decisions

1. **Representation: alpha = reveal.** `layer.mask = { canvas, enabled, linked } | null`. The mask canvas is document-sized; the alpha channel is the reveal amount (255 visible, 0 hidden, between = partial), RGB is white by convention. Reason: the renderer applies it with one `destination-in` draw, with no luminance conversion per frame. Layers without a mask have `mask: null` and take the old code path unchanged.
2. **Painting a mask without losing "set" semantics.** One paint op = `destination-out` of the covered amount, then `lighter` of `level * coverage`. This is exactly `a' = a*(1-c) + level*c`. Level = luminance of the brush color (Rec.709 weights), so white reveals, black hides, gray is partial and repeated gray strokes stay at that gray instead of drifting to white. Eraser on a mask = level 0 (hide). Verified in real Chromium (see below).
3. **History ownership.** `LayerManager.history` (optional; `main.js` sets it to the shared `HistoryManager`) lets `addMask / removeMask / toggleMaskEnabled / toggleMaskLinked` record their own undo entries, so every caller (UI, shortcuts, tests) gets undo for free. Without a history nothing is recorded.
4. **Undo entry kinds** (all keyed by `layerId`, undo applies an entry and stores its inverse for redo):
   - pixel edits: `{ type, layerId, target: 'layer'|'mask', x,y,w,h, imageData }`. Missing `target` means `'layer'`. Draw strokes and gradient now write `target` explicitly.
   - `{ type: 'mask-state', layerId, mask, imageData? }`: swaps the whole mask object (null = no mask) by reference, no canvas copy. `imageData` is the full layer pixels, used only by "remove with apply".
   - `{ type: 'mask-flags', layerId, enabled, linked }`.
   - resize snapshots now also carry `maskCanvas` per layer (no producer exists in `src/` yet; handled for forward compatibility).
   - `isEntryApplicable`: all mask entries need the layer; `target:'mask'` and `mask-flags` also need `layer.mask`; `mask-state` applies to any existing layer.
5. **Duplicate / merge rules.**
   - `duplicateLayer` clones the mask into a new canvas and keeps `enabled` and `linked`.
   - `mergeDown` draws BOTH layers through their enabled masks (this goes beyond "bake the upper mask": baking only the upper would make the lower layer's hidden pixels reappear). The merged layer has `mask: null`. Disabled masks are discarded because they were not visible.
   - `removeMask(id, { apply: true })` bakes an enabled mask into the layer (`destination-in`), ignoring alpha lock (explicit command). A disabled mask is discarded without changing pixels in both modes (what you see is what you get).
6. **Edit target.** `layerManager.editTarget` stores the preference; `getEditTarget()` returns the effective value, `'mask'` only if the selected layer has a mask. `addMask` switches to `'mask'` and `removeMask` back to `'layer'` only when that layer is selected. Undoing an add makes the effective target fall back to `'layer'` automatically.
7. **Exports.** Composite export (`getExportCanvas`, both scopes) and `exportLayerPng` apply enabled masks (WYSIWYG); the PSD file keeps layer pixels raw and stores the mask in the `mask` field (non-destructive).

## API summary for step 2b

- `layerManager.addMask(layerId, { fill: 'reveal'|'hide', fromSelection: {x,y,w,h,data} })` returns the mask, or `null` if the layer is missing or already masked. Throws `TypeError` on a bad `fill` or malformed bitmap. `fromSelection` uses the `selection-mask-ops` bitmap format (cells non-zero = revealed, rest hidden); it is binary, so a feathered selection is not represented.
- `layerManager.removeMask(layerId, { apply })` returns boolean. `toggleMaskEnabled(id)`, `toggleMaskLinked(id)` return boolean.
- `layerManager.getMask(id)`, `getEditTarget()`, `setEditTarget('layer'|'mask')`.
- `layerManager.addLayer(..., alphaLock, mask)` accepts a mask (used by PSD import).
- `src/layer-mask.js` exports pure helpers: `hasActiveMask`, `createMaskCanvas`, `cloneMask`, `MaskCompositor`, `bakeMaskIntoLayer`, `maskLevelFromRgb`, `paintMaskDot/Line`, `alphaMaskToPsdPixels`, `maskCanvasFromPsd`, `maskCanvasBytes`. A thumbnail for the panel needs alpha-to-gray conversion; no helper exists yet (2b).
- `DrawTools`: brush and eraser paint the mask when `getEditTarget() === 'mask'`; smudge and gradient are deliberate no-ops in that state (they would otherwise edit layer pixels while the user thinks they edit the mask). Stroke ROI entries carry `target: 'mask'`.
- The renderer owns one reusable `MaskCompositor` scratch canvas, allocated only when a masked layer is first drawn.

## PSD round trip (ag-psd 31.0.2, checked against the published source)

- Write: `layer.mask = { top:0, left:0, right:W, bottom:H, defaultColor:0, disabled: !enabled, imageData }`. ag-psd writes the red channel of `imageData` as the mask channel, so alpha is copied to R,G,B.
- Read: ag-psd returns the mask as gray with alpha 255; the importer copies R to alpha, places the rectangle at `left/top` (plus the layer origin if `positionRelativeToLayer`), and fills the rest of the document with `defaultColor`. A mask with no pixel data becomes a uniform `defaultColor` mask.
- `disabled` maps to `enabled`. Test: real `writePsd` then real `readPsd` (`useImageData`) returns identical values for a 12-value alpha pattern (0, 1, 33, 254, 255 ...), bounds, and the `disabled` flag; those values then go through `importPsd` into an imported mask.
- **Lost / not handled** (documented in code and here): `linked` has no PSD field (imports are linked); `userMaskDensity` and `userMaskFeather` are ignored on import; vector masks, `realMask` and group masks are ignored (groups are flattened already); no tight-bounds optimisation on export (always a full document rectangle). The `positionRelativeToLayer` offset follows the field's name and ag-psd's docs; it is not verified against a Photoshop-authored file.
- Import memory budget: each masked layer counts one extra document-sized canvas (`assertImportMemoryBudget(layers, w, h, max, maskCount)`; message reads "N layers and M masks at WxH"). Message for mask-less imports is unchanged. History accounting adds `w*h*4` for any entry holding a detached mask canvas or a resize snapshot mask canvas.

## Verified vs not

Verified by test (vitest + canvas mock, which does not rasterize, so pixel tests are call-order or typed-array assertions): data model, manager API, history entries and memory estimates, undo/redo of add/remove/apply/toggle/ROI/resize, renderer scratch use and skip rules (mask-less layers still draw `layer.canvas` directly, scratch never allocated), draw-tool routing and ROI entries, PSD round trip with real ag-psd, import budget.

Verified once in real headless Chromium (throwaway page serving a copy of `layer-mask.js`, since deleted): alpha 0..255 survives `putImageData`/`getImageData` for all 256 values; hide/gray/reveal dabs give 0 / 128 / 255 and a repeated gray dab stays 128; soft dab gives 0 at the center and partial alpha at the edge; `MaskCompositor` hides the masked pixel while the layer canvas stays untouched and keeps the color; `bakeMaskIntoLayer` zeroes alpha as expected. Not verified: pointer-driven painting in the full app, visual overlay, large-document performance (each masked layer costs two document-sized `drawImage` calls per frame; dirty-rect is Wave 3).

## Open items

1. **Linked masks do not follow the layer.** `MoveTool` (not in my edit list) transforms layer pixels only, so a moved or rotated layer slides against its mask, i.e. every mask behaves as unlinked. Needs a decision in 2b: move the mask with the layer when `linked`, or block the move.
2. **Eyedropper and inpaint ignore masks** (`eyedropper.js` composites raw layer canvases; `inpaint.js` reads `layer.canvas` for the selection source). Not in my edit list; small follow-ups.
3. **Pre-existing redo gap, not changed:** `redo()` applies the entry but never pushes it back onto the undo stack, so undo, redo, undo does not undo the redone step. Mask entries inherit this. Fix is small (apply returns the inverse already; add a `pushUndoKeepRedo` to `HistoryManager`) but changes behavior for all edits, so I left it for a decision.
4. Mask-aware thumbnails, UI for add/apply/toggle/link, mask-view overlay (Alt+click), invert/hide-selection variants, and smudge/gradient on masks are 2b.
5. Mask canvases are 4 bytes per pixel (a 4000x3000 mask is 48 MB, plus the same again in the duplicate). An 8-bit-only store would cut this but would give up the single-draw composite.

Status: DONE_WITH_CONCERNS
Summary: Raster layer masks are implemented across layer manager, renderer, draw tools, history/undo, and PSD import/export, with 97 new tests (314 total passing) and a passing build; paint and composite semantics were also checked in real Chromium.
Concerns/Blockers: Linked masks do not follow layer moves (MoveTool not in scope), eyedropper/inpaint ignore masks, and a pre-existing redo-does-not-re-push-undo bug is left unchanged; all are listed above for 2b or a follow-up decision.
