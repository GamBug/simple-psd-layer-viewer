# File and dirty-state fixes (F1, F2, F9, F12)

## Fixed

- **F1, Ctrl+S after Save As.** `doQuickSave` in `src/save-modal.js` now takes the format from the file handle's real extension through the exported `quickSaveFormatForName`. psd, png, jpg, jpeg and webp are supported, case-insensitive. A missing or unknown extension, a missing handle, or a failed write opens the Save dialog instead of writing. When a write fails, the dialog opens on the handle's format. Both the quick-save toast and the Save As toast now name the format, for example "Đã lưu đè file PNG "test.png" thành công!".
- **F2, replacing the project.** `confirmDiscardChanges` and `UNSAVED_CHANGES_MESSAGE` are in `src/document-state.js`. `createFileIntake` takes an injectable `confirmFn` (default `window.confirm`). The prompt appears only when `isDirty()` is true and uses the Vietnamese message from the brief. Cancel returns before any state change. It covers three paths:
  - Ctrl+N and the New button: the prompt runs after the image file is chosen, in `openImageAsProject`.
  - Open (PSD or image) through the picker or the file input: the prompt runs after the file is chosen.
  - Dropping a PSD or image on the canvas: the prompt runs before any await. Unsupported file types are ignored without a prompt.

  The prompt comes after file selection, so cancelling the OS picker never triggers it.
- **F9, import errors in the picker.** The PSD flow moved from `main.js` into `file-intake.js` (`openPsdWithPicker`, `openPsdFromInput`, `loadPsdFile`).
  - Only `showOpenFilePicker` and `getFile` can fall back to the file input.
  - An `importPsd` failure shows `alert("Error opening PSD file: <real message>")` and does not reopen the picker.
  - `alertFn` is injectable; the drop path and the file-input path use the same function.
  - `AbortError` stays silent.
- **F12, selecting marks the document dirty.** `layerManager.onChange` in `src/main.js` now compares `layerStructureSignature(layerManager)` (new, in `document-state.js`) with the last value and marks dirty only on a difference.
  - The signature covers canvas size, layer order, id, name, visibility, opacity, blend mode, alpha lock, layer size, and mask presence, enabled and linked flags.
  - Selection, edit target and mask view are not in it.
  - Pixel edits are unchanged: they already flag the document through `markPixelsChanged` and `markDirty`, which I checked in the pointer router, undo/redo and the AI cutout.
  - `resetProjectState` re-baselines the signature.
  - I did not touch `layer-manager.js` (owned by the other agent). Its `_notify` still fires for selection, but `main.js` no longer treats that as an edit. `layers-panel.js` needed no change.

## Tests

- `tests/save-modal.test.js` (+17): each extension and its toast, the unknown, empty and no-extension cases, the no-handle case, the write-failure case, and the Save As toast and handle.
- `tests/document-state.test.js` (+13): the confirm helper and the signature (selection-neutral, and each real change type).
- `tests/file-open-flow.test.js` (new, 15): confirm only when dirty, cancel leaves state untouched for PSD, image and drop, and the unsupported drop. For the picker: real error and no fallback, success, cancel, `AbortError`, picker-failure fallback, missing API. One test confirms select, edit-target and mask-view changes keep the signature on a real `LayerManager`.

## Verification

- `npm test`: 496 of 497 pass. The one failure is `tests/inpaint-fixes.test.js` ("re-extracts the thumbnail only for an active selection without a pending preview", `refreshPanel`). That is the other agent's file (`src/inpaint.js`) and none of my files touch it. It failed identically before the `save-modal` test fix, so it is not caused by this work. The lead should re-run once that agent finishes.
- `npm run build`: passes. The hook did not block it. `dist/` was regenerated.
- Headless Chromium (dev server on 5199, stopped; port confirmed free):
  - Browser-verified:
    - Save As PNG then Ctrl+S: both writes are `image/png` with a PNG header, and both toasts say "PNG".
    - Save As JPEG then Ctrl+S: writes `image/jpeg` to `test.jpg`.
    - Handle named `odd.txt` then Ctrl+S: nothing written, Save dialog opens.
    - Ctrl+N flow on a dirty document: the confirm showed the exact Vietnamese message. Dismissing kept the layers; accepting replaced the project.
    - After a fresh open, `beforeunload` is not prevented; after selecting a layer only, it is still not prevented; after adding a layer it is.
    - Ctrl+O with a stubbed picker returning garbage `bad.psd`: alert reads "Error opening PSD file: Invalid signature ...", `#file-input` clicks = 0, and the project is intact.
  - Not browser-checked: the drop path (covered by unit tests only, since a real `DataTransfer` drop is hard to synthesize) and the memory-budget message (covered by the generic error path).

## Open items

- Save As through the download fallback (no `showSaveFilePicker`) returns no handle, so an older handle is kept. A later Ctrl+S then still writes to that older handle in its own format. This is safe but may surprise; not in scope.
- Quick save to a `.png`, `.jpg` or `.webp` handle uses default export options (full scale, composite, quality 0.92). It does not remember the Save As dialog's scale, scope or quality, as before.
- F3 (Ctrl+S on an imported PSD loses structure) is untouched, as it needs a product decision.
