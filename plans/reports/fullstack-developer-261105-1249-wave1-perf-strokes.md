# Wave 1: pixel-read performance and smooth strokes

Status: done. `npm test` 18 files / 150 tests pass, `npm run build` passes. Dev server on port 5199 was stopped and the port confirmed free.

## Changes

| File | Change |
|---|---|
| `src/eyedropper.js` | 1x1 sample canvas created with `{ willReadFrequently: true }`. |
| `src/layer-manager.js` | New, duplicated and merged layer canvases use `{ willReadFrequently: true }` (shared constant). `addTransparentLayer` now calls `getContext` once at creation, because context attributes are fixed by the first `getContext` call. |
| `src/canvas-pointer-router.js` | New exported pure helper `getStrokeSamples(e, getPos, minDistance)`. The brush/eraser/smudge `pointermove` branch now feeds every sample to `drawTools.onMouseMove`. |
| `tests/canvas-pointer-router.test.js` (new) | 6 helper tests plus 6 router tests with fake events. |
| `tests/eyedropper.test.js` (new), `tests/layer-manager.test.js` | Assert the context option. |

`draw-tools.js`, `move-tool.js` and `canvas-renderer.js` needed no edits (see decisions).

## willReadFrequently decisions

Measured in headless Chromium (puppeteer-core, dev server on 5199) with a 2000x1500 two-layer document. Medians of 5 runs, ms. Each case was run three ways: software canvas (no GPU), emulated GPU (SwiftShader), and the real Intel UHD (TGL GT1) GPU through `--headless=new --use-angle=gl-egl`. The real-GPU run is the relevant one.

| Workload (real Intel GPU) | default | willReadFrequently |
|---|---|---|
| Eyedropper, 500 picks (1x1 scratch canvas) | 13058.7 | 4.2 |
| Move tool: bounds scan + snapshot + 40 transform frames (layer canvas) | 96 | 37 |
| Brush soft / hard / eraser, 200 moves, frames not flushed (layer canvas) | 21 / 23 / 21 | 26 / 25 / 27 |
| Brush soft / hard, 150 frames, each flushed with a 1px readback of the display canvas | 518 / 678 | 504 / 499 |
| Smudge, 120 moves (layer canvas) | 594 | 560 |
| Smudge, 60 frames flushed | 227 | 226 |
| Per-stroke snapshot scratch canvas (draw once, one ROI read) | 5.28 | 5.34 |

In software-canvas mode every row is within noise, so that mode cannot show the effect. The emulated-GPU run had the same direction as the real GPU, only larger.

- **Eyedropper sample canvas: set.** Every use ends in a readback and the drawing is a handful of 1x1 `drawImage` calls, so reads dominate. Measured about 3000x faster per 500 picks (about 26 ms per pick without it).
- **Layer canvases made by `layer-manager.js`: set.** This is the borderline case, because layers are also drawn on and composited every frame. It was kept because the flushed-frame benchmark (which includes the compositing cost) shows no slowdown: soft brush equal, hard brush faster, smudge equal. The move-tool drag start is about 2.5x faster, and undo ROI swaps read these canvases too. The unflushed brush numbers (about 5 ms more per 200 moves) are only the queued draw calls and do not include the deferred raster cost, so the flushed numbers are the ones to trust.
- **Display canvas (`canvas-renderer.js`): not set.** It is drawn every frame and only ever read by the 1px flush in my benchmark.
- **Draw-tools `_tempCanvas` (stroke snapshot): not set.** It is drawn once and read once per stroke, and the measurement is neutral (5.28 vs 5.34 ms), so there was no evidence to justify a change.
- **Move-tool `_tempCanvas`: not set.** It is only a `drawImage` source and is never read back.

## Smooth strokes

- `getStrokeSamples` uses `PointerEvent.getCoalescedEvents()` when it is a function and returns a non-empty list. Otherwise it falls back to the single event.
- The last sample is always the event's own position, so the stroke end point equals the old behavior.
- Intermediate samples closer than 1.5 canvas px to the previous kept sample are dropped. 1.5 is the minimum stamp spacing already used by the soft brush and smudge. Without this, a slow mouse that reports many sub-pixel coalesced points would stamp the soft brush more densely than before and make the stroke darker.
- Pressure: each sample carries `ev.pressure || 0.5`. Mouse stays at 0.5, which `DrawTools` already maps to full brush size (`_currentPressure = 1.0`), so the mouse stroke width is unchanged. `draw-tools.js` is unchanged. The existing quirk that a pen reading exactly 0.5 is also treated as full size is left alone.
- `setPointerCapture` is already called on `pointerdown` for the main canvas, and released on `pointerup` and `pointercancel`. A test covers it.
- `touch-action: none` is present in `src/style.css` for both `#canvas-area` (line 802) and `#main-canvas` (line 826). Nothing to report.
- Mouse behavior: the end points and width are identical. On a fast mouse stroke, Chromium now delivers the intermediate coalesced points, so the path follows the real mouse path instead of one straight segment per event. That is the intended smoothing and the only visible difference.

Real-browser check: in Chromium, a real mouse drag (`page.mouse`) through the router painted the layer (2665 px alpha) with no console errors, `PointerEvent.prototype.getCoalescedEvents` is a function, and computed `touch-action` is `none`.

## Measured vs unmeasured

- Measured: eyedropper, move tool, brush/eraser/smudge, snapshot scratch, on one machine (Intel UHD iGPU via Mesa; the NVIDIA GPU was not used).
- Not measured: a discrete GPU with PCIe uploads, other browsers (Safari/Firefox treat the flag differently), and real tablet pressure.
- Revert path if a discrete GPU regresses on large layers: change `LAYER_CONTEXT_OPTIONS` in `src/layer-manager.js` to `undefined`; the eyedropper change is independent.

## Open items

1. Layer canvases created outside my files (`src/psd-io.js` lines 135/161, `src/file-intake.js`, `src/bg-remover.js`, `src/main.js`) call `getContext('2d')` without the option, so PSD-loaded and pasted layers do not get it. For consistency those should pass the same option. The `getContext` in `src/undo-redo.js` line 37 copies are `drawImage` sources and do not need it.
2. Smudge is the only workload that is read-bound (two `getImageData` plus a `putImageData` per stamp). A per-stroke in-memory buffer for the sampled region would help far more than the flag, but it changes the algorithm and was out of scope.
3. `MoveTool.getLayerBounds` plus the snapshot at `onMouseDown` read the full layer twice per drag start. Reusing one `ImageData` for both would halve that cost.

Benchmark scripts are in `/tmp/inpaint-audit/` (`wrf-bench.cjs`, `wrf-flush.cjs`, `stroke-check.cjs`; the browser flags are in the scripts).
