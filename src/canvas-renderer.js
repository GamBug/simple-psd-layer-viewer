import { MaskCompositor } from './layer-mask.js';
import { MaskViewOverlay } from './mask-view.js';

/**
 * Composites all visible layers onto the main display canvas.
 * Supports blend modes, zoom transforms, cursor previews, and rAF frame batching.
 */
export class CanvasRenderer {
  constructor(canvas, layerManager) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.layerManager = layerManager;

    this.canvas.style.willChange = 'transform';

    this.selectionRect = null;
    this.selectionPolygon = null;
    /** Raster selection outline: { outlines: [[{x,y}]] } in canvas coordinates */
    this.selectionMask = null;
    /** Mask-view overlay: { x, y, canvas } */
    this.selectionOverlay = null;
    this.cursorPreview = null;
    this.gradientPreview = null;
    this.transformOverlay = null;
    this.inpaintPreview = null;

    this.zoomScale = 1.0;
    this.panOffset = { x: 0, y: 0 };
    this._checkerPattern = null;
    // Scratch canvas reused across frames to draw masked layers; layers without
    // an enabled mask never touch it.
    this._maskCompositor = new MaskCompositor();
    this._maskView = new MaskViewOverlay();

    // rAF Dirty Flag Scheduling
    this._renderRequested = false;
    this._cachedRect = null;

    window.addEventListener('resize', () => {
      this._cachedRect = null;
    });
    window.addEventListener('scroll', () => {
      this._cachedRect = null;
    }, true);

