/**
 * Average alpha (0..255) along the outer edge of an ImageData. Used as the mask
 * value for areas a transformed mask no longer covers, so a reveal-all mask
 * stays revealed and a hide-all mask stays hidden after a move.
 */
function borderAlpha(image) {
  const { width: w, height: h, data } = image;
  if (!w || !h) return 0;
  let sum = 0;
  let count = 0;
  const add = (x, y) => { sum += data[(y * w + x) * 4 + 3]; count++; };
  for (let x = 0; x < w; x++) { add(x, 0); add(x, h - 1); }
  for (let y = 1; y < h - 1; y++) { add(0, y); add(w - 1, y); }
  return Math.round(sum / count);
}

/**
 * Move & Interactive Free Transform Tool.
 * Supports translation, 8-handle scaling, rotation, aspect ratio lock (Shift key),
 * and live transform previews on the canvas overlay.
 * A layer whose mask is linked transforms its mask with the same transform, so
 * the two stay aligned; an unlinked mask stays where it is.
 */
export class MoveTool {
  constructor(layerManager, renderer, historyManager) {
    this.layerManager = layerManager;
    this.renderer = renderer;
    this.history = historyManager;

    this._isDragging = false;
    this._dragMode = null; // 'translate' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rot'
    this._dragLayer = null;
    this._startX = 0;
    this._startY = 0;

    this._activeTransformBox = null;
    this._activeLayerId = null;
    this._initialBox = null;
    this._savedState = null;
    this._tempCanvas = null;
    this._linkedMask = null;
    this._pivot = { x: 0, y: 0 };
    this._didTransform = false;
  }

