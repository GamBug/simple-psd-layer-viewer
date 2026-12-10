# Structural undo (2026-11-05)

Result: add layer, delete, merge down, duplicate, reorder (buttons and drag), rename, visibility, alpha lock, blend mode and opacity are each one undo step, and undo -> redo -> undo works for all of them. `npm test` passes (32 files, 445 tests; 37 new in `tests/structural-undo.test.js`) and `npm run build` passes. Verified in real headless Chromium with pixel hashes (90/90 checks). The dev server on port 5199 was stopped and the port confirmed free.

## Design

Entry kinds (all additive, in `src/undo-redo.js` and documented in `src/history.js`):

| Operation | Entry | Notes |
|-----------|-------|-------|
| add layer, duplicate | `layer-state` (existing) with `layer: null` | Undo removes the new layer and selects the previous layer (add) or the source (duplicate). |
| delete | `layer-state` with the detached layer object | Same index, same mask object, layer selected again. |
| merge down | new `layer-replace` `{ removeIds, insert, index, selectId }` | Undo removes the merged layer and re-inserts the original lower and upper layers (the same objects, so earlier pixel and mask entries for them apply again) and selects the upper one. The inverse swaps the two lists. |
| reorder | new `layer-order` `{ layerId, index }` | Self-inverse: stores the old index. |
| name, visible, opacity, blendMode, alphaLock | new `layer-props` `{ layerId, props }` | `props` holds the previous values and is swapped on apply. Unchanged values record nothing. |

Where recording happens (`src/layer-manager.js`): the public user-facing methods record (`addTransparentLayer`, `duplicateLayer`, `mergeDown`, `renameLayer`, `setLayerOpacity`, `setLayerBlendMode`, `toggleVisibility`, `toggleAlphaLock`, `moveLayerUp/Down`, and new `deleteLayer`). The raw `removeLayer` stays unrecorded because undo/redo and internal flows use it. `reorderLayer(from, to, { record })` records only when asked: the Inpaint commit also calls it and pushes its own entry, and the drag handler in `layers-panel.js` passes `record: true`. The undo/redo appliers write layer fields directly and never call the recording methods, so undoing cannot create history.

Opacity coalescing: `setLayerOpacity` folds slider ticks into one entry while the open entry is still the newest undo entry for the same layer. `main.js` ends the gesture on the slider's `change` event (`endPropGesture`). Any other history push, an undo, or a different layer starts a new step, so a stale gesture can never swallow a later edit.

Memory (`src/history.js`): `_estimateEntrySize` counts every detached layer an entry holds (`entry.layer` and each layer in `entry.insert`, canvas plus mask). A delete entry costs layer + mask bytes, a merge entry costs both originals, and the live merged layer is not counted. The bytes move with the entry between the undo and redo stacks (merge: 2 layers on the undo stack, 1 on redo after undo). Eviction is the existing oldest-first loop: an evicted entry only drops its references (no id lookups can dangle), the newest entry is kept even when it alone exceeds 500 MB, and the count limit still holds because opacity ticks are coalesced. Tests check byte totals after eviction and after a full undo/redo of what is left.

Applicability (`isEntryApplicable`): `layer-replace` needs every layer it removes and none it inserts; `layer-state` keeps its presence check; `layer-order` and `layer-props` need the layer. A non-applicable entry is dropped by `popUndoWhere`/`popRedoWhere` and the next applicable one is applied, so a stale entry never eats a Ctrl+Z.

Small related changes: `mergeDown` now clears `maskViewLayerId` when the viewed layer is merged (it used to leave a dangling id); undo/redo of the new kinds call a new public `layerManager.notifyChange()` so the opacity slider, blend select, panel and mask UI re-sync (the guard keeps mock layer managers in old tests working).

## Files