    // Layout shifts that move the canvas without resizing the window (options
    // bar showing/hiding, sidebars) must not leave a stale pointer mapping.
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => this.invalidateRect());
      observer.observe(canvas);
      if (canvas.parentElement) observer.observe(canvas.parentElement);
    }
  }

  /** Drops the cached bounding rect so the next pointer mapping re-measures the canvas. */
  invalidateRect() {
    this._cachedRect = null;
  }

  setZoom(scale) {
    this.zoomScale = Math.max(0.1, Math.min(10.0, scale));
    this.applyTransform();
  }

  resetZoom() {
    this.zoomScale = 1.0;
    this.panOffset = { x: 0, y: 0 };
    this.applyTransform();
  }

  applyTransform() {
    this.canvas.style.transform = `translate(${this.panOffset.x}px, ${this.panOffset.y}px) scale(${this.zoomScale})`;
    this.canvas.style.transformOrigin = 'center center';
    this._cachedRect = null;
  }

  /**
   * Schedule a render on the next animation frame.
   * Prevents redundant synchronous draw calls during fast mousemove/drag events.
   */
  requestRender() {
    if (!this._renderRequested) {
      this._renderRequested = true;
      requestAnimationFrame(() => {
        this._renderRequested = false;
        this.render();
      });
    }
  }

  render() {
    const lm = this.layerManager;
    const w = lm.canvasWidth;
    const h = lm.canvasHeight;

    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this._checkerPattern = null;
      this._cachedRect = null;
    }

    this.ctx.clearRect(0, 0, w, h);

    if (lm.layers.length === 0) {
      this.ctx.fillStyle = '#1a1a1a';
      this.ctx.fillRect(0, 0, w, h);
      this.ctx.fillStyle = '#555';
      this.ctx.font = '16px system-ui, sans-serif';
      this.ctx.textAlign = 'center';
      this.ctx.textBaseline = 'middle';
      this.ctx.fillText('Kéo thả PSD hoặc ảnh vào đây', w / 2, h / 2);
      return;
    }

    if (!this._checkerPattern) this._initCheckerboard();
    this.ctx.fillStyle = this._checkerPattern;
    this.ctx.fillRect(0, 0, w, h);

    // Composite layers bottom -> top with blend modes. Layers that cannot
    // contribute any pixels are skipped; output is identical to drawing them.
    for (const layer of lm.layers) {
      if (!layer.visible || !(layer.opacity > 0)) continue;
      if (!layer.canvas.width || !layer.canvas.height) continue;
      this.ctx.globalAlpha = layer.opacity;
      this.ctx.globalCompositeOperation = layer.blendMode || 'source-over';
      this.ctx.drawImage(this._maskCompositor.resolve(layer), 0, 0);
    }
    this.ctx.globalAlpha = 1;
    this.ctx.globalCompositeOperation = 'source-over';

    // Mask view: red tint over what the chosen layer's mask hides.
    const viewedLayer = lm.maskViewLayerId ? lm.getLayer(lm.maskViewLayerId) : null;
    if (viewedLayer && viewedLayer.mask && viewedLayer.mask.canvas) {
      this._maskView.draw(this.ctx, viewedLayer.mask.canvas);
    }

    // Pending inpaint result. It stays above the document until the user
    // confirms its position by clicking outside it.
    if (this.inpaintPreview && this.inpaintPreview.canvas) {
      const preview = this.inpaintPreview;
      this.ctx.save();
      if (preview.polygon && preview.polygon.length > 2) {
        const scaleX = preview.w / preview.canvas.width;
        const scaleY = preview.h / preview.canvas.height;
        this.ctx.beginPath();
        this.ctx.moveTo(
          preview.x + preview.polygon[0].x * scaleX,
          preview.y + preview.polygon[0].y * scaleY
        );
        for (let i = 1; i < preview.polygon.length; i++) {
          this.ctx.lineTo(
            preview.x + preview.polygon[i].x * scaleX,
            preview.y + preview.polygon[i].y * scaleY
          );
        }
        this.ctx.closePath();
        this.ctx.clip();
      }
      this.ctx.drawImage(preview.canvas, preview.x, preview.y, preview.w, preview.h);
      this.ctx.restore();

      const box = { x: preview.x, y: preview.y, w: preview.w, h: preview.h, rotation: 0 };
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      this._renderTransformOverlay({
        box,
        handles: {
          nw: { x: box.x, y: box.y },
          n: { x: cx, y: box.y },
          ne: { x: box.x + box.w, y: box.y },
          e: { x: box.x + box.w, y: cy },
          se: { x: box.x + box.w, y: box.y + box.h },
          s: { x: cx, y: box.y + box.h },
          sw: { x: box.x, y: box.y + box.h },
          w: { x: box.x, y: cy }
        }
      });
    }

    // Optional mask view: the selection strength as a translucent colored layer.
    if (this.selectionOverlay && this.selectionOverlay.canvas) {
      const { x, y, canvas } = this.selectionOverlay;
      this.ctx.drawImage(canvas, x, y);
    }

    // Selection rectangle overlay
    if (this.selectionRect) {
      const { x, y, w: sw, h: sh } = this.selectionRect;
      this.ctx.save();
      this.ctx.strokeStyle = '#00aaff';
      this.ctx.lineWidth = 2;
      this.ctx.setLineDash([6, 4]);
      this.ctx.strokeRect(x, y, sw, sh);
      this.ctx.setLineDash([]);
      this.ctx.fillStyle = 'rgba(0, 170, 255, 0.08)';
      this.ctx.fillRect(x, y, sw, sh);
      this.ctx.restore();
    }

    // Freehand Lasso Polygon selection overlay
    if (this.selectionPolygon && this.selectionPolygon.length > 1) {
      const pts = this.selectionPolygon;
      this.ctx.save();
      this.ctx.beginPath();
      this.ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        this.ctx.lineTo(pts[i].x, pts[i].y);
      }
      this.ctx.closePath();
      this.ctx.strokeStyle = '#00ffcc';
      this.ctx.lineWidth = 2;
      this.ctx.setLineDash([5, 4]);
      this.ctx.stroke();
      this.ctx.setLineDash([]);
      this.ctx.fillStyle = 'rgba(0, 255, 204, 0.12)';
      this.ctx.fill();
      this.ctx.restore();
    }

    // Raster selection outline (expanded, contracted or inverted); may have holes.
    if (this.selectionMask && this.selectionMask.outlines && this.selectionMask.outlines.length) {
      this.ctx.save();
      this.ctx.beginPath();
      for (const loop of this.selectionMask.outlines) {
        this.ctx.moveTo(loop[0].x, loop[0].y);
        for (let i = 1; i < loop.length; i++) this.ctx.lineTo(loop[i].x, loop[i].y);
        this.ctx.closePath();
      }
      this.ctx.fillStyle = 'rgba(0, 170, 255, 0.08)';
      this.ctx.fill('evenodd');
      this.ctx.strokeStyle = '#00aaff';
      this.ctx.lineWidth = 2;
      this.ctx.setLineDash([6, 4]);
      this.ctx.stroke();
      this.ctx.setLineDash([]);
      this.ctx.restore();
    }

    // Gradient direction preview line
    if (this.gradientPreview) {
      const { x1, y1, x2, y2 } = this.gradientPreview;
      this.ctx.save();

      this.ctx.beginPath();
      this.ctx.moveTo(x1, y1);
      this.ctx.lineTo(x2, y2);
      this.ctx.strokeStyle = '#ffffff';
      this.ctx.lineWidth = 2;
      this.ctx.setLineDash([8, 4]);
      this.ctx.shadowColor = 'rgba(0,0,0,0.6)';
      this.ctx.shadowBlur = 3;
      this.ctx.stroke();
      this.ctx.setLineDash([]);

      this.ctx.beginPath();
      this.ctx.arc(x1, y1, 5, 0, Math.PI * 2);
      this.ctx.fillStyle = '#00ff88';
      this.ctx.fill();
      this.ctx.strokeStyle = '#ffffff';
      this.ctx.lineWidth = 1.5;
      this.ctx.stroke();

      this.ctx.beginPath();
      this.ctx.arc(x2, y2, 5, 0, Math.PI * 2);
      this.ctx.fillStyle = '#ff4488';
      this.ctx.fill();
      this.ctx.strokeStyle = '#ffffff';
      this.ctx.lineWidth = 1.5;
      this.ctx.stroke();

      this.ctx.restore();
    }

    if (this.transformOverlay && this.transformOverlay.box) {
      this._renderTransformOverlay(this.transformOverlay);
    }

    if (this.cursorPreview && this.cursorPreview.show) {
      const { x, y, size } = this.cursorPreview;
      const rect = this.getRect();
      const scaleX = rect.width ? this.canvas.width / rect.width : 1;
      const strokeW = Math.max(1, scaleX * 1.2);

      this.ctx.save();
      this.ctx.beginPath();
      this.ctx.arc(x, y, size / 2, 0, Math.PI * 2);
      this.ctx.strokeStyle = '#ffffff';
      this.ctx.lineWidth = strokeW;
      this.ctx.shadowColor = 'rgba(0,0,0,0.8)';
      this.ctx.shadowBlur = 4;
      this.ctx.stroke();

      this.ctx.beginPath();
      this.ctx.arc(x, y, size / 2, 0, Math.PI * 2);
      this.ctx.strokeStyle = '#000000';
      this.ctx.lineWidth = strokeW * 0.5;
      this.ctx.stroke();
      this.ctx.restore();
    }
  }

  getRect() {
    if (!this._cachedRect) {
      this._cachedRect = this.canvas.getBoundingClientRect();
    }
    return this._cachedRect;
  }

  /** Convert screen/pointer coords -> canvas pixel coords */
  getCanvasPos(e) {
    const rect = this.getRect();
    if (!rect.width || !rect.height) return { x: 0, y: 0 };
    const scaleX = this.canvas.width / rect.width;
    const scaleY = this.canvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY
    };
  }

  _initCheckerboard() {
    const size = 16;
    const pat = document.createElement('canvas');
    pat.width = size * 2;
    pat.height = size * 2;
    const pc = pat.getContext('2d');
    pc.fillStyle = '#3d3d3d';
    pc.fillRect(0, 0, size * 2, size * 2);
    pc.fillStyle = '#2b2b2b';
    pc.fillRect(size, 0, size, size);
    pc.fillRect(0, size, size, size);
    this._checkerPattern = this.ctx.createPattern(pat, 'repeat');
  }

  _renderTransformOverlay(overlay) {
    const { box, handles } = overlay;
    const { x, y, w, h, rotation } = box;

    this.ctx.save();

    if (rotation) {
      const cx = x + w / 2;
      const cy = y + h / 2;
      this.ctx.translate(cx, cy);
      this.ctx.rotate(rotation);
      this.ctx.translate(-cx, -cy);
    }

    // Bounding Box outline
    this.ctx.strokeStyle = '#00aaff';
    this.ctx.lineWidth = 1.5;
    this.ctx.setLineDash([4, 4]);
    this.ctx.strokeRect(x, y, w, h);
    this.ctx.setLineDash([]);

    // Line from top-center to rotation handle
    if (handles.n && handles.rot) {
      this.ctx.beginPath();
      this.ctx.moveTo(handles.n.x, handles.n.y);
      this.ctx.lineTo(handles.rot.x, handles.rot.y);
      this.ctx.strokeStyle = '#00aaff';
      this.ctx.lineWidth = 1;
      this.ctx.stroke();
    }

    // Render handle squares / circles
    const handleSize = 8;
    for (const [name, pt] of Object.entries(handles)) {
      this.ctx.beginPath();
      if (name === 'rot') {
        this.ctx.arc(pt.x, pt.y, handleSize / 2, 0, Math.PI * 2);
        this.ctx.fillStyle = '#00ff88';
      } else {
        this.ctx.rect(pt.x - handleSize / 2, pt.y - handleSize / 2, handleSize, handleSize);
        this.ctx.fillStyle = '#ffffff';
      }
      this.ctx.fill();
      this.ctx.strokeStyle = '#0066cc';
      this.ctx.lineWidth = 1.5;
      this.ctx.stroke();
    }

    this.ctx.restore();
  }
}
