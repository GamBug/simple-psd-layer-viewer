import { maskLevelFromRgb, paintMaskDot, paintMaskLine } from './layer-mask.js';

/**
 * Brush, eraser, and smooth smudge/color blending tools.
 * Supports hard and smooth radial feathered edges for eraser, brush, and smudge.
 * Saves undo state before each stroke.
 *
 * When the layer manager's edit target is 'mask', brush and eraser paint the
 * selected layer's mask instead of its pixels: the brush color's luminance is
 * the reveal level (white reveals, black hides, gray is partial) and the eraser
 * always hides. Smudge and gradient do not support masks and do nothing then.
 */
export class DrawTools {
  constructor(layerManager, renderer, historyManager) {
    this.layerManager = layerManager;
    this.renderer = renderer;
    this.history = historyManager;

    this.brushSize = 16;
    this.brushColor = '#ffffff';
    /** Softness from 0 (hard edge) to 1 (soft radial gradient) */
    this.softness = 0.5;
    /** Smudge Strength / Flow from 0 to 1 */
    this.strength = 0.5;

    this._isDrawing = false;
    this._drawingLayer = null;
    /** True while the running stroke paints the layer mask */
    this._drawingMask = false;
    /** Reveal level (0..1) painted into the mask by the running stroke */
    this._maskLevel = 0;
    this._lastX = 0;
    this._lastY = 0;
    this._tempCanvas = null;
    this._roiMinX = 0;
    this._roiMinY = 0;
    this._roiMaxX = 0;
    this._roiMaxY = 0;

    /** Smudge color buffer picked up from current stroke */
    this._smudgeColor = null;
  }

  /**
   * @param {{ x: number, y: number }} pos - canvas pixel coords
   * @param {'brush'|'eraser'|'smudge'} tool
   * @param {number} [pressure=0.5]
   */
  onMouseDown(pos, tool, pressure = 0.5) {
    const layer = this.layerManager.getSelectedLayer();
    if (!layer || !layer.visible) return;

    const paintsMask = this.layerManager.getEditTarget() === 'mask';
    if (paintsMask && tool === 'smudge') return;
    const surface = paintsMask ? layer.mask.canvas : layer.canvas;

    this._drawingLayer = layer;
    this._drawingMask = paintsMask;
    this._maskLevel = tool === 'eraser' ? 0 : maskLevelFromRgb(this._hexToRgb(this.brushColor));
    this._isDrawing = true;
    this._lastX = pos.x;
    this._lastY = pos.y;
    this._currentPressure = (pressure > 0 && pressure !== 0.5) ? pressure : 1.0;

    // Snapshot before-state in tempCanvas for localized ROI extraction
    this._tempCanvas = document.createElement('canvas');
    this._tempCanvas.width = surface.width;
    this._tempCanvas.height = surface.height;
    const tempCtx = this._tempCanvas.getContext('2d');
    tempCtx.drawImage(surface, 0, 0);

    const pad = Math.ceil(this.brushSize * 2);
    this._roiMinX = Math.max(0, Math.floor(pos.x - pad));
    this._roiMinY = Math.max(0, Math.floor(pos.y - pad));
    this._roiMaxX = Math.min(surface.width, Math.ceil(pos.x + pad));
    this._roiMaxY = Math.min(surface.height, Math.ceil(pos.y + pad));

    if (tool === 'smudge') {
      this._smudgeColor = this._sampleRegionColor(layer, pos.x, pos.y, (this.brushSize * this._currentPressure) / 2);
    } else {
      this._drawDot(pos.x, pos.y, layer, tool, this._currentPressure);
    }

    this.renderer.requestRender();
  }

  onMouseMove(pos, tool, pressure = 0.5) {
    if (!this._isDrawing || !this._drawingLayer) return;

    if (pressure > 0 && pressure !== 0.5) {
      this._currentPressure = pressure;
    }

    const pad = Math.ceil(this.brushSize * 2);
    this._roiMinX = Math.max(0, Math.min(this._roiMinX, Math.floor(pos.x - pad)));
    this._roiMinY = Math.max(0, Math.min(this._roiMinY, Math.floor(pos.y - pad)));
    const surface = this._drawingMask ? this._drawingLayer.mask.canvas : this._drawingLayer.canvas;
    this._roiMaxX = Math.min(surface.width, Math.max(this._roiMaxX, Math.ceil(pos.x + pad)));
    this._roiMaxY = Math.min(surface.height, Math.max(this._roiMaxY, Math.ceil(pos.y + pad)));

    if (tool === 'smudge') {
      this._smudgeStroke(this._lastX, this._lastY, pos.x, pos.y, this._drawingLayer);
    } else {
      this._drawLine(this._lastX, this._lastY, pos.x, pos.y, this._drawingLayer, tool, this._currentPressure);
    }

    this._lastX = pos.x;
    this._lastY = pos.y;
    this.renderer.requestRender();
  }

