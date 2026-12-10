import { describe, it, expect, beforeEach, vi } from 'vitest';
import { HistoryManager } from '../src/history.js';
import { createUndoRedo, isEntryApplicable } from '../src/undo-redo.js';

function makeLayer(id) {
  const canvas = document.createElement('canvas');
  canvas.width = 10;
  canvas.height = 10;
  return { id, canvas };
}

function makeLayerManager(layers) {
  return {
    layers,
    canvasWidth: 10,
    canvasHeight: 10,
    getLayer: (id) => layers.find((l) => l.id === id) || null,
    setCanvasSize: vi.fn()
  };
}

describe('isEntryApplicable', () => {
  const lm = makeLayerManager([makeLayer('a')]);

  it('always applies resize entries', () => {
    expect(isEntryApplicable({ type: 'resize-project' }, lm)).toBe(true);
    expect(isEntryApplicable({ type: 'resize-layer', layerId: 'gone' }, lm)).toBe(true);
  });

  it('applies pixel entries only for existing layers', () => {
    expect(isEntryApplicable({ type: 'draw', layerId: 'a' }, lm)).toBe(true);
    expect(isEntryApplicable({ type: 'draw', layerId: 'gone' }, lm)).toBe(false);
  });
});

describe('createUndoRedo', () => {
  let history, layer, lm, renderer, moveTool, onPixelsChanged, activeTool, api;

  beforeEach(() => {
    history = new HistoryManager();
    layer = makeLayer('a');
    lm = makeLayerManager([layer]);
    renderer = { requestRender: vi.fn() };
    moveTool = { resetTransformBox: vi.fn() };
    onPixelsChanged = vi.fn();
    activeTool = 'select';
    api = createUndoRedo({
      layerManager: lm, history, renderer, moveTool,
      getActiveTool: () => activeTool, onPixelsChanged
    });
  });

  it('does nothing when there is nothing to undo or redo', () => {
    api.undo();
    api.redo();
    expect(onPixelsChanged).not.toHaveBeenCalled();
    expect(renderer.requestRender).not.toHaveBeenCalled();
  });

  it('undo restores the ROI, stores a redo entry and notifies', () => {
    const ctx = layer.canvas.getContext('2d');
    const put = vi.spyOn(ctx, 'putImageData');
    const before = ctx.getImageData(2, 3, 4, 5);
    history.push({ type: 'draw', layerId: 'a', x: 2, y: 3, w: 4, h: 5, imageData: before });

    api.undo();

    expect(put).toHaveBeenCalledWith(before, 2, 3);
    expect(history.canRedo).toBe(true);
    expect(history.canUndo).toBe(false);
    expect(renderer.requestRender).toHaveBeenCalled();
    expect(moveTool.resetTransformBox).toHaveBeenCalled();
    expect(onPixelsChanged).toHaveBeenCalledTimes(1);
  });

  it('uses full-canvas origin when the entry has no ROI', () => {
    const ctx = layer.canvas.getContext('2d');
    const put = vi.spyOn(ctx, 'putImageData');
    const before = ctx.getImageData(0, 0, 10, 10);
    history.push({ type: 'bg-remove', layerId: 'a', imageData: before });

    api.undo();
    expect(put).toHaveBeenCalledWith(before, 0, 0);
  });

  it('redo reapplies the redo entry', () => {
    const ctx = layer.canvas.getContext('2d');
    const after = ctx.getImageData(0, 0, 10, 10);
    history.pushRedo({ type: 'draw', layerId: 'a', imageData: after });
    const put = vi.spyOn(ctx, 'putImageData');

    api.redo();

    expect(put).toHaveBeenCalledWith(after, 0, 0);
    expect(onPixelsChanged).toHaveBeenCalledTimes(1);
  });

  it('skips entries of deleted layers', () => {
    const ctx = layer.canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, 10, 10);
    history.push({ type: 'draw', layerId: 'a', imageData: data });
    history.push({ type: 'draw', layerId: 'deleted', imageData: data });

    api.undo();

    expect(history.canUndo).toBe(false);
    expect(history.canRedo).toBe(true);
  });

  it('does not reset the transform box when another tool is active', () => {
    activeTool = 'brush';
    const ctx = layer.canvas.getContext('2d');
    history.push({ type: 'draw', layerId: 'a', imageData: ctx.getImageData(0, 0, 10, 10) });
    api.undo();
    expect(moveTool.resetTransformBox).not.toHaveBeenCalled();
    expect(onPixelsChanged).toHaveBeenCalled();
  });

  it('undoes a resize by restoring size and canvases, then queues a snapshot for redo', () => {
    const oldCanvas = makeLayer('a').canvas;
    history.push({
      type: 'resize-project', canvasWidth: 20, canvasHeight: 30,
      layers: [{ id: 'a', canvas: oldCanvas, w: 10, h: 10 }]
    });

    api.undo();

    expect(lm.setCanvasSize).toHaveBeenCalledWith(20, 30);
    expect(layer.canvas).toBe(oldCanvas);
    expect(history.canRedo).toBe(true);
    const redoEntry = history.popRedo();
    expect(redoEntry.canvasWidth).toBe(10);
    expect(redoEntry.layers).toHaveLength(1);
  });
});
