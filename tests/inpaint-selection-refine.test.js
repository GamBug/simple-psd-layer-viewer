import { describe, it, expect, beforeEach, vi } from 'vitest';
import { LayerManager } from '../src/layer-manager.js';
import { HistoryManager } from '../src/history.js';
import { InpaintManager, INPAINT_HISTORY_LIMIT, blendMaskFor } from '../src/inpaint.js';
import { decodeMaskRle } from '../src/selection-mask-ops.js';

function makeInpaint() {
  const layerManager = new LayerManager();
  layerManager.setCanvasSize(100, 80);
  const layerId = layerManager.addTransparentLayer('Background');
  const renderer = {
    inpaintPreview: null,
    selectionRect: null,
    selectionPolygon: null,
    selectionMask: null,
    selectionOverlay: null,
    requestRender: vi.fn(),
    render: vi.fn()
  };
  const history = new HistoryManager();
  const inpaint = new InpaintManager(document.createElement('canvas'), layerManager, renderer, history);
  inpaint.notify = vi.fn();
  return { inpaint, layerManager, renderer, history, layer: layerManager.getLayer(layerId) };
}

function selectRect(inpaint, x, y, w, h) {
  inpaint.selection = { x, y, w, h, polygon: null };
  inpaint.isActive = true;
  inpaint._syncSelectionOverlay();
}