  onMouseUp() {
    if (this._isDrawing && this._tempCanvas && this._drawingLayer) {
      const rx = Math.floor(this._roiMinX);
      const ry = Math.floor(this._roiMinY);
      const rw = Math.max(1, Math.ceil(this._roiMaxX - this._roiMinX));
      const rh = Math.max(1, Math.ceil(this._roiMaxY - this._roiMinY));

      const tempCtx = this._tempCanvas.getContext('2d');
      const roiData = tempCtx.getImageData(rx, ry, rw, rh);

      this.history.push({
        type: 'draw',
        layerId: this._drawingLayer.id,
        target: this._drawingMask ? 'mask' : 'layer',
        x: rx,
        y: ry,
        w: rw,
        h: rh,
        imageData: roiData
      });
    }
    this._tempCanvas = null;
    this._drawingLayer = null;
    this._drawingMask = false;
    this._isDrawing = false;
    this._smudgeColor = null;
  }

  _drawDot(x, y, layer, tool, pressure = 1.0) {
    const ctx = this._strokeSurface(layer).getContext('2d');
    const radius = (this.brushSize * Math.max(0.2, pressure)) / 2;
    const isAlphaLocked = Boolean(layer.alphaLock);

    if (this._drawingMask) {
      paintMaskDot(ctx, x, y, radius, this.softness, this._maskLevel);
    } else if (this.softness > 0) {
      this._stampRadialDot(ctx, x, y, radius, this.softness, tool === 'eraser', this.brushColor, isAlphaLocked);
    } else {
      ctx.save();
      if (tool === 'eraser') {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = 'rgba(0,0,0,1)';
      } else {
        ctx.globalCompositeOperation = isAlphaLocked ? 'source-atop' : 'source-over';
        ctx.fillStyle = this.brushColor;
      }
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  _drawLine(x1, y1, x2, y2, layer, tool, pressure = 1.0) {
    const ctx = this._strokeSurface(layer).getContext('2d');
    const effectiveSize = this.brushSize * Math.max(0.2, pressure);
    const radius = effectiveSize / 2;
    const isAlphaLocked = Boolean(layer.alphaLock);

    if (this._drawingMask && !(this.softness > 0)) {
      paintMaskLine(ctx, x1, y1, x2, y2, effectiveSize, this._maskLevel);
    } else if (this.softness > 0) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const distance = Math.hypot(dx, dy);
      if (distance === 0) return;

      const step = Math.max(1.5, radius * 0.3);
      const steps = Math.ceil(distance / step);

      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const x = x1 + dx * t;
        const y = y1 + dy * t;
        this._stampRadialDot(ctx, x, y, radius, this.softness, tool === 'eraser', this.brushColor, isAlphaLocked);
      }
    } else {
      ctx.save();
      ctx.lineWidth = effectiveSize;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (tool === 'eraser') {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.strokeStyle = 'rgba(0,0,0,1)';
      } else {
        ctx.globalCompositeOperation = isAlphaLocked ? 'source-atop' : 'source-over';
        ctx.strokeStyle = this.brushColor;
      }

      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.restore();
    }
  }

  /** Canvas the running stroke paints: the layer's mask or its pixels. */
  _strokeSurface(layer) {
    return this._drawingMask ? layer.mask.canvas : layer.canvas;
  }

  // --- Ultra-Smooth Noise-Free Smudge Implementation ---

  _sampleRegionColor(layer, cx, cy, radius) {
    const ctx = layer.canvas.getContext('2d');
    const rx = Math.max(0, Math.round(cx - radius));
    const ry = Math.max(0, Math.round(cy - radius));
    const rw = Math.min(layer.canvas.width - rx, Math.round(radius * 2));
    const rh = Math.min(layer.canvas.height - ry, Math.round(radius * 2));

    if (rw <= 0 || rh <= 0) return { r: 0, g: 0, b: 0, a: 0 };

    const imgData = ctx.getImageData(rx, ry, rw, rh).data;
    let sumR = 0, sumG = 0, sumB = 0, sumA = 0, totalWeight = 0;

    for (let py = 0; py < rh; py++) {
      for (let px = 0; px < rw; px++) {
        const dist = Math.hypot(px - radius, py - radius);
        if (dist <= radius) {
          const idx = (py * rw + px) * 4;
          const alpha = imgData[idx + 3];
          if (alpha > 0) {
            const weight = (1 - dist / radius) * (alpha / 255);
            sumR += imgData[idx] * weight;
            sumG += imgData[idx + 1] * weight;
            sumB += imgData[idx + 2] * weight;
            sumA += alpha * weight;
            totalWeight += weight;
          }
        }
      }
    }

    if (totalWeight <= 0) return { r: 0, g: 0, b: 0, a: 0 };

    return {
      r: Math.round(sumR / totalWeight),
      g: Math.round(sumG / totalWeight),
      b: Math.round(sumB / totalWeight),
      a: Math.round(sumA / totalWeight)
    };
  }

