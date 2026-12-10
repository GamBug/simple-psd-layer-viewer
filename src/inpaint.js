import { showToast } from './toast.js';
import {
  maskFromSelection,
  dilateMask,
  erodeMask,
  invertMask,
  maskToCoverage,
  scaleMaskNearest,
  encodeMaskRle,
  decodeMaskRle,
  sameRle,
  traceMaskOutlines,
  clampRadius
} from './selection-mask-ops.js';
import { estimateRgbaBytes } from './psd-io.js';
import { createMaskCanvas, MaskCompositor } from './layer-mask.js';

let imglyPromise = null;

/** Lazily load the AI chunk on first use; reset the cache on failure so it can retry. */
function loadImgly() {
  if (!imglyPromise) {
    imglyPromise = import('@imgly/background-removal').catch(err => {
      imglyPromise = null;
      throw err;
    });
  }
  return imglyPromise;
}

/** Most recent inpaint selections kept in the panel list. */
export const INPAINT_HISTORY_LIMIT = 30;

/** Estimated layer + mask pixel memory above which a new Inpaint layer is refused. */
export const INPAINT_LAYER_MEMORY_LIMIT_BYTES = 1e9;

/** localStorage key of the "keep editable" checkbox. */
export const KEEP_EDITABLE_STORAGE_KEY = 'psd_inpaint_keep_editable';

const INPAINT_LAYER_PREFIX = 'Inpaint';

/** Handle grab distance, expressed in screen pixels. */
const HANDLE_HIT_SCREEN_PX = 6;

/** Append to a bounded list, dropping the oldest entries first. */
export function pushCapped(list, entry, limit = INPAINT_HISTORY_LIMIT) {
  list.push(entry);
  while (list.length > limit) list.shift();
  return list;
}

/** Handle grab distance in canvas pixels so it stays constant on screen at any zoom. */
export function placementHitThreshold(zoomScale) {
  const zoom = Number.isFinite(zoomScale) && zoomScale > 0 ? zoomScale : 1;
  return HANDLE_HIT_SCREEN_PX / zoom;
}

function boxBlurPass(src, dst, w, h, b, horizontal) {
  const lines = horizontal ? h : w;
  const len = horizontal ? w : h;
  const step = horizontal ? 1 : w;
  const win = 2 * b + 1;
  for (let line = 0; line < lines; line++) {
    const base = horizontal ? line * w : line;
    let sum = 0;
    for (let i = 0; i <= b && i < len; i++) sum += src[base + i * step];
    for (let i = 0; i < len; i++) {
      dst[base + i * step] = sum / win;
      const add = i + b + 1;
      const sub = i - b;
      if (add < len) sum += src[base + add * step];
      if (sub >= 0) sum -= src[base + sub * step];
    }
  }
}

/**
 * Turns a 0..1 polygon coverage grid into a blend mask that ramps from 0 at the
 * polygon outline to 1 about `radius` pixels inside it. Pixels outside the
 * polygon stay exactly 0 so the original layer is preserved there.
 */
export function buildFeatherMask(coverage, w, h, radius) {
  const r = Math.max(0, Math.floor(radius));
  if (r === 0) return Float32Array.from(coverage);

  const b = Math.max(1, Math.ceil(r / 2));
  let a = Float32Array.from(coverage);
  let t = new Float32Array(w * h);
  for (let pass = 0; pass < 2; pass++) {
    boxBlurPass(a, t, w, h, b, true);
    boxBlurPass(t, a, w, h, b, false);
  }

  const out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) {
    if (coverage[i] <= 0) continue;
    out[i] = Math.max(0, Math.min(1, (a[i] - 0.5) * 2));
  }
  return out;
}

/** Smallest selection edge, in pixels, that the tools accept. */
const MIN_SELECTION_SIZE = 4;

/** Mask-view overlay color (RGB) and its opacity at full selection strength. */
const OVERLAY_RGB = [255, 59, 92];
const OVERLAY_MAX_ALPHA = 0.55;

/** Rasterizes a polygon given in region-local coordinates into a 0..1 coverage grid. */
function polygonCoverage(localPolygon, w, h) {
  const stencilCanvas = document.createElement('canvas');
  stencilCanvas.width = w;
  stencilCanvas.height = h;
  const stencilCtx = stencilCanvas.getContext('2d');
  stencilCtx.fillStyle = '#ffffff';
  stencilCtx.beginPath();
  stencilCtx.moveTo(localPolygon[0].x, localPolygon[0].y);
  for (let i = 1; i < localPolygon.length; i++) {
    stencilCtx.lineTo(localPolygon[i].x, localPolygon[i].y);
  }
  stencilCtx.closePath();
  stencilCtx.fill();
  const stencil = stencilCtx.getImageData(0, 0, w, h).data;
  const coverage = new Float32Array(w * h);
  for (let i = 0; i < coverage.length; i++) coverage[i] = stencil[i * 4 + 3] / 255;
  return coverage;
}

/**
 * Per-pixel blend strength (0..1) for a region of w*h pixels. `polygon` is in
 * region-local coordinates; `mask` is a w*h Uint8Array. Rect regions fade at
 * the box edge; polygon and mask regions fade along their outline and stay 0
 * outside it. Shared by the commit step and the mask-view overlay so the
 * preview matches what gets applied.
 */
export function blendMaskFor({ w, h, polygon = null, mask = null }, featherRadius) {
  const r = Math.min(Math.max(0, featherRadius), Math.floor(Math.min(w, h) / 2));

  if (mask) return buildFeatherMask(maskToCoverage(mask), w, h, r);
  if (polygon && polygon.length > 2) return buildFeatherMask(polygonCoverage(polygon, w, h), w, h, r);

  const blend = new Float32Array(w * h).fill(1);
  if (r <= 0) return blend;
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      const distFromEdge = Math.min(px, py, w - 1 - px, h - 1 - py);
      if (distFromEdge < r) {
        const t = distFromEdge / r;
        blend[py * w + px] = t * t * (3 - 2 * t);
      }
    }
  }
  return blend;
}

