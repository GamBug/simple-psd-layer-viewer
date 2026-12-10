import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  MaskCompositor,
  alphaMaskToPsdPixels,
  applyMaskPaint,
  bakeMaskIntoLayer,
  cloneMask,
  createMaskCanvas,
  hasActiveMask,
  maskCanvasBytes,
  maskCanvasFromPsd,
  maskLevelFromRgb,
  normalizeMask,
  paintMaskDot,
  paintMaskLine,
  psdPixelsToAlphaMask
} from '../src/layer-mask.js';

const proto = CanvasRenderingContext2D.prototype;

function makeCanvas(w = 8, h = 6) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

function makeLayer(mask = null, w = 8, h = 6) {
  return { id: 'l', canvas: makeCanvas(w, h), mask };
}

/** Records drawImage calls with the composite operation in effect. */
function recordDrawImage() {
  const calls = [];
  vi.spyOn(proto, 'drawImage').mockImplementation(function (source) {
    calls.push({ ctx: this, source, op: this.globalCompositeOperation });
  });
  return calls;
}

afterEach(() => vi.restoreAllMocks());

describe('hasActiveMask', () => {
  it('is false without a mask, for a disabled mask and for an empty canvas', () => {
    expect(hasActiveMask(makeLayer(null))).toBe(false);
    expect(hasActiveMask(makeLayer({ canvas: makeCanvas(), enabled: false }))).toBe(false);
    expect(hasActiveMask(makeLayer({ canvas: makeCanvas(0, 0), enabled: true }))).toBe(false);
    expect(hasActiveMask(null)).toBe(false);
  });

  it('is true for an enabled mask with pixels', () => {
    expect(hasActiveMask(makeLayer({ canvas: makeCanvas(), enabled: true }))).toBe(true);
  });
});

