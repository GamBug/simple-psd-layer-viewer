import { describe, it, expect, beforeEach, vi } from 'vitest';
import { LayerManager } from '../src/layer-manager.js';
import { HistoryManager } from '../src/history.js';
import {
  InpaintManager,
  INPAINT_HISTORY_LIMIT,
  pushCapped,
  placementHitThreshold,
  buildFeatherMask,
  traceMaskContours,
  polygonArea
} from '../src/inpaint.js';

function makeInpaint() {
  const layerManager = new LayerManager();
  layerManager.setCanvasSize(100, 80);
  const layerId = layerManager.addTransparentLayer('Background');
  const renderer = {
    inpaintPreview: null,
    selectionRect: null,
    selectionPolygon: null,
    requestRender: vi.fn(),
    render: vi.fn()
  };
  const inpaint = new InpaintManager(document.createElement('canvas'), layerManager, renderer, new HistoryManager());
  inpaint.notify = vi.fn();
  return { inpaint, layerManager, renderer, layer: layerManager.getLayer(layerId) };
}

function circleGrid(size, cx, cy, r) {
  const grid = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r) grid[y * size + x] = 1;
    }
  }
  return grid;
}

function maskArea(grid) {
  return grid.reduce((n, v) => n + (v >= 0.5 ? 1 : 0), 0);
}

function longest(contours) {
  return contours.reduce((a, b) => (b.length > a.length ? b : a));
}

describe('traceMaskContours', () => {
  it('closes the outline of an object touching all four crop edges', () => {
    const grid = circleGrid(200, 100, 100, 100);
    const outline = longest(traceMaskContours(grid, 200, 200));
    const ratio = polygonArea(outline) / maskArea(grid);
    expect(ratio).toBeGreaterThan(0.97);
    expect(ratio).toBeLessThan(1.03);
  });

  it('still traces an object well inside the crop', () => {
    const grid = circleGrid(200, 100, 100, 60);
    const outline = longest(traceMaskContours(grid, 200, 200));
    const ratio = polygonArea(outline) / maskArea(grid);
    expect(ratio).toBeGreaterThan(0.97);
    expect(ratio).toBeLessThan(1.03);
  });

  it('returns the crop rectangle for a fully filled mask instead of nothing', () => {
    const grid = new Float32Array(40 * 30).fill(1);
    const contours = traceMaskContours(grid, 40, 30);
    expect(contours.length).toBeGreaterThan(0);
    expect(polygonArea(longest(contours))).toBeGreaterThan(40 * 30 * 0.9);
  });

  it('keeps every point inside the crop bounds', () => {
    const grid = circleGrid(60, 30, 30, 30);
    for (const contour of traceMaskContours(grid, 60, 60)) {
      for (const p of contour) {
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.x).toBeLessThanOrEqual(60);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeLessThanOrEqual(60);
      }
    }
  });
});

describe('buildFeatherMask', () => {
  const w = 60;
  const h = 20;
  // Left half is "inside the polygon", right half outside.
  const coverage = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < 30; x++) coverage[y * w + x] = 1;

  it('ramps smoothly from the outline to full strength and stays zero outside', () => {
    const mask = buildFeatherMask(coverage, w, h, 10);
    const row = y => x => mask[y * w + x];
    const at = row(10);
    expect(at(35)).toBe(0);
    expect(at(29)).toBeLessThan(0.15);
    expect(at(20)).toBeGreaterThan(at(26));
    expect(at(26)).toBeGreaterThan(at(29));
    expect(at(15)).toBeGreaterThan(0.95);
    // A hard cut would jump from 1 to 0 in one pixel; the feathered edge must not.
    let steepest = 0;
    for (let x = 1; x < 30; x++) steepest = Math.max(steepest, Math.abs(at(x) - at(x - 1)));
    expect(steepest).toBeLessThan(0.25);
  });

  it('keeps a hard edge when the feather radius is zero', () => {
    const mask = buildFeatherMask(coverage, w, h, 0);
    expect(mask[10 * w + 29]).toBe(1);
    expect(mask[10 * w + 30]).toBe(0);
  });

  it('widens the transition as the radius grows', () => {
    const narrow = buildFeatherMask(coverage, w, h, 4);
    const wide = buildFeatherMask(coverage, w, h, 12);
    expect(wide[10 * w + 22]).toBeLessThan(narrow[10 * w + 22]);
  });
});

describe('placementHitThreshold', () => {
  it('is 6 canvas pixels at 100% zoom', () => {
    expect(placementHitThreshold(1)).toBe(6);
  });

  it('grows when zoomed out and shrinks when zoomed in so it stays constant on screen', () => {
    expect(placementHitThreshold(0.25)).toBe(24);
    expect(placementHitThreshold(2)).toBe(3);
  });

  it('falls back to 100% zoom for invalid values', () => {
    expect(placementHitThreshold(0)).toBe(6);
    expect(placementHitThreshold(NaN)).toBe(6);
  });
});

describe('pushCapped and inpaint history', () => {
  it('drops the oldest entries beyond the limit', () => {
    const list = [];
    for (let i = 0; i < 5; i++) pushCapped(list, i, 3);
    expect(list).toEqual([2, 3, 4]);
  });

  it('caps the recorded selections and skips an immediate repeat', () => {
    const { inpaint, layer } = makeInpaint();
    for (let i = 0; i < INPAINT_HISTORY_LIMIT + 10; i++) {
      inpaint._recordHistory(layer, i, 0, 10, 10, null);
    }
    expect(inpaint.inpaintHistory).toHaveLength(INPAINT_HISTORY_LIMIT);
    expect(inpaint.inpaintHistory[INPAINT_HISTORY_LIMIT - 1].x).toBe(INPAINT_HISTORY_LIMIT + 9);

    inpaint._recordHistory(layer, INPAINT_HISTORY_LIMIT + 9, 0, 10, 10, null);
    expect(inpaint.inpaintHistory).toHaveLength(INPAINT_HISTORY_LIMIT);
  });
});