/** Semi-transparent colored canvas of the selection strength, so the soft edge is visible. */
export function buildSelectionOverlay(region, featherRadius) {
  const { w, h } = region;
  const blend = blendMaskFor(region, featherRadius);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(w, h);
  for (let i = 0; i < blend.length; i++) {
    const o = i * 4;
    image.data[o] = OVERLAY_RGB[0];
    image.data[o + 1] = OVERLAY_RGB[1];
    image.data[o + 2] = OVERLAY_RGB[2];
    image.data[o + 3] = Math.round(blend[i] * OVERLAY_MAX_ALPHA * 255);
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

/** Number of layers that carry an Inpaint-generated name ("Inpaint 1", "Inpaint 2", ...). */
export function countInpaintLayers(layers) {
  const pattern = new RegExp(`^${INPAINT_LAYER_PREFIX} \\d+$`);
  return layers.reduce((count, layer) => count + (pattern.test(layer.name || '') ? 1 : 0), 0);
}

/** First free "Inpaint N" name: one above the highest existing number, so names never repeat. */
export function nextInpaintLayerName(layers) {
  const pattern = new RegExp(`^${INPAINT_LAYER_PREFIX} (\\d+)$`);
  let highest = 0;
  for (const layer of layers) {
    const match = pattern.exec(layer.name || '');
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  return `${INPAINT_LAYER_PREFIX} ${highest + 1}`;
}

/** Estimated RGBA bytes held by all layer canvases and mask canvases of the document. */
export function estimateLayerStackBytes(layers, width, height) {
  const canvases = layers.reduce((count, layer) => count + 1 + (layer.mask && layer.mask.canvas ? 1 : 0), 0);
  return estimateRgbaBytes(canvases, width, height);
}

/**
 * Splits a committed patch into what the Inpaint layer stores: the patch pixels
 * as they are and a mask whose alpha is the blend strength (white RGB).
 * `blend` is the same 0..1 grid the destructive commit uses, so both modes
 * feather identically.
 */
export function buildPatchLayerImages(patch, blend) {
  const { width: w, height: h } = patch;
  const mask = new ImageData(w, h);
  for (let i = 0; i < blend.length; i++) {
    const o = i * 4;
    mask.data[o] = mask.data[o + 1] = mask.data[o + 2] = 255;
    mask.data[o + 3] = Math.round(blend[i] * 255);
  }
  return { patch, mask };
}

const CONTOUR_PAD = 3;

/**
 * Traces the outline polygons of a soft mask. The grid is padded with empty
 * cells first so objects touching the crop border still produce closed contours.
 * Returns contours in the grid's own coordinates (clamped to the grid).
 */
export function traceMaskContours(alphaGrid, w, h, blurRadius = 2) {
  const pw = w + CONTOUR_PAD * 2;
  const ph = h + CONTOUR_PAD * 2;
  const padded = new Float32Array(pw * ph);
  for (let y = 0; y < h; y++) {
    padded.set(alphaGrid.subarray(y * w, y * w + w), (y + CONTOUR_PAD) * pw + CONTOUR_PAD);
  }

  const smooth = blurRadius > 0 ? gaussianBlur(padded, pw, ph, blurRadius) : padded;
  return marchingSquares(smooth, pw, ph, 0.5).map(contour =>
    contour.map(p => ({
      x: Math.max(0, Math.min(w, p.x - CONTOUR_PAD)),
      y: Math.max(0, Math.min(h, p.y - CONTOUR_PAD))
    }))
  );
}

/** Polygon area via the shoelace formula (absolute value). */
export function polygonArea(points) {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

/**
 * Gaussian blur on a float grid (separable 2-pass).
 */
function gaussianBlur(grid, w, h, radius) {
  const size = Math.ceil(radius * 3) * 2 + 1;
  const half = Math.floor(size / 2);
  const kernel = new Float32Array(size);
  let sum = 0;
  for (let i = 0; i < size; i++) {
    const d = i - half;
    kernel[i] = Math.exp(-(d * d) / (2 * radius * radius));
    sum += kernel[i];
  }
  for (let i = 0; i < size; i++) kernel[i] /= sum;

  const temp = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let val = 0;
      for (let k = 0; k < size; k++) {
        const sx = Math.min(w - 1, Math.max(0, x + k - half));
        val += grid[y * w + sx] * kernel[k];
      }
      temp[y * w + x] = val;
    }
  }
  const result = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let val = 0;
      for (let k = 0; k < size; k++) {
        const sy = Math.min(h - 1, Math.max(0, y + k - half));
        val += temp[sy * w + x] * kernel[k];
      }
      result[y * w + x] = val;
    }
  }
  return result;
}

/**
 * Marching Squares contour tracing.
 * Walks along the border between foreground (>= threshold) and background (< threshold).
 * Returns array of contour paths, each path is [{x, y}, ...] in local coordinates.
 */
function marchingSquares(grid, w, h, threshold) {
  const val = (gx, gy) => {
    if (gx < 0 || gx >= w || gy < 0 || gy >= h) return 0;
    return grid[gy * w + gx];
  };

  const visited = new Set();
  const contours = [];

  for (let cy = 0; cy < h - 1; cy++) {
    for (let cx = 0; cx < w - 1; cx++) {
      const tl = val(cx, cy) >= threshold ? 1 : 0;
      const tr = val(cx + 1, cy) >= threshold ? 1 : 0;
      const br = val(cx + 1, cy + 1) >= threshold ? 1 : 0;
      const bl = val(cx, cy + 1) >= threshold ? 1 : 0;
      const ci = tl | (tr << 1) | (br << 2) | (bl << 3);
      if (ci === 0 || ci === 15) continue;

      const key = `${cx},${cy}`;
      if (visited.has(key)) continue;

      const contour = traceContour(grid, w, h, threshold, cx, cy, visited);
      if (contour.length >= 3) contours.push(contour);
    }
  }
  return contours;
}

/**
 * Trace a single closed contour starting from cell (startCx, startCy).
 * Uses Marching Squares case lookup to walk cell-by-cell along the iso-contour.
 */
function traceContour(grid, w, h, threshold, startCx, startCy, visited) {
  const val = (gx, gy) => {
    if (gx < 0 || gx >= w || gy < 0 || gy >= h) return 0;
    return grid[gy * w + gx];
  };

  const lerp = (v1, v2) => {
    const d = v2 - v1;
    if (Math.abs(d) < 0.0001) return 0.5;
    return (threshold - v1) / d;
  };

  const points = [];
  let cx = startCx, cy = startCy;
  const maxSteps = (w + h) * 4;

  for (let step = 0; step < maxSteps; step++) {
    if (cx < 0 || cx >= w - 1 || cy < 0 || cy >= h - 1) break;

    const key = `${cx},${cy}`;
    if (step > 0 && cx === startCx && cy === startCy) break;
    visited.add(key);

    const vtl = val(cx, cy);
    const vtr = val(cx + 1, cy);
    const vbr = val(cx + 1, cy + 1);
    const vbl = val(cx, cy + 1);
    const tl = vtl >= threshold ? 1 : 0;
    const tr = vtr >= threshold ? 1 : 0;
    const br = vbr >= threshold ? 1 : 0;
    const bl = vbl >= threshold ? 1 : 0;
    const ci = tl | (tr << 1) | (br << 2) | (bl << 3);

    if (ci === 0 || ci === 15) break;

    // Interpolated edge midpoints
    const topX    = cx + lerp(vtl, vtr), topY    = cy;
    const rightX  = cx + 1,              rightY  = cy + lerp(vtr, vbr);
    const bottomX = cx + lerp(vbl, vbr), bottomY = cy + 1;
    const leftX   = cx,                  leftY   = cy + lerp(vtl, vbl);

    // Each case determines the edge crossing point and the next cell to visit.
    // We walk clockwise: foreground on left, background on right.
    switch (ci) {
      case 1:  points.push({ x: leftX, y: leftY });   cy--; break;
      case 2:  points.push({ x: topX, y: topY });      cx++; break;
      case 3:  points.push({ x: leftX, y: leftY });    cx++; break;
      case 4:  points.push({ x: rightX, y: rightY });  cy++; break;
      case 5:  points.push({ x: leftX, y: leftY });    cy--; break; // saddle
      case 6:  points.push({ x: topX, y: topY });       cy++; break;
      case 7:  points.push({ x: leftX, y: leftY });    cy++; break;
      case 8:  points.push({ x: bottomX, y: bottomY }); cx--; break;
      case 9:  points.push({ x: bottomX, y: bottomY }); cy--; break;
      case 10: points.push({ x: topX, y: topY });       cx--; break; // saddle
      case 11: points.push({ x: bottomX, y: bottomY }); cx++; break;
      case 12: points.push({ x: rightX, y: rightY });   cx--; break;
      case 13: points.push({ x: rightX, y: rightY });   cy--; break;
      case 14: points.push({ x: topX, y: topY });       cx--; break;
      default: break;
    }
  }
  return points;
}

