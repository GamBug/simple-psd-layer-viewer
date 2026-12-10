import { hasActiveMask } from './layer-mask.js';

/**
 * Eyedropper / Color Picker Tool.
 * Samples pixel color from composite rendering of all visible layers, each seen
 * through its enabled mask (what the user sees on the canvas).
 */
export class EyedropperTool {
  constructor(layerManager, renderer) {
    this.layerManager = layerManager;
    this.renderer = renderer;

    this.sampleCanvas = document.createElement('canvas');
    this.sampleCanvas.width = 1;
    this.sampleCanvas.height = 1;
    // Every use of this 1x1 canvas ends in a getImageData readback, so ask for a
    // CPU-backed context; a GPU-backed one stalls on each readback.
    this.sampleCtx = this.sampleCanvas.getContext('2d', { willReadFrequently: true });

    // Created on first use: only masked layers need it.
    this._maskedCanvas = null;
    this._maskedCtx = null;
  }

  /**
   * Draws the one sampled pixel of a masked layer (layer pixel x mask reveal)
   * into a 1x1 scratch canvas and returns it.
   */
  _maskedPixel(layer, x, y) {
    if (!this._maskedCanvas) {
      this._maskedCanvas = document.createElement('canvas');
      this._maskedCanvas.width = 1;
      this._maskedCanvas.height = 1;
      this._maskedCtx = this._maskedCanvas.getContext('2d', { willReadFrequently: true });
    }
    const ctx = this._maskedCtx;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, 1, 1);
    ctx.drawImage(layer.canvas, x, y, 1, 1, 0, 0, 1, 1);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(layer.mask.canvas, x, y, 1, 1, 0, 0, 1, 1);
    ctx.globalCompositeOperation = 'source-over';
    return this._maskedCanvas;
  }

  /**
   * Sample pixel color at {x, y} in canvas coordinates.
   * Returns Hex string e.g. '#ff00aa'.
   */
  sampleColor(pos) {
    const w = this.layerManager.canvasWidth;
    const h = this.layerManager.canvasHeight;
    const x = Math.max(0, Math.min(w - 1, Math.floor(pos.x)));
    const y = Math.max(0, Math.min(h - 1, Math.floor(pos.y)));

    const ctx = this.sampleCtx;
    ctx.clearRect(0, 0, 1, 1);

    for (const layer of this.layerManager.layers) {
      if (!layer.visible) continue;
      ctx.globalAlpha = layer.opacity;
      ctx.globalCompositeOperation = layer.blendMode || 'source-over';
      if (hasActiveMask(layer)) {
        ctx.drawImage(this._maskedPixel(layer, x, y), 0, 0);
      } else {
        ctx.drawImage(layer.canvas, x, y, 1, 1, 0, 0, 1, 1);
      }
    }

    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    const pixel = ctx.getImageData(0, 0, 1, 1).data;
    const hex = '#' + [pixel[0], pixel[1], pixel[2]]
      .map(c => c.toString(16).padStart(2, '0'))
      .join('');

    return hex;
  }
}