  getLayerBounds(layer) {
    if (!layer || !layer.canvas) return { x: 0, y: 0, w: 100, h: 100 };

    const w = layer.canvas.width;
    const h = layer.canvas.height;
    const ctx = layer.canvas.getContext('2d');
    const imgData = ctx.getImageData(0, 0, w, h).data;
    // Scan one pixel per iteration through a 32-bit view; alpha is the byte at offset 3.
    const pixels = new Uint32Array(imgData.buffer, imgData.byteOffset, w * h);
    const alphaShift = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1 ? 24 : 0; // little-endian: alpha is the high byte

    let minX = w, minY = h, maxX = -1, maxY = -1;

    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        if (((pixels[i] >>> alphaShift) & 0xff) > 5) { // non-transparent
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (maxX === -1) {
      return { x: 0, y: 0, w, h };
    }

    return {
      x: minX,
      y: minY,
      w: Math.max(1, maxX - minX + 1),
      h: Math.max(1, maxY - minY + 1)
    };
  }

  getHandlePositions(box) {
    const { x, y, w, h } = box;
    const cx = x + w / 2;
    const cy = y + h / 2;
    const rotDist = 25;

    return {
      nw: { x, y },
      n: { x: cx, y },
      ne: { x: x + w, y },
      e: { x: x + w, y: cy },
      se: { x: x + w, y: y + h },
      s: { x: cx, y: y + h },
      sw: { x, y: y + h },
      w: { x, y: cy },
      rot: { x: cx, y: y - rotDist }
    };
  }

  hitTestHandle(pos, handles, threshold = 8) {
    let closest = null;
    let closestDistance = threshold;
    for (const [name, pt] of Object.entries(handles)) {
      const dist = Math.hypot(pos.x - pt.x, pos.y - pt.y);
      if (dist <= closestDistance) {
        closest = name;
        closestDistance = dist;
      }
    }
    return closest;
  }

  updateTransformOverlay() {
    const selected = this.layerManager.getSelectedLayer();
    if (!selected || !selected.visible) {
      this.renderer.transformOverlay = null;
      this._activeLayerId = null;
      return;
    }

    if (!this._activeTransformBox || this._activeLayerId !== selected.id) {
      this._activeTransformBox = {
        ...this.getLayerBounds(selected),
        rotation: 0
      };
      this._activeLayerId = selected.id;
    }

    const handles = this.getHandlePositions(this._activeTransformBox);
    this.renderer.transformOverlay = {
      box: this._activeTransformBox,
      handles
    };
  }

  activate() {
    this.updateTransformOverlay();
    this.renderer.requestRender();
  }

  deactivate() {
    if (this._isDragging) this.onMouseUp();
    this._activeTransformBox = null;
    this._activeLayerId = null;
    this.renderer.transformOverlay = null;
    this.renderer.requestRender();
  }

  resetTransformBox() {
    this._activeTransformBox = null;
    this._activeLayerId = null;
    this.updateTransformOverlay();
    this.renderer.requestRender();
  }

  onMouseDown(pos) {
    const layer = this.layerManager.getSelectedLayer();
    if (!layer || !layer.visible) return;

    this.updateTransformOverlay();
    const overlay = this.renderer.transformOverlay;

    if (overlay) {
      const handleHit = this.hitTestHandle(pos, overlay.handles, 10);
      if (handleHit) {
        this._dragMode = handleHit;
      } else {
        const { x, y, w, h } = overlay.box;
        if (pos.x >= x && pos.x <= x + w && pos.y >= y && pos.y <= y + h) {
          this._dragMode = 'translate';
        } else {
          this._dragMode = 'translate';
          this._activeTransformBox = {
            ...this.getLayerBounds(layer),
            rotation: 0
          };
        }
      }
    } else {
      this._dragMode = 'translate';
    }

    this._dragLayer = layer;
    this._activeLayerId = layer.id;
    this._isDragging = true;
    this._didTransform = false;
    this._startX = pos.x;
    this._startY = pos.y;

    if (!this._activeTransformBox) {
      this._activeTransformBox = {
        ...this.getLayerBounds(layer),
        rotation: 0
      };
    }
    this._initialBox = { ...this._activeTransformBox };

    const ctx = layer.canvas.getContext('2d');
    this._savedState = ctx.getImageData(0, 0, layer.canvas.width, layer.canvas.height);

    this._tempCanvas = document.createElement('canvas');
    this._tempCanvas.width = layer.canvas.width;
    this._tempCanvas.height = layer.canvas.height;
    const tempCtx = this._tempCanvas.getContext('2d');
    tempCtx.drawImage(layer.canvas, 0, 0);

    this._linkedMask = this._captureLinkedMask(layer);

    this.updateTransformOverlay();
    this.renderer.requestRender();
  }

  /** Snapshot of the layer's mask when it is linked (moves with the layer), else null. */
  _captureLinkedMask(layer) {
    const mask = layer.mask;
    if (!mask || !mask.linked || !mask.canvas || !mask.canvas.width || !mask.canvas.height) return null;
    const { width, height } = mask.canvas;
    const saved = mask.canvas.getContext('2d').getImageData(0, 0, width, height);
    const source = document.createElement('canvas');
    source.width = width;
    source.height = height;
    source.getContext('2d').drawImage(mask.canvas, 0, 0);
    return { mask, saved, source, outsideAlpha: borderAlpha(saved) };
  }

  onMouseMove(pos, shiftKey = false) {
    if (!this._isDragging || !this._dragLayer || !this._tempCanvas || !this._initialBox) return;

    const dx = pos.x - this._startX;
    const dy = pos.y - this._startY;
    if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) this._didTransform = true;

    const init = this._initialBox;
    const box = { ...init };

    if (this._dragMode === 'translate') {
      let tX = Math.round(dx);
      let tY = Math.round(dy);
      if (shiftKey) {
        if (Math.abs(tX) > Math.abs(tY)) tY = 0;
        else tX = 0;
      }
      box.x = init.x + tX;
      box.y = init.y + tY;
    } else if (this._dragMode === 'rot') {
      const cx = init.x + init.w / 2;
      const cy = init.y + init.h / 2;
      const angle = Math.atan2(pos.y - cy, pos.x - cx) - Math.atan2(this._startY - cy, this._startX - cx);
      box.rotation = angle;
    } else {
      // Scaling handle drag
      let newX = init.x;
      let newY = init.y;
      let newW = init.w;
      let newH = init.h;

      if (this._dragMode.includes('e')) newW = Math.max(10, init.w + dx);
      if (this._dragMode.includes('s')) newH = Math.max(10, init.h + dy);
      if (this._dragMode.includes('w')) {
        const delta = Math.min(dx, init.w - 10);
        newX = init.x + delta;
        newW = init.w - delta;
      }
      if (this._dragMode.includes('n')) {
        const delta = Math.min(dy, init.h - 10);
        newY = init.y + delta;
        newH = init.h - delta;
      }

      if (shiftKey && init.w > 0 && init.h > 0) {
        const aspect = init.w / init.h;
        if (newW / newH > aspect) newW = newH * aspect;
        else newH = newW / aspect;
      }

      box.x = newX;
      box.y = newY;
      box.w = newW;
      box.h = newH;
    }

    this._activeTransformBox = box;
    this.renderTransformedLayer(box);
    this.updateTransformOverlay();
    this.renderer.requestRender();
  }