/**
 * Douglas-Peucker polygon simplification.
 * Reduces the number of points while preserving shape.
 */
function douglasPeucker(points, epsilon) {
  if (points.length <= 2) return points;

  let maxDist = 0, maxIdx = 0;
  const first = points[0], last = points[points.length - 1];

  for (let i = 1; i < points.length - 1; i++) {
    const d = ptLineDist(points[i], first, last);
    if (d > maxDist) { maxDist = d; maxIdx = i; }
  }

  if (maxDist > epsilon) {
    const left = douglasPeucker(points.slice(0, maxIdx + 1), epsilon);
    const right = douglasPeucker(points.slice(maxIdx), epsilon);
    return left.slice(0, -1).concat(right);
  }
  return [first, last];
}

function ptLineDist(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}


/**
 * Inpaint Manager
 *
 * Workflow:
 * 1. User selects a rectangle (Rect tool) or draws a Freehand Lasso Polygon (Lasso tool) on main canvas.
 * 2. The selected object/region of the current layer is masked to its exact shape and appears in the Inpaint panel.
 * 3. User can copy it, send to AI externally, then Ctrl+V the result back.
 * 4. Pasted rectangular AI image is clipped to the exact Lasso polygon shape so pixels outside the Lasso polygon are 100% preserved.
 * 5. All inpaint operations are saved in history for revisiting.
 * 6. Supports cross-project Copy/Paste of region coordinates & polygon shape.
 * 7. AI Auto Select: refines current selection by detecting object boundaries with AI segmentation.
 */
export class InpaintManager {
  constructor(inpaintCanvas, layerManager, renderer, historyManager) {
    this.inpaintCanvas = inpaintCanvas;
    this.inpaintCtx = inpaintCanvas.getContext('2d');
    this.layerManager = layerManager;
    this.renderer = renderer;
    this.history = historyManager;

    /** Current selection rectangle & optional polygon, or null */
    this.selection = null;
    /** True when a valid inpaint selection is active */
    this.isActive = false;

    this._isSelecting = false;
    this._startPos = null;

    /** Freehand Lasso points [{x, y}, ...] */
    this.lassoPoints = [];

    /** Recent inpaint selections (bounded), newest last */
    this.inpaintHistory = [];
    /** Surfaces user-facing warnings; the app replaces this with its toast helper */
    this.notify = showToast;
    /** Bumped on every AI Select run and on clearSelection so stale results are dropped */
    this._aiToken = 0;
    /** Feather radius in pixels for edge blending */
    this.featherRadius = 10;
    /**
     * When true, committing a pasted image creates a separate masked layer
     * instead of overwriting the target layer's pixels. The app turns it on
     * from the saved checkbox state; the class default keeps the old behavior.
     */
    this.keepEditable = false;
    /** True when the most recent commit created an Inpaint layer (callers use it to pick their toast). */
    this.lastCommitCreatedLayer = false;
    /** When true the selection is also shown as a translucent colored mask */
    this.showMaskOverlay = false;
    /** Caches keyed by selection identity so panel refreshes do not recompute large masks */
    this._outlineCache = null;
    this._overlayCache = null;

    /** Region-sized scratch canvases behind the panel composite; released when the selection is cleared. */
    this._regionCompositor = new MaskCompositor();
    this._regionCanvas = null;
    this._regionCtx = null;

    /** Image waiting to be positioned and committed to its target layer. */
    this.pendingPlacement = null;
    this._isDraggingPlacement = false;
    this._placementDragOffset = null;
    this._placementDragMode = null;
    this._placementStartPos = null;
    this._placementInitialBox = null;
  }

  // --- Selection handling on main canvas ---

  onMouseDown(pos, isLasso = false) {
    this._isSelecting = true;
    const cw = this.layerManager.canvasWidth;
    const ch = this.layerManager.canvasHeight;
    const startX = Math.max(0, Math.min(cw, Math.round(pos.x)));
    const startY = Math.max(0, Math.min(ch, Math.round(pos.y)));
    this._startPos = { x: startX, y: startY };
    this.selection = null;
    this.isActive = false;
    this.renderer.selectionMask = null;
    this.renderer.selectionOverlay = null;

    if (isLasso) {
      this.lassoPoints = [{ x: startX, y: startY }];
      this.renderer.selectionPolygon = this.lassoPoints;
      this.renderer.selectionRect = null;
    } else {
      this.lassoPoints = [];
      this.renderer.selectionPolygon = null;
    }
  }

  onMouseMove(pos, isLasso = false) {
    if (!this._isSelecting || !this._startPos) return;

    const cw = this.layerManager.canvasWidth;
    const ch = this.layerManager.canvasHeight;
    const curX = Math.max(0, Math.min(cw, Math.round(pos.x)));
    const curY = Math.max(0, Math.min(ch, Math.round(pos.y)));

    if (isLasso) {
      // Append freehand Lasso point if moved
      const last = this.lassoPoints[this.lassoPoints.length - 1];
      if (!last || Math.hypot(curX - last.x, curY - last.y) >= 2) {
        this.lassoPoints.push({ x: curX, y: curY });
        this.renderer.selectionPolygon = this.lassoPoints;
        this.renderer.requestRender();
      }
    } else {
      const x = Math.min(this._startPos.x, curX);
      const y = Math.min(this._startPos.y, curY);
      const w = Math.abs(curX - this._startPos.x);
      const h = Math.abs(curY - this._startPos.y);

      this.renderer.selectionRect = { x, y, w, h };
      this.renderer.requestRender();
    }
  }

  async onMouseUp(pos, isLasso = false) {
    if (!this._isSelecting || !this._startPos) return;
    this._isSelecting = false;

    const cw = this.layerManager.canvasWidth;
    const ch = this.layerManager.canvasHeight;

    if (!this.layerManager.getSelectedLayer()) {
      this.clearSelection();
      return;
    }

    if (isLasso && this.lassoPoints.length > 2) {
      // Calculate tight bounding box of Freehand Lasso points
      let minX = cw, minY = ch, maxX = 0, maxY = 0;
      for (const p of this.lassoPoints) {
        const px = Math.max(0, Math.min(cw, p.x));
        const py = Math.max(0, Math.min(ch, p.y));
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }

      const w = maxX - minX;
      const h = maxY - minY;

      if (w < 4 || h < 4) {
        this.clearSelection();
        return;
      }

      this.selection = {
        x: minX,
        y: minY,
        w,
        h,
        polygon: [...this.lassoPoints]
      };
      this.renderer.selectionPolygon = this.lassoPoints;
      this.renderer.selectionRect = null;
      this._syncSelectionOverlay();
    } else {
      // Rectangle selection
      const x1 = Math.max(0, Math.min(cw, Math.min(this._startPos.x, Math.round(pos.x))));
      const y1 = Math.max(0, Math.min(ch, Math.min(this._startPos.y, Math.round(pos.y))));
      const x2 = Math.max(0, Math.min(cw, Math.max(this._startPos.x, Math.round(pos.x))));
      const y2 = Math.max(0, Math.min(ch, Math.max(this._startPos.y, Math.round(pos.y))));

      const w = x2 - x1;
      const h = y2 - y1;

      if (w < 4 || h < 4) {
        this.clearSelection();
        return;
      }

      this.selection = { x: x1, y: y1, w, h, polygon: null };
      this.renderer.selectionRect = this.selection;
      this.renderer.selectionPolygon = null;
      this._syncSelectionOverlay();
    }

    this.renderer.render();
    this._extractToPanel();
  }

