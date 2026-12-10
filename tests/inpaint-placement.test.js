import { describe, it, expect, beforeEach, vi } from 'vitest';
import { LayerManager } from '../src/layer-manager.js';
import { HistoryManager } from '../src/history.js';
import { InpaintManager } from '../src/inpaint.js';

describe('Inpaint movable placement', () => {
  let layerManager;
  let history;
  let renderer;
  let inpaint;
  let layer;

  beforeEach(() => {
    layerManager = new LayerManager();
    layerManager.setCanvasSize(100, 80);
    const layerId = layerManager.addTransparentLayer('Background');
    layer = layerManager.getLayer(layerId);
    history = new HistoryManager();
    renderer = {
      inpaintPreview: null,
      selectionRect: null,
      selectionPolygon: null,
      requestRender: vi.fn(),
      render: vi.fn()
    };
    inpaint = new InpaintManager(document.createElement('canvas'), layerManager, renderer, history);
    inpaint.selection = { x: 10, y: 12, w: 30, h: 20, polygon: null };
    inpaint.isActive = true;
  });

  it('keeps a pasted image pending without changing the layer or undo history', () => {
    const putImageData = vi.spyOn(layer.canvas.getContext('2d'), 'putImageData');
    const image = document.createElement('canvas');
    image.width = 30;
    image.height = 20;

    expect(inpaint.pasteImage(image)).toBe(true);
    expect(inpaint.hasPendingPlacement()).toBe(true);
    expect(renderer.inpaintPreview).toBe(inpaint.pendingPlacement);
    expect(history.undoStack).toHaveLength(0);
    expect(putImageData).not.toHaveBeenCalled();
  });

  it('moves the pending image while keeping it inside the document', () => {
    const image = document.createElement('canvas');
    inpaint.pasteImage(image);

    expect(inpaint.onPlacementPointerDown({ x: 15, y: 17 })).toBe(true);
    expect(inpaint.onPlacementPointerMove({ x: 95, y: 75 })).toBe(true);
    expect(inpaint.pendingPlacement.x).toBe(70);
    expect(inpaint.pendingPlacement.y).toBe(60);
    expect(inpaint.onPlacementPointerUp()).toBe(true);
    expect(inpaint.hasPendingPlacement()).toBe(true);
  });

  it('resizes and stretches the pending image with edge handles', () => {
    const image = document.createElement('canvas');
    inpaint.pasteImage(image);

    // Drag the east handle to change width only.
    expect(inpaint.onPlacementPointerDown({ x: 40, y: 22 })).toBe(true);
    expect(inpaint.onPlacementPointerMove({ x: 55, y: 22 })).toBe(true);
    expect(inpaint.pendingPlacement).toMatchObject({ x: 10, y: 12, w: 45, h: 20 });
    inpaint.onPlacementPointerUp();

    // Drag the south handle to change height only.
    expect(inpaint.onPlacementPointerDown({ x: 32.5, y: 32 })).toBe(true);
    expect(inpaint.onPlacementPointerMove({ x: 32.5, y: 47 })).toBe(true);
    expect(inpaint.pendingPlacement).toMatchObject({ x: 10, y: 12, w: 45, h: 35 });
  });

  it('keeps the original aspect ratio when shift-resizing from a corner', () => {
    const image = document.createElement('canvas');
    inpaint.pasteImage(image);

    expect(inpaint.onPlacementPointerDown({ x: 40, y: 32 })).toBe(true);
    expect(inpaint.onPlacementPointerMove({ x: 55, y: 52 }, true)).toBe(true);
    expect(inpaint.pendingPlacement.w / inpaint.pendingPlacement.h).toBeCloseTo(1.5, 1);
  });

  it('commits at the moved position and creates undo only on confirmation', () => {
    const image = document.createElement('canvas');
    inpaint.pasteImage(image);
    inpaint.onPlacementPointerDown({ x: 15, y: 17 });
    inpaint.onPlacementPointerMove({ x: 45, y: 37 });
    inpaint.onPlacementPointerUp();

    expect(inpaint.commitPendingPlacement()).toBe(true);
    expect(inpaint.hasPendingPlacement()).toBe(false);
    expect(renderer.inpaintPreview).toBeNull();
    expect(history.undoStack).toHaveLength(1);
    expect(history.undoStack[0]).toMatchObject({
      type: 'inpaint',
      layerId: layer.id,
      x: 40,
      y: 32,
      w: 30,
      h: 20
    });
    expect(inpaint.selection).toMatchObject({ x: 40, y: 32, w: 30, h: 20 });
  });
});