describe('selection drag cancel', () => {
  it('Escape during a drag cancels it so releasing the mouse creates nothing', async () => {
    const { inpaint } = makeInpaint();
    inpaint.onMouseDown({ x: 10, y: 10 }, false);
    inpaint.onMouseMove({ x: 60, y: 60 }, false);
    inpaint.clearSelection();

    expect(inpaint._isSelecting).toBe(false);
    await inpaint.onMouseUp({ x: 60, y: 60 }, false);
    expect(inpaint.selection).toBeNull();
    expect(inpaint.isActive).toBe(false);
  });
});

describe('pending placement lifecycle', () => {
  let ctx;
  beforeEach(() => {
    ctx = makeInpaint();
    ctx.inpaint.selection = { x: 10, y: 12, w: 30, h: 20, polygon: null };
    ctx.inpaint.isActive = true;
  });

  it('cancelling a pending preview keeps the selection and its outline', () => {
    const { inpaint, renderer } = ctx;
    inpaint.pasteImage(document.createElement('canvas'));
    expect(renderer.selectionRect).toBeNull();

    expect(inpaint.cancelPendingPlacement()).toBe(true);
    expect(inpaint.hasPendingPlacement()).toBe(false);
    expect(renderer.inpaintPreview).toBeNull();
    expect(inpaint.selection).toMatchObject({ x: 10, y: 12, w: 30, h: 20 });
    expect(renderer.selectionRect).toBe(inpaint.selection);
    expect(inpaint.isActive).toBe(true);
  });

  it('restores a lasso outline when the preview is cancelled', () => {
    const { inpaint, renderer } = ctx;
    const polygon = [{ x: 10, y: 12 }, { x: 40, y: 12 }, { x: 25, y: 32 }];
    inpaint.selection = { x: 10, y: 12, w: 30, h: 20, polygon };
    inpaint.pasteImage(document.createElement('canvas'));
    inpaint.cancelPendingPlacement();
    expect(renderer.selectionPolygon).toBe(polygon);
    expect(renderer.selectionRect).toBeNull();
  });

  it('warns when the image is committed onto a hidden layer but still applies it', () => {
    const { inpaint, layer, history = inpaint.history } = ctx;
    layer.visible = false;
    inpaint.pasteImage(document.createElement('canvas'));

    expect(inpaint.commitPendingPlacement()).toBe(true);
    expect(inpaint.notify).toHaveBeenCalledTimes(1);
    expect(inpaint.notify.mock.calls[0][1]).toBe('warning');
    expect(history.undoStack).toHaveLength(1);
  });

  it('does not warn for a visible layer', () => {
    const { inpaint } = ctx;
    inpaint.pasteImage(document.createElement('canvas'));
    inpaint.commitPendingPlacement();
    expect(inpaint.notify).not.toHaveBeenCalled();
  });

  it('grabs the preview slightly outside its box and scales that grab zone with zoom', () => {
    const { inpaint } = ctx;
    inpaint.pasteImage(document.createElement('canvas'));
    // Box spans x 10..40. 20 canvas px left of it is only reachable when zoomed far out.
    expect(inpaint.onPlacementPointerDown({ x: -10, y: 22 }, 1)).toBe(false);
    expect(inpaint.onPlacementPointerDown({ x: -10, y: 22 }, 0.25)).toBe(true);
  });
});

describe('AI select stale results', () => {
  it('treats a changed selection, layer, pending preview or cleared state as stale', () => {
    const { inpaint, layer } = makeInpaint();
    inpaint.selection = { x: 0, y: 0, w: 20, h: 20, polygon: null };
    const startSelection = inpaint.selection;
    const token = ++inpaint._aiToken;

    expect(inpaint._isAiRunStale(token, startSelection, layer.id)).toBe(false);

    inpaint.selection = { ...startSelection };
    expect(inpaint._isAiRunStale(token, startSelection, layer.id)).toBe(true);
    inpaint.selection = startSelection;

    expect(inpaint._isAiRunStale(token, startSelection, 'other-layer')).toBe(true);

    inpaint.pendingPlacement = {};
    expect(inpaint._isAiRunStale(token, startSelection, layer.id)).toBe(true);
    inpaint.pendingPlacement = null;

    inpaint.clearSelection();
    expect(inpaint._isAiRunStale(token, startSelection, layer.id)).toBe(true);
  });

  it('a newer AI run invalidates an older one', () => {
    const { inpaint, layer } = makeInpaint();
    inpaint.selection = { x: 0, y: 0, w: 20, h: 20, polygon: null };
    const sel = inpaint.selection;
    const first = ++inpaint._aiToken;
    ++inpaint._aiToken;
    expect(inpaint._isAiRunStale(first, sel, layer.id)).toBe(true);
  });
});

describe('refreshPanel', () => {
  it('re-extracts the thumbnail only for an active selection without a pending preview', () => {
    const { inpaint, layer } = makeInpaint();
    expect(inpaint.refreshPanel()).toBe(false);

    inpaint.selection = { x: 5, y: 5, w: 20, h: 20, polygon: null };
    inpaint.isActive = true;
    expect(inpaint.refreshPanel()).toBe(true);

    inpaint.pendingPlacement = { layerId: layer.id };
    expect(inpaint.refreshPanel()).toBe(false);
  });
});
