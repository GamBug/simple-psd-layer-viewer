import { describe, it, expect, beforeEach, vi } from 'vitest';
import { LayerManager } from '../src/layer-manager.js';
import { CanvasRenderer } from '../src/canvas-renderer.js';

describe('CanvasRenderer layer masks', () => {
  let lm;
  let renderer;
  let drawn;

  function recordDraws() {
    const ctx = renderer.ctx;
    drawn = [];
    vi.spyOn(ctx, 'drawImage').mockImplementation((source) => {
      drawn.push({ source, alpha: ctx.globalAlpha, op: ctx.globalCompositeOperation });
    });
  }

  function addLayer(name, opts = {}) {
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 600;
    return { id: lm.addLayer(name, canvas, opts.opacity ?? 1, opts.visible ?? true, opts.blendMode || 'source-over'), canvas };
  }

  beforeEach(() => {
    lm = new LayerManager();
    lm.setCanvasSize(800, 600);
    renderer = new CanvasRenderer(document.createElement('canvas'), lm);
  });

  it('draws mask-less layers straight from their own canvas and never allocates the scratch', () => {
    const a = addLayer('A');
    const b = addLayer('B', { opacity: 0.5 });
    recordDraws();

    renderer.render();

    expect(drawn.map((d) => d.source)).toEqual([a.canvas, b.canvas]);
    expect(renderer._maskCompositor._canvas).toBeNull();
  });

  it('draws a masked layer through a scratch canvas without changing opacity or blend mode', () => {
    const plain = addLayer('Plain');
    const masked = addLayer('Masked', { opacity: 0.4, blendMode: 'multiply' });
    lm.addMask(masked.id);
    recordDraws();

    renderer.render();

    expect(drawn).toHaveLength(2);
    expect(drawn[0].source).toBe(plain.canvas);
    expect(drawn[1].source).not.toBe(masked.canvas);
    expect(drawn[1].source).toBe(renderer._maskCompositor._canvas);
    expect(drawn[1].alpha).toBe(0.4);
    expect(drawn[1].op).toBe('multiply');
  });

  it('does not touch the layer pixels when masking', () => {
    const masked = addLayer('Masked');
    lm.addMask(masked.id);
    const layerCtx = masked.canvas.getContext('2d');
    const draw = vi.spyOn(layerCtx, 'drawImage');
    const put = vi.spyOn(layerCtx, 'putImageData');
    const clear = vi.spyOn(layerCtx, 'clearRect');

    renderer.render();

    expect(draw).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });

  it('draws a layer with a disabled mask directly', () => {
    const layer = addLayer('Layer');
    lm.addMask(layer.id);
    lm.toggleMaskEnabled(layer.id);
    recordDraws();

    renderer.render();

    expect(drawn.map((d) => d.source)).toEqual([layer.canvas]);
  });

  it('keeps skipping hidden and zero-opacity layers even when masked', () => {
    const hidden = addLayer('Hidden', { visible: false });
    const clear = addLayer('Zero', { opacity: 0 });
    lm.addMask(hidden.id);
    lm.addMask(clear.id);
    recordDraws();

    renderer.render();

    expect(drawn).toHaveLength(0);
    expect(renderer._maskCompositor._canvas).toBeNull();
  });

  it('reuses the same scratch canvas across frames and layers', () => {
    const a = addLayer('A');
    const b = addLayer('B');
    lm.addMask(a.id);
    lm.addMask(b.id);
    recordDraws();

    renderer.render();
    renderer.render();

    const sources = new Set(drawn.map((d) => d.source));
    expect(sources.size).toBe(1);
  });
});
