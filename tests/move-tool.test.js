import { describe, it, expect, beforeEach, vi } from 'vitest';
import { LayerManager } from '../src/layer-manager.js';
import { MoveTool } from '../src/move-tool.js';
import { HistoryManager } from '../src/history.js';

describe('MoveTool & Layer Bounds Unit Tests', () => {
  let lm;
  let history;
  let moveTool;
  let mockRenderer;

  beforeEach(() => {
    lm = new LayerManager();
    lm.setCanvasSize(400, 300);
    history = new HistoryManager();
    mockRenderer = { requestRender: () => {}, render: () => {} };
    moveTool = new MoveTool(lm, mockRenderer, history);
  });

  it('should calculate layer content bounding box correctly', () => {
    const id = lm.addTransparentLayer('Layer 1');
    const layer = lm.getLayer(id);
    const ctx = layer.canvas.getContext('2d');

    // Mock getImageData for vitest-canvas-mock
    const mockData = new Uint8ClampedArray(400 * 300 * 4);
    for (let y = 80; y < 130; y++) {
      for (let x = 100; x < 150; x++) {
        const idx = (y * 400 + x) * 4;
        mockData[idx + 3] = 255;
      }
    }
    ctx.getImageData = () => ({ data: mockData, width: 400, height: 300 });

    const bounds = moveTool.getLayerBounds(layer);
    expect(bounds.x).toBe(100);
    expect(bounds.y).toBe(80);
    expect(bounds.w).toBe(50);
    expect(bounds.h).toBe(50);
  });

  it('should return default bounds for empty layer', () => {
    const id = lm.addTransparentLayer('Empty Layer');
    const layer = lm.getLayer(id);

    const bounds = moveTool.getLayerBounds(layer);
    expect(bounds.x).toBe(0);
    expect(bounds.y).toBe(0);
    expect(bounds.w).toBe(400);
    expect(bounds.h).toBe(300);
  });

  it('should identify handle hit detection correctly', () => {
    const box = { x: 100, y: 100, w: 100, h: 100, rotation: 0 };
    const handles = moveTool.getHandlePositions(box);

    // Top-left handle (nw) should be at (100, 100)
    const nwHit = moveTool.hitTestHandle({ x: 100, y: 100 }, handles, 10);
    expect(nwHit).toBe('nw');

    // Rotation handle (rot) should be above top-center (150, 80)
    const rotHit = moveTool.hitTestHandle({ x: 150, y: 75 }, handles, 10);
    expect(rotHit).toBe('rot');
  });

  it('shows resize handles as soon as the Move tool is activated', () => {
    const id = lm.addTransparentLayer('Layer 1');
    const layer = lm.getLayer(id);
    vi.spyOn(moveTool, 'getLayerBounds').mockReturnValue({ x: 20, y: 30, w: 80, h: 60 });

    moveTool.activate();

    expect(mockRenderer.transformOverlay.box).toMatchObject({ x: 20, y: 30, w: 80, h: 60 });
    expect(mockRenderer.transformOverlay.handles.e).toEqual({ x: 100, y: 60 });
    expect(layer.id).toBe(id);
  });

  it('resizes a layer by dragging a Move edge handle', () => {
    const id = lm.addTransparentLayer('Layer 1');
    const layer = lm.getLayer(id);
    vi.spyOn(moveTool, 'getLayerBounds').mockReturnValue({ x: 100, y: 80, w: 50, h: 50 });
    vi.spyOn(moveTool, 'renderTransformedLayer').mockImplementation(() => {});

    moveTool.activate();
    moveTool.onMouseDown({ x: 150, y: 105 });
    moveTool.onMouseMove({ x: 180, y: 105 });

    expect(moveTool._dragMode).toBe('e');
    expect(moveTool._activeTransformBox).toMatchObject({ x: 100, y: 80, w: 80, h: 50 });
    expect(layer.id).toBe(id);
  });

  it('does not re-apply rotation on the drag that follows a rotation', () => {
    lm.addTransparentLayer('Layer 1');
    vi.spyOn(moveTool, 'getLayerBounds').mockReturnValue({ x: 100, y: 100, w: 100, h: 100 });
    const render = vi.spyOn(moveTool, 'renderTransformedLayer').mockImplementation(() => {});

    moveTool.activate();
    moveTool.onMouseDown({ x: 150, y: 75 }); // rotation handle
    moveTool.onMouseMove({ x: 250, y: 150 });
    expect(moveTool._dragMode).toBe('rot');
    expect(moveTool._activeTransformBox.rotation).not.toBe(0);
    moveTool.onMouseUp();

    moveTool.onMouseDown({ x: 150, y: 150 });
    moveTool.onMouseMove({ x: 170, y: 160 });
    expect(moveTool._dragMode).toBe('translate');
    expect(render.mock.calls.at(-1)[0].rotation).toBe(0);
  });

  it('finds bounds at the canvas edges and ignores near-transparent pixels', () => {
    const id = lm.addTransparentLayer('Edge');
    const layer = lm.getLayer(id);
    const data = new Uint8ClampedArray(400 * 300 * 4);
    data[3] = 255; // (0,0)
    data[((299 * 400) + 399) * 4 + 3] = 255; // (399,299)
    data[((50 * 400) + 50) * 4 + 3] = 5; // below threshold
    layer.canvas.getContext('2d').getImageData = () => ({ data, width: 400, height: 300 });

    expect(moveTool.getLayerBounds(layer)).toEqual({ x: 0, y: 0, w: 400, h: 300 });
  });
});
