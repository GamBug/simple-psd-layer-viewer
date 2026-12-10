import { describe, it, expect, beforeEach } from 'vitest';
import { LayerManager } from '../src/layer-manager.js';
import { DrawTools } from '../src/draw-tools.js';
import { HistoryManager } from '../src/history.js';

describe('DrawTools Bounding-Box Localized Undo Unit Tests', () => {
  let lm;
  let history;
  let drawTools;
  let mockRenderer;

  beforeEach(() => {
    lm = new LayerManager();
    lm.setCanvasSize(800, 600);
    history = new HistoryManager();
    mockRenderer = { requestRender: () => {}, render: () => {} };
    drawTools = new DrawTools(lm, mockRenderer, history);
  });

  it('should calculate localized bounding box ROI on stroke end', () => {
    const id = lm.addTransparentLayer('Layer 1');
    lm.selectLayer(id);

    drawTools.brushSize = 20;
    drawTools.onMouseDown({ x: 100, y: 100 }, 'brush');
    drawTools.onMouseMove({ x: 150, y: 120 }, 'brush');
    drawTools.onMouseUp();

    expect(history.undoStack.length).toBe(1);
    const entry = history.undoStack[0];
    expect(entry.type).toBe('draw');
    expect(entry.layerId).toBe(id);
    expect(entry.x).toBeDefined();
    expect(entry.y).toBeDefined();
    expect(entry.w).toBeDefined();
    expect(entry.h).toBeDefined();

    // The ROI bounding box should cover (100,100) to (150,120) with brush radius padding
    expect(entry.x).toBeLessThanOrEqual(90);
    expect(entry.y).toBeLessThanOrEqual(90);
    expect(entry.x + entry.w).toBeGreaterThanOrEqual(160);
    expect(entry.y + entry.h).toBeGreaterThanOrEqual(130);
    // Should be significantly smaller than full 800x600 canvas
    expect(entry.w * entry.h).toBeLessThan(800 * 600);
  });

  it('should record an eraser stroke with its localized ROI', () => {
    const id = lm.addTransparentLayer('Layer 1');
    lm.selectLayer(id);

    drawTools.brushSize = 20;
    drawTools.onMouseDown({ x: 300, y: 250 }, 'eraser');
    drawTools.onMouseMove({ x: 340, y: 270 }, 'eraser');
    drawTools.onMouseUp();

    const entry = history.undoStack[0];
    expect(entry.type).toBe('draw');
    expect(entry.layerId).toBe(id);
    expect(entry.x).toBeLessThanOrEqual(290);
    expect(entry.y).toBeLessThanOrEqual(240);
    expect(entry.x + entry.w).toBeGreaterThanOrEqual(350);
    expect(entry.y + entry.h).toBeGreaterThanOrEqual(280);
  });

  it('gradient respects alpha lock', () => {
    const id = lm.addTransparentLayer('Layer 1');
    lm.selectLayer(id);
    const layer = lm.getLayer(id);
    const ctx = layer.canvas.getContext('2d');
    const ops = [];
    const origFill = ctx.fillRect.bind(ctx);
    ctx.fillRect = (...a) => { ops.push(ctx.globalCompositeOperation); return origFill(...a); };

    const runGradient = () => {
      drawTools.onGradientStart({ x: 10, y: 10 }, '#ff0000', '#0000ff', 'linear');
      drawTools.onGradientEnd({ x: 200, y: 10 });
    };
    runGradient();
    layer.alphaLock = true;
    runGradient();

    expect(ops).toEqual(['source-over', 'source-atop']);
  });
});
