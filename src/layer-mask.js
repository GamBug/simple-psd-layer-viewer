/**
 * Raster layer masks: pure helpers shared by the layer manager, renderer,
 * painting tools, undo/redo and PSD import/export.
 *
 * Representation
 * --------------
 * A layer may own `layer.mask = { canvas, enabled, linked }`.
 *   - `canvas` is document-sized. The ALPHA channel of each pixel is the reveal
 *     amount: 255 shows the layer pixel, 0 hides it, values in between are
 *     partial. The RGB channels are not meaningful (white by convention).
 *     This lets the renderer apply a mask with a single `destination-in` draw.
 *   - `enabled === false` keeps the mask data but ignores it when compositing.
 *   - `linked` is stored for the UI; the mask never moves with the layer today.
 * Layers with `mask === null` are composited exactly as before.
 */

/** Mask canvases are read back for undo ROIs and PSD export, like layer canvases. */
export const MASK_CONTEXT_OPTIONS = { willReadFrequently: true };

export const MASK_FILL_REVEAL = 'reveal';
export const MASK_FILL_HIDE = 'hide';

const REVEAL_STYLE = (alpha) => `rgba(255, 255, 255, ${alpha})`;

/** True when the layer has a mask that currently affects compositing. */
export function hasActiveMask(layer) {
  const mask = layer && layer.mask;
  return Boolean(mask && mask.enabled && mask.canvas && mask.canvas.width && mask.canvas.height);
}

/** Bytes of RGBA pixel memory held by a mask canvas (0 when there is no mask). */
export function maskCanvasBytes(mask) {
  return mask && mask.canvas ? mask.canvas.width * mask.canvas.height * 4 : 0;
}

/**
 * Validates a selection bitmap `{ x, y, w, h, data }` (see selection-mask-ops:
 * `data` holds w*h cells, any non-zero cell is selected).
 */
function assertBitmap(bitmap) {
  const ok = bitmap && Number.isFinite(bitmap.x) && Number.isFinite(bitmap.y) &&
    Number.isInteger(bitmap.w) && Number.isInteger(bitmap.h) && bitmap.w >= 0 && bitmap.h >= 0 &&
    bitmap.data && bitmap.data.length === bitmap.w * bitmap.h;
  if (!ok) throw new TypeError('Invalid selection bitmap: expected { x, y, w, h, data } with w*h cells.');
}

/**
 * Creates a document-sized mask canvas.
 * @param {number} width
 * @param {number} height
 * @param {{ fill?: 'reveal'|'hide', selection?: {x:number,y:number,w:number,h:number,data:ArrayLike<number>}|null }} [options]
 *   `selection` reveals the selected cells and hides everything else; it takes
 *   precedence over `fill`.
 */
export function createMaskCanvas(width, height, { fill = MASK_FILL_REVEAL, selection = null } = {}) {
  if (fill !== MASK_FILL_REVEAL && fill !== MASK_FILL_HIDE) {
    throw new TypeError(`Invalid mask fill "${fill}": expected "reveal" or "hide".`);
  }
  if (selection) assertBitmap(selection);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', MASK_CONTEXT_OPTIONS);

  if (selection) {
    paintBitmapReveal(ctx, selection, width, height);
  } else if (fill === MASK_FILL_REVEAL) {
    ctx.fillStyle = REVEAL_STYLE(1);
    ctx.fillRect(0, 0, width, height);
  }
  return canvas;
}

/** Writes the selected cells of `bitmap` into an empty (fully hidden) mask context. */
function paintBitmapReveal(ctx, bitmap, canvasW, canvasH) {
  const x0 = Math.max(0, Math.floor(bitmap.x));
  const y0 = Math.max(0, Math.floor(bitmap.y));
  const x1 = Math.min(canvasW, Math.floor(bitmap.x) + bitmap.w);
  const y1 = Math.min(canvasH, Math.floor(bitmap.y) + bitmap.h);
  const w = x1 - x0;
  const h = y1 - y0;
  if (w <= 0 || h <= 0) return;

  const image = ctx.createImageData(w, h);
  const out = image.data;
  const offX = x0 - Math.floor(bitmap.x);
  const offY = y0 - Math.floor(bitmap.y);
  for (let py = 0; py < h; py++) {
    const srcRow = (py + offY) * bitmap.w + offX;
    for (let px = 0; px < w; px++) {
      if (!bitmap.data[srcRow + px]) continue;
      const i = (py * w + px) * 4;
      out[i] = 255;
      out[i + 1] = 255;
      out[i + 2] = 255;
      out[i + 3] = 255;
    }
  }
  ctx.putImageData(image, x0, y0);
}

