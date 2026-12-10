# Wave 2b: non-destructive Inpaint layer (2026-11-05)

`npm test`: 27 files, 335 tests pass (21 new, in `tests/inpaint-layer.test.js`). `npm run build` passes. One mid-run failure in `tests/layers-panel.test.js` belonged to the concurrent agent's in-progress work and cleared on rerun. Browser-verified in headless Chromium (port 5199; server stopped, port confirmed free).

## Done

1. **Checkbox** `#toggle-keep-editable` "Giữ chỉnh sửa được (tạo layer riêng)" sits in `#inpaint-flow`, so clicking it never counts as "click outside to commit". Default ON; the choice is saved in `localStorage` (`psd_inpaint_keep_editable`, '0' or '1') inside try/catch for both read and write.
2. **ON commit** (`InpaintManager._commitAsLayer`):
   - It creates a document-sized layer directly above the target, named `Inpaint N` (one above the highest existing number). The layer holds the pasted patch pixels at the placed box.
   - Its mask is hidden everywhere except the placed box, where the alpha is `round(255 * blend)`.
   - `blend` comes from the new `_blendFor`, which wraps `blendMaskFor`. The destructive commit now uses the same method, so preview, destructive commit and mask share one feather source. Rect, polygon and raster (inverted, with holes) selections all go through it.
3. **OFF** commit is the old code path (`_commitDestructive`), moved into its own method with the same behavior and the same hidden-layer warning. The class default is `keepEditable = false`, so existing tests are unchanged; `main.js` applies the saved/default-ON value.
4. **One undo step.** A new additive entry `{ type: 'layer-state', layerId, layer, index, selectId }` was added to `src/undo-redo.js` and `src/history.js`.
   - `layer: null` removes the layer; a layer object puts it back at `index`, carried by reference with its mask.
   - `selectId` is the layer to select afterwards: undo selects the target, redo selects the Inpaint layer.
   - `isEntryApplicable` skips entries whose layer presence no longer matches (for example the user deleted the Inpaint layer by hand).
   - The history size estimate counts a detached layer's canvas plus its mask.
   - `applyLayerState` works with and without the inverse, so it is compatible with the other agent's redo fix (I re-read `undo-redo.js` before editing; the redo fix had not landed yet).
5. **After commit.** The selection stays as before and the new layer is selected. The edit target is forced to `'layer'` so the first brush stroke paints the patch, not a mask left selected from another layer. The toast is "Đã tạo layer Inpaint. Dùng mask để chỉnh lại vùng." (success). The panel thumbnail shows the patch as it shows through the mask. The "recent selections" entry is recorded against the target layer.
6. **Edge cases.**

   | Case | Behavior |
   |------|----------|
   | Hidden target | Warns "Layer gốc đang bị ẩn. Layer Inpaint mới vẫn hiển thị."; the layer is still created and visible. OFF mode keeps today's warning. |
   | Alpha lock | Irrelevant in ON mode because the target is never touched (the destructive path still ignores it, as before). |
   | Pending placement | Commit and undo behave as before; `selectTool` skips its own "Đã áp dụng ảnh inpaint vào layer." toast when a layer was created, using `inpaint.lastCommitCreatedLayer`. |
   | Patch larger than the selection box | The placed w/h and the scaled polygon/mask are used for both patch and mask. Tested by dragging the east handle to 60 px. |
   | Selection touching the edges | Tested with a full-canvas selection. |
   | Memory | Layers + masks + the 2 new canvases are estimated with `estimateRgbaBytes` from `psd-io`; the cap is 1e9 bytes (`INPAINT_LAYER_MEMORY_LIMIT_BYTES`). Over the cap, a warning toast explains and the commit falls back to the destructive path, so a pasted image is never lost. If canvas creation throws, the same fallback applies. |
   | Naming | `nextInpaintLayerName` never repeats a name. |

7. **Hint line.** The three steps ("Chọn vùng → Dán ảnh → Áp dụng") are still accurate; unchanged.

## Verification

Browser-verified (real Chromium, 800x600 black background, white patch, feather 10):
- The checkbox is ON on a fresh page and a new page reads the stored OFF.
- ON: layers become `Inpaint 1` above the background, selected, and both toasts appear. Panel step returns to "2. Dán ảnh", so the selection is kept.
- Edge ramp across the selection border (row y=250, x=192..219): `0 ... 6,24,50,82,118,152,184,210,228,235`. The OFF (destructive) run on the same setup gives an **identical** ramp, so the mask alpha matches the feather exactly.
- Undo removes the layer and the pixels; redo restores the layer and the identical ramp. OFF undo restores the pixels, with no layer.
- Inverted selection with a hole, red patch: the hole stays black, the outside becomes red, and the border is feathered. Undo removes the layer. No page errors.

Not browser-verified: the real system-clipboard Paste button, locked/hidden layers in the browser (unit tests only), large documents against the memory cap (unit test uses a mocked 12000x12000 size), and mask editing through the 2b layer-panel UI (not built here).

## Files

- `src/inpaint.js`: commit split into prepare/layer/destructive/finish, `_blendFor`, helpers (`nextInpaintLayerName`, `estimateLayerStackBytes`, `buildPatchLayerImages`), constants.
- `src/undo-redo.js`, `src/history.js`: additive `layer-state` entry kind and size estimate.
- `src/main.js`: checkbox wiring, localStorage, conditional toast in `selectTool`.
- `index.html` (one `<label>` in `#inpaint-flow`) and `src/style.css` (two `#inpaint-flow .inpaint-keep-editable` rules): targeted additions only. Both files were read and rewritten by a script within milliseconds, while another agent also edits them; a quick check of the Layers/mask regions by the lead is cheap insurance.
- `tests/inpaint-layer.test.js`. No tests copied into `plans/`.
- Scripts: `/tmp/inpaint-audit/verify-2b.cjs`, `verify-2b-persist.cjs`, `verify-2b-inv.cjs`.

## Open items

- **Panel thumbnail and Copy Img** read the selected layer's raw pixels. After an ON commit the selected layer is the Inpaint layer, so a later "Copy ảnh" from the same selection copies the patch, not the composite. The lead's "new layer is selected" decision causes this; a composite-aware extract is a follow-up.
- A second Áp dụng with the new layer still selected makes `Inpaint 2` above `Inpaint 1` (the selected layer is the target). Intended, but it stacks quickly toward the memory cap.
- The patch is stored with its own alpha; where it is semi-transparent, "layer plus mask" differs slightly from the destructive lerp. For opaque patches (the normal AI output) the two are identical.
- Linked masks still do not follow layer moves (carried over from 2a).

Unresolved question: should hitting the memory cap block the commit instead of falling back to a destructive commit with a warning? I chose the fallback because a blocked commit loses the pasted image when the user switches tool.

Status: DONE_WITH_CONCERNS
Summary: Inpaint now has a default-ON option that commits as a new masked layer whose mask alpha equals the shared feather, with one undo step (new `layer-state` entry); OFF keeps the destructive commit. Tests (335) and build pass, and the flow is verified in headless Chromium.
Concerns/Blockers: The ON-mode selected layer is the Inpaint layer, so Copy ảnh/panel thumbnail show patch-only pixels. Memory-cap overflow falls back to a destructive commit with a warning, which is a judgment call. `index.html`/`style.css` were edited by script while another agent also edits them.