  _smudgeStroke(x1, y1, x2, y2, layer) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const distance = Math.hypot(dx, dy);
    if (distance === 0) return;

    const radius = this.brushSize / 2;
    const step = Math.max(1.5, radius * 0.25);
    const steps = Math.ceil(distance / step);

    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const x = x1 + dx * t;
      const y = y1 + dy * t;

      // Blend current layer region with picked-up smudge color
      this._applySmudgeDot(layer, x, y, radius);

      // Continuously update picked-up color for realistic paint smudging
      const currentLocal = this._sampleRegionColor(layer, x, y, radius * 0.5);
      const pickUpRate = 0.15 * this.strength;

      if (this._smudgeColor && currentLocal.a > 0) {
        this._smudgeColor.r = Math.round(this._smudgeColor.r * (1 - pickUpRate) + currentLocal.r * pickUpRate);
        this._smudgeColor.g = Math.round(this._smudgeColor.g * (1 - pickUpRate) + currentLocal.g * pickUpRate);
        this._smudgeColor.b = Math.round(this._smudgeColor.b * (1 - pickUpRate) + currentLocal.b * pickUpRate);
        this._smudgeColor.a = Math.round(this._smudgeColor.a * (1 - pickUpRate) + currentLocal.a * pickUpRate);
      }
    }
  }

  _applySmudgeDot(layer, cx, cy, radius) {
    if (!this._smudgeColor || this._smudgeColor.a === 0) return;

    const ctx = layer.canvas.getContext('2d');
    const rx = Math.max(0, Math.floor(cx - radius));
    const ry = Math.max(0, Math.floor(cy - radius));
    const rw = Math.min(layer.canvas.width - rx, Math.ceil(radius * 2));
    const rh = Math.min(layer.canvas.height - ry, Math.ceil(radius * 2));

    if (rw <= 0 || rh <= 0) return;

    const imgData = ctx.getImageData(rx, ry, rw, rh);
    const data = imgData.data;

    const sr = this._smudgeColor.r;
    const sg = this._smudgeColor.g;
    const sb = this._smudgeColor.b;
    const sa = this._smudgeColor.a / 255;
    const strengthFactor = 0.35 * this.strength;

    for (let py = 0; py < rh; py++) {
      for (let px = 0; px < rw; px++) {
        const dist = Math.hypot(px + rx - cx, py + ry - cy);
        if (dist <= radius) {
          const idx = (py * rw + px) * 4;
          const normDist = dist / radius;

          // Smooth cosine curve for ultra-soft radial falloff (zero noise/banding)
          const falloff = 0.5 * (1 + Math.cos(Math.PI * normDist));
          const factor = falloff * strengthFactor;

          const da = data[idx + 3] / 255;
          const blendAlpha = da + sa * (1 - da) * factor;

          if (blendAlpha > 0) {
            data[idx]     = Math.round((data[idx]     * (1 - factor) + sr * factor));
            data[idx + 1] = Math.round((data[idx + 1] * (1 - factor) + sg * factor));
            data[idx + 2] = Math.round((data[idx + 2] * (1 - factor) + sb * factor));
            data[idx + 3] = Math.round(Math.max(data[idx + 3], sa * 255 * factor));
          }
        }
      }
    }

    ctx.putImageData(imgData, rx, ry);
  }

  _stampRadialDot(ctx, x, y, radius, softness, isEraser, hexColor, isAlphaLocked = false) {
    if (this._drawingMask) {
      paintMaskDot(ctx, x, y, radius, softness, this._maskLevel);
      return;
    }
    ctx.save();
    const innerRadius = Math.max(0, radius * (1 - softness));
    const grad = ctx.createRadialGradient(x, y, innerRadius, x, y, radius);

    if (isEraser) {
      ctx.globalCompositeOperation = 'destination-out';
      grad.addColorStop(0, 'rgba(0,0,0,1)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
    } else {
      ctx.globalCompositeOperation = isAlphaLocked ? 'source-atop' : 'source-over';
      const rgb = this._hexToRgb(hexColor);
      grad.addColorStop(0, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 1)`);
      grad.addColorStop(1, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0)`);
    }

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  _hexToRgb(hex) {
    if (!hex || typeof hex !== 'string') return { r: 255, g: 255, b: 255 };
    let c = hex.replace('#', '').trim();
    if (c.length === 3) {
      c = c.split('').map(x => x + x).join('');
    }
    if (c.length === 8) {
      c = c.slice(0, 6);
    }
    const num = parseInt(c, 16);
    if (isNaN(num)) return { r: 255, g: 255, b: 255 };
    return {
      r: (num >> 16) & 255,
      g: (num >> 8) & 255,
      b: num & 255
    };
  }

  // ────────── Gradient Tool ──────────

  /**
   * @param {{ x: number, y: number }} pos
   * @param {string} color1 - Hex start color
   * @param {string} color2 - Hex end color
   * @param {'linear'|'radial'|'to-transparent'} mode
   */
  onGradientStart(pos, color1, color2, mode) {
    const layer = this.layerManager.getSelectedLayer();
    if (!layer || !layer.visible) return;
    // Gradients only edit layer pixels; ignore them while a mask is the target.
    if (this.layerManager.getEditTarget() === 'mask') return;

    this._gradientLayer = layer;
    this._gradientStart = { x: pos.x, y: pos.y };
    this._gradientColor1 = color1;
    this._gradientColor2 = color2;
    this._gradientMode = mode;

    // Save undo state
    const ctx = layer.canvas.getContext('2d');
    this._savedState = ctx.getImageData(0, 0, layer.canvas.width, layer.canvas.height);
  }

  /**
   * Returns current gradient preview line for canvas renderer overlay
   */
  getGradientPreview() {
    if (!this._gradientLayer || !this._gradientStart || !this._gradientEnd) return null;
    return {
      x1: this._gradientStart.x,
      y1: this._gradientStart.y,
      x2: this._gradientEnd.x,
      y2: this._gradientEnd.y
    };
  }

  onGradientMove(pos) {
    if (!this._gradientLayer || !this._gradientStart) return;
    this._gradientEnd = { x: pos.x, y: pos.y };
  }

  onGradientEnd(pos) {
    if (!this._gradientLayer || !this._gradientStart) return;
    this._gradientEnd = { x: pos.x, y: pos.y };

    const layer = this._gradientLayer;
    const ctx = layer.canvas.getContext('2d');
    const { x: x1, y: y1 } = this._gradientStart;
    const { x: x2, y: y2 } = this._gradientEnd;

    // Need minimum distance to draw
    if (Math.hypot(x2 - x1, y2 - y1) < 2) {
      this._gradientLayer = null;
      this._gradientStart = null;
      this._gradientEnd = null;
      this._savedState = null;
      return;
    }

    const mode = this._gradientMode || 'linear';
    const rgb1 = this._hexToRgb(this._gradientColor1 || '#ffffff');
    const rgb2 = this._hexToRgb(this._gradientColor2 || '#000000');

    ctx.save();
    let grad;

    if (mode === 'radial') {
      const radius = Math.hypot(x2 - x1, y2 - y1);
      grad = ctx.createRadialGradient(x1, y1, 0, x1, y1, radius);
      grad.addColorStop(0, `rgba(${rgb1.r}, ${rgb1.g}, ${rgb1.b}, 1)`);
      grad.addColorStop(1, `rgba(${rgb2.r}, ${rgb2.g}, ${rgb2.b}, 1)`);
    } else if (mode === 'to-transparent') {
      grad = ctx.createLinearGradient(x1, y1, x2, y2);
      grad.addColorStop(0, `rgba(${rgb1.r}, ${rgb1.g}, ${rgb1.b}, 1)`);
      grad.addColorStop(1, `rgba(${rgb1.r}, ${rgb1.g}, ${rgb1.b}, 0)`);
    } else {
      // linear (color1 → color2)
      grad = ctx.createLinearGradient(x1, y1, x2, y2);
      grad.addColorStop(0, `rgba(${rgb1.r}, ${rgb1.g}, ${rgb1.b}, 1)`);
      grad.addColorStop(1, `rgba(${rgb2.r}, ${rgb2.g}, ${rgb2.b}, 1)`);
    }

    ctx.fillStyle = grad;
    if (layer.alphaLock) ctx.globalCompositeOperation = 'source-atop';
    ctx.fillRect(0, 0, layer.canvas.width, layer.canvas.height);
    ctx.restore();

    // Push undo
    if (this._savedState) {
      this.history.push({
        type: 'draw',
        layerId: layer.id,
        target: 'layer',
        imageData: this._savedState
      });
    }

    this._gradientLayer = null;
    this._gradientStart = null;
    this._gradientEnd = null;
    this._savedState = null;

    this.renderer.render();
  }
}