/** Copy of a mask (new canvas, same flags). */
export function cloneMask(mask) {
  if (!mask || !mask.canvas) return null;
  const canvas = document.createElement('canvas');
  canvas.width = mask.canvas.width;
  canvas.height = mask.canvas.height;
  canvas.getContext('2d', MASK_CONTEXT_OPTIONS).drawImage(mask.canvas, 0, 0);
  return { canvas, enabled: Boolean(mask.enabled), linked: Boolean(mask.linked) };
}

/** Normalizes caller-provided mask data into the stored shape, or null. */
export function normalizeMask(mask) {
  if (!mask || !mask.canvas) return null;
  return {
    canvas: mask.canvas,
    enabled: mask.enabled === undefined ? true : Boolean(mask.enabled),
    linked: mask.linked === undefined ? true : Boolean(mask.linked)
  };
}

/**
 * Reusable offscreen scratch used to draw a layer through its mask without
 * touching the layer pixels. `resolve(layer)` returns the canvas to draw: the
 * layer's own canvas when no mask applies, otherwise the shared scratch canvas
 * (valid until the next `resolve` call).
 */
export class MaskCompositor {
  constructor() {
    this._canvas = null;
    this._ctx = null;
  }

  resolve(layer) {
    if (!hasActiveMask(layer)) return layer.canvas;

    const { width, height } = layer.canvas;
    if (!this._canvas) {
      this._canvas = document.createElement('canvas');
      this._ctx = this._canvas.getContext('2d');
    }
    if (this._canvas.width !== width || this._canvas.height !== height) {
      this._canvas.width = width;
      this._canvas.height = height;
    } else {
      this._ctx.clearRect(0, 0, width, height);
    }

    const ctx = this._ctx;
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(layer.canvas, 0, 0);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(layer.mask.canvas, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    return this._canvas;
  }

  /**
   * Like `resolve`, but only for the w*h region at (x, y). Returns
   * `{ canvas, sx, sy }`: draw `canvas` from (sx, sy) to read that region. A layer
   * without an active mask is returned as is (offsets x, y); otherwise the scratch
   * canvas is sized to the region instead of the whole document, and the region
   * holds exactly the pixels `resolve` would produce there.
   */
  resolveRegion(layer, x, y, w, h) {
    if (!hasActiveMask(layer)) return { canvas: layer.canvas, sx: x, sy: y };

    if (!this._canvas) {
      this._canvas = document.createElement('canvas');
      this._ctx = this._canvas.getContext('2d');
    }
    if (this._canvas.width !== w || this._canvas.height !== h) {
      this._canvas.width = w;
      this._canvas.height = h;
    } else {
      this._ctx.clearRect(0, 0, w, h);
    }

    const ctx = this._ctx;
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(layer.canvas, x, y, w, h, 0, 0, w, h);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(layer.mask.canvas, x, y, w, h, 0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';
    return { canvas: this._canvas, sx: 0, sy: 0 };
  }

  /** Drops the scratch canvas so its pixel memory can be reclaimed; the next resolve recreates it. */
  release() {
    if (this._canvas) {
      this._canvas.width = 0;
      this._canvas.height = 0;
    }
    this._canvas = null;
    this._ctx = null;
  }
}

/** Bakes the layer's mask into its own pixels (destructive). Ignores alpha lock. */
export function bakeMaskIntoLayer(layer) {
  if (!layer || !layer.mask || !layer.mask.canvas) return;
  const ctx = layer.canvas.getContext('2d');
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(layer.mask.canvas, 0, 0);
  ctx.restore();
}

// ────────── Painting ──────────

/**
 * Reveal level (0..1) a brush color paints into a mask: its luminance, so
 * white reveals, black hides and gray reveals partially.
 */
export function maskLevelFromRgb({ r, g, b }) {
  const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return Math.max(0, Math.min(1, Math.round(luma * 255) / 255));
}

/**
 * One mask paint operation: pulls the existing reveal toward `level` by the
 * coverage `paint` draws. It first clears the covered amount (destination-out)
 * and then adds `level` of it back (lighter), which is an exact
 * `a' = a * (1 - c) + level * c` for coverage c. `paint(ctx, scale)` must draw
 * the shape in white with alpha multiplied by `scale`.
 */
export function applyMaskPaint(ctx, level, paint) {
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  paint(ctx, 1);
  if (level > 0) {
    ctx.globalCompositeOperation = 'lighter';
    paint(ctx, level);
  }
  ctx.restore();
}

/** A round dab; radial falloff when softness > 0, hard edge otherwise. */
export function paintMaskDot(ctx, x, y, radius, softness, level) {
  applyMaskPaint(ctx, level, (c, scale) => {
    if (softness > 0) {
      const inner = Math.max(0, radius * (1 - softness));
      const grad = c.createRadialGradient(x, y, inner, x, y, radius);
      grad.addColorStop(0, REVEAL_STYLE(scale));
      grad.addColorStop(1, REVEAL_STYLE(0));
      c.fillStyle = grad;
    } else {
      c.fillStyle = REVEAL_STYLE(scale);
    }
    c.beginPath();
    c.arc(x, y, radius, 0, Math.PI * 2);
    c.fill();
  });
}

/** A hard-edged round-capped line segment. */
export function paintMaskLine(ctx, x1, y1, x2, y2, width, level) {
  applyMaskPaint(ctx, level, (c, scale) => {
    c.lineWidth = width;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.strokeStyle = REVEAL_STYLE(scale);
    c.beginPath();
    c.moveTo(x1, y1);
    c.lineTo(x2, y2);
    c.stroke();
  });
}

// ────────── PSD conversion ──────────

/**
 * Converts an alpha-reveal RGBA buffer into the grayscale layout ag-psd writes
 * (the red channel carries the mask value).
 */
export function alphaMaskToPsdPixels(imageData) {
  const { width, height, data } = imageData;
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < out.length; i += 4) {
    const v = data[i + 3];
    out[i] = v;
    out[i + 1] = v;
    out[i + 2] = v;
    out[i + 3] = 255;
  }
  return { width, height, data: out };
}

/** Pixel data -> RGBA with white color and the gray value as alpha. Tolerates RGBA or gray sources. */
export function psdPixelsToAlphaMask(source, target = null) {
  const { width, height, data } = source;
  const out = target || new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height * 4; i += 4) {
    out[i] = 255;
    out[i + 1] = 255;
    out[i + 2] = 255;
    out[i + 3] = data[i];
  }
  return out;
}