  renderTransformedLayer(box) {
    const layer = this._dragLayer;
    if (!layer || !this._tempCanvas || !this._initialBox) return;

    const ctx = layer.canvas.getContext('2d');
    ctx.clearRect(0, 0, layer.canvas.width, layer.canvas.height);

    const init = this._initialBox;

    ctx.save();
    if (box.rotation) {
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      ctx.translate(cx, cy);
      ctx.rotate(box.rotation);
      ctx.translate(-cx, -cy);
    }

    // Draw original bounds area mapped into new transformed bounds area
    ctx.drawImage(
      this._tempCanvas,
      init.x, init.y, init.w, init.h,
      box.x, box.y, box.w, box.h
    );

    ctx.restore();

    this.renderTransformedMask(box);
  }

  /**
   * Applies the layer's transform (box mapped from the initial bounds, plus
   * rotation about the box center) to the whole mask canvas. Areas the moved
   * mask no longer covers take its edge value instead of becoming hidden.
   */
  renderTransformedMask(box) {
    const linked = this._linkedMask;
    if (!linked || !this._initialBox) return;

    const init = this._initialBox;
    const { width, height } = linked.source;
    const sx = box.w / init.w;
    const sy = box.h / init.h;
    const dx = box.x - init.x * sx;
    const dy = box.y - init.y * sy;
    const dw = width * sx;
    const dh = height * sy;

    const ctx = linked.mask.canvas.getContext('2d');
    ctx.clearRect(0, 0, width, height);

    ctx.save();
    // One path holds the canvas and the transformed mask rectangle; the even-odd
    // fill paints only the uncovered area outside the moved mask.
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    if (box.rotation) {
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      ctx.translate(cx, cy);
      ctx.rotate(box.rotation);
      ctx.translate(-cx, -cy);
    }
    ctx.rect(dx, dy, dw, dh);
    ctx.drawImage(linked.source, dx, dy, dw, dh);
    ctx.restore();

    if (linked.outsideAlpha > 0) {
      ctx.save();
      ctx.fillStyle = `rgba(255, 255, 255, ${linked.outsideAlpha / 255})`;
      ctx.fill('evenodd');
      ctx.restore();
    }
  }

  onMouseUp() {
    const didTransform = this._isDragging && this._didTransform;
    // Rotation is already baked into the pixels; drop the box so bounds are re-measured.
    if (didTransform && this._activeTransformBox && this._activeTransformBox.rotation) {
      this._activeTransformBox = null;
    }
    if (didTransform && this._savedState && this._dragLayer) {
      const entry = {
        type: 'move',
        layerId: this._dragLayer.id,
        imageData: this._savedState
      };
      // The mask moved with the layer, so one undo restores both.
      if (this._linkedMask) entry.maskImageData = this._linkedMask.saved;
      this.history.push(entry);
    }

    this._isDragging = false;
    this._dragMode = null;
    this._dragLayer = null;
    this._savedState = null;
    this._tempCanvas = null;
    this._linkedMask = null;
    this._initialBox = null;
    this._didTransform = false;

    this.updateTransformOverlay();
    this.renderer.requestRender();
    return didTransform;
  }
}
