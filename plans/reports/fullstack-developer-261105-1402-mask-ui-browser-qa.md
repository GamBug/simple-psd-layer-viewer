# Mask UI browser QA (2026-11-05)

Result: the previously unreviewed mask UI works in real Chromium for every scenario asked. Four real defects were found and fixed (two layout, one keyboard focus, one performance). `npm test` passes (30 files, 368 tests; the count includes tests a concurrent agent added elsewhere) and `npm run build` passes. The dev server on port 5199 was stopped and the port confirmed free.

Method: puppeteer-core with the installed Chromium (`--headless=new --use-angle=gl-egl`), Vite on 5199. A request interceptor appends `window.__qa = { layerManager, history, ... }` to the served `main.js` (QA only, nothing in the repo) so layer and mask canvases could be read directly. Pixel assertions read the real main canvas, layer canvases and mask canvases. Scripts and screenshots are in `/tmp/mask-qa/` (outside the repo).

## Scenario results

| # | Scenario | Result | Evidence |
|---|----------|--------|----------|
| a | Add reveal-all mask; add "Từ vùng chọn" from a rect selection; from an inverted selection | pass | Mask alpha inside selection 255 / outside 0; inverted: hole 0, outside 255. "Từ vùng chọn" appears only while a selection exists. `a2-mask-added.png`, `a4-from-selection.png`, `a5-inverted-sel-mask.png` |
| b | Layer thumb vs mask thumb switches edit target; "Đang sửa mask" indicator; aria-pressed | fixed | Target, aria-pressed and click-from-another-row all correct. Defect: the indicator lived in the tool options bar, which is hidden for Move/Color, so it never showed with those tools. Fixed (CSS). `j-1024x640-move-tool.png` |
| b2 | Smudge/gradient with mask target | pass | Buttons greyed, click/hotkey toast "không dùng được khi đang sửa mask"; with smudge/gradient active, clicking a mask thumb switches to Brush with a toast. `c3-smudge-blocked.png` |
| c | Brush black/white/gray and eraser on mask | pass | Layer pixels unchanged (255,0,0,255); mask 0 / 255 / alpha 128 for gray / eraser hides; composite changes accordingly; also with alpha lock on and at 150% zoom. `c1-black-stroke.png`, `c2-after-strokes.png` |
| c2 | Painting a hidden layer's mask | open (pre-existing behaviour) | Draw tools return silently for a hidden layer, same as layer painting; no feedback. Not changed. |
| d | Enable/disable via button and Shift+click mask thumb; Alt+click and checkbox mask view | pass | Composite flips; aria-pressed and thumb "mask-off" class follow; Apply disabled for a disabled mask; red tint appears and updates live while painting. `d1-disabled.png`, `d2-maskview.png`, `k1-view-live.png` |
| e | Linked vs unlinked move; scale; rotate; undo | pass | Linked: mask follows (hidden half stays hidden after +100 px); unlinked: mask stays; scale handle and 90 degree rotation carry the mask; undo restores both. `e1`, `e2`, `e3-scaled.png`, `e4-rotated.png` |
| f | Áp dụng bakes, Xóa removes, one undo step each, undo-redo-undo | pass | Apply: layer alpha 0 where hidden, mask null, 1 history entry; Remove: 1 entry. A 12-step chain (add, stroke, disable, enable, unlink, move, link, move, apply, layer stroke, add, stroke, remove) was undone fully, redone fully and undone again, comparing a canvas hash plus mask flags at every step: 0 mismatches. `f1-applied.png` |
| g | Duplicate masked layer, merge down, delete | pass | Duplicate gets an independent mask copy (same pixels, flags kept); merge bakes both masks and leaves `mask: null`; delete of a masked layer hides controls and indicator and resets target. Merge, duplicate and delete are not undoable in this app (pre-existing, not mask related). `g1-duplicate.png` |
| h | Inpaint with "Giữ chỉnh sửa được" ON, then edit its mask | pass | Creates "Inpaint 1" with mask; mask thumb click, black stroke hides the patch where painted, white restores, 3 undo and redo behave. `h1-inpaint-layer.png`, `h2-inpaint-mask-edited.png` |
| i | PSD export, re-import | pass | Real `exportPsd` then the `#file-input` import path: mask alpha (0, 128, 255), enabled flag, hidden layer and composite pixels identical before and after. Known loss: `linked` is not stored in PSD (imports are linked). |
| j | Layout 1280x720 and 1024x640, contrast, Tab | fixed | At 1024x640 the mask edit row wrapped to two rows (70 px) and the Layers panel content overflowed its 440 px box by 13 px; now one row (32 px), no overflow. No horizontal scroll or clipped controls at either size; options bar fits. Contrast: pill 7.1, hint 5.8, buttons 15.7, "Xem mask" 6.2, selected name 7.6. Tab order reaches Áp dụng, Xóa, eye, link, Xem mask, then the row buttons. `j-1280x720-mask-edit.png`, `j-1024x640-mask-edit.png`, `j-1024x640-focus.png` |
| j2 | Keyboard activation of row buttons | fixed | Enter/Space on a layer thumb, mask thumb or eye rebuilt the list and dropped focus to BODY. Fixed by restoring focus after rebuild. |
| x | Eyedropper through mask; composite/layer PNG export; Save As preview | pass | Eyedropper on a hidden area returns the background colour, on a visible area the layer colour; `getExportCanvas` and `exportLayerPng` honour the mask; Save As preview shows no red tint when mask view is on. |
| y | Large document | pass | 3000x2000 with a masked layer: about 15 ms per frame, a 60-move stroke takes about 1.5 s. |