describe('selection refinement', () => {
  let ctx;

  beforeEach(() => {
    ctx = makeInpaint();
  });

  it('refuses without a selection', () => {
    expect(ctx.inpaint.expandSelection(8)).toEqual({ ok: false, reason: 'no-selection' });
    expect(ctx.inpaint.contractSelection(8)).toEqual({ ok: false, reason: 'no-selection' });
    expect(ctx.inpaint.invertSelection()).toEqual({ ok: false, reason: 'no-selection' });
  });

  it('expands a rect into a raster selection that grows by the radius on every side', () => {
    const { inpaint, renderer } = ctx;
    selectRect(inpaint, 30, 20, 20, 20);
    expect(inpaint.expandSelection(5)).toEqual({ ok: true });

    expect(inpaint.selection).toMatchObject({ x: 25, y: 15, w: 30, h: 30, polygon: null });
    expect(inpaint.selection.mask).toBeInstanceOf(Uint8Array);
    expect(inpaint.selection.mask).toHaveLength(30 * 30);
    // The outline now comes from the mask; the rect/polygon overlays are off.
    expect(renderer.selectionRect).toBeNull();
    expect(renderer.selectionPolygon).toBeNull();
    expect(renderer.selectionMask.outlines.length).toBeGreaterThan(0);
    expect(renderer.render).toHaveBeenCalled();
  });

  it('clamps expansion at the canvas edge', () => {
    const { inpaint } = ctx;
    selectRect(inpaint, 0, 0, 20, 20);
    inpaint.expandSelection(30);
    expect(inpaint.selection.x).toBe(0);
    expect(inpaint.selection.y).toBe(0);
    expect(inpaint.selection.w).toBeLessThanOrEqual(100);
    expect(inpaint.selection.h).toBeLessThanOrEqual(80);
  });

  it('contracts a rect and keeps it unchanged when nothing would remain', () => {
    const { inpaint } = ctx;
    selectRect(inpaint, 30, 20, 20, 20);
    expect(inpaint.contractSelection(4)).toEqual({ ok: true });
    expect(inpaint.selection).toMatchObject({ x: 34, y: 24, w: 12, h: 12 });

    const before = inpaint.selection;
    expect(inpaint.contractSelection(200)).toEqual({ ok: false, reason: 'empty' });
    expect(inpaint.selection).toBe(before);
  });

  it('treats results smaller than the minimum selection as empty', () => {
    const { inpaint } = ctx;
    selectRect(inpaint, 30, 20, 8, 8);
    // Radius 3 leaves a 2x2 block, below the 4px minimum.
    expect(inpaint.contractSelection(3)).toEqual({ ok: false, reason: 'empty' });
  });

  it('clamps an out-of-range radius instead of failing', () => {
    const { inpaint } = ctx;
    selectRect(inpaint, 30, 20, 20, 20);
    expect(inpaint.expandSelection(0)).toEqual({ ok: true });
    expect(inpaint.selection).toMatchObject({ w: 22, h: 22 });
    expect(inpaint.expandSelection(NaN)).toEqual({ ok: true });
  });

  it('inverts to the rest of the canvas and back again', () => {
    const { inpaint, renderer } = ctx;
    selectRect(inpaint, 30, 20, 20, 20);
    expect(inpaint.invertSelection()).toEqual({ ok: true });

    const inv = inpaint.selection;
    expect(inv).toMatchObject({ x: 0, y: 0, w: 100, h: 80 });
    const selectedCells = inv.mask.reduce((n, v) => n + v, 0);
    expect(selectedCells).toBe(100 * 80 - 20 * 20);
    // The hole in the middle is part of the outline.
    expect(renderer.selectionMask.outlines).toHaveLength(2);

    expect(inpaint.invertSelection()).toEqual({ ok: true });
    expect(inpaint.selection).toMatchObject({ x: 30, y: 20, w: 20, h: 20 });
  });

  it('refuses to invert a selection that covers the whole canvas', () => {
    const { inpaint } = ctx;
    selectRect(inpaint, 0, 0, 100, 80);
    expect(inpaint.invertSelection()).toEqual({ ok: false, reason: 'empty' });
    expect(inpaint.selection).toMatchObject({ x: 0, y: 0, w: 100, h: 80 });
  });

  it('refines a lasso polygon selection', () => {
    const { inpaint } = ctx;
    inpaint.selection = {
      x: 20, y: 20, w: 20, h: 20,
      polygon: [{ x: 20, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 40 }, { x: 20, y: 40 }]
    };
    inpaint.isActive = true;
    expect(inpaint.expandSelection(2)).toEqual({ ok: true });
    expect(inpaint.selection).toMatchObject({ x: 18, y: 18, w: 24, h: 24, polygon: null });
  });

  it('is blocked while a placement is pending and leaves the selection untouched', () => {
    const { inpaint } = ctx;
    selectRect(inpaint, 30, 20, 20, 20);
    const image = document.createElement('canvas');
    image.width = 20;
    image.height = 20;
    inpaint.pasteImage(image);

    const before = inpaint.selection;
    expect(inpaint.expandSelection(5)).toEqual({ ok: false, reason: 'pending' });
    expect(inpaint.contractSelection(5)).toEqual({ ok: false, reason: 'pending' });
    expect(inpaint.invertSelection()).toEqual({ ok: false, reason: 'pending' });
    expect(inpaint.selection).toBe(before);
  });

  it('does not touch the pixel undo history', () => {
    const { inpaint, history } = ctx;
    selectRect(inpaint, 30, 20, 20, 20);
    inpaint.expandSelection(5);
    inpaint.invertSelection();
    expect(history.undoStack).toHaveLength(0);
  });

  it('records each result in the bounded recent-selections list so the previous shape can be restored', () => {
    const { inpaint } = ctx;
    selectRect(inpaint, 30, 20, 20, 20);
    inpaint._extractToPanel();
    inpaint.expandSelection(4);
    inpaint.expandSelection(4);
    expect(inpaint.inpaintHistory).toHaveLength(3);

    // Restore the first (plain rect) entry.
    inpaint.revisitHistoryEntry(0);
    expect(inpaint.selection).toMatchObject({ x: 30, y: 20, w: 20, h: 20 });
    expect(inpaint.selection.mask).toBeUndefined();

    // Restore the second entry: a raster selection of the first expansion.
    inpaint.revisitHistoryEntry(1);
    expect(inpaint.selection).toMatchObject({ x: 26, y: 16, w: 28, h: 28 });
    expect(inpaint.selection.mask).toHaveLength(28 * 28);
  });

  it('keeps the recent-selections list capped when refining repeatedly', () => {
    const { inpaint } = ctx;
    selectRect(inpaint, 40, 30, 4, 4);
    inpaint._extractToPanel();
    for (let i = 0; i < INPAINT_HISTORY_LIMIT + 10; i++) inpaint.expandSelection(1);
    expect(inpaint.inpaintHistory.length).toBeLessThanOrEqual(INPAINT_HISTORY_LIMIT);
  });

  it('stores raster selections in history as run-length data, not full copies', () => {
    const { inpaint } = ctx;
    selectRect(inpaint, 30, 20, 20, 20);
    inpaint.invertSelection();
    const entry = inpaint.inpaintHistory[inpaint.inpaintHistory.length - 1];
    expect(entry.maskRle.length).toBeLessThan(200);
    expect(decodeMaskRle(entry.maskRle, entry.w * entry.h)).toEqual(inpaint.selection.mask);
  });

  it('drops the raster outline when the selection is cleared', () => {
    const { inpaint, renderer } = ctx;
    selectRect(inpaint, 30, 20, 20, 20);
    inpaint.expandSelection(3);
    expect(renderer.selectionMask).not.toBeNull();
    inpaint.clearSelection();
    expect(renderer.selectionMask).toBeNull();
    expect(renderer.selectionOverlay).toBeNull();
  });

  it('refuses to refine when the selected layer was removed', () => {
    const { inpaint, layerManager, layer } = ctx;
    selectRect(inpaint, 30, 20, 20, 20);
    layerManager.removeLayer(layer.id);
    expect(inpaint.expandSelection(3)).toEqual({ ok: false, reason: 'no-selection' });
  });
});

