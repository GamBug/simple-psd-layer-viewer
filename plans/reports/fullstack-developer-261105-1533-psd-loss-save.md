# PSD import losses and guarded Ctrl+S (F3)

## Done

- **Loss detection in `importPsd` (`src/psd-io.js`).** It now resolves to `{ layers, losses }`. It used to return `undefined`, so no consumer breaks. `losses` is an array of `{ code, label, count, names }` with Vietnamese labels, and it is empty when nothing is lost. It reports:
  - `groups`: flattened groups, nested ones included.
  - `groupMask`: group masks that are ignored.
  - `adjustment`: adjustment layers with no canvas, which are dropped.
  - `empty`: other layers with no canvas, which are dropped.
  - `text`: text layers rasterized, so they are no longer editable.
  - `smartObject`: smart objects rasterized.
  - `vectorMask`: vector masks ignored.
  - `effects`: enabled Layer Style effects dropped.
  - `clipping`: clipping masks dropped.
  - `blendMode`: layers whose blend mode maps to Normal, with the distinct original names. Pass through and unset count as normal. The blend map is now a shared constant, so detection and the mapping cannot drift apart. A flat PSD with no layer records reports nothing.
- **State (`src/document-state.js`).**
  - It records the losses against the handle the PSD was opened from, plus an `acknowledged` flag.
  - New exports: `setImportLosses`, `clearImportLosses`, `pendingImportLossSummary`, `acknowledgeImportLosses`, `describeImportLosses`, `overwriteLossMessage`, `importLossToastMessage`.
  - A PSD opened without a handle (file input) has no overwrite target, so it never prompts.
  - `describeImportLosses` caps the output at 5 items and 3 names each.
- **Reset (`src/file-intake.js`).** `createFileIntake` wraps the `resetProjectState` it receives so that it first calls `clearImportLosses()`. Ctrl+N, opening an image, dropping an image and opening another PSD all go through that wrapper. The PSD open flow then records the new losses. `main.js` needs no change.
- **Toast on import.** After a PSD open with losses, a second `warning` toast reads "Đã mở PSD, một số thành phần chưa được hỗ trợ: …". It lists counts only, to stay short. The existing success toast is unchanged.
- **Quick-save (`src/save-modal.js`).** `SaveModalController` takes an optional 8th argument `confirmFn` (default `window.confirm`), so the existing `main.js` call keeps working.
  - If the handle is the opened PSD's handle and its losses are unacknowledged, `doQuickSave` shows the confirm in Vietnamese with the losses listed.
  - OK acknowledges for the session and overwrites.
  - Cancel opens Save As without writing anything.
  - Cancel does not acknowledge, so the next Ctrl+S asks again.
  - There is no prompt when there are no losses, or when the handle is not the opened PSD's (for example a PNG, or a PSD handle from Save As).
  - Opening another PSD resets the acknowledgement.

## Tests

`npm test`: 559 of 559 pass (36 files). The earlier inpaint-fixes failure no longer occurs.

New tests:
- `tests/psd-io.test.js` (+6): fake ag-psd trees for no losses, nested groups plus group masks, adjustment and empty layers, unknown blend names (case-insensitive, deduplicated, and still mapped to `source-over`), text, smart object, vector mask, effects and clipping, and a flat PSD.
- `tests/document-state.test.js` (+6): summary format and truncation, handle matching, acknowledgement, clear, and re-open resetting the acknowledgement.
- `tests/save-modal.test.js` (+6): OK overwrites, Cancel opens Save As and writes nothing, Cancel asks again but accept once stops the asking, no losses, a non-PSD handle, and cleared after a new project.
- `tests/file-open-flow.test.js` (+4): the toast and recording, no warning when nothing was lost, cleared when an image replaces the project, and nothing kept when the import fails.

`npm run build`: passes. The hook did not block it. `dist/` was regenerated.

## Browser verification

Headless Chromium against the dev server on 5199, with `showOpenFilePicker` stubbed to return a fake handle that records its writes. The PSDs were generated with ag-psd `writePsd`. `loss.psd` has a group "Folder" and a layer with blend mode `linear dodge`. `plain.psd` has a single layer.

Browser-verified:
- Opening `loss.psd` produced the layers Base, In Group and Dodge, with Dodge mapped to `source-over`. The success toast and the loss toast both showed: "…1 nhóm layer bị làm phẳng; 1 layer có blend mode chưa hỗ trợ, chuyển thành Normal".
- Ctrl+S with a real native confirm dialog:
  - The message listed the group and "linear dodge".
  - Dismissing the dialog wrote 0 bytes and opened the Save As modal.
  - Accepting wrote once, with `8BPS` as the first bytes.
  - A third Ctrl+S wrote again with no further dialog.
- Opening `plain.psd`: no warning toast, and Ctrl+S wrote without a prompt.
- Reopening `loss.psd`: the prompt came back, so the acknowledgement does not leak across documents.
- There were no page or console errors.

Code-only (unit-tested, not checked in the browser):
- The reset by Ctrl+N or an image drop. After a new project the handle is `null`, so there is nothing to prompt on either way.
- The drop path for a PSD with a handle.
- The real ag-psd read of text layers, smart objects, vector masks, effects and clipping. The detection depends on ag-psd's field names (`text`, `placedLayer`, `vectorMask`, `effects`, `clipping`, `adjustment`) as I know them. I could not read `node_modules/ag-psd/dist/psd.d.ts` because a hook blocks `node_modules`. The test trees use those names, and only the group, blend mode and real-writePsd paths were exercised end to end. This is worth a check with a real Photoshop-authored PSD.

The dev server was stopped, and port 5199 was confirmed free.

## Open items

- The loss state is a single record in `document-state.js`, not a field on the object returned by `createDocumentState()`. `SaveModalController` receives no `docState`, and `main.js` is off-limits, so a module-level record was the only way to make the feature work without touching `main.js`. This is safe because there is only ever one open document. If you prefer the state on `docState`, the change in `main.js` is small: pass `docState` or a getter to `SaveModalController`, and call the clear function from `resetProjectState`. This is optional.
- After Cancel, the Save As dialog opens with the original file name (for example "a.psd"). Choosing that same name in the OS picker overwrites the original. The user has just been warned, and the OS asks for replace confirmation, so I left it. Suggesting a "(copy)" name would be the next step if you want one.
- The save-modal note ("giữ nguyên layer") still says the PSD keeps layers as they are, and I did not change it. It lives in `index.html`, which is outside my files.
- Mask density and feather are still dropped silently. I did not detect them because I am not sure of the ag-psd field names.

Status: DONE
Summary: `importPsd` now returns `{ layers, losses }`, and the losses drive an import toast and a Vietnamese confirm before Ctrl+S overwrites the original PSD. Cancel opens Save As, and OK is remembered per document. `npm test` passes 559 of 559, `npm run build` passes, and the flow was verified in headless Chromium.
Concerns/Blockers: Detection of text, smart object, vector mask, effects and clipping relies on ag-psd field names I could not read from `node_modules` (hook-blocked). It is unit-tested with fake trees only, so it needs a check with a real Photoshop PSD. `main.js` and `index.html` are unchanged.