## Defects fixed

1. **Mask indicator invisible with Move/Color tools** (`src/style.css`): the options bar now also displays when `#mask-edit-indicator` is visible. Side effect, accepted: the canvas shifts down about 19 px when a mask is added or removed while Move is active (same shift selecting Brush already causes); pointer mapping was checked after the shift.
2. **Mask edit row wrapped at 1024 px** (`src/style.css`, `.mask-row` and `.mask-view-check`): tighter gap/padding and 30 px icon buttons so apply, remove, enable, link and "Xem mask" fit on one line. This restores the layer list height and removes the 13 px panel overflow.
3. **Keyboard focus lost after activating a layer row button** (`src/layers-panel.js`): `update()` now remembers the focused row button (layer id, class, nth) and refocuses the rebuilt one. Applies to the new thumb buttons and also to the existing eye/lock/order buttons. Tests added in `tests/layers-panel.test.js` (3).
4. **Selection bitmap rasterized on every UI sync** (`src/mask-controls.js`, `src/main.js`): `sync()` ran on every layer change (for example each opacity slider tick) and built a full selection bitmap just to show or hide a button. A cheap `hasSelection` check is now used for visibility; the bitmap is built only on click. New `tests/mask-controls.test.js` (8 tests; the module had none).

## Not changed, for the lead to decide

- Painting on a hidden layer (layer or mask) does nothing and says nothing (pre-existing).
- The Save As note still says PSD keeps "layers, opacity, visibility"; it does not mention masks (`index.html`, save modal region, outside this task's regions).
- `linked` is not stored in PSD, so an unlinked mask comes back linked.
- Brush colour is shared: after the white/black mask swatches the layer brush stays at that colour.

## Could not verify

- A Photoshop-authored PSD with a layer mask (only the app's own export was round-tripped); the `positionRelativeToLayer` offset remains unverified.
- Real mouse hover/focus behaviour in a headed browser, touch/pen input, other browsers (Firefox, Safari), and viewports under 1024 px.
- Alt+click on the mask thumb in a desktop environment where the window manager grabs Alt+click.
- The real Save As download and file picker (only `exportPsd` and the modal preview were exercised).
- Memory behaviour with many masked layers on very large documents.
- Screen-reader announcements (only DOM attributes and focus order were checked).

Status: DONE_WITH_CONCERNS
Summary: All ten scenarios were driven in real Chromium and the mask UI works; four defects (indicator hidden with Move/Color, two-row mask controls at 1024 px, focus lost after keyboard activation, per-sync selection rasterization) were fixed with tests. `npm test` (368) and `npm run build` pass and the dev server is stopped.
Concerns/Blockers: Painting on a hidden layer still fails silently (pre-existing); PSD does not store the link flag; Photoshop-authored masks and non-Chromium browsers were not verified.