describe('cross-project region copy with a raster selection', () => {
  it('round-trips an inverted selection through copy and paste', async () => {
    const { inpaint } = makeInpaint();
    selectRect(inpaint, 30, 20, 20, 20);
    inpaint.invertSelection();
    const original = inpaint.selection;

    expect(await inpaint.copyRegionCoordinates()).toBe(true);
    inpaint.clearSelection();
    expect(await inpaint.pasteRegionCoordinates()).toBe(true);

    expect(inpaint.selection).toMatchObject({ x: 0, y: 0, w: 100, h: 80, polygon: null });
    expect(inpaint.selection.mask).toEqual(original.mask);
  });

  it('falls back to the bounding box when the copied mask data is malformed', async () => {
    const { inpaint } = makeInpaint();
    window._inpaintRegionCopy = {
      type: 'inpaint-region', x: 10, y: 10, w: 20, h: 20, polygon: null, maskRle: [3, 2], canvasW: 100, canvasH: 80
    };
    localStorage.removeItem('psd_inpaint_region');
    expect(await inpaint.pasteRegionCoordinates()).toBe(true);
    expect(inpaint.selection.mask).toBeUndefined();
    expect(inpaint.selection).toMatchObject({ x: 10, y: 10, w: 20, h: 20 });
  });
});

describe('feather radius and mask view', () => {
  it('shows a mask overlay only when enabled and hides it during a pending placement', () => {
    const { inpaint, renderer } = makeInpaint();
    selectRect(inpaint, 30, 20, 20, 20);
    expect(renderer.selectionOverlay).toBeNull();

    inpaint.setMaskView(true);
    expect(renderer.selectionOverlay).toMatchObject({ x: 30, y: 20 });
    expect(renderer.selectionOverlay.canvas.width).toBe(20);

    const image = document.createElement('canvas');
    image.width = 20;
    image.height = 20;
    inpaint.pasteImage(image);
    expect(renderer.selectionOverlay).toBeNull();

    inpaint.cancelPendingPlacement();
    expect(renderer.selectionOverlay).not.toBeNull();

    inpaint.setMaskView(false);
    expect(renderer.selectionOverlay).toBeNull();
  });

  it('rebuilds the overlay when the feather radius changes and reuses it otherwise', () => {
    const { inpaint, renderer } = makeInpaint();
    selectRect(inpaint, 30, 20, 20, 20);
    inpaint.setMaskView(true);
    const first = renderer.selectionOverlay;

    inpaint._syncSelectionOverlay();
    expect(renderer.selectionOverlay).toBe(first);

    inpaint.setFeatherRadius(4);
    expect(inpaint.featherRadius).toBe(4);
    expect(renderer.selectionOverlay).not.toBe(first);
  });

  it('ignores invalid feather values', () => {
    const { inpaint } = makeInpaint();
    inpaint.setFeatherRadius('abc');
    inpaint.setFeatherRadius(-3);
    expect(inpaint.featherRadius).toBe(10);
  });

  it('shows the mask view for raster selections too', () => {
    const { inpaint, renderer } = makeInpaint();
    selectRect(inpaint, 30, 20, 20, 20);
    inpaint.expandSelection(4);
    inpaint.setMaskView(true);
    expect(renderer.selectionOverlay.canvas.width).toBe(28);
    expect(renderer.selectionMask.outlines.length).toBeGreaterThan(0);
  });
});