  // --- Copy Region Coordinates & Shape (Cross-Project) ---

  async copyRegionCoordinates() {
    if (!this.selection) return false;

    const data = {
      type: 'inpaint-region',
      x: this.selection.x,
      y: this.selection.y,
      w: this.selection.w,
      h: this.selection.h,
      polygon: this.selection.polygon || null,
      maskRle: this.selection.mask ? encodeMaskRle(this.selection.mask) : null,
      canvasW: this.layerManager.canvasWidth,
      canvasH: this.layerManager.canvasHeight,
      timestamp: Date.now()
    };

    const jsonStr = JSON.stringify(data);
    window._inpaintRegionCopy = data;
    try {
      localStorage.setItem('psd_inpaint_region', jsonStr);
      await navigator.clipboard.writeText(jsonStr);
    } catch (e) {
      console.warn('Clipboard write failed, saved locally:', e);
    }

    return true;
  }

  // --- Paste Region Coordinates & Shape ---

  async pasteRegionCoordinates() {
    if (!this.layerManager.getSelectedLayer()) return false;

    let data = null;

    try {
      const text = await navigator.clipboard.readText();
      if (text && text.includes('inpaint-region')) {
        data = JSON.parse(text);
      }
    } catch (e) {}

    if (!data || data.type !== 'inpaint-region') {
      try {
        const stored = localStorage.getItem('psd_inpaint_region');
        if (stored) data = JSON.parse(stored);
      } catch (e) {}
    }

    if (!data || data.type !== 'inpaint-region') {
      data = window._inpaintRegionCopy;
    }

    if (!data || data.type !== 'inpaint-region') return false;

    if (!Number.isFinite(data.x) || !Number.isFinite(data.y) ||
        !Number.isFinite(data.w) || !Number.isFinite(data.h) ||
        data.w <= 0 || data.h <= 0) return false;

    const sourceW = (Number.isFinite(data.canvasW) && data.canvasW > 0) ? data.canvasW : this.layerManager.canvasWidth;
    const sourceH = (Number.isFinite(data.canvasH) && data.canvasH > 0) ? data.canvasH : this.layerManager.canvasHeight;

    const scaleX = this.layerManager.canvasWidth / sourceW;
    const scaleY = this.layerManager.canvasHeight / sourceH;

    const x = Math.max(0, Math.round(data.x * scaleX));
    const y = Math.max(0, Math.round(data.y * scaleY));
    const w = Math.min(this.layerManager.canvasWidth - x, Math.round(data.w * scaleX));
    const h = Math.min(this.layerManager.canvasHeight - y, Math.round(data.h * scaleY));

    if (w < 4 || h < 4) return false;

    let scaledPolygon = null;
    if (Array.isArray(data.polygon) && data.polygon.length > 2) {
      const validPoly = data.polygon.every(p => p && Number.isFinite(p.x) && Number.isFinite(p.y));
      if (validPoly) {
        scaledPolygon = data.polygon.map(p => ({
          x: Math.round(p.x * scaleX),
          y: Math.round(p.y * scaleY)
        }));
      }
    }

    // A raster selection (e.g. inverted or expanded) travels as run-length cells.
    let mask = null;
    if (Array.isArray(data.maskRle)) {
      const source = decodeMaskRle(data.maskRle, Math.round(data.w) * Math.round(data.h));
      if (source) mask = scaleMaskNearest(source, Math.round(data.w), Math.round(data.h), w, h);
    }

    this.selection = mask
      ? { x, y, w, h, polygon: null, mask }
      : { x, y, w, h, polygon: scaledPolygon };
    this._syncSelectionOverlay();
    this._extractToPanel();
    this.renderer.render();

    return true;
  }

  // --- Extract selected region / exact polygon mask to the inpaint panel ---

  _extractToPanel() {
    const layer = this.layerManager.getSelectedLayer();
    if (!layer || !this.selection) return;

    const box = this._paintPanel(layer);
    if (!box) return;

    this.isActive = true;

    const { polygon, mask } = this.selection;
    this._recordHistory(layer, box.x, box.y, box.w, box.h, polygon, mask);
  }

  /**
   * Draws the selection region into the panel canvas from what the user sees:
   * every visible layer through its enabled mask, clipped to the selection
   * shape. `referenceLayer` only supplies the bounds the box is clamped to.
   * Returns the clamped box, or null when nothing is left to show.
   */
  _paintPanel(referenceLayer) {
    const { x: rx, y: ry, w: rw, h: rh, polygon, mask } = this.selection;
    const x = Math.max(0, Math.min(referenceLayer.canvas.width - 1, rx));
    const y = Math.max(0, Math.min(referenceLayer.canvas.height - 1, ry));
    const w = Math.min(referenceLayer.canvas.width - x, rw);
    const h = Math.min(referenceLayer.canvas.height - y, rh);

    if (w <= 0 || h <= 0) return null;

    const source = this._compositeRegion(x, y, w, h);

    this.inpaintCanvas.width = w;
    this.inpaintCanvas.height = h;

    this.inpaintCtx.clearRect(0, 0, w, h);

    if (mask) {
      this.inpaintCtx.drawImage(source, 0, 0);
      const cropped = this.inpaintCtx.getImageData(0, 0, w, h);
      const dx = x - rx;
      const dy = y - ry;
      for (let py = 0; py < h; py++) {
        for (let px = 0; px < w; px++) {
          if (!mask[(py + dy) * rw + px + dx]) cropped.data[(py * w + px) * 4 + 3] = 0;
        }
      }
      this.inpaintCtx.putImageData(cropped, 0, 0);
    } else if (polygon && polygon.length > 2) {
      // Mask image with exact freehand Lasso polygon outline
      this.inpaintCtx.save();
      this.inpaintCtx.beginPath();
      this.inpaintCtx.moveTo(polygon[0].x - x, polygon[0].y - y);
      for (let i = 1; i < polygon.length; i++) {
        this.inpaintCtx.lineTo(polygon[i].x - x, polygon[i].y - y);
      }
      this.inpaintCtx.closePath();
      this.inpaintCtx.clip();

      this.inpaintCtx.drawImage(source, 0, 0);
      this.inpaintCtx.restore();
    } else {
      this.inpaintCtx.drawImage(source, 0, 0);
    }

    return { x, y, w, h };
  }

