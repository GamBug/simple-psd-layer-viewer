# Paste and add-image undo (2026-11-05)

Result: paste as new layer (Ctrl+V of an image outside inpaint) is now one undo step. Undo removes the pasted layer and reselects the previous selection; redo restores the same layer object; undo -> redo -> undo works. Creating a new project from an image still leaves no undo entry. `npm test` passes (33 files, 453 tests; 8 new in `tests/file-intake-undo.test.js`) and `npm run build` passes. The build hook did not block the build, so the lead does not need to run it.

## Design

`src/file-intake.js` now records the layer that `addLayer` appends as a `layer-state` entry (`layer: null`, `index`, `selectId` = the selection before the paste), the same shape `addTransparentLayer` and the Inpaint commit (`src/inpaint.js` around line 1139) already push. The helper `recordAddedLayer` only pushes when `layerManager.history` is attached, matching `_record`. Nothing else changed: the canvas size handling (`setCanvasSize` for an empty project), the drawn image, the `Pasted Layer N` name, top-of-stack placement and the selection behaviour are the same as before.

`createNewProjectFromImage` still uses plain `addLayer` with no entry, and `resetProjectState` still clears history, so no stale entry remains.

## Files

- `src/file-intake.js`: +12 lines in `pasteAsNewLayer` and the new `recordAddedLayer` helper.
- `tests/file-intake-undo.test.js` (new, 8 tests): paste undo/redo/undo with the same layer object and selection; the draw call with the image and document-sized canvas; a new paste after undo clears redo; an empty project sized to the pasted image (undo leaves zero layers, redo restores one); new project from image leaves no entry even after earlier steps and marks clean after the notification; the add-image path through the real paste event handler (stubbed `Image` and `URL` helpers) with undo/redo/undo; and the paste handler ignores images when another app is active.

Mutation check: with the `recordAddedLayer` call removed, 4 of the 8 tests fail, so the paste tests exercise the change. The file was restored afterwards.

## Verification

- Type check: no typecheck script exists in this project; `npm test` and `npm run build` are the gates and both pass.
- Unit tests: 453 pass across 33 files. Canvas behaviour comes from `vitest-canvas-mock`, so pixel content is not checked; the draw call is checked through a spy.
- Not run in a browser. The pixel and UI behaviour were not checked in headless Chromium.

## Open items

- Recording from `file-intake.js` pushes to `layerManager.history` directly, as `inpaint.js` does. A cleaner end state is a `LayerManager` method that adds an image layer and records it (for example an `addLayer` option or a dedicated method), but `src/layer-manager.js` is outside this task's ownership. This is a candidate follow-up that would remove the duplicated entry shape from two callers.
- Paste into an empty project calls `setCanvasSize` to the image size, and that resize is not part of the undo step. After undo the layer count is zero, but the canvas stays at the pasted image size. Making it one step needs a combined resize-and-add entry, which touches `src/undo-redo.js` and `src/layer-manager.js` (outside ownership).
- There is no separate "add image as layer" function in `file-intake.js`. The only image-as-layer path is `pasteAsNewLayer`, reached from the paste handler when inpaint is not active, so both the direct call and the event path are covered by the tests.
- The pasted layer's canvas is created without `willReadFrequently`, unlike `addTransparentLayer`. This was already the case before and was left alone to avoid a behaviour change.

Status: DONE_WITH_CONCERNS
Summary: Paste-as-new-layer is now one undoable step (undo removes it, redo restores the same layer, undo/redo/undo works) through the same layer-state recording the Inpaint commit uses, and new-project-from-image still leaves no undo entry. `npm test` (453) and `npm run build` pass.
Concerns/Blockers: Pasting into an empty project still resizes the canvas outside the undo step, so undo leaves zero layers at the pasted size. The recording call sits in `file-intake.js` rather than `LayerManager`, which is outside this task's ownership. Not verified in a browser.
