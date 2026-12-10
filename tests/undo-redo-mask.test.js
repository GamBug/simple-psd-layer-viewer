import { describe, it, expect, beforeEach, vi } from 'vitest';
import { LayerManager } from '../src/layer-manager.js';
import { HistoryManager } from '../src/history.js';
import { createUndoRedo, isEntryApplicable } from '../src/undo-redo.js';

describe('mask undo / redo', () => {
  let lm;
  let history;
  let api;
  let onPixelsChanged;
  let id;

  beforeEach(() => {
    lm = new LayerManager();
    lm.setCanvasSize(40, 30);
    history = new HistoryManager();
    lm.history = history;
    id = lm.addTransparentLayer('Layer');
    history.clear(); // setup is not part of the history under test
    onPixelsChanged = vi.fn();
    api = createUndoRedo({
      layerManager: lm,
      history,
      renderer: { requestRender: vi.fn() },
      moveTool: { resetTransformBox: vi.fn() },
      getActiveTool: () => 'brush',
      onPixelsChanged
    });
  });

  describe('isEntryApplicable', () => {
    it('requires the layer for every mask entry', () => {
      expect(isEntryApplicable({ type: 'mask-state', layerId: 'gone', mask: null }, lm)).toBe(false);
      expect(isEntryApplicable({ type: 'mask-flags', layerId: 'gone' }, lm)).toBe(false);
      expect(isEntryApplicable({ type: 'draw', target: 'mask', layerId: 'gone' }, lm)).toBe(false);
    });

    it('applies mask-state entries to any existing layer', () => {
      expect(isEntryApplicable({ type: 'mask-state', layerId: id, mask: null }, lm)).toBe(true);
    });

    it('needs an existing mask for mask pixel edits and flag changes', () => {
      expect(isEntryApplicable({ type: 'draw', target: 'mask', layerId: id }, lm)).toBe(false);
      expect(isEntryApplicable({ type: 'mask-flags', layerId: id }, lm)).toBe(false);
      lm.addMask(id);
      expect(isEntryApplicable({ type: 'draw', target: 'mask', layerId: id }, lm)).toBe(true);
      expect(isEntryApplicable({ type: 'mask-flags', layerId: id }, lm)).toBe(true);
    });

    it('treats layer-target and untargeted pixel entries as before', () => {
      expect(isEntryApplicable({ type: 'draw', target: 'layer', layerId: id }, lm)).toBe(true);
      expect(isEntryApplicable({ type: 'draw', layerId: id }, lm)).toBe(true);
    });
  });

  it('undoes and redoes adding a mask, keeping the same mask canvas', () => {
    const mask = lm.addMask(id);

    api.undo();
    expect(lm.getMask(id)).toBeNull();
    expect(history.canRedo).toBe(true);
    expect(onPixelsChanged).toHaveBeenCalledTimes(1);

    api.redo();
    expect(lm.getMask(id)).toBe(mask);
  });

  it('undoes removing a mask and redoes the removal', () => {
    const mask = lm.addMask(id);
    history.clear();
    lm.removeMask(id);
    expect(lm.getMask(id)).toBeNull();

    api.undo();
    expect(lm.getMask(id)).toBe(mask);

    api.redo();
    expect(lm.getMask(id)).toBeNull();
  });

  it('undoes "apply mask" by restoring the layer pixels and the mask', () => {
    const mask = lm.addMask(id);
    history.clear();
    const layerCtx = lm.getLayer(id).canvas.getContext('2d');
    lm.removeMask(id, { apply: true });
    const before = history.undoStack[0].imageData;
    const put = vi.spyOn(layerCtx, 'putImageData');

    api.undo();

    expect(put).toHaveBeenCalledWith(before, 0, 0);
    expect(lm.getMask(id)).toBe(mask);
    // Redo holds the applied pixels and "no mask".
    const redoEntry = history.redoStack[0];
    expect(redoEntry.mask).toBeNull();
    expect(redoEntry.imageData.width).toBe(40);

    put.mockClear();
    api.redo();
    expect(put).toHaveBeenCalledWith(redoEntry.imageData, 0, 0);
    expect(lm.getMask(id)).toBeNull();
  });

  it('undoes and redoes enable and link toggles', () => {
    lm.addMask(id);
    history.clear();
    lm.toggleMaskEnabled(id);
    lm.toggleMaskLinked(id);
    expect(lm.getMask(id)).toMatchObject({ enabled: false, linked: false });

    api.undo();
    expect(lm.getMask(id)).toMatchObject({ enabled: false, linked: true });
    api.undo();
    expect(lm.getMask(id)).toMatchObject({ enabled: true, linked: true });

    api.redo();
    expect(lm.getMask(id)).toMatchObject({ enabled: false, linked: true });
    api.redo();
    expect(lm.getMask(id)).toMatchObject({ enabled: false, linked: false });
  });

  it('swaps a mask ROI on the mask canvas, not on the layer', () => {
    const mask = lm.addMask(id);
    const maskCtx = mask.canvas.getContext('2d');
    const layerCtx = lm.getLayer(id).canvas.getContext('2d');
    const before = maskCtx.getImageData(2, 3, 4, 5);
    history.push({ type: 'draw', target: 'mask', layerId: id, x: 2, y: 3, w: 4, h: 5, imageData: before });
    const maskPut = vi.spyOn(maskCtx, 'putImageData');
    const layerPut = vi.spyOn(layerCtx, 'putImageData');

    api.undo();

    expect(maskPut).toHaveBeenCalledWith(before, 2, 3);
    expect(layerPut).not.toHaveBeenCalled();
    const redoEntry = history.redoStack[0];
    expect(redoEntry).toMatchObject({ target: 'mask', layerId: id, x: 2, y: 3, w: 4, h: 5 });

    maskPut.mockClear();
    api.redo();
    expect(maskPut).toHaveBeenCalledWith(redoEntry.imageData, 2, 3);
  });

  it('steps back through a paint stroke and the add that preceded it, in order', () => {
    const mask = lm.addMask(id);
    const maskCtx = mask.canvas.getContext('2d');
    history.push({
      type: 'draw', target: 'mask', layerId: id, x: 0, y: 0, w: 5, h: 5,
      imageData: maskCtx.getImageData(0, 0, 5, 5)
    });
    const put = vi.spyOn(maskCtx, 'putImageData');

    api.undo(); // stroke
    expect(put).toHaveBeenCalledTimes(1);
    expect(lm.getMask(id)).toBe(mask);

    api.undo(); // add
    expect(lm.getMask(id)).toBeNull();
    expect(history.canUndo).toBe(false);
  });

  it('skips mask pixel entries once their mask is gone', () => {
    const mask = lm.addMask(id);
    history.push({
      type: 'draw', target: 'mask', layerId: id, x: 0, y: 0, w: 2, h: 2,
      imageData: mask.canvas.getContext('2d').getImageData(0, 0, 2, 2)
    });
    lm.getLayer(id).mask = null; // mask discarded outside history

    api.undo();

    // The stale stroke is dropped and the add is undone instead (already no mask: still safe).
    expect(history.canUndo).toBe(false);
    expect(lm.getMask(id)).toBeNull();
  });

  it('snapshots and restores mask canvases for resize entries', () => {
    const mask = lm.addMask(id);
    const layer = lm.getLayer(id);
    const oldMaskCanvas = document.createElement('canvas');
    const oldLayerCanvas = document.createElement('canvas');
    history.push({
      type: 'resize-project', canvasWidth: 80, canvasHeight: 60,
      layers: [{ id, canvas: oldLayerCanvas, maskCanvas: oldMaskCanvas, w: 40, h: 30 }]
    });

    api.undo();

    expect(layer.canvas).toBe(oldLayerCanvas);
    expect(layer.mask.canvas).toBe(oldMaskCanvas);
    const redoEntry = history.redoStack[0];
    expect(redoEntry.layers[0].maskCanvas).toBeDefined();
    expect(redoEntry.layers[0].maskCanvas).not.toBe(mask.canvas);
  });
});

