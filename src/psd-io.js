import { readPsd, writePsd } from 'ag-psd';
import {
  MaskCompositor,
  alphaMaskToPsdPixels,
  hasPsdMask,
  maskCanvasFromPsd
} from './layer-mask.js';

const PSD_TO_CANVAS_BLEND = {
  'normal': 'source-over',
  'multiply': 'multiply',
  'screen': 'screen',
  'overlay': 'overlay',
  'darken': 'darken',
  'lighten': 'lighten',
  'color dodge': 'color-dodge',
  'color burn': 'color-burn',
  'hard light': 'hard-light',
  'soft light': 'soft-light',
  'difference': 'difference',
  'exclusion': 'exclusion',
  'hue': 'hue',
  'saturation': 'saturation',
  'color': 'color',
  'luminosity': 'luminosity'
};

/**
 * Map ag-psd blend mode names to Canvas 2D globalCompositeOperation
 */
function psdBlendToCanvas(psdBlend) {
  if (!psdBlend) return 'source-over';
  return PSD_TO_CANVAS_BLEND[psdBlend.toLowerCase()] || 'source-over';
}

/** True when a PSD blend mode is one the editor can reproduce (unset and pass through count as normal). */
function isSupportedPsdBlend(psdBlend) {
  if (!psdBlend) return true;
  const key = String(psdBlend).toLowerCase();
  return key === 'pass through' || key in PSD_TO_CANVAS_BLEND;
}

/**
 * Map Canvas 2D globalCompositeOperation to ag-psd blend mode names
 */
function canvasBlendToPsd(canvasBlend) {
  if (!canvasBlend) return 'normal';
  const map = {
    'source-over': 'normal',
    'multiply': 'multiply',
    'screen': 'screen',
    'overlay': 'overlay',
    'darken': 'darken',
    'lighten': 'lighten',
    'color-dodge': 'color dodge',
    'color-burn': 'color burn',
    'hard-light': 'hard light',
    'soft-light': 'soft light',
    'difference': 'difference',
    'exclusion': 'exclusion',
    'hue': 'hue',
    'saturation': 'saturation',
    'color': 'color',
    'luminosity': 'luminosity'
  };
  return map[canvasBlend.toLowerCase()] || 'normal';
}

/** Upper bound for the estimated RGBA pixel memory of all imported layers. */
const MAX_IMPORT_RGBA_BYTES = 1.5e9;

/** Root-level inheritance state: nothing hidden, full opacity. */
const ROOT_ANCESTOR_STATE = Object.freeze({ hidden: false, opacity: 1 });

/**
 * Estimate the RGBA pixel memory (bytes) needed for layerCount canvases of width×height.
 */
export function estimateRgbaBytes(layerCount, width, height) {
  return layerCount * width * height * 4;
}

/**
 * Throw a descriptive Error when importing layerCount canvases (plus one
 * document-sized mask canvas per maskCount) of width×height would exceed
 * maxBytes of estimated RGBA memory.
 */
export function assertImportMemoryBudget(layerCount, width, height, maxBytes = MAX_IMPORT_RGBA_BYTES, maskCount = 0) {
  const bytes = estimateRgbaBytes(layerCount + maskCount, width, height);
  if (bytes > maxBytes) {
    const toGb = (n) => (n / 1e9).toFixed(2);
    const what = maskCount > 0 ? `${layerCount} layers and ${maskCount} masks` : `${layerCount} layers`;
    throw new Error(
      `PSD import would need about ${toGb(bytes)} GB of layer pixel memory ` +
      `(${what} at ${width}x${height}px), which exceeds the ${toGb(maxBytes)} GB limit. ` +
      'Reduce the number of layers or the document size.'
    );
  }
}

/** Count the leaf layers (and their masks) that importPsd will turn into canvases. */
function countImportedLayers(children) {
  const count = { layers: 0, masks: 0 };
  for (const child of children) {
    if (child.children) {
      const nested = countImportedLayers(child.children);
      count.layers += nested.layers;
      count.masks += nested.masks;
    } else if (child.canvas) {
      count.layers += 1;
      if (hasPsdMask(child)) count.masks += 1;
    }
  }
  return count;
}

/** Normalize ag-psd opacity (0–1, or legacy 0–255) to 0–1. */
function normalizeOpacity(value) {
  const opacity = value ?? 1;
  return opacity > 1 ? opacity / 255 : opacity;
}

// Everything below is dropped or simplified when a PSD is imported and later
// written back by exportPsd. `label` is shown to the user as is.
const LOSS_LABELS = {
  groups: 'nhóm layer bị làm phẳng',
  groupMask: 'mask của nhóm bị bỏ',
  adjustment: 'layer điều chỉnh (adjustment) bị bỏ',
  empty: 'layer rỗng bị bỏ',
  text: 'layer chữ chuyển thành ảnh (mất khả năng sửa chữ)',
  smartObject: 'smart object chuyển thành ảnh',
  blendMode: 'layer có blend mode chưa hỗ trợ, chuyển thành Normal',
  vectorMask: 'vector mask bị bỏ',
  effects: 'layer có hiệu ứng (Layer Style) bị bỏ',
  clipping: 'clipping mask bị bỏ'
};