describe('createMaskCanvas', () => {
  it('reveals everything by default with an opaque fill', () => {
    const fillRect = vi.spyOn(proto, 'fillRect');
    const canvas = createMaskCanvas(8, 6);
    expect([canvas.width, canvas.height]).toEqual([8, 6]);
    expect(fillRect).toHaveBeenCalledWith(0, 0, 8, 6);
  });

  it('hides everything for fill "hide" (no pixels written)', () => {
    const fillRect = vi.spyOn(proto, 'fillRect');
    const put = vi.spyOn(proto, 'putImageData');
    createMaskCanvas(8, 6, { fill: 'hide' });
    expect(fillRect).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it('rejects an unknown fill', () => {
    expect(() => createMaskCanvas(4, 4, { fill: 'half' })).toThrow(/Invalid mask fill/);
  });

  it('reveals only the selected cells and hides the rest', () => {
    const put = vi.spyOn(proto, 'putImageData');
    // 3x2 selection at (2,1): cells 0 and 4 selected.
    createMaskCanvas(8, 6, {
      selection: { x: 2, y: 1, w: 3, h: 2, data: Uint8Array.from([1, 0, 0, 0, 1, 0]) }
    });
    expect(put).toHaveBeenCalledTimes(1);
    const [image, x, y] = put.mock.calls[0];
    expect([x, y, image.width, image.height]).toEqual([2, 1, 3, 2]);
    const alpha = Array.from({ length: 6 }, (_, i) => image.data[i * 4 + 3]);
    expect(alpha).toEqual([255, 0, 0, 0, 255, 0]);
    expect(Array.from(image.data.slice(0, 4))).toEqual([255, 255, 255, 255]);
  });

  it('clips a selection that extends past the canvas', () => {
    const put = vi.spyOn(proto, 'putImageData');
    // 4x2 selection at (-1, 5): only column 1..3 of row 0 is inside (canvas is 8x6).
    createMaskCanvas(8, 6, {
      selection: { x: -1, y: 5, w: 4, h: 2, data: new Uint8Array(8).fill(1) }
    });
    const [image, x, y] = put.mock.calls[0];
    expect([x, y, image.width, image.height]).toEqual([0, 5, 3, 1]);
    expect(Array.from(image.data).every((v) => v === 255)).toBe(true);
  });

  it('writes nothing for a selection fully outside the canvas', () => {
    const put = vi.spyOn(proto, 'putImageData');
    createMaskCanvas(8, 6, { selection: { x: 20, y: 20, w: 2, h: 2, data: new Uint8Array(4).fill(1) } });
    expect(put).not.toHaveBeenCalled();
  });

  it('rejects malformed selection bitmaps', () => {
    expect(() => createMaskCanvas(8, 6, { selection: { x: 0, y: 0, w: 2, h: 2, data: new Uint8Array(3) } }))
      .toThrow(/Invalid selection bitmap/);
    expect(() => createMaskCanvas(8, 6, { selection: { x: 0, y: 0, w: 2 } })).toThrow(/Invalid selection bitmap/);
  });

  it('creates the canvas with a CPU-backed context', () => {
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
    createMaskCanvas(4, 4);
    expect(spy.mock.calls.every((c) => c[1] && c[1].willReadFrequently === true)).toBe(true);
  });
});

describe('cloneMask / normalizeMask / maskCanvasBytes', () => {
  it('clones into an independent canvas and keeps flags', () => {
    const mask = { canvas: makeCanvas(5, 4), enabled: false, linked: true };
    const draw = recordDrawImage();
    const copy = cloneMask(mask);
    expect(copy.canvas).not.toBe(mask.canvas);
    expect([copy.canvas.width, copy.canvas.height, copy.enabled, copy.linked]).toEqual([5, 4, false, true]);
    expect(draw[0].source).toBe(mask.canvas);
    expect(cloneMask(null)).toBeNull();
  });

  it('normalizes missing flags to enabled and linked', () => {
    const canvas = makeCanvas();
    expect(normalizeMask({ canvas })).toEqual({ canvas, enabled: true, linked: true });
    expect(normalizeMask({ canvas, enabled: false }).enabled).toBe(false);
    expect(normalizeMask(null)).toBeNull();
    expect(normalizeMask({})).toBeNull();
  });

  it('reports width x height x 4 bytes', () => {
    expect(maskCanvasBytes({ canvas: makeCanvas(10, 5) })).toBe(200);
    expect(maskCanvasBytes(null)).toBe(0);
  });
});

describe('MaskCompositor', () => {
  it('returns the layer canvas untouched when no mask applies', () => {
    const compositor = new MaskCompositor();
    const draw = recordDrawImage();
    const plain = makeLayer(null);
    const disabled = makeLayer({ canvas: makeCanvas(), enabled: false });

    expect(compositor.resolve(plain)).toBe(plain.canvas);
    expect(compositor.resolve(disabled)).toBe(disabled.canvas);
    expect(draw).toHaveLength(0);
    expect(compositor._canvas).toBeNull();
  });

  it('draws the layer then the mask with destination-in on a scratch canvas', () => {
    const compositor = new MaskCompositor();
    const draw = recordDrawImage();
    const layer = makeLayer({ canvas: makeCanvas(), enabled: true, linked: true });

    const result = compositor.resolve(layer);

    expect(result).not.toBe(layer.canvas);
    expect(result).not.toBe(layer.mask.canvas);
    expect(draw.map((d) => [d.source, d.op])).toEqual([
      [layer.canvas, 'source-over'],
      [layer.mask.canvas, 'destination-in']
    ]);
    // Layer pixels are never written.
    expect(draw.every((d) => d.ctx.canvas === result)).toBe(true);
  });

  it('reuses one scratch canvas across calls and layers, restoring the composite op', () => {
    const compositor = new MaskCompositor();
    const a = makeLayer({ canvas: makeCanvas(), enabled: true });
    const b = makeLayer({ canvas: makeCanvas(), enabled: true });
    const first = compositor.resolve(a);
    const second = compositor.resolve(b);
    expect(second).toBe(first);
    expect(first.getContext('2d').globalCompositeOperation).toBe('source-over');
  });

  it('clears the reused scratch and resizes it when the layer size changes', () => {
    const compositor = new MaskCompositor();
    const clear = vi.spyOn(proto, 'clearRect');
    const small = makeLayer({ canvas: makeCanvas(8, 6), enabled: true }, 8, 6);
    const scratch = compositor.resolve(small);
    expect(clear).not.toHaveBeenCalled();

    compositor.resolve(small);
    expect(clear).toHaveBeenCalledWith(0, 0, 8, 6);

    const big = makeLayer({ canvas: makeCanvas(16, 12), enabled: true }, 16, 12);
    expect(compositor.resolve(big)).toBe(scratch);
    expect([scratch.width, scratch.height]).toEqual([16, 12]);
  });

  describe('resolveRegion', () => {
    it('returns the layer canvas with the region offset when no mask applies', () => {
      const compositor = new MaskCompositor();
      const draw = recordDrawImage();
      const plain = makeLayer(null);
      const disabled = makeLayer({ canvas: makeCanvas(), enabled: false });

      expect(compositor.resolveRegion(plain, 2, 1, 4, 3)).toEqual({ canvas: plain.canvas, sx: 2, sy: 1 });
      expect(compositor.resolveRegion(disabled, 0, 0, 8, 6).canvas).toBe(disabled.canvas);
      expect(draw).toHaveLength(0);
      expect(compositor._canvas).toBeNull();
    });

    it('draws only the region of layer and mask on a region-sized scratch canvas', () => {
      const compositor = new MaskCompositor();
      const calls = [];
      vi.spyOn(proto, 'drawImage').mockImplementation(function (source, ...args) {
        calls.push({ ctx: this, source, args, op: this.globalCompositeOperation });
      });
      const layer = makeLayer({ canvas: makeCanvas(), enabled: true }, 80, 60);

      const result = compositor.resolveRegion(layer, 10, 5, 20, 12);

      expect(result.canvas).not.toBe(layer.canvas);
      expect([result.canvas.width, result.canvas.height, result.sx, result.sy]).toEqual([20, 12, 0, 0]);
      expect(calls.map((c) => [c.source, c.op, c.args])).toEqual([
        [layer.canvas, 'source-over', [10, 5, 20, 12, 0, 0, 20, 12]],
        [layer.mask.canvas, 'destination-in', [10, 5, 20, 12, 0, 0, 20, 12]]
      ]);
      expect(result.canvas.getContext('2d').globalCompositeOperation).toBe('source-over');
    });

    it('clears and reuses the scratch for the same region size, resizing for another', () => {
      const compositor = new MaskCompositor();
      const clear = vi.spyOn(proto, 'clearRect');
      const layer = makeLayer({ canvas: makeCanvas(), enabled: true }, 80, 60);

      const first = compositor.resolveRegion(layer, 0, 0, 20, 12).canvas;
      expect(clear).not.toHaveBeenCalled();
      expect(compositor.resolveRegion(layer, 5, 5, 20, 12).canvas).toBe(first);
      expect(clear).toHaveBeenCalledWith(0, 0, 20, 12);
      expect(compositor.resolveRegion(layer, 0, 0, 7, 9).canvas).toBe(first);
      expect([first.width, first.height]).toEqual([7, 9]);
    });
  });

  it('release frees the scratch canvas and the next resolve recreates it', () => {
    const compositor = new MaskCompositor();
    const layer = makeLayer({ canvas: makeCanvas(), enabled: true });
    const scratch = compositor.resolve(layer);

    compositor.release();

    expect(compositor._canvas).toBeNull();
    expect([scratch.width, scratch.height]).toEqual([0, 0]);
    const again = compositor.resolve(layer);
    expect(again).not.toBe(scratch);
    expect([again.width, again.height]).toEqual([8, 6]);
    expect(() => new MaskCompositor().release()).not.toThrow();
  });
});

describe('bakeMaskIntoLayer', () => {
  it('multiplies the layer alpha by the mask with destination-in', () => {
    const draw = recordDrawImage();
    const layer = makeLayer({ canvas: makeCanvas(), enabled: true });
    bakeMaskIntoLayer(layer);
    expect(draw).toHaveLength(1);
    expect(draw[0].source).toBe(layer.mask.canvas);
    expect(draw[0].op).toBe('destination-in');
    expect(draw[0].ctx.canvas).toBe(layer.canvas);
  });

  it('does nothing without a mask', () => {
    const draw = recordDrawImage();
    bakeMaskIntoLayer(makeLayer(null));
    expect(draw).toHaveLength(0);
  });
});

describe('maskLevelFromRgb', () => {
  it('maps white, black and gray to reveal levels', () => {
    expect(maskLevelFromRgb({ r: 255, g: 255, b: 255 })).toBe(1);
    expect(maskLevelFromRgb({ r: 0, g: 0, b: 0 })).toBe(0);
    expect(maskLevelFromRgb({ r: 128, g: 128, b: 128 })).toBeCloseTo(128 / 255, 2);
  });

  it('weights green above red above blue', () => {
    const r = maskLevelFromRgb({ r: 255, g: 0, b: 0 });
    const g = maskLevelFromRgb({ r: 0, g: 255, b: 0 });
    const b = maskLevelFromRgb({ r: 0, g: 0, b: 255 });
    expect(g).toBeGreaterThan(r);
    expect(r).toBeGreaterThan(b);
  });
});

describe('mask painting', () => {
  function ops() {
    const log = [];
    vi.spyOn(proto, 'fill').mockImplementation(function () { log.push([this.globalCompositeOperation, this.fillStyle]); });
    vi.spyOn(proto, 'stroke').mockImplementation(function () { log.push([this.globalCompositeOperation, this.strokeStyle]); });
    return log;
  }

  it('hide (level 0) only removes reveal', () => {
    const log = ops();
    const ctx = makeCanvas().getContext('2d');
    paintMaskDot(ctx, 4, 3, 2, 0, 0);
    expect(log.map(([op]) => op)).toEqual(['destination-out']);
  });

  it('reveal (level 1) clears then adds the full amount back', () => {
    const log = ops();
    const ctx = makeCanvas().getContext('2d');
    paintMaskDot(ctx, 4, 3, 2, 0, 1);
    expect(log).toEqual([
      ['destination-out', '#ffffff'],
      ['lighter', '#ffffff']
    ]);
  });

  it('partial level scales the added alpha, so the mask is pulled toward the level', () => {
    const log = ops();
    const ctx = makeCanvas().getContext('2d');
    paintMaskLine(ctx, 0, 0, 4, 4, 3, 0.5);
    expect(log.map(([op]) => op)).toEqual(['destination-out', 'lighter']);
    expect(log[1][1]).toMatch(/0\.5\)$/);
  });

  it('soft dabs use a radial gradient whose stops are scaled', () => {
    const ctx = makeCanvas().getContext('2d');
    const stops = [];
    vi.spyOn(ctx, 'createRadialGradient').mockImplementation(() => ({
      addColorStop: (offset, color) => stops.push([offset, color])
    }));
    paintMaskDot(ctx, 4, 3, 2, 0.5, 0.25);
    // destination-out gradient (scale 1) then lighter gradient (scale 0.25).
    expect(stops).toEqual([
      [0, 'rgba(255, 255, 255, 1)'], [1, 'rgba(255, 255, 255, 0)'],
      [0, 'rgba(255, 255, 255, 0.25)'], [1, 'rgba(255, 255, 255, 0)']
    ]);
  });

  it('restores the context state after painting', () => {
    const ctx = makeCanvas().getContext('2d');
    ctx.globalCompositeOperation = 'source-over';
    applyMaskPaint(ctx, 0.5, () => {});
    expect(ctx.globalCompositeOperation).toBe('source-over');
  });
});

describe('PSD pixel conversion', () => {
  it('moves the alpha reveal into the gray channels and back losslessly', () => {
    const alpha = [0, 1, 37, 128, 254, 255];
    const rgba = new Uint8ClampedArray(alpha.length * 4);
    alpha.forEach((a, i) => { rgba[i * 4 + 3] = a; });

    const psd = alphaMaskToPsdPixels({ width: 3, height: 2, data: rgba });
    expect(Array.from({ length: 6 }, (_, i) => psd.data[i * 4])).toEqual(alpha);
    expect(Array.from({ length: 6 }, (_, i) => psd.data[i * 4 + 3])).toEqual(Array(6).fill(255));

    const back = psdPixelsToAlphaMask(psd);
    expect(Array.from({ length: 6 }, (_, i) => back[i * 4 + 3])).toEqual(alpha);
    expect(Array.from(back.slice(0, 3))).toEqual([255, 255, 255]);
  });
});

describe('maskCanvasFromPsd', () => {
  it('places the mask rectangle at its offset and keeps defaultColor elsewhere', () => {
    const put = vi.spyOn(proto, 'putImageData');
    const fillRect = vi.spyOn(proto, 'fillRect');
    const data = new Uint8ClampedArray(2 * 1 * 4);
    data[0] = 10;
    data[4] = 200;
    const canvas = maskCanvasFromPsd(
      { left: 3, top: 2, defaultColor: 255, imageData: { width: 2, height: 1, data } }, 8, 6
    );

    expect([canvas.width, canvas.height]).toEqual([8, 6]);
    expect(fillRect).toHaveBeenCalledWith(0, 0, 8, 6);
    const [image, x, y] = put.mock.calls[0];
    expect([x, y]).toEqual([3, 2]);
    expect([image.data[3], image.data[7]]).toEqual([10, 200]);
  });

  it('does not fill when defaultColor is 0 and tolerates a mask without pixels', () => {
    const put = vi.spyOn(proto, 'putImageData');
    const fillRect = vi.spyOn(proto, 'fillRect');
    maskCanvasFromPsd({ defaultColor: 0 }, 8, 6);
    expect(fillRect).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it('fills the whole document for an empty mask with defaultColor 255', () => {
    const fillRect = vi.spyOn(proto, 'fillRect');
    maskCanvasFromPsd({ defaultColor: 255 }, 8, 6);
    expect(fillRect).toHaveBeenCalledWith(0, 0, 8, 6);
  });

  it('offsets by the layer origin only for position-relative masks', () => {
    const put = vi.spyOn(proto, 'putImageData');
    const pixels = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
    maskCanvasFromPsd({ left: 1, top: 1, imageData: pixels }, 8, 6, { left: 4, top: 3 });
    maskCanvasFromPsd({ left: 1, top: 1, positionRelativeToLayer: true, imageData: pixels }, 8, 6, { left: 4, top: 3 });
    expect([put.mock.calls[0][1], put.mock.calls[0][2]]).toEqual([1, 1]);
    expect([put.mock.calls[1][1], put.mock.calls[1][2]]).toEqual([5, 4]);
  });

  it('reads pixels from a canvas when imageData is absent', () => {
    const source = makeCanvas(2, 2);
    const getImageData = vi.spyOn(proto, 'getImageData');
    maskCanvasFromPsd({ canvas: source }, 8, 6);
    expect(getImageData).toHaveBeenCalledWith(0, 0, 2, 2);
  });
});