- `src/layer-manager.js`, `src/undo-redo.js`, `src/history.js`: as above.
- `src/layers-panel.js`: drag reorder passes `{ record: true }` (one line).
- `src/main.js` (re-read before editing): `deleteSelectedLayer` calls `deleteLayer`; the opacity slider `change` listener ends the gesture.
- Tests: new `tests/structural-undo.test.js` (each op, undo/redo/undo cycles, selection, mask kept, mask-view, coalescing, eviction by bytes and by count, exact accounting, mixed paint/delete/undo/undo, stale-entry skipping, notification). Edited `tests/layers-panel.test.js` (reorder call now has the record option) and the setup of `tests/layer-manager-mask.test.js`, `tests/undo-redo-mask.test.js`, `tests/undo-redo-cycle.test.js` (they build their layer with a history attached, which is now itself a step, so setup clears the history; one count assertion in `layer-manager-mask` was reordered for the same reason). No assertions were weakened. No tests copied into `plans/`.

## Verification

Browser-verified (headless Chromium, Vite on 5199, QA hooks injected into the served `main.js` only; scripts in `/tmp/structural-qa/`). A document with Background, Red and Green (Green has a partly hidden mask). After each operation, hashes of the main canvas, every layer canvas and every mask canvas plus the selected id were compared at four points: before, after, after undo, after redo, after undo again.

- Real UI actions: Delete button, Delete key, delete of the bottom layer, Duplicate, Merge, up and down buttons, a drag-and-drop reorder (synthetic drag events), eye toggle by keyboard Enter, alpha lock, rename by double-click + typing + Enter, blend select, and two real mouse drags of the opacity slider.
- Every one produced exactly one history entry (opacity: one entry for a 12-step drag; a second drag after an undo was its own step), undo restored identical pixels, masks and selection, redo reproduced the operation, and the second undo matched again. The panel's selected row matched the layer manager each time.
- Mixed: real brush stroke, delete, undo (layer back with the stroke), undo (stroke reverted), redo x2, undo x2; and merge, paint on the merged layer, undo x2 back to the pre-merge pixels, redo x2, undo x2. No page errors.
- Result 90/90 with the Eyedropper tool active (no animated overlay). With the Move tool active, 89/90: the one difference was the main-canvas hash of the animated dashed transform box (layers, masks and selection were identical), so it is an artifact of the check, not of undo.
- Focus: pressing Enter on the eye button keeps focus on that button through undo and redo. After Delete, undo or redo, focus falls to the page body (the row is rebuilt); Tab reaches the selected row.

Code-only (not run in a browser): alpha lock and blend mode restoring the composite of a layer under other layers beyond what the pixel hashes already cover; behavior near the 500 MB cap with real large canvases (unit tests use a small byte budget); Firefox/Safari.

## Open items

- Focus is not restored to the (re)inserted row after delete, undo or redo; it moves to the body. Delete already did this before this change. A panel-level fix would remember the focused layer id across rebuilds when the row disappears.
- `pasteAsNewLayer` and "add image as layer" in `src/file-intake.js` still use `addLayer` and are not undoable (file outside this task's ownership). A later undo still works, it just steps past the paste.
- Selection used for Inpaint is not restored by undoing a delete or merge (both already clear it when run); only the layer selection is restored.
- Edit target (layer or mask) and mask view are view state and are not recorded; after undoing a delete the edit target is whatever it was.
- Choosing a different layer, toggling the mask view or switching the edit target are not undoable by design (selection is not document state).
- Undoing a merge/delete keeps the detached canvases alive until the entry is evicted; a stack of large merges is bounded only by the 500 MB estimate and the 80-entry cap.
- The history cap now also counts these new entries, so heavy rename/visibility use pushes older paint steps out sooner. Rapid opacity drags are coalesced; repeated eye/lock clicks are not.

Status: DONE_WITH_CONCERNS
Summary: Add, delete, merge, duplicate, reorder, rename, visibility, alpha lock, blend mode and opacity (one step per drag) are single undoable steps with working undo/redo/undo, correct byte accounting and eviction, and stale entries skipped. 445 tests and the build pass, and all of it was verified with pixel hashes in headless Chromium (port 5199 stopped, confirmed free).
Concerns/Blockers: Focus falls to the body after delete/undo/redo (row rebuilt, pre-existing for delete); paste-as-layer in `src/file-intake.js` is still not undoable because that file was outside my ownership; existing test setups in three files had to clear the history after creating their first layer.
