import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { LayerManager } from '../src/layer-manager.js';
import { DrawTools } from '../src/draw-tools.js';
import { HistoryManager } from '../src/history.js';

const proto = CanvasRenderingContext2D.prototype;

describe('DrawTools painting a layer mask', () => {
  let lm;
  let history;
  let tools;
  let id;
  let layer;
  let layerCtx;
  let maskCtx;

  beforeEach(() => {
    lm = new LayerManager();
    lm.setCanvasSize(200, 150);
    history = new HistoryManager();
    tools = new DrawTools(lm, { requestRender: vi.fn(), render: vi.fn() }, history);
    id = lm.addTransparentLayer('Layer');
    layer = lm.getLayer(id);
    layerCtx = layer.canvas.getContext('2d');
  });

  afterEach(() => vi.restoreAllMocks());

  function addMask() {
    lm.addMask(id);
    maskCtx = layer.mask.canvas.getContext('2d');
  }

  /** Records [composite op, style] for every fill/stroke on a context. */
  function recordPaint(ctx) {
    const log = [];
    vi.spyOn(ctx, 'fill').mockImplementation(() => log.push(ctx.globalCompositeOperation));
    vi.spyOn(ctx, 'stroke').mockImplementation(() => log.push(ctx.globalCompositeOperation));
    return log;
  }

  it('keeps painting the layer when the edit target is the layer', () => {
    addMask();
    lm.setEditTarget('layer');
    const maskLog = recordPaint(maskCtx);
    const layerLog = recordPaint(layerCtx);
    tools.softness = 0;

    tools.onMouseDown({ x: 50, y: 50 }, 'brush');
    tools.onMouseMove({ x: 80, y: 60 }, 'brush');
    tools.onMouseUp();

    expect(maskLog).toEqual([]);
    expect(layerLog.length).toBeGreaterThan(0);
    expect(history.undoStack[0].target).toBe('layer');
  });

  it('paints white as reveal on the mask only', () => {
    addMask();
    const maskLog = recordPaint(maskCtx);
    const layerLog = recordPaint(layerCtx);
    tools.softness = 0;
    tools.brushColor = '#ffffff';

    tools.onMouseDown({ x: 50, y: 50 }, 'brush');
    tools.onMouseMove({ x: 80, y: 60 }, 'brush');
    tools.onMouseUp();

    expect(layerLog).toEqual([]);
    expect(maskLog).toEqual(['destination-out', 'lighter', 'destination-out', 'lighter']);
  });

  it('paints black and the eraser as hide', () => {
    addMask();
    const maskLog = recordPaint(maskCtx);
    tools.softness = 0;
    tools.brushColor = '#000000';

    tools.onMouseDown({ x: 50, y: 50 }, 'brush');
    tools.onMouseUp();
    expect(maskLog).toEqual(['destination-out']);

    maskLog.length = 0;
    tools.brushColor = '#ffffff';
    tools.onMouseDown({ x: 50, y: 50 }, 'eraser');
    tools.onMouseUp();
    expect(maskLog).toEqual(['destination-out']);
  });

  it('paints gray as a partial reveal level', () => {
    addMask();
    const stops = [];
    vi.spyOn(maskCtx, 'createRadialGradient').mockImplementation(() => ({
      addColorStop: (offset, color) => stops.push(color)
    }));
    tools.softness = 0.5;
    tools.brushColor = '#808080';

    tools.onMouseDown({ x: 50, y: 50 }, 'brush');
    tools.onMouseUp();

    const level = Number(/, ([\d.]+)\)$/.exec(stops[2])[1]);
    expect(level).toBeGreaterThan(0.49);
    expect(level).toBeLessThan(0.52);
  });

  it('uses the soft stamp path for line segments on a soft brush', () => {
    addMask();
    const maskLog = recordPaint(maskCtx);
    vi.spyOn(maskCtx, 'createRadialGradient').mockImplementation(() => ({ addColorStop: () => {} }));
    tools.softness = 0.5;
    tools.brushSize = 20;

    tools.onMouseDown({ x: 20, y: 20 }, 'brush');
    tools.onMouseMove({ x: 100, y: 20 }, 'brush');
    tools.onMouseUp();

    expect(maskLog.length).toBeGreaterThan(4);
    expect(maskLog.filter((op) => op === 'destination-out')).toHaveLength(maskLog.length / 2);
  });

  it('ignores alpha lock on the layer when painting the mask', () => {
    addMask();
    layer.alphaLock = true;
    const maskLog = recordPaint(maskCtx);
    tools.softness = 0;
    tools.onMouseDown({ x: 50, y: 50 }, 'brush');
    tools.onMouseUp();
    expect(maskLog).not.toContain('source-atop');
  });

  it('records a mask-targeted ROI entry that is smaller than the document', () => {
    addMask();
    tools.brushSize = 20;
    tools.onMouseDown({ x: 100, y: 80 }, 'brush');
    tools.onMouseMove({ x: 120, y: 90 }, 'brush');
    tools.onMouseUp();

    expect(history.undoStack).toHaveLength(1);
    const entry = history.undoStack[0];
    expect(entry).toMatchObject({ type: 'draw', layerId: id, target: 'mask' });
    expect(entry.x).toBeLessThanOrEqual(90);
    expect(entry.x + entry.w).toBeGreaterThanOrEqual(130);
    expect(entry.w * entry.h).toBeLessThan(200 * 150);
    expect(entry.imageData.width).toBe(entry.w);
  });

  it('snapshots the mask canvas, not the layer, before the stroke', () => {
    addMask();
    const maskDraw = [];
    const orig = proto.drawImage;
    const spy = vi.spyOn(proto, 'drawImage').mockImplementation(function (src, ...rest) {
      maskDraw.push(src);
      return orig.call(this, src, ...rest);
    });
    tools.onMouseDown({ x: 50, y: 50 }, 'brush');
    tools.onMouseUp();
    expect(maskDraw).toContain(layer.mask.canvas);
    expect(maskDraw).not.toContain(layer.canvas);
    spy.mockRestore();
  });

  it('does nothing for smudge and gradient while the mask is the target', () => {
    addMask();
    const layerLog = recordPaint(layerCtx);
    const maskLog = recordPaint(maskCtx);
    const fillRect = vi.spyOn(layerCtx, 'fillRect');

    tools.onMouseDown({ x: 50, y: 50 }, 'smudge');
    tools.onMouseMove({ x: 80, y: 50 }, 'smudge');
    tools.onMouseUp();
    tools.onGradientStart({ x: 10, y: 10 }, '#ffffff', '#000000', 'linear');
    tools.onGradientMove({ x: 100, y: 10 });
    tools.onGradientEnd({ x: 100, y: 10 });

    expect(history.undoStack).toHaveLength(0);
    expect(layerLog).toEqual([]);
    expect(maskLog).toEqual([]);
    expect(fillRect).not.toHaveBeenCalled();
  });

  it('records target "layer" for gradient undo entries on the layer', () => {
    tools.onGradientStart({ x: 10, y: 10 }, '#ffffff', '#000000', 'linear');
    tools.onGradientEnd({ x: 100, y: 10 });
    expect(history.undoStack[0].target).toBe('layer');
  });

  it('resets the mask stroke state after mouse up', () => {
    addMask();
    tools.onMouseDown({ x: 50, y: 50 }, 'brush');
    expect(tools._drawingMask).toBe(true);
    tools.onMouseUp();
    expect(tools._drawingMask).toBe(false);
  });
});
