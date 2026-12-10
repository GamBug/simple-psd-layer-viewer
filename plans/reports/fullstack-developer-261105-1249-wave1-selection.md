# Wave 1: selection refinement (2026-11-05)

`npm test`: 20 files, 217 tests pass (this work adds 2 files and 66 tests). `npm run build`: passes. Browser checks used headless Chromium on port 5199; the dev server was stopped and the port confirmed free.

## Done

New group "Tinh chỉnh vùng chọn" in the Inpaint panel, between the Paste/Apply row and the action buttons.

| Item | Behavior | Verification |
|------|----------|--------------|
| Mở rộng / Thu hẹp | Pixel input `#refine-px`, default 8, clamped to 1-200 (empty falls back to 8, 9999 becomes 200). Round (Euclidean) growth and shrink. | Browser: rect 200x150 at (200,200) expanded by 20 gives 240x190 at (180,180); contract by 10 gives 220x170 at (190,190). Unit tests compare against a brute-force reference. |
| Đảo ngược | Selects everything the selection does not. The selection may have a hole. | Browser: an inverted rect shows the black hole, and a pasted red image fills everything outside it while the hole stays black. Unit: invert twice returns the original mask. |
| Làm mềm viền | Panel slider `#panel-feather-radius` (0-30) kept in sync both ways with the options-bar slider `#feather-radius`; both drive `inpaint.featherRadius`. | Browser: ArrowRight on the panel slider moves the toolbar slider, and setting the toolbar slider updates the panel. This closes the open item from the last audit. |
| Xem dạng mask | Checkbox `#toggle-mask-view`. A red translucent overlay of the real blend strength (the same function the commit uses), so the soft edge is visible. Off by default; marching ants stay either way. | Browser: overlay red channel ramps `28, 73, 106, 124, 129` toward the hole edge at feather 12, and goes away when unchecked. |
| Empty results | Contract or invert that leaves nothing (or under 4 px) keeps the selection and shows a warning toast. | Browser: contract 200 showed the toast and did not add a history entry. |

State rules:
- The group is a `<fieldset>`, disabled while there is no selection. While a placement is pending the three operation buttons, the pixel input and the mask toggle are disabled. The feather slider stays usable while pending because it only changes the blend applied on commit (browser-verified: feather changed during pending, placement stayed pending).
- Clicks on the group never count as "click outside to commit". A `window` capture listener stops them before the router's document handler. Browser-verified: clicking the disabled group leaves the placement pending.
- Buttons are 32 px high, have `aria-label`s and Vietnamese titles. Keyboard: Tab from the pixel input reaches Mở rộng and Enter activates it. Number fields are already exempt from global shortcuts.

## Design decisions

- **Selection model.** A selection may now carry `mask` (a `Uint8Array`, w*h, relative to its bounding box). Rect and polygon selections are unchanged. Operations rasterize the current selection to a mask, run the operation, and store the tight result as a mask selection with `polygon: null`. I did not convert results back to a polygon: an inverted selection has a hole and a polygon cannot represent that.
- **Pure math** is in `src/selection-mask-ops.js`: exact Euclidean distance transform (two separable linear passes, cost independent of radius), `dilateMask`, `erodeMask`, `invertMask`, `trimMask` (bbox recompute), `rasterizePolygon` (non-zero winding), nearest-neighbor `scaleMaskNearest`, run-length `encodeMaskRle`/`decodeMaskRle`, and `traceMaskOutlines` (exact pixel-edge loops, including holes). Unit test: a 2000x1500 mask is dilated and eroded by 150 px in well under the 5 s limit.
- **Canvas border.** Contract does not erode from the canvas edge (a selection touching an edge keeps that edge), like Photoshop with "apply effect at canvas bounds" off. Expand is clipped to the canvas.
- **Undo.** Selections are not in the pixel undo stack, so I added no undo entries. Each refinement result is recorded in the existing bounded "Vùng chọn gần đây" list (cap 30, duplicates skipped), so the previous shape can be restored from it. Browser: Ctrl+Z after committing onto an inverted selection restored pixels and refreshed the panel, with no errors. Raster selections are stored in that list run-length encoded, so 30 entries stay small.
- **Commit and blend.** `blendMaskFor` is now the single source for the feather ramp, used by `_applyWithFeathering` and the mask-view overlay. Rect and polygon output is the same as before; all pre-existing tests pass unchanged. Browser: lasso, expand 20, feather 10, white commit gives an R ramp `0, 105, 197, 231, 235` across the expanded edge, and nothing outside it changes.
- **Pending placement with a mask.** The pasted image is clipped by alpha at paste time, so the preview moves and scales together with its mask. The mask is scaled to the placed size on commit.
- **Copy/Paste position (cross-project).** A raster selection travels as run-length data (`maskRle`) in the copied region, so it is not silently reduced to its bounding box. Malformed data falls back to the bounding box. Browser: invert, copy position, clear, paste position restores an 800x600 selection.

## Files

- New: `src/selection-mask-ops.js`, `tests/selection-mask-ops.test.js` (39 tests), `tests/inpaint-selection-refine.test.js` (28 tests).
- Changed: `src/inpaint.js`, `src/main.js`, `src/style.css` (`#inpaint-refine` rules only), `index.html` (Inpaint panel only).
- **Outside the list you gave me: `src/canvas-renderer.js`.** Raster selections need an outline with holes and the overlay needs a draw call, and the renderer is the only place that can draw them. The edit is additive: two new properties (`selectionMask`, `selectionOverlay`) and two draw blocks; nothing existing changed. It is not in the do-not-touch list and no other wave agent was named for it, but please check it does not collide with another agent's changes.
- No tests were copied into `plans/`.

## Open items and limits

- **Not browser-tested:** the real system clipboard paths (Dán button uses `navigator.clipboard.read()`, unchanged). The AI Select model was not run; AI Select on a raster selection uses its bounding box and replaces the selection with a polygon, as before.
- **Overlay cost.** The mask-view overlay is rebuilt when the feather value or selection changes. On a very large selection (for example inverted on a multi-megapixel image) dragging the slider with mask view on may be sluggish; there is no throttle. I did not measure it on a large image.
- **Tool switch.** Switching to a non-selection tool still clears the selection (open item 14 from the last report, unchanged).
- **Mask edge on commit.** Raster selections are hard-edged (binary) before feathering; polygon selections keep canvas anti-aliasing. With feather 0 an expanded or inverted selection has a pixel-stepped edge.
- **Expanded rect.** Expanding a rect gives rounded corners (disc growth), same as Photoshop. Contracting a rect keeps it a plain box.
- Scripts used: `/tmp/inpaint-audit/verify-sel.cjs`, `verify-sel2.cjs`.

## Unresolved questions

- Should "Làm mềm viền" also have an explicit apply button that bakes the feather into the stored selection (Photoshop style)? I kept it as the existing commit-time blend plus a live mask-view preview, as the brief said to reuse the existing value.