/** Collects counts (and distinct names where useful) while the PSD tree is walked. */
function createLossCollector() {
  const entries = new Map();
  return {
    add(code, name) {
      let entry = entries.get(code);
      if (!entry) {
        entry = { code, label: LOSS_LABELS[code], count: 0, names: [] };
        entries.set(code, entry);
      }
      entry.count += 1;
      if (name && !entry.names.includes(name)) entry.names.push(name);
    },
    toArray() {
      return Object.keys(LOSS_LABELS)
        .filter((code) => entries.has(code))
        .map((code) => entries.get(code));
    }
  };
}

function hasLayerEffects(effects) {
  if (!effects || effects.disabled) return false;
  return Object.values(effects).some((value) => value && typeof value === 'object');
}

/** Records what importPsd cannot represent for one raster/adjustment/other leaf layer. */
function collectLeafLosses(child, losses) {
  const name = child.name || 'Untitled';
  if (!child.canvas) {
    if (child.adjustment) losses.add('adjustment', name);
    else losses.add('empty', name);
    return;
  }
  if (child.text) losses.add('text', name);
  if (child.placedLayer) losses.add('smartObject', name);
  if (child.vectorMask) losses.add('vectorMask', name);
  if (hasLayerEffects(child.effects)) losses.add('effects', name);
  if (child.clipping) losses.add('clipping', name);
  if (!isSupportedPsdBlend(child.blendMode)) losses.add('blendMode', String(child.blendMode));
}

/**
 * Import a .psd file into the layer manager.
 * Groups are flattened: each leaf layer inherits `hidden` from any hidden ancestor
 * and its opacity is multiplied by every ancestor group's opacity.
 *
 * Resolves to `{ layers, losses }`. `losses` lists what the editor cannot keep
 * (flattened groups, dropped adjustment layers, unsupported blend modes, ...) as
 * `{ code, label, count, names }` entries; it is empty when nothing is lost.
 */
export async function importPsd(file, layerManager) {
  const buffer = await file.arrayBuffer();
  const psd = readPsd(buffer);

  const MAX_CANVAS_DIMENSION = 8192;
  if (!psd.width || !psd.height || psd.width > MAX_CANVAS_DIMENSION || psd.height > MAX_CANVAS_DIMENSION) {
    throw new Error(`Kích thước PSD (${psd.width}×${psd.height}) vượt quá giới hạn tối đa cho phép (${MAX_CANVAS_DIMENSION}px).`);
  }

  const hasChildren = Boolean(psd.children && psd.children.length > 0);
  const counts = hasChildren
    ? countImportedLayers(psd.children)
    : { layers: psd.canvas ? 1 : 0, masks: 0 };
  assertImportMemoryBudget(counts.layers, psd.width, psd.height, undefined, counts.masks);

  layerManager.clearAll();
  layerManager.setCanvasSize(psd.width, psd.height);

  const losses = createLossCollector();

  function processChildren(children, ancestor) {
    for (const child of children) {
      const hidden = ancestor.hidden || Boolean(child.hidden);
      const opacity = ancestor.opacity * normalizeOpacity(child.opacity);

      if (child.children) {
        losses.add('groups', child.name || 'Group');
        if (child.mask) losses.add('groupMask', child.name || 'Group');
        processChildren(child.children, { hidden, opacity });
        continue;
      }
      collectLeafLosses(child, losses);
      if (!child.canvas) continue;

      const layerCanvas = document.createElement('canvas');
      layerCanvas.width = psd.width;
      layerCanvas.height = psd.height;
      const ctx = layerCanvas.getContext('2d');

      const left = child.left || 0;
      const top = child.top || 0;
      ctx.drawImage(child.canvas, left, top);

      const blendMode = psdBlendToCanvas(child.blendMode);
      const alphaLock = Boolean(child.transparencyProtected || child.protected?.transparency);

      // Only the raster layer mask is imported. Its rectangle is expanded to a
      // document-sized canvas; vector masks, mask density and feather are not.
      // The PSD format has no flag for mask linking, so imported masks are linked.
      const mask = hasPsdMask(child)
        ? {
            canvas: maskCanvasFromPsd(child.mask, psd.width, psd.height, { left, top }),
            enabled: !child.mask.disabled,
            linked: true
          }
        : null;

      layerManager.addLayer(
        child.name || 'Untitled',
        layerCanvas,
        opacity,
        !hidden,
        blendMode,
        alphaLock,
        mask
      );
    }
  }

  if (hasChildren) {
    processChildren(psd.children, ROOT_ANCESTOR_STATE);
  } else if (psd.canvas) {
    const layerCanvas = document.createElement('canvas');
    layerCanvas.width = psd.width;
    layerCanvas.height = psd.height;
    const ctx = layerCanvas.getContext('2d');
    ctx.drawImage(psd.canvas, 0, 0);
    layerManager.addLayer('Background', layerCanvas, 1, true, 'source-over');
  }

  if (layerManager.layers.length > 0) {
    layerManager.selectLayer(layerManager.layers[layerManager.layers.length - 1].id);
  }

  return { layers: layerManager.layers, losses: losses.toArray() };
}