  /**
   * The w*h region at (x, y) of the document as displayed: visible layers
   * bottom to top with opacity and blend mode, each through its enabled mask
   * (the same draw the renderer and the exporter use), over transparency.
   */
  _compositeRegion(x, y, w, h) {
    // Both scratch canvases are sized to the region and reused between refreshes;
    // the result is only valid until the next call, which every caller respects.
    if (!this._regionCanvas) {
      this._regionCanvas = document.createElement('canvas');
      this._regionCtx = this._regionCanvas.getContext('2d');
    }
    const canvas = this._regionCanvas;
    const ctx = this._regionCtx;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    } else {
      ctx.clearRect(0, 0, w, h);
    }
    for (const layer of this.layerManager.layers) {
      if (!layer.visible || !(layer.opacity > 0)) continue;
      if (!layer.canvas.width || !layer.canvas.height) continue;
      const source = this._regionCompositor.resolveRegion(layer, x, y, w, h);
      ctx.globalAlpha = layer.opacity;
      ctx.globalCompositeOperation = layer.blendMode || 'source-over';
      ctx.drawImage(source.canvas, source.sx, source.sy, w, h, 0, 0, w, h);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    return canvas;
  }

  /** Frees the panel scratch canvases (selection cleared); they are recreated on the next refresh. */
  _releaseScratchCanvases() {
    this._regionCompositor.release();
    if (this._regionCanvas) {
      this._regionCanvas.width = 0;
      this._regionCanvas.height = 0;
    }
    this._regionCanvas = null;
    this._regionCtx = null;
  }

  /**
   * Adds a selection to the bounded recent-selections list unless it repeats the newest entry.
   * Raster masks are stored run-length encoded so 30 entries stay small.
   */
  _recordHistory(layer, x, y, w, h, polygon, mask = null) {
    const last = this.inpaintHistory[this.inpaintHistory.length - 1];
    const samePolygon = (a, b) => (!a && !b) || (a && b && a.length === b.length);
    const maskRle = mask ? encodeMaskRle(mask) : null;
    if (last && last.layerId === layer.id && last.x === x && last.y === y &&
        last.w === w && last.h === h && samePolygon(last.polygon, polygon) &&
        sameRle(last.maskRle || null, maskRle)) {
      return;
    }
    pushCapped(this.inpaintHistory, {
      layerId: layer.id,
      layerName: layer.name,
      x, y, w, h,
      polygon: polygon ? [...polygon] : null,
      maskRle,
      timestamp: Date.now()
    });
  }

  /** Re-renders the panel thumbnail from the current layer pixels (e.g. after undo/redo). */
  refreshPanel() {
    // Undo can remove the layer a pasted image was meant for; applying it later would
    // silently drop it, so the preview is cancelled up front and the selection kept.
    if (this.pendingPlacement && !this.layerManager.getLayer(this.pendingPlacement.layerId)) {
      this._dropOrphanedPlacement();
    }
    if (this.pendingPlacement || !this.isActive || !this.selection) return false;
    if (!this.layerManager.getSelectedLayer()) return false;
    this._extractToPanel();
    return true;
  }

  // --- Copy inpaint canvas image to clipboard ---

