# Merge Down blend confirm (F7) and AI Select source (F10)

Date: 2026-11-05. `npm test`: 36 files, 559 tests pass. `npm run build`: passes. Browser-verified in headless Chromium on port 5198 (server stopped, port confirmed free). Script: `/tmp/wsr-fix/verify-merge-ai.cjs` (outside the project).

## F7: Merge Down over a non-normal lower layer

- `src/layer-manager.js`: `LayerManager` gets an injectable `confirm` property (default `window.confirm`, same pattern as `notify`). `mergeDown()` asks with the exported `MERGE_BLEND_WARNING` ("Layer bên dưới dùng chế độ hòa trộn khác Normal nên kết quả gộp có thể khác hình hiện tại. Vẫn gộp?") when the lower layer's blend is not `source-over`. Cancel returns null with no change and no undo entry. The hidden-layer refusal still runs first. `main.js` needed no edit: its handler already returns early on null, so a cancelled merge keeps the selection.
- Exactness fix was not attempted. Keeping the lower layer's blend/opacity on the result cannot be exact: the blend needs the backdrop, which is not part of the pair, and the upper layer would be blended against the backdrop instead of hiding the lower layer. So it is confirm only, as allowed.
- Upper layer non-normal: no warning, decision documented in the `mergeDown` doc comment. The upper blend is applied against the lower layer, which is what "merge down" means and what Photoshop does. Measured in the browser (orange backdrop, blue lower layer on part of the canvas, multiply upper): where the lower layer is opaque the result is identical (48,112,208 and 12,84,78 before and after); where the lower layer is transparent it shifts (56,96,18 -> 64,192,96) because the upper pixels no longer multiply the content further down. A warning would be wrong for the common opaque case, and detecting the transparent case needs a pixel scan. If you want it anyway, say so.

Browser (Mid multiply 0.6 with a 50% mask, Top screen, orange background): Cancel via the real dialog leaves layers, canvas pixels and the undo count unchanged; the dialog text matches. Accept merges in one undo step, the pixels shift as the review measured (e.g. 191,218,124 -> 74,200,135, which is why the confirm exists), and Ctrl+Z restores the exact pre-merge pixels.

Tests (`tests/layer-manager.test.js`): confirm called with the exact message and merge proceeds; cancel changes nothing, records no undo and draws nothing; normal lower with a non-normal upper does not ask; hidden-layer refusal does not ask about blend.

## F10: AI Select feeds the model what the user sees

- `src/inpaint.js` `aiAutoSelect`: the crop now comes from `_compositeRegion` (the same helper the panel thumbnail uses: visible layers bottom to top, opacity, blend, enabled masks) instead of `layer.canvas`. The region is clamped to the document and copied into the w*h crop canvas at an offset, so the traced outline stays aligned with the selection box even when the selection sticks out of the document (previously the browser clipped it implicitly). A selection fully outside the document returns false without calling the model. The shared region canvas is copied immediately because the next panel refresh reuses it. The stale-run token logic is untouched.
- Behavior change to be aware of: a hidden selected layer no longer feeds the model, and other visible layers now count. That is the intended "what you see".
- Browser: with `@imgly/background-removal` stubbed to capture the blob, the crop (100x60) was black where the selected red layer's mask hides it, red where the mask reveals it, and blue where a layer above it covers it. The raw layer would have been red everywhere. The real model was not run (it downloads its weights).
- Tests (`tests/inpaint-ai-select.test.js`, model mocked with `vi.mock`): the model crop is drawn from the region composite of all visible layers, restricted to the selection box, not the raw layer; a masked layer goes through its mask and a hidden one is skipped; out-of-document clamping and offset; a fully outside selection never calls the model; clearing the selection during a run still yields null.

## Open items

- Upper-layer non-normal merge over a transparent lower area still shifts (documented above, no warning by decision).
- `_isAiRunStale` still does not detect pixel edits made while the model runs (unchanged, harmless).
- `dist/` was rebuilt by `npm run build`.

Status: DONE
Summary: Merge Down now asks for confirmation when the lower layer's blend is not Normal (cancel is a no-op), and AI Select crops the region composite instead of the raw layer. Both are covered by tests and verified in headless Chromium; `npm test` (559) and `npm run build` pass.
