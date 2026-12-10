import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { LayerManager } from '../src/layer-manager.js';
import { HistoryManager } from '../src/history.js';
import { createUndoRedo, isEntryApplicable } from '../src/undo-redo.js';
import {
  InpaintManager,
  INPAINT_LAYER_MEMORY_LIMIT_BYTES,
  blendMaskFor,
  buildPatchLayerImages,
  estimateLayerStackBytes,
  nextInpaintLayerName
} from '../src/inpaint.js';

const CW = 100;
const CH = 80;

function setup({ keepEditable = true } = {}) {
  const layerManager = new LayerManager();
  layerManager.setCanvasSize(CW, CH);
  const bottomId = layerManager.addTransparentLayer('Bottom');
  const targetId = layerManager.addTransparentLayer('Target');
  const topId = layerManager.addTransparentLayer('Top');
  layerManager.selectLayer(targetId);

  const history = new HistoryManager();
  layerManager.history = history;
  const renderer = {
    inpaintPreview: null,
    selectionRect: null,
    selectionPolygon: null,
    selectionMask: null,
    selectionOverlay: null,
    requestRender: vi.fn(),
    render: vi.fn()
  };
  const inpaint = new InpaintManager(document.createElement('canvas'), layerManager, renderer, history);
  inpaint.notify = vi.fn();
  inpaint.keepEditable = keepEditable;
  inpaint.featherRadius = 4;

  const undoRedo = createUndoRedo({
    layerManager,
    history,
    renderer,
    moveTool: { resetTransformBox: vi.fn() },
    getActiveTool: () => 'rect-select',
    onPixelsChanged: vi.fn()
  });
  return { layerManager, history, renderer, inpaint, undoRedo, bottomId, targetId, topId };
}

function selectRect(inpaint, x, y, w, h) {
  inpaint.selection = { x, y, w, h, polygon: null };
  inpaint.isActive = true;
  inpaint._syncSelectionOverlay();
}

function paste(inpaint) {
  const image = document.createElement('canvas');
  image.width = 8;
  image.height = 8;
  expect(inpaint.pasteImage(image)).toBe(true);
}

const names = (lm) => lm.layers.map(l => l.name);