  async copyToClipboard() {
    if (!this.isActive || this.inpaintCanvas.width === 0) return false;

    // Layer visibility, masks or opacity may have changed since the thumbnail was drawn.
    const layer = this.layerManager.getSelectedLayer();
    if (layer && this.selection) this._paintPanel(layer);

    try {
      const blob = await new Promise(resolve =>
        this.inpaintCanvas.toBlob(resolve, 'image/png')
      );
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': blob })
      ]);
      return true;
    } catch (e) {
      console.error('Clipboard copy failed:', e);
      return false;
    }
  }

  // --- Paste AI-edited image as a movable preview ---

  pasteImage(img) {
    if (!this.selection) return;

    // A second paste replaces the unconfirmed preview; only an outside click
    // is allowed to commit pixels to the layer.
    if (this.pendingPlacement) this.cancelPendingPlacement();

    const layer = this.layerManager.getSelectedLayer();
    if (!layer) return;

    const { x, y, w, h, polygon, mask } = this.selection;

    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = w;
    tempCanvas.height = h;
    const tempCtx = tempCanvas.getContext('2d');
    tempCtx.drawImage(img, 0, 0, w, h);
    if (mask) {
      // The preview is clipped by alpha so it moves and scales together with its mask.
      const pasted = tempCtx.getImageData(0, 0, w, h);
      for (let i = 0; i < mask.length; i++) if (!mask[i]) pasted.data[i * 4 + 3] = 0;
      tempCtx.putImageData(pasted, 0, 0);
    }

    const localPolygon = polygon && polygon.length > 2
      ? polygon.map(point => ({ x: point.x - x, y: point.y - y }))
      : null;

    this.pendingPlacement = {
      layerId: layer.id,
      canvas: tempCanvas,
      x, y, w, h,
      polygon: localPolygon,
      mask: mask ? { w, h, data: mask } : null
    };
    this.renderer.inpaintPreview = this.pendingPlacement;
    this.renderer.selectionRect = null;
    this.renderer.selectionPolygon = null;
    this.renderer.selectionMask = null;
    this.renderer.selectionOverlay = null;
    this.renderer.requestRender();
    return true;
  }

  hasPendingPlacement() {
    return Boolean(this.pendingPlacement);
  }

  isPointInPendingPlacement(pos, margin = 0) {
    const pending = this.pendingPlacement;
    if (!pending) return false;
    return pos.x >= pending.x - margin && pos.x <= pending.x + pending.w + margin &&
      pos.y >= pending.y - margin && pos.y <= pending.y + pending.h + margin;
  }

  getPlacementHandles(pending = this.pendingPlacement) {
    if (!pending) return {};
    const { x, y, w, h } = pending;
    const cx = x + w / 2;
    const cy = y + h / 2;
    return {
      nw: { x, y },
      n: { x: cx, y },
      ne: { x: x + w, y },
      e: { x: x + w, y: cy },
      se: { x: x + w, y: y + h },
      s: { x: cx, y: y + h },
      sw: { x, y: y + h },
      w: { x, y: cy }
    };
  }

  hitTestPlacementHandle(pos, threshold = 6) {
    const handles = this.getPlacementHandles();
    let closest = null;
    let closestDistance = threshold;
    for (const [name, point] of Object.entries(handles)) {
      const distance = Math.hypot(pos.x - point.x, pos.y - point.y);
      if (distance <= closestDistance) {
        closest = name;
        closestDistance = distance;
      }
    }
    return closest;
  }

  onPlacementPointerDown(pos, zoomScale = 1) {
    // The grab zone is constant in screen pixels, so it grows in canvas units when zoomed out.
    const threshold = placementHitThreshold(zoomScale);
    const handle = this.hitTestPlacementHandle(pos, threshold);
    if (!handle && !this.isPointInPendingPlacement(pos, threshold)) return false;
    const pending = this.pendingPlacement;
    this._isDraggingPlacement = true;
    this._placementDragMode = handle || 'translate';
    this._placementStartPos = { ...pos };
    this._placementInitialBox = {
      x: pending.x,
      y: pending.y,
      w: pending.w,
      h: pending.h
    };
    this._placementDragOffset = {
      x: pos.x - pending.x,
      y: pos.y - pending.y
    };
    return true;
  }

  onPlacementPointerMove(pos, shiftKey = false) {
    if (!this._isDraggingPlacement || !this.pendingPlacement) return false;
    const pending = this.pendingPlacement;
    const cw = this.layerManager.canvasWidth;
    const ch = this.layerManager.canvasHeight;

    if (this._placementDragMode === 'translate') {
      const maxX = Math.max(0, cw - pending.w);
      const maxY = Math.max(0, ch - pending.h);
      pending.x = Math.round(Math.max(0, Math.min(maxX, pos.x - this._placementDragOffset.x)));
      pending.y = Math.round(Math.max(0, Math.min(maxY, pos.y - this._placementDragOffset.y)));
    } else {
      const init = this._placementInitialBox;
      const dx = pos.x - this._placementStartPos.x;
      const dy = pos.y - this._placementStartPos.y;
      const mode = this._placementDragMode;
      const minSize = 4;
      let left = init.x;
      let top = init.y;
      let right = init.x + init.w;
      let bottom = init.y + init.h;

      if (mode.includes('w')) left = Math.max(0, Math.min(right - minSize, init.x + dx));
      if (mode.includes('e')) right = Math.min(cw, Math.max(left + minSize, init.x + init.w + dx));
      if (mode.includes('n')) top = Math.max(0, Math.min(bottom - minSize, init.y + dy));
      if (mode.includes('s')) bottom = Math.min(ch, Math.max(top + minSize, init.y + init.h + dy));

      const isCorner = mode.length === 2;
      if (shiftKey && isCorner && init.w > 0 && init.h > 0) {
        const aspect = init.w / init.h;
        let width = right - left;
        let height = bottom - top;
        if (width / height > aspect) width = height * aspect;
        else height = width / aspect;

        if (mode.includes('w')) left = right - width;
        else right = left + width;
        if (mode.includes('n')) top = bottom - height;
        else bottom = top + height;
      }

      pending.x = Math.round(left);
      pending.y = Math.round(top);
      pending.w = Math.max(minSize, Math.round(right - left));
      pending.h = Math.max(minSize, Math.round(bottom - top));
    }
    this.renderer.requestRender();
    return true;
  }

  onPlacementPointerUp() {
    const wasDragging = this._isDraggingPlacement;
    this._isDraggingPlacement = false;
    this._placementDragOffset = null;
    this._placementDragMode = null;
    this._placementStartPos = null;
    this._placementInitialBox = null;
    return wasDragging;
  }

  commitPendingPlacement() {
    const pending = this.pendingPlacement;
    if (!pending) return false;

    const layer = this.layerManager.getLayer(pending.layerId);
    if (!layer) {
      this._dropOrphanedPlacement();
      return false;
    }

    this.lastCommitCreatedLayer = false;
    const prepared = this._preparePlacement(pending);
    if (this.keepEditable && this._commitAsLayer(layer, prepared)) return true;
    return this._commitDestructive(layer, prepared);
  }

  /** Scales the pending image to its placed box and maps the selection shape into it. */
  _preparePlacement(pending) {
    const { x, y, w, h } = pending;
    const scaledCanvas = document.createElement('canvas');
    scaledCanvas.width = w;
    scaledCanvas.height = h;
    const scaledCtx = scaledCanvas.getContext('2d');
    scaledCtx.drawImage(pending.canvas, 0, 0, w, h);
    const newImageData = scaledCtx.getImageData(0, 0, w, h);
    const scaleX = w / pending.canvas.width;
    const scaleY = h / pending.canvas.height;
    const placedPolygon = pending.polygon
      ? pending.polygon.map(point => ({
          x: point.x * scaleX + x,
          y: point.y * scaleY + y
        }))
      : null;
    const placedMask = pending.mask
      ? scaleMaskNearest(pending.mask.data, pending.mask.w, pending.mask.h, w, h)
      : null;
    return { x, y, w, h, newImageData, placedPolygon, placedMask };
  }

  /** Overwrites the target layer pixels (undoable as one pixel entry). */
  _commitDestructive(layer, prepared) {
    const { x, y, w, h, newImageData, placedPolygon, placedMask } = prepared;

    if (layer.visible === false) {
      this.notify('Layer đang bị ẩn: ảnh inpaint đã áp dụng nhưng chưa nhìn thấy. Hãy bật hiển thị layer.', 'warning');
    }

    const layerCtx = layer.canvas.getContext('2d');
    const beforeData = layerCtx.getImageData(x, y, w, h);
    this.history.push({
      type: 'inpaint',
      layerId: layer.id,
      x, y, w, h,
      imageData: beforeData
    });

    this._applyWithFeathering(layerCtx, newImageData, x, y, w, h, placedPolygon, beforeData, placedMask);
    this._finishCommit(layer, prepared);
    return true;
  }

  /**
   * Puts the patch on a new layer above the target, masked by the selection
   * shape and feather, as one undo step. Returns false (leaving everything
   * untouched) when the layer cannot be created, so the caller can fall back.
   */
  _commitAsLayer(target, prepared) {
    const lm = this.layerManager;
    const cw = lm.canvasWidth;
    const ch = lm.canvasHeight;

    const needed = estimateLayerStackBytes(lm.layers, cw, ch) + estimateRgbaBytes(2, cw, ch);
    if (needed > INPAINT_LAYER_MEMORY_LIMIT_BYTES) {
      const toGb = (n) => (n / 1e9).toFixed(2);
      const existing = countInpaintLayers(lm.layers);
      this.notify(
        `Không thể tạo thêm layer Inpaint (đang có ${existing} layer Inpaint): cần khoảng ${toGb(needed)} GB bộ nhớ layer (giới hạn ${toGb(INPAINT_LAYER_MEMORY_LIMIT_BYTES)} GB). ` +
        'Ảnh được áp dụng trực tiếp vào layer đang chọn. Xóa bớt layer để tiếp tục dùng layer Inpaint.',
        'warning'
      );
      return false;
    }

    const { x, y, w, h, newImageData, placedPolygon, placedMask } = prepared;
    const blend = this._blendFor(x, y, w, h, placedPolygon, placedMask);
    const images = buildPatchLayerImages(newImageData, blend);

    let canvas;
    let maskCanvas;
    try {
      canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      maskCanvas = createMaskCanvas(cw, ch, { fill: 'hide' });
      const maskCtx = maskCanvas.getContext('2d');
      if (!ctx || !maskCtx) throw new Error('2D canvas context unavailable');
      ctx.putImageData(images.patch, x, y);
      maskCtx.putImageData(images.mask, x, y);
    } catch (err) {
      console.error('Inpaint layer creation failed:', err);
      this.notify('Không tạo được layer Inpaint (thiếu bộ nhớ?). Ảnh được áp dụng trực tiếp vào layer đang chọn.', 'warning');
      return false;
    }

    if (target.visible === false) {
      this.notify('Layer gốc đang bị ẩn. Layer Inpaint mới vẫn hiển thị.', 'warning');
    }

    const name = nextInpaintLayerName(lm.layers);
    const id = lm.addLayer(name, canvas, 1, true, 'source-over', false, { canvas: maskCanvas, enabled: true, linked: true });
    const targetIndex = lm.layers.findIndex(l => l.id === target.id);
    const index = targetIndex >= 0 ? targetIndex + 1 : lm.layers.length - 1;
    lm.reorderLayer(lm.layers.length - 1, index);
    lm.selectLayer(id);
    // The pasted pixels are the thing to adjust first; the mask is chosen explicitly in the layer panel.
    lm.setEditTarget('layer');

    // Undoing removes the layer and selects the layer the patch was made for; redo reverses that.
    this.history.push({ type: 'layer-state', layerId: id, layer: null, index, selectId: target.id });

    this._finishCommit(target, prepared);
    this.lastCommitCreatedLayer = true;
    this.notify('Đã tạo layer Inpaint. Dùng mask để chỉnh lại vùng.', 'success');
    return true;
  }

  /** Shared tail of both commit modes: panel thumbnail (what the user now sees), kept selection, recent list, renderer reset. */
  _finishCommit(sourceLayer, prepared) {
    const { x, y, w, h, placedPolygon, placedMask } = prepared;

    this.selection = placedMask
      ? { x, y, w, h, polygon: null, mask: placedMask }
      : { x, y, w, h, polygon: placedPolygon };
    this._paintPanel(sourceLayer);
    this.isActive = true;
    this._recordHistory(sourceLayer, x, y, w, h, placedPolygon, placedMask);

    this.pendingPlacement = null;
    this.renderer.inpaintPreview = null;
    this._syncSelectionOverlay();
    this.onPlacementPointerUp();
    this.renderer.render();
  }

  /** Cancels a pending image whose target layer no longer exists and tells the user why. */
  _dropOrphanedPlacement() {
    if (!this.cancelPendingPlacement()) return;
    this.notify('Layer đích đã bị xóa nên ảnh đã dán bị hủy.', 'warning');
  }

  /** Drops the unconfirmed preview and shows the underlying selection outline again. */
  cancelPendingPlacement() {
    if (!this.pendingPlacement) return false;
    this.pendingPlacement = null;
    this.renderer.inpaintPreview = null;
    this.onPlacementPointerUp();
    this._syncSelectionOverlay();
    this.renderer.requestRender();
    return true;
  }

  /** Pushes the current selection to the renderer: ants outline, and the optional mask-view overlay. */
  _syncSelectionOverlay() {
    const sel = this.selection;
    const polygon = sel && sel.polygon;
    const mask = sel && sel.mask;
    this.renderer.selectionRect = sel && !polygon && !mask ? sel : null;
    this.renderer.selectionPolygon = polygon || null;
    this.renderer.selectionMask = mask ? this._outlineFor(sel) : null;
    this.renderer.selectionOverlay = sel && this.showMaskOverlay && !this.pendingPlacement
      ? this._overlayFor(sel)
      : null;
  }

  _outlineFor(sel) {
    if (!this._outlineCache || this._outlineCache.mask !== sel.mask) {
      const outlines = traceMaskOutlines({ x: sel.x, y: sel.y, w: sel.w, h: sel.h, data: sel.mask });
      this._outlineCache = { mask: sel.mask, value: { outlines } };
    }
    return this._outlineCache.value;
  }

  _overlayFor(sel) {
    const cache = this._overlayCache;
    if (!cache || cache.selection !== sel || cache.radius !== this.featherRadius) {
      const localPolygon = sel.polygon && sel.polygon.length > 2
        ? sel.polygon.map(p => ({ x: p.x - sel.x, y: p.y - sel.y }))
        : null;
      const canvas = buildSelectionOverlay(
        { w: sel.w, h: sel.h, polygon: localPolygon, mask: sel.mask || null },
        this.featherRadius
      );
      this._overlayCache = {
        selection: sel,
        radius: this.featherRadius,
        value: { x: sel.x, y: sel.y, canvas }
      };
    }
    return this._overlayCache.value;
  }

  // --- Revisit a previous inpaint entry ---

  revisitHistoryEntry(index) {
    if (index < 0 || index >= this.inpaintHistory.length) return;

    const entry = this.inpaintHistory[index];
    const layer = this.layerManager.getLayer(entry.layerId);
    if (!layer) return;

    const cw = layer.canvas.width;
    const ch = layer.canvas.height;
    const x = Math.max(0, Math.min(cw - 1, entry.x));
    const y = Math.max(0, Math.min(ch - 1, entry.y));
    const w = Math.min(cw - x, entry.w);
    const h = Math.min(ch - y, entry.h);

    if (w <= 0 || h <= 0) return;

    this.layerManager.selectLayer(entry.layerId);
    const poly = entry.polygon ? [...entry.polygon] : null;
    // A mask only applies when the entry was not clipped to the layer.
    const mask = entry.maskRle && w === entry.w && h === entry.h
      ? decodeMaskRle(entry.maskRle, w * h)
      : null;
    this.selection = mask ? { x, y, w, h, polygon: null, mask } : { x, y, w, h, polygon: poly };
    this._syncSelectionOverlay();
    this._extractToPanel();
    this.renderer.render();
  }

  // --- Selection refinement (expand / contract / invert / feather / mask view) ---

  /** Why a refinement cannot run right now: 'pending', 'no-selection', or null when it can. */
  refineBlockReason() {
    if (this.pendingPlacement) return 'pending';
    if (!this.isActive || !this.selection || !this.layerManager.getSelectedLayer()) return 'no-selection';
    return null;
  }

  /** Grows the selection by `radius` px. Resolves to { ok } or { ok: false, reason }. */
  expandSelection(radius) {
    const r = clampRadius(radius);
    return this._refineSelection((mask, cw, ch) => dilateMask(mask, r, cw, ch));
  }

  /** Shrinks the selection by `radius` px; refuses when nothing would remain. */
  contractSelection(radius) {
    const r = clampRadius(radius);
    return this._refineSelection((mask, cw, ch) => erodeMask(mask, r, cw, ch));
  }

  /** Selects everything the current selection does not cover. */
  invertSelection() {
    return this._refineSelection((mask, cw, ch) => invertMask(mask, cw, ch));
  }

  /**
   * Replaces the selection with the result of `operation`. The previous selection
   * stays in the recent-selections list, so it can be restored from there; the
   * pixel undo stack is untouched because no pixels change.
   */
  _refineSelection(operation) {
    const blocked = this.refineBlockReason();
    if (blocked) return { ok: false, reason: blocked };

    const cw = this.layerManager.canvasWidth;
    const ch = this.layerManager.canvasHeight;
    const result = operation(maskFromSelection(this.selection), cw, ch);
    if (!result || result.w < MIN_SELECTION_SIZE || result.h < MIN_SELECTION_SIZE) {
      return { ok: false, reason: 'empty' };
    }

    this.selection = { x: result.x, y: result.y, w: result.w, h: result.h, polygon: null, mask: result.data };
    this.lassoPoints = [];
    this._syncSelectionOverlay();
    this._extractToPanel();
    this.renderer.render();
    return { ok: true };
  }

  /** Feather radius shared by the options bar, the panel and the mask view. */
  setFeatherRadius(value) {
    const r = Math.round(Number(value));
    if (!Number.isFinite(r) || r < 0) return;
    this.featherRadius = r;
    if (this.showMaskOverlay && this.selection && !this.pendingPlacement) {
      this._syncSelectionOverlay();
      this.renderer.requestRender();
    }
  }

  /** Shows the selection as a translucent colored mask (soft edge visible) instead of only the outline. */
  setMaskView(enabled) {
    this.showMaskOverlay = Boolean(enabled);
    this._syncSelectionOverlay();
    this.renderer.requestRender();
  }

  /** True when the user changed selection, layer or placement while an AI run was in flight. */
  _isAiRunStale(token, selection, layerId) {
    const layer = this.layerManager.getSelectedLayer();
    return token !== this._aiToken ||
      this.selection !== selection ||
      !layer || layer.id !== layerId ||
      Boolean(this.pendingPlacement);
  }

  /**
   * Refines the current selection into a tight outline around the main object.
   * Resolves true on success, false when nothing usable was detected, and null
   * when the result was discarded because the user moved on while the AI ran.
   */
  async aiAutoSelect(onProgress) {
    if (!this.selection) return false;

    const layer = this.layerManager.getSelectedLayer();
    if (!layer) return false;

    const { x, y, w, h } = this.selection;
    if (w < 4 || h < 4) return false;

    const token = ++this._aiToken;
    const startSelection = this.selection;
    const layerId = layer.id;

    // Crop the selected region from what the user sees (the same composite as the
    // panel thumbnail: visible layers through their enabled masks), not the raw
    // pixels of the selected layer. The region is clamped to the document; the
    // crop keeps the selection box size so the traced outline stays aligned.
    const cx = Math.max(0, x);
    const cy = Math.max(0, y);
    const cw = Math.min(layer.canvas.width, x + w) - cx;
    const ch = Math.min(layer.canvas.height, y + h) - cy;
    if (cw <= 0 || ch <= 0) return false;

    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = w;
    cropCanvas.height = h;
    const cropCtx = cropCanvas.getContext('2d');
    // The shared region canvas is reused by the next panel refresh, so copy it out now.
    cropCtx.drawImage(this._compositeRegion(cx, cy, cw, ch), cx - x, cy - y);

    const blob = await new Promise(resolve => cropCanvas.toBlob(resolve, 'image/png'));
    if (!blob) return false;

    // Use 'foreground' output - the alpha channel IS the segmentation mask
    const { removeBackground: imglyRemoveBackground } = await loadImgly();
    const fgBlob = await imglyRemoveBackground(blob, {
      output: { type: 'foreground', format: 'image/png' },
      progress: (key, current, total) => {
        if (onProgress && total > 0) onProgress(current / total);
      }
    });

    if (!fgBlob) return false;
    if (this._isAiRunStale(token, startSelection, layerId)) return null;

    const fgImg = new Image();
    const fgUrl = URL.createObjectURL(fgBlob);
    let maskCtx;
    try {
      await new Promise((resolve, reject) => {
        fgImg.onload = resolve;
        fgImg.onerror = reject;
        fgImg.src = fgUrl;
      });

      const maskCanvas = document.createElement('canvas');
      maskCanvas.width = w;
      maskCanvas.height = h;
      maskCtx = maskCanvas.getContext('2d');
      maskCtx.drawImage(fgImg, 0, 0, w, h);
    } finally {
      URL.revokeObjectURL(fgUrl);
    }

    if (this._isAiRunStale(token, startSelection, layerId)) return null;

    const imgData = maskCtx.getImageData(0, 0, w, h);

    // Extract alpha channel as float grid [0..1]
    const alphaGrid = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
      alphaGrid[i] = imgData.data[i * 4 + 3] / 255;
    }

    const polygon = this._outlineFromMask(alphaGrid, w, h, x, y);
    if (!polygon) return false;

    // Calculate tight bounding box
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of polygon) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }

    const pw = maxX - minX;
    const ph = maxY - minY;
    if (pw < 4 || ph < 4) return false;

    this.selection = { x: minX, y: minY, w: pw, h: ph, polygon };
    this.lassoPoints = polygon;
    this._syncSelectionOverlay();
    this._extractToPanel();
    this.renderer.render();

    return true;
  }

  /** Mask alpha grid -> simplified outline polygon in canvas coordinates, or null. */
  _outlineFromMask(alphaGrid, w, h, offsetX, offsetY) {
    const contours = traceMaskContours(alphaGrid, w, h, 2);
    if (contours.length === 0) return null;

    // The longest contour is the main object
    let longest = contours[0];
    for (let i = 1; i < contours.length; i++) {
      if (contours[i].length > longest.length) longest = contours[i];
    }

    const simplified = douglasPeucker(longest, 1.5);
    if (simplified.length < 3) return null;

    return simplified.map(p => ({
      x: Math.round(p.x + offsetX),
      y: Math.round(p.y + offsetY)
    }));
  }

  // --- Clear selection ---

  clearSelection() {
    // Invalidate any in-flight AI run and abort a drag that is still in progress.
    this._aiToken++;
    this._isSelecting = false;
    this._startPos = null;
    this.cancelPendingPlacement();
    this.selection = null;
    this.isActive = false;
    this.lassoPoints = [];
    this._outlineCache = null;
    this._overlayCache = null;
    this._syncSelectionOverlay();
    this.renderer.render();
    this.inpaintCtx.clearRect(0, 0, this.inpaintCanvas.width, this.inpaintCanvas.height);
    this._releaseScratchCanvases();
  }

  // --- Feathered blending with strict Lasso Polygon Masking ---

  /** Blend strength grid of a placed region (polygon in canvas coordinates); the one feather source for every commit mode. */
  _blendFor(x, y, w, h, polygon = null, mask = null) {
    const localPolygon = polygon && polygon.length > 2
      ? polygon.map(p => ({ x: p.x - x, y: p.y - y }))
      : null;
    return blendMaskFor({ w, h, polygon: localPolygon, mask }, this.featherRadius);
  }

  /**
   * Blends newImageData into the layer region and returns the written ImageData.
   * Rect regions fade at the bounding box edge; polygon regions fade along the
   * polygon outline and leave every pixel outside it untouched.
   * `originalData` may be passed when the caller already read the region.
   * `mask` is an optional w*h raster selection and takes precedence over `polygon`.
   */
  _applyWithFeathering(ctx, newImageData, x, y, w, h, polygon = null, originalData = null, mask = null) {
    const blendMask = this._blendFor(x, y, w, h, polygon, mask);

    const original = originalData || ctx.getImageData(x, y, w, h);
    const result = new ImageData(w, h);

    for (let py = 0; py < h; py++) {
      for (let px = 0; px < w; px++) {
        const idx = (py * w + px) * 4;

        const blend = blendMask[py * w + px];

        // Fully outside the blend area -> keep the original layer pixel 100%
        if (blend === 0) {
          result.data[idx]     = original.data[idx];
          result.data[idx + 1] = original.data[idx + 1];
          result.data[idx + 2] = original.data[idx + 2];
          result.data[idx + 3] = original.data[idx + 3];
          continue;
        }

        const a1 = (original.data[idx + 3] / 255) * (1 - blend);
        const a2 = (newImageData.data[idx + 3] / 255) * blend;
        const aOut = a1 + a2;

        if (aOut > 0) {
          result.data[idx]     = Math.round((original.data[idx]     * a1 + newImageData.data[idx]     * a2) / aOut);
          result.data[idx + 1] = Math.round((original.data[idx + 1] * a1 + newImageData.data[idx + 1] * a2) / aOut);
          result.data[idx + 2] = Math.round((original.data[idx + 2] * a1 + newImageData.data[idx + 2] * a2) / aOut);
          result.data[idx + 3] = Math.round(aOut * 255);
        } else {
          result.data[idx] = result.data[idx + 1] = result.data[idx + 2] = result.data[idx + 3] = 0;
        }
      }
    }

    ctx.putImageData(result, x, y);
    return result;
  }
}
