import { describe, it, expect, beforeEach, vi } from 'vitest';
import { LayerManager } from '../src/layer-manager.js';
import { CanvasRenderer } from '../src/canvas-renderer.js';

describe('CanvasRenderer composite', () => {
  let lm;
  let renderer;
  let drawn;

  // Records each layer drawImage call together with the globalAlpha in effect at that moment.
  function recordDraws() {
    const ctx = renderer.ctx;
    drawn = [];
    vi.spyOn(ctx, 'drawImage').mockImplementation((source) => {
      drawn.push({ source, alpha: ctx.globalAlpha });
    });
  }

  function addLayer(name, { opacity = 1, visible = true, width = 800, height = 600 } = {}) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const id = lm.addLayer(name, canvas, opacity, visible);
    return { id, canvas };
  }

  beforeEach(() => {
    lm = new LayerManager();
    lm.setCanvasSize(800, 600);
    renderer = new CanvasRenderer(document.createElement('canvas'), lm);
  });

  it('skips hidden layers', () => {
    const shown = addLayer('Shown');
    const hidden = addLayer('Hidden', { visible: false });
    recordDraws();

    renderer.render();

    expect(drawn.map(d => d.source)).toEqual([shown.canvas]);
    expect(drawn.map(d => d.source)).not.toContain(hidden.canvas);
  });

  it('skips layers with opacity 0', () => {
    const shown = addLayer('Shown', { opacity: 0.5 });
    const transparent = addLayer('Zero opacity', { opacity: 0 });
    recordDraws();

    renderer.render();

    expect(drawn.map(d => d.source)).toEqual([shown.canvas]);
    expect(drawn.map(d => d.source)).not.toContain(transparent.canvas);
  });

  it('skips zero-width and zero-height layers', () => {
    const shown = addLayer('Shown');
    const zeroWidth = addLayer('Zero width', { width: 0 });
    const zeroHeight = addLayer('Zero height', { height: 0 });
    recordDraws();

    renderer.render();

    expect(drawn.map(d => d.source)).toEqual([shown.canvas]);
    expect(drawn.map(d => d.source)).not.toContain(zeroWidth.canvas);
    expect(drawn.map(d => d.source)).not.toContain(zeroHeight.canvas);
  });

  it('draws visible layers bottom to top with their own opacity', () => {
    const bottom = addLayer('Bottom', { opacity: 0.25 });
    const middle = addLayer('Middle', { opacity: 0.5 });
    const top = addLayer('Top', { opacity: 1 });
    recordDraws();

    renderer.render();

    expect(drawn.map(d => d.source)).toEqual([bottom.canvas, middle.canvas, top.canvas]);
    expect(drawn.map(d => d.alpha)).toEqual([0.25, 0.5, 1]);
  });

  it('keeps the draw order and opacity of visible layers when hidden or transparent layers are interleaved', () => {
    const bottom = addLayer('Bottom', { opacity: 0.3 });
    addLayer('Hidden', { visible: false, opacity: 1 });
    const middle = addLayer('Middle', { opacity: 0.6 });
    addLayer('Zero opacity', { opacity: 0 });
    const top = addLayer('Top', { opacity: 0.9 });
    recordDraws();

    renderer.render();

    expect(drawn.map(d => d.source)).toEqual([bottom.canvas, middle.canvas, top.canvas]);
    expect(drawn.map(d => d.alpha)).toEqual([0.3, 0.6, 0.9]);
  });

  it('draws nothing for layers when every layer is skipped', () => {
    addLayer('Hidden', { visible: false });
    addLayer('Zero opacity', { opacity: 0 });
    recordDraws();

    renderer.render();

    expect(drawn).toEqual([]);
  });
});

describe('CanvasRenderer rect cache', () => {
  it('re-measures the canvas after invalidateRect so pointer positions follow layout shifts', () => {
    const lm = new LayerManager();
    lm.setCanvasSize(100, 100);
    const canvas = document.createElement('canvas');
    canvas.width = 100;
    canvas.height = 100;
    const renderer = new CanvasRenderer(canvas, lm);

    let top = 0;
    vi.spyOn(canvas, 'getBoundingClientRect').mockImplementation(() => ({
      left: 0, top, width: 100, height: 100
    }));

    expect(renderer.getCanvasPos({ clientX: 10, clientY: 50 })).toEqual({ x: 10, y: 50 });

    // The options bar appears and pushes the canvas down 19px; stale cache is off by 19.
    top = 19;
    expect(renderer.getCanvasPos({ clientX: 10, clientY: 50 }).y).toBe(50);

    renderer.invalidateRect();
    expect(renderer.getCanvasPos({ clientX: 10, clientY: 50 }).y).toBe(31);
  });

  it('invalidates the cached rect when the observed layout resizes', () => {
    const observers = [];
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(cb) { this.cb = cb; observers.push(this); }
      observe() {}
    };
    try {
      const lm = new LayerManager();
      lm.setCanvasSize(100, 100);
      const parent = document.createElement('div');
      const canvas = document.createElement('canvas');
      parent.appendChild(canvas);
      const renderer = new CanvasRenderer(canvas, lm);

      let top = 0;
      vi.spyOn(canvas, 'getBoundingClientRect').mockImplementation(() => ({
        left: 0, top, width: 100, height: 100
      }));
      renderer.getRect();
      top = 19;
      observers[0].cb();
      expect(renderer.getRect().top).toBe(19);
    } finally {
      globalThis.ResizeObserver = original;
    }
  });
});