/** True when an ag-psd layer carries a mask this app imports. */
export function hasPsdMask(psdLayer) {
  return Boolean(psdLayer && psdLayer.mask);
}

/**
 * Builds a document-sized mask canvas from an ag-psd layer mask.
 * Pixels outside the mask rectangle take `defaultColor` (0 or 255 in PSD).
 * Accepts either `imageData` (useImageData reads) or `canvas` (default reads).
 */
export function maskCanvasFromPsd(psdMask, docWidth, docHeight, origin = { left: 0, top: 0 }) {
  const canvas = document.createElement('canvas');
  canvas.width = docWidth;
  canvas.height = docHeight;
  const ctx = canvas.getContext('2d', MASK_CONTEXT_OPTIONS);

  const defaultColor = Math.max(0, Math.min(255, Number(psdMask.defaultColor) || 0));
  if (defaultColor > 0) {
    ctx.fillStyle = REVEAL_STYLE(defaultColor / 255);
    ctx.fillRect(0, 0, docWidth, docHeight);
  }

  let pixels = psdMask.imageData || null;
  if (!pixels && psdMask.canvas && psdMask.canvas.width && psdMask.canvas.height) {
    const src = psdMask.canvas;
    pixels = src.getContext('2d').getImageData(0, 0, src.width, src.height);
  }
  if (!pixels || !pixels.width || !pixels.height) return canvas;

  const offsetX = psdMask.positionRelativeToLayer ? (origin.left || 0) : 0;
  const offsetY = psdMask.positionRelativeToLayer ? (origin.top || 0) : 0;
  const left = (psdMask.left || 0) + offsetX;
  const top = (psdMask.top || 0) + offsetY;

  const image = ctx.createImageData(pixels.width, pixels.height);
  psdPixelsToAlphaMask(pixels, image.data);
  // putImageData replaces the covered pixels, so the rectangle overrides defaultColor.
  ctx.putImageData(image, left, top);
  return canvas;
}
