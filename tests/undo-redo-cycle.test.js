import { describe, it, expect, beforeEach, vi } from 'vitest';
import { LayerManager } from '../src/layer-manager.js';
import { HistoryManager } from '../src/history.js';
import { createUndoRedo } from '../src/undo-redo.js';

// undo -> redo -> undo must keep working: redo has to put the entry it applied
// back on the undo stack, for every entry kind.
describe('undo / redo cycles', () => {
  let lm;
  let history;
  let api;
  let id;

  beforeEach(() => {
    lm = new LayerManager();
    lm.setCanvasSize(40, 30);
    history = new HistoryManager();
    lm.history = history;
    id = lm.addTransparentLayer('Layer');
    history.clear(); // setup is not part of the history under test
    api = createUndoRedo({
      layerManager: lm,
      history,
      renderer: { requestRender: vi.fn() },
      moveTool: { resetTransformBox: vi.fn() },
      getActiveTool: () => 'brush',
      onPixelsChanged: vi.fn()
    });
  });

  it('puts a redone pixel edit back on the undo stack', () => {
    const ctx = lm.getLayer(id).canvas.getContext('2d');
    const before = ctx.getImageData(0, 0, 4, 4);
    history.push({ type: 'draw', layerId: id, x: 0, y: 0, w: 4, h: 4, imageData: before });

    api.undo();
    expect(history.undoStack).toHaveLength(0);
    expect(history.redoStack).toHaveLength(1);

    api.redo();
    expect(history.redoStack).toHaveLength(0);
    expect(history.undoStack).toHaveLength(1);
    expect(history.undoStack[0]).toMatchObject({ type: 'draw', layerId: id, x: 0, y: 0, w: 4, h: 4 });

    // The canvas mock already records calls; start counting from here.
    const put = vi.spyOn(ctx, 'putImageData');
    put.mockClear();
    api.undo();
    expect(put).toHaveBeenCalledTimes(1);
    expect(history.redoStack).toHaveLength(1);
  });

  it('keeps the remaining redo entries when redoing one step', () => {
    const ctx = lm.getLayer(id).canvas.getContext('2d');
    for (let i = 0; i < 3; i++) {
      history.push({ type: 'draw', layerId: id, x: i, y: 0, w: 2, h: 2, imageData: ctx.getImageData(0, 0, 2, 2) });
    }
    api.undo();
    api.undo();
    api.undo();
    expect(history.redoStack).toHaveLength(3);

    api.redo();
    expect(history.undoStack).toHaveLength(1);
    expect(history.redoStack).toHaveLength(2);

    api.undo();
    expect(history.undoStack).toHaveLength(0);
    expect(history.redoStack).toHaveLength(3);
  });

  it('cycles an added mask: undo, redo, undo', () => {
    const mask = lm.addMask(id);

    api.undo();
    expect(lm.getMask(id)).toBeNull();
    api.redo();
    expect(lm.getMask(id)).toBe(mask);
    api.undo();
    expect(lm.getMask(id)).toBeNull();
    api.redo();
    expect(lm.getMask(id)).toBe(mask);
  });

  it('cycles a removed mask and an applied mask', () => {
    const mask = lm.addMask(id);
    history.clear();
    lm.removeMask(id, { apply: true });
    expect(lm.getMask(id)).toBeNull();

    api.undo();
    expect(lm.getMask(id)).toBe(mask);
    api.redo();
    expect(lm.getMask(id)).toBeNull();
    api.undo();
    expect(lm.getMask(id)).toBe(mask);
  });

  it('cycles mask flag changes', () => {
    const mask = lm.addMask(id);
    history.clear();
    lm.toggleMaskEnabled(id);
    lm.toggleMaskLinked(id);
    expect(mask).toMatchObject({ enabled: false, linked: false });

    api.undo();
    expect(mask).toMatchObject({ enabled: false, linked: true });
    api.undo();
    expect(mask).toMatchObject({ enabled: true, linked: true });
    api.redo();
    expect(mask).toMatchObject({ enabled: false, linked: true });
    api.redo();
    expect(mask).toMatchObject({ enabled: false, linked: false });

    api.undo();
    api.undo();
    expect(mask).toMatchObject({ enabled: true, linked: true });
  });

  it('cycles mask pixel edits through the mask canvas', () => {
    lm.addMask(id);
    history.clear();
    const maskCtx = lm.getMask(id).canvas.getContext('2d');
    history.push({ type: 'draw', layerId: id, target: 'mask', x: 1, y: 1, w: 3, h: 3, imageData: maskCtx.getImageData(1, 1, 3, 3) });

    api.undo();
    api.redo();
    expect(history.undoStack[0]).toMatchObject({ target: 'mask', x: 1, y: 1, w: 3, h: 3 });
    const put = vi.spyOn(maskCtx, 'putImageData');
    put.mockClear();
    api.undo();
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('cycles a resize snapshot', () => {
    const layer = lm.getLayer(id);
    const original = layer.canvas;
    history.push({
      type: 'resize-project',
      canvasWidth: 40,
      canvasHeight: 30,
      layers: [{ id, canvas: original, w: 40, h: 30 }]
    });
    lm.setCanvasSize(20, 15);
    layer.canvas = document.createElement('canvas');
    layer.canvas.width = 20;
    layer.canvas.height = 15;
    const resized = layer.canvas;

    api.undo();
    expect(lm.canvasWidth).toBe(40);
    expect(layer.canvas).toBe(original);

    api.redo();
    expect(lm.canvasWidth).toBe(20);
    expect(layer.canvas).not.toBe(resized); // restored from a copy taken at undo time

    api.undo();
    expect(lm.canvasWidth).toBe(40);
    expect(layer.canvas.width).toBe(40);
  });

  it('cycles a layer add: undo removes it, redo restores the same layer, undo removes it again', () => {
    const second = lm.addTransparentLayer('Second');
    const layer = lm.getLayer(second);
    history.push({ type: 'layer-state', layerId: second, layer: null, index: 1, selectId: id });

    api.undo();
    expect(lm.getLayer(second)).toBeNull();
    api.redo();
    expect(lm.getLayer(second)).toBe(layer);
    api.undo();
    expect(lm.getLayer(second)).toBeNull();
    expect(history.redoStack).toHaveLength(1);
  });

  it('updates history memory accounting across a cycle', () => {
    const ctx = lm.getLayer(id).canvas.getContext('2d');
    history.push({ type: 'draw', layerId: id, x: 0, y: 0, w: 4, h: 4, imageData: ctx.getImageData(0, 0, 4, 4) });
    const bytes = history.estimatedMemoryBytes;

    api.undo();
    api.redo();
    expect(history.estimatedMemoryBytes).toBe(bytes);
  });
});