describe('blendMaskFor', () => {
  it('keeps a rect fully opaque in the middle and fades at the edge', () => {
    const blend = blendMaskFor({ w: 20, h: 20 }, 4);
    expect(blend[0]).toBe(0);
    expect(blend[10 * 20 + 10]).toBe(1);
    expect(blend[10 * 20 + 1]).toBeGreaterThan(0);
    expect(blend[10 * 20 + 1]).toBeLessThan(1);
  });

  it('is fully opaque for a rect with zero feather', () => {
    expect(blendMaskFor({ w: 4, h: 4 }, 0).every(v => v === 1)).toBe(true);
  });

  it('keeps a raster mask at exactly 0 outside the selection and ramps up inside', () => {
    const w = 20;
    const h = 10;
    const mask = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 10; x < w; x++) mask[y * w + x] = 1;
    const blend = blendMaskFor({ w, h, mask }, 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < 10; x++) expect(blend[y * w + x]).toBe(0);
    const row = y => Array.from(blend.slice(y * w + 10, y * w + 19));
    const mid = row(5);
    expect(mid[0]).toBeLessThan(mid[4]);
    expect(mid[4]).toBeCloseTo(1, 1);
  });

  it('limits the radius for small regions', () => {
    const blend = blendMaskFor({ w: 6, h: 6 }, 30);
    expect(blend.every(v => v >= 0 && v <= 1)).toBe(true);
  });
});

describe('committing a raster selection', () => {
  function pixels(w, h, rgba) {
    const img = new ImageData(w, h);
    for (let i = 0; i < w * h; i++) img.data.set(rgba, i * 4);
    return img;
  }

  it('applies new pixels only inside the mask and keeps original pixels outside', () => {
    const { inpaint } = makeInpaint();
    inpaint.featherRadius = 0;
    const w = 8;
    const h = 4;
    const mask = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < 4; x++) mask[y * w + x] = 1;

    const written = {};
    const fakeCtx = { putImageData: (data) => { written.data = data; } };
    const result = inpaint._applyWithFeathering(
      fakeCtx, pixels(w, h, [255, 0, 0, 255]), 0, 0, w, h, null, pixels(w, h, [0, 0, 255, 255]), mask
    );

    expect(Array.from(result.data.slice(0, 4))).toEqual([255, 0, 0, 255]);
    expect(Array.from(result.data.slice(7 * 4, 7 * 4 + 4))).toEqual([0, 0, 255, 255]);
    expect(written.data).toBe(result);
  });

  it('keeps the raster selection after a commit and scales it with the placement', () => {
    const { inpaint, layer } = makeInpaint();
    selectRect(inpaint, 30, 20, 20, 20);
    inpaint.invertSelection();
    inpaint._extractToPanel();
    expect(layer).toBeTruthy();

    const image = document.createElement('canvas');
    image.width = 100;
    image.height = 80;
    inpaint.pasteImage(image);
    expect(inpaint.pendingPlacement.mask).toMatchObject({ w: 100, h: 80 });

    expect(inpaint.commitPendingPlacement()).toBe(true);
    expect(inpaint.selection.mask).toHaveLength(100 * 80);
    expect(inpaint.selection.polygon).toBeNull();
    expect(inpaint.pendingPlacement).toBeNull();
  });
});