/**
 * Generate a composite canvas of either all visible layers or selected layer only.
 */
export function getExportCanvas(layerManager, options = {}) {
  const scope = options.scope || 'composite';
  const scale = options.scale || 1.0;
  const matteColor = options.matteColor || null;

  const srcW = layerManager.canvasWidth;
  const srcH = layerManager.canvasHeight;
  const targetW = Math.max(1, Math.round(srcW * scale));
  const targetH = Math.max(1, Math.round(srcH * scale));

  const exportCanvas = document.createElement('canvas');
  exportCanvas.width = targetW;
  exportCanvas.height = targetH;
  const ctx = exportCanvas.getContext('2d');

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // Layers are exported as they look on screen: enabled masks apply.
  const compositor = new MaskCompositor();

  if (matteColor) {
    ctx.fillStyle = matteColor;
    ctx.fillRect(0, 0, targetW, targetH);
  }

  if (scope === 'selected') {
    const selectedLayer = layerManager.getSelectedLayer();
    if (selectedLayer && selectedLayer.visible) {
      ctx.globalAlpha = selectedLayer.opacity;
      ctx.globalCompositeOperation = selectedLayer.blendMode || 'source-over';
      ctx.drawImage(compositor.resolve(selectedLayer), 0, 0, srcW, srcH, 0, 0, targetW, targetH);
    }
  } else {
    for (const layer of layerManager.layers) {
      if (!layer.visible) continue;
      ctx.globalAlpha = layer.opacity;
      ctx.globalCompositeOperation = layer.blendMode || 'source-over';
      ctx.drawImage(compositor.resolve(layer), 0, 0, srcW, srcH, 0, 0, targetW, targetH);
    }
  }
  ctx.globalAlpha = 1.0;
  ctx.globalCompositeOperation = 'source-over';

  return exportCanvas;
}

/**
 * ag-psd layer mask for a layer, or undefined. The mask covers the whole
 * document (left/top 0) and stores the reveal amount as PSD gray; `linked` has
 * no PSD field and is not written.
 */
function buildPsdMask(layer) {
  const mask = layer.mask;
  if (!mask || !mask.canvas || !mask.canvas.width || !mask.canvas.height) return undefined;
  const { width, height } = mask.canvas;
  const pixels = mask.canvas.getContext('2d').getImageData(0, 0, width, height);
  return {
    top: 0,
    left: 0,
    bottom: height,
    right: width,
    defaultColor: 0,
    disabled: !mask.enabled,
    imageData: alphaMaskToPsdPixels(pixels)
  };
}

/**
 * Export current layers as a PSD file Blob with composite canvas preview.
 */
export function exportPsd(layerManager) {
  const compositeCanvas = getExportCanvas(layerManager, { scope: 'composite', scale: 1.0 });

  const psdData = {
    width: layerManager.canvasWidth,
    height: layerManager.canvasHeight,
    canvas: compositeCanvas,
    children: layerManager.layers.map(layer => {
      const psdLayer = {
        name: layer.name,
        hidden: !layer.visible,
        opacity: layer.opacity,
        left: 0,
        top: 0,
        right: layerManager.canvasWidth,
        bottom: layerManager.canvasHeight,
        canvas: layer.canvas,
        blendMode: canvasBlendToPsd(layer.blendMode),
        // transparencyProtected is the layer-record flag Photoshop reads for alpha lock;
        // protected.transparency is the matching lspf additional-info field.
        transparencyProtected: Boolean(layer.alphaLock),
        protected: { transparency: Boolean(layer.alphaLock) }
      };
      const mask = buildPsdMask(layer);
      if (mask) psdLayer.mask = mask;
      return psdLayer;
    })
  };

  const buffer = writePsd(psdData, { generateThumbnail: true });
  return new Blob([buffer], { type: 'image/vnd.adobe.photoshop' });
}

/**
 * Export layer manager content to Blob based on format & options.
 */