describe('history memory accounting for masks', () => {
  it('counts a detached mask canvas and a stored layer image together', () => {
    const history = new HistoryManager();
    const canvas = document.createElement('canvas');
    canvas.width = 10;
    canvas.height = 10;
    history.push({ type: 'mask-state', layerId: 'a', mask: { canvas } });
    expect(history.estimatedMemoryBytes).toBe(400);

    history.push({
      type: 'mask-state', layerId: 'a', mask: { canvas },
      imageData: { data: new Uint8ClampedArray(400) }
    });
    expect(history.estimatedMemoryBytes).toBe(400 + 800);

    history.popUndo();
    expect(history.estimatedMemoryBytes).toBe(400);
  });

  it('keeps the baseline for entries that hold no pixels', () => {
    const history = new HistoryManager();
    history.push({ type: 'mask-state', layerId: 'a', mask: null });
    history.push({ type: 'mask-flags', layerId: 'a', enabled: true, linked: true });
    expect(history.estimatedMemoryBytes).toBe(2048);
  });

  it('includes mask canvases of resize snapshots', () => {
    const history = new HistoryManager();
    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = 10;
    maskCanvas.height = 10;
    history.push({
      type: 'resize-project',
      layers: [{ id: 'a', w: 10, h: 10, maskCanvas }, { id: 'b', w: 10, h: 10 }]
    });
    expect(history.estimatedMemoryBytes).toBe(400 + 400 + 400);
  });

  it('evicts oldest entries when masks push memory over the limit', () => {
    const history = new HistoryManager(80, 1000);
    const canvas = document.createElement('canvas');
    canvas.width = 10;
    canvas.height = 10;
    for (let i = 0; i < 4; i++) history.push({ type: 'mask-state', layerId: 'a', mask: { canvas } });
    expect(history.undoStack.length).toBeLessThanOrEqual(2);
    expect(history.estimatedMemoryBytes).toBeLessThanOrEqual(1000);
  });
});