describe('Inpaint as a separate masked layer', () => {
  let env;
  beforeEach(() => { env = setup(); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('creates one layer directly above the target, selects it, and leaves the target pixels alone', () => {
    const { inpaint, layerManager, targetId } = env;
    const targetPut = vi.spyOn(layerManager.getLayer(targetId).canvas.getContext('2d'), 'putImageData');
    selectRect(inpaint, 20, 10, 30, 20);
    paste(inpaint);

    expect(inpaint.commitPendingPlacement()).toBe(true);

    expect(names(layerManager)).toEqual(['Bottom', 'Target', 'Inpaint 1', 'Top']);
    const created = layerManager.getLayer(layerManager.selectedLayerId);
    expect(created.name).toBe('Inpaint 1');
    expect(created.visible).toBe(true);
    expect(created.canvas).toMatchObject({ width: CW, height: CH });
    expect(created.mask).toMatchObject({ enabled: true, linked: true });
    expect(created.mask.canvas).toMatchObject({ width: CW, height: CH });
    expect(targetPut).not.toHaveBeenCalled();
    expect(layerManager.getEditTarget()).toBe('layer');
    expect(inpaint.lastCommitCreatedLayer).toBe(true);
  });

  it('keeps the selection, clears the pending state, and shows the success toast', () => {
    const { inpaint, renderer } = env;
    selectRect(inpaint, 20, 10, 30, 20);
    paste(inpaint);
    inpaint.commitPendingPlacement();

    expect(inpaint.selection).toMatchObject({ x: 20, y: 10, w: 30, h: 20 });
    expect(inpaint.isActive).toBe(true);
    expect(inpaint.hasPendingPlacement()).toBe(false);
    expect(renderer.inpaintPreview).toBeNull();
    expect(inpaint.notify).toHaveBeenCalledWith('Đã tạo layer Inpaint. Dùng mask để chỉnh lại vùng.', 'success');
    // Recorded against the layer the patch was made for, so the region can be reselected.
    expect(inpaint.inpaintHistory.at(-1).layerName).toBe('Target');
  });

  it('records exactly one undo step; undo removes the layer and redo restores it with its mask', () => {
    const { inpaint, layerManager, history, undoRedo, targetId } = env;
    selectRect(inpaint, 20, 10, 30, 20);
    paste(inpaint);
    inpaint.commitPendingPlacement();

    expect(history.undoStack).toHaveLength(1);
    const created = layerManager.getLayer(layerManager.selectedLayerId);

    undoRedo.undo();
    expect(names(layerManager)).toEqual(['Bottom', 'Target', 'Top']);
    expect(layerManager.selectedLayerId).toBe(targetId);
    expect(history.undoStack).toHaveLength(0);
    expect(history.redoStack).toHaveLength(1);

    undoRedo.redo();
    expect(names(layerManager)).toEqual(['Bottom', 'Target', 'Inpaint 1', 'Top']);
    expect(layerManager.selectedLayerId).toBe(created.id);
    expect(layerManager.getLayer(created.id)).toBe(created);
    expect(created.mask.canvas.width).toBe(CW);
  });

  it('charges the detached layer to the history memory estimate while it waits for redo', () => {
    const { inpaint, history, undoRedo } = env;
    selectRect(inpaint, 20, 10, 30, 20);
    paste(inpaint);
    inpaint.commitPendingPlacement();
    undoRedo.undo();

    // Layer canvas + mask canvas, RGBA.
    expect(history.redoStack[0]._bytes).toBe(CW * CH * 4 * 2);
  });

  it('names every new layer uniquely', () => {
    const { inpaint, layerManager } = env;
    selectRect(inpaint, 20, 10, 30, 20);
    paste(inpaint);
    inpaint.commitPendingPlacement();
    paste(inpaint);
    inpaint.commitPendingPlacement();

    expect(names(layerManager).filter(n => n.startsWith('Inpaint'))).toEqual(['Inpaint 1', 'Inpaint 2']);
    // The second one was made for the first one, so it stacks directly above it.
    expect(names(layerManager)).toEqual(['Bottom', 'Target', 'Inpaint 1', 'Inpaint 2', 'Top']);
  });

  it('numbers past the highest existing name', () => {
    expect(nextInpaintLayerName([])).toBe('Inpaint 1');
    expect(nextInpaintLayerName([{ name: 'Inpaint 1' }, { name: 'Inpaint 7' }, { name: 'Inpaint copy' }])).toBe('Inpaint 8');
    expect(nextInpaintLayerName([{ name: 'inpaint 3' }, { name: 'My Inpaint 9' }])).toBe('Inpaint 1');
  });

  it('skips undo entries whose layer presence no longer matches', () => {
    const { inpaint, layerManager } = env;
    selectRect(inpaint, 20, 10, 30, 20);
    paste(inpaint);
    inpaint.commitPendingPlacement();
    const entry = env.history.undoStack[0];

    expect(isEntryApplicable(entry, layerManager)).toBe(true);
    layerManager.removeLayer(entry.layerId);
    expect(isEntryApplicable(entry, layerManager)).toBe(false);
    expect(isEntryApplicable({ type: 'layer-state', layerId: entry.layerId, layer: {}, index: 0 }, layerManager)).toBe(true);
  });
});

describe('Inpaint layer pixels and mask', () => {
  let env;
  let puts;

  beforeEach(() => {
    env = setup();
    puts = vi.spyOn(CanvasRenderingContext2D.prototype, 'putImageData');
  });
  afterEach(() => { vi.restoreAllMocks(); });

  /** putImageData calls made on a given canvas, as { image, x, y }. */
  function putsOn(canvas) {
    const calls = [];
    puts.mock.contexts.forEach((ctx, i) => {
      if (ctx.canvas === canvas) {
        const [image, x, y] = puts.mock.calls[i];
        calls.push({ image, x, y });
      }
    });
    return calls;
  }

  it('writes a mask whose alpha equals the committed feather, rect selection', () => {
    const { inpaint, layerManager } = env;
    selectRect(inpaint, 20, 10, 30, 20);
    paste(inpaint);
    inpaint.commitPendingPlacement();

    const created = layerManager.getLayer(layerManager.selectedLayerId);
    const [{ image, x, y }] = putsOn(created.mask.canvas);
    const blend = blendMaskFor({ w: 30, h: 20 }, 4);
    expect([x, y, image.width, image.height]).toEqual([20, 10, 30, 20]);
    for (let i = 0; i < blend.length; i++) {
      expect(image.data[i * 4 + 3]).toBe(Math.round(blend[i] * 255));
      expect(image.data[i * 4]).toBe(255);
    }
    // The soft edge really is soft and the middle is fully revealed.
    expect(image.data[3]).toBeLessThan(255);
    expect(image.data[(10 * 30 + 15) * 4 + 3]).toBe(255);
  });

  it('keeps the hole of an inverted raster selection hidden and feathers its borders', () => {
    const { inpaint, layerManager } = env;
    selectRect(inpaint, 30, 20, 20, 20);
    expect(inpaint.invertSelection()).toEqual({ ok: true });
    const sel = inpaint.selection;
    paste(inpaint);
    inpaint.commitPendingPlacement();

    const created = layerManager.getLayer(layerManager.selectedLayerId);
    const [{ image }] = putsOn(created.mask.canvas);
    const blend = blendMaskFor({ w: sel.w, h: sel.h, mask: sel.mask }, 4);
    for (let i = 0; i < blend.length; i++) {
      expect(image.data[i * 4 + 3]).toBe(Math.round(blend[i] * 255));
    }
    const holeCenter = ((20 + 10 - sel.y) * sel.w + (30 + 10 - sel.x)) * 4 + 3;
    expect(image.data[holeCenter]).toBe(0);
    expect(image.data[3]).toBeGreaterThanOrEqual(0);
  });

  it('matches the polygon feather the destructive commit uses', () => {
    const { inpaint, layerManager } = env;
    const polygon = [{ x: 20, y: 10 }, { x: 60, y: 14 }, { x: 40, y: 50 }];
    inpaint.selection = { x: 20, y: 10, w: 40, h: 40, polygon };
    inpaint.isActive = true;
    paste(inpaint);
    inpaint.commitPendingPlacement();

    const created = layerManager.getLayer(layerManager.selectedLayerId);
    const [{ image }] = putsOn(created.mask.canvas);
    const local = polygon.map(p => ({ x: p.x - 20, y: p.y - 10 }));
    const blend = blendMaskFor({ w: 40, h: 40, polygon: local }, 4);
    for (let i = 0; i < blend.length; i++) {
      expect(image.data[i * 4 + 3]).toBe(Math.round(blend[i] * 255));
    }
  });

  it('works for a selection that fills the whole canvas', () => {
    const { inpaint, layerManager } = env;
    selectRect(inpaint, 0, 0, CW, CH);
    paste(inpaint);
    expect(inpaint.commitPendingPlacement()).toBe(true);

    const created = layerManager.getLayer(layerManager.selectedLayerId);
    const [{ image, x, y }] = putsOn(created.mask.canvas);
    expect([x, y, image.width, image.height]).toEqual([0, 0, CW, CH]);
    expect(putsOn(created.canvas)[0]).toMatchObject({ x: 0, y: 0 });
  });

  it('places a patch the user stretched beyond the original selection box', () => {
    const { inpaint, layerManager } = env;
    selectRect(inpaint, 20, 10, 30, 20);
    paste(inpaint);
    inpaint.onPlacementPointerDown({ x: 50, y: 20 });
    // Dragging the east handle widens the patch to 60.
    expect(inpaint._placementDragMode).toBe('e');
    inpaint.onPlacementPointerMove({ x: 80, y: 20 });
    inpaint.onPlacementPointerUp();
    expect(inpaint.pendingPlacement.w).toBe(60);

    inpaint.commitPendingPlacement();
    const created = layerManager.getLayer(layerManager.selectedLayerId);
    const [{ image, x }] = putsOn(created.mask.canvas);
    expect([x, image.width, image.height]).toEqual([20, 60, 20]);
    expect(putsOn(created.canvas)[0].image.width).toBe(60);
    expect(inpaint.selection).toMatchObject({ x: 20, y: 10, w: 60, h: 20 });
  });

  it('builds mask alpha from the blend grid and keeps the patch pixels untouched', () => {
    const patch = new ImageData(2, 1);
    patch.data.set([10, 20, 30, 255, 40, 50, 60, 200]);
    const { mask, patch: stored } = buildPatchLayerImages(patch, Float32Array.from([1, 0.5]));

    expect(Array.from(mask.data)).toEqual([255, 255, 255, 255, 255, 255, 255, 128]);
    expect(Array.from(stored.data)).toEqual([10, 20, 30, 255, 40, 50, 60, 200]);
  });
});

describe('Inpaint with the option off', () => {
  it('overwrites the target pixels as before: no new layer, one pixel entry', () => {
    const env = setup({ keepEditable: false });
    const { inpaint, layerManager, history, targetId } = env;
    const targetPut = vi.spyOn(layerManager.getLayer(targetId).canvas.getContext('2d'), 'putImageData');
    selectRect(inpaint, 20, 10, 30, 20);
    paste(inpaint);

    expect(inpaint.commitPendingPlacement()).toBe(true);
    expect(names(layerManager)).toEqual(['Bottom', 'Target', 'Top']);
    expect(layerManager.selectedLayerId).toBe(targetId);
    expect(targetPut).toHaveBeenCalledTimes(1);
    expect(history.undoStack).toHaveLength(1);
    expect(history.undoStack[0]).toMatchObject({ type: 'inpaint', layerId: targetId, x: 20, y: 10, w: 30, h: 20 });
    expect(inpaint.lastCommitCreatedLayer).toBe(false);
    expect(inpaint.notify).not.toHaveBeenCalled();
  });

  it('still warns when the destructive target is hidden', () => {
    const env = setup({ keepEditable: false });
    env.layerManager.getLayer(env.targetId).visible = false;
    selectRect(env.inpaint, 20, 10, 30, 20);
    paste(env.inpaint);
    env.inpaint.commitPendingPlacement();

    expect(env.inpaint.notify).toHaveBeenCalledWith(expect.stringContaining('Layer đang bị ẩn'), 'warning');
  });
});

describe('Inpaint layer edge cases', () => {
  it('warns about a hidden target but still creates a visible Inpaint layer', () => {
    const env = setup();
    env.layerManager.getLayer(env.targetId).visible = false;
    selectRect(env.inpaint, 20, 10, 30, 20);
    paste(env.inpaint);

    expect(env.inpaint.commitPendingPlacement()).toBe(true);
    const created = env.layerManager.getLayer(env.layerManager.selectedLayerId);
    expect(created.visible).toBe(true);
    expect(env.inpaint.notify).toHaveBeenCalledWith(expect.stringContaining('Layer gốc đang bị ẩn'), 'warning');
  });

  it('ignores the alpha lock of the target because its pixels are never touched', () => {
    const env = setup();
    env.layerManager.getLayer(env.targetId).alphaLock = true;
    selectRect(env.inpaint, 20, 10, 30, 20);
    paste(env.inpaint);

    expect(env.inpaint.commitPendingPlacement()).toBe(true);
    expect(env.layerManager.getLayer(env.layerManager.selectedLayerId).alphaLock).toBe(false);
  });

  it('refuses a new layer over the memory limit, warns, and applies destructively instead', () => {
    const env = setup();
    // 12000 x 12000 x 4 bytes is already 0.58 GB per canvas; the new layer and mask push it past 1 GB.
    env.layerManager.setCanvasSize(12000, 12000);
    selectRect(env.inpaint, 20, 10, 30, 20);
    paste(env.inpaint);

    expect(env.inpaint.commitPendingPlacement()).toBe(true);
    expect(env.layerManager.layers).toHaveLength(3);
    expect(env.history.undoStack).toHaveLength(1);
    expect(env.history.undoStack[0].type).toBe('inpaint');
    expect(env.inpaint.lastCommitCreatedLayer).toBe(false);
    expect(env.inpaint.notify).toHaveBeenCalledWith(expect.stringContaining('Không thể tạo thêm layer Inpaint'), 'warning');
  });

  it('counts masks when estimating the layer stack', () => {
    const plain = { mask: null };
    const masked = { mask: { canvas: {} } };
    expect(estimateLayerStackBytes([plain, masked], 10, 10)).toBe(3 * 10 * 10 * 4);
    expect(INPAINT_LAYER_MEMORY_LIMIT_BYTES).toBe(1e9);
  });

  it('does nothing when the target layer was deleted while the image was pending', () => {
    const env = setup();
    selectRect(env.inpaint, 20, 10, 30, 20);
    paste(env.inpaint);
    env.layerManager.removeLayer(env.targetId);

    expect(env.inpaint.commitPendingPlacement()).toBe(false);
    expect(env.history.undoStack).toHaveLength(0);
    expect(names(env.layerManager)).toEqual(['Bottom', 'Top']);
  });

  it('commits nothing while no image is pending', () => {
    const env = setup();
    expect(env.inpaint.commitPendingPlacement()).toBe(false);
    expect(env.history.undoStack).toHaveLength(0);
  });
});