export async function exportImageBlob(layerManager, options = {}) {
  const format = (options.format || 'psd').toLowerCase();

  if (format === 'psd') {
    return exportPsd(layerManager);
  }

  const exportCanvas = getExportCanvas(layerManager, options);
  let mimeType = 'image/png';
  if (format === 'jpeg' || format === 'jpg') mimeType = 'image/jpeg';
  else if (format === 'webp') mimeType = 'image/webp';

  const quality = options.quality !== undefined ? options.quality : 0.92;

  return new Promise((resolve, reject) => {
    exportCanvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to generate image blob.'));
      },
      mimeType,
      quality
    );
  });
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export async function saveFileWithPicker(blob, defaultFilename, format = 'psd') {
  const ext = format.toLowerCase() === 'jpeg' ? 'jpg' : format.toLowerCase();
  let baseName = defaultFilename.replace(/\.[^/.]+$/, '');
  if (!baseName) baseName = 'Untitled';
  const suggestedName = `${baseName}.${ext}`;

  if ('showSaveFilePicker' in window) {
    try {
      const mimeTypes = {
        psd: { 'image/vnd.adobe.photoshop': ['.psd'] },
        png: { 'image/png': ['.png'] },
        jpg: { 'image/jpeg': ['.jpg', '.jpeg'] },
        jpeg: { 'image/jpeg': ['.jpg', '.jpeg'] },
        webp: { 'image/webp': ['.webp'] }
      };

      const descriptionMap = {
        psd: 'Photoshop Document (*.psd)',
        png: 'PNG Image (*.png)',
        jpg: 'JPEG Image (*.jpg)',
        jpeg: 'JPEG Image (*.jpg)',
        webp: 'WebP Image (*.webp)'
      };

      const handle = await window.showSaveFilePicker({
        suggestedName: suggestedName,
        types: [
          {
            description: descriptionMap[ext] || 'Image File',
            accept: mimeTypes[ext] || { 'application/octet-stream': [`.${ext}`] }
          }
        ]
      });

      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();

      return { success: true, fileHandle: handle, fileName: handle.name, method: 'picker' };
    } catch (err) {
      if (err.name === 'AbortError') {
        return { success: false, cancelled: true };
      }
      console.warn('Native File System Access API save failed, falling back to download:', err);
    }
  }

  downloadBlob(blob, suggestedName);
  return { success: true, fileHandle: null, fileName: suggestedName, method: 'download' };
}

export async function saveToFileHandle(fileHandle, blob) {
  try {
    const writable = await fileHandle.createWritable();
    await writable.write(blob);
    await writable.close();
    return true;
  } catch (err) {
    console.error('Failed writing directly to file handle:', err);
    return false;
  }
}

export function getLayerExportFilename(originalFileName, layerName, format = 'png') {
  const cleanOriginal = (originalFileName || 'document').replace(/\.[^/.]+$/, '').trim();
  const cleanLayer = (layerName || 'Layer').replace(/[^a-zA-Z0-9_\- ]/g, '').trim();
  const ext = format.toLowerCase() === 'jpeg' ? 'jpg' : format.toLowerCase();

  if (cleanOriginal && cleanLayer) {
    return `${cleanOriginal}_${cleanLayer}.${ext}`;
  }
  return `${cleanLayer || cleanOriginal || 'layer'}.${ext}`;
}

export function exportLayerPng(layer, options = {}) {
  const trim = Boolean(options.trim);
  // An enabled mask applies, so the PNG matches what the layer shows in the document.
  let canvas = layer ? new MaskCompositor().resolve(layer) : null;

  if (trim && canvas && canvas.width > 0 && canvas.height > 0) {
    const ctx = canvas.getContext('2d');
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = imgData.data;
    let minX = canvas.width, minY = canvas.height, maxX = -1, maxY = -1;

    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        const alpha = data[(y * canvas.width + x) * 4 + 3];
        if (alpha > 0) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (maxX >= minX && maxY >= minY) {
      const cropW = maxX - minX + 1;
      const cropH = maxY - minY + 1;
      const croppedCanvas = document.createElement('canvas');
      croppedCanvas.width = cropW;
      croppedCanvas.height = cropH;
      const croppedCtx = croppedCanvas.getContext('2d');
      croppedCtx.drawImage(canvas, minX, minY, cropW, cropH, 0, 0, cropW, cropH);
      canvas = croppedCanvas;
    }
  }

  return new Promise((resolve, reject) => {
    if (!canvas) return reject(new Error('Invalid layer canvas'));
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to create PNG blob for layer'));
    }, 'image/png');
  });
}

/**
 * Copy an image Blob to the system clipboard as a PNG image.
 */
export async function copyImageToClipboard(blob) {
  if (!blob) throw new Error('Invalid image blob');
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error('Trình duyệt không hỗ trợ copy ảnh vào clipboard');
  }

  await navigator.clipboard.write([
    new ClipboardItem({ 'image/png': blob })
  ]);
}
