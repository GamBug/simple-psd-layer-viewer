// Undo / redo orchestration on top of HistoryManager and LayerManager.
//
// Every entry kind is applied by a function that returns the inverse entry
// (the state it replaced), which is what undo stores on the redo stack.

function isResizeEntry(entry) {
  return entry.type === 'resize-project' || entry.type === 'resize-layer';
}

function hasRoi(entry) {
  return entry.x !== undefined && entry.y !== undefined &&
    entry.w !== undefined && entry.h !== undefined;
}

// Pixel entries for a deleted layer cannot be applied in either direction; skip
// them so one Ctrl+Z / Ctrl+Y still acts on the most recent visible change.
// Mask edits also need the layer's mask to exist, and flag changes need a mask.
export function isEntryApplicable(entry, layerManager) {
  if (isResizeEntry(entry)) return true;
  // A layer swap needs every layer it removes and none of the layers it inserts.
  if (entry.type === 'layer-replace') {
    return entry.removeIds.every((id) => layerManager.getLayer(id) !== null) &&
      entry.insert.every((layer) => layerManager.getLayer(layer.id) === null);
  }
  // Layer add/remove entries only make sense while the layer's presence differs from the entry's state.
  if (entry.type === 'layer-state') {
    const exists = layerManager.getLayer(entry.layerId) !== null;
    return entry.layer ? !exists : exists;
  }
  const layer = layerManager.getLayer(entry.layerId);
  if (layer === null) return false;
  if (entry.type === 'mask-state') return true;
  if (entry.type === 'mask-flags' || entry.target === 'mask') return Boolean(layer.mask);
  return true;
}

function restoreResizeSnapshot(entry, layerManager) {
  layerManager.setCanvasSize(entry.canvasWidth, entry.canvasHeight);
  entry.layers.forEach((snap) => {
    const layer = layerManager.getLayer(snap.id);
    if (!layer) return;
    layer.canvas = snap.canvas;
    if (snap.maskCanvas && layer.mask) layer.mask.canvas = snap.maskCanvas;
  });
}

function copyCanvas(source) {
  const copy = document.createElement('canvas');
  copy.width = source.width;
  copy.height = source.height;
  copy.getContext('2d').drawImage(source, 0, 0);
  return copy;
}

function snapshotLayers(layerManager) {
  return layerManager.layers.map((l) => {
    const snap = { id: l.id, canvas: copyCanvas(l.canvas), w: l.canvas.width, h: l.canvas.height };
    if (l.mask && l.mask.canvas) snap.maskCanvas = copyCanvas(l.mask.canvas);
    return snap;
  });
}

function applyResize(entry, layerManager, wantInverse) {
  const inverse = wantInverse
    ? {
        type: entry.type,
        canvasWidth: layerManager.canvasWidth,
        canvasHeight: layerManager.canvasHeight,
        layerId: entry.layerId,
        layers: snapshotLayers(layerManager)
      }
    : null;
  restoreResizeSnapshot(entry, layerManager);
  return inverse;
}

// A move of a layer with a linked mask stores the mask's previous pixels as
// `maskImageData`. Restores them and returns the current ones (for the inverse
// entry) or null. Skipped when the mask is gone or its size no longer matches.
function swapLinkedMaskPixels(entry, layer, wantInverse) {
  const saved = entry.maskImageData;
  if (!saved || !layer.mask || !layer.mask.canvas) return null;
  const { canvas } = layer.mask;
  if (canvas.width !== saved.width || canvas.height !== saved.height) return null;
  const ctx = canvas.getContext('2d');
  const current = wantInverse ? ctx.getImageData(0, 0, canvas.width, canvas.height) : null;
  ctx.putImageData(saved, 0, 0);
  return current;
}

// Draw-tool ROI (or full-canvas) swap on the layer pixels or, for
// `target: 'mask'`, on the layer's mask canvas.
function applyPixels(entry, layer, wantInverse) {
  const canvas = entry.target === 'mask' ? layer.mask.canvas : layer.canvas;
  const ctx = canvas.getContext('2d');
  let inverse = null;
  // A move of a layer with a linked mask restores the mask pixels in the same step.
  const maskInverse = swapLinkedMaskPixels(entry, layer, wantInverse);
  if (wantInverse) {
    // Draw tools (including Eraser) store a localized before-image. Keep
    // the same ROI when capturing the redo state.
    const currentData = hasRoi(entry)
      ? ctx.getImageData(entry.x, entry.y, entry.w, entry.h)
      : ctx.getImageData(0, 0, canvas.width, canvas.height);
    inverse = {
      type: entry.type,
      layerId: entry.layerId,
      x: entry.x, y: entry.y, w: entry.w, h: entry.h,
      imageData: currentData
    };
    if (entry.target) inverse.target = entry.target;
    if (maskInverse) inverse.maskImageData = maskInverse;
  }
  if (hasRoi(entry)) ctx.putImageData(entry.imageData, entry.x, entry.y);
  else ctx.putImageData(entry.imageData, 0, 0);
  return inverse;
}

// Swaps the layer's mask object (and, for "apply mask", its full pixels).
// The mask canvas is carried by reference, never copied.
function applyMaskState(entry, layer, wantInverse) {
  const inverse = wantInverse ? { type: entry.type, layerId: entry.layerId, mask: layer.mask } : null;
  if (entry.imageData) {
    const ctx = layer.canvas.getContext('2d');
    if (inverse) inverse.imageData = ctx.getImageData(0, 0, layer.canvas.width, layer.canvas.height);
    ctx.putImageData(entry.imageData, 0, 0);
  }
  layer.mask = entry.mask;
  return inverse;
}

function applyMaskFlags(entry, layer, wantInverse) {
  const inverse = wantInverse
    ? { type: entry.type, layerId: entry.layerId, enabled: layer.mask.enabled, linked: layer.mask.linked }
    : null;
  layer.mask.enabled = entry.enabled;
  layer.mask.linked = entry.linked;
  return inverse;
}

// Adds (entry.layer set) or removes (entry.layer null) a whole layer, with its
// mask, as one step. `index` is its stack position and `selectId` the layer to
// select afterwards. The layer object is carried by reference, never copied.
function applyLayerState(entry, layerManager, wantInverse) {
  const previousSelectedId = layerManager.selectedLayerId;
  const layerCount = layerManager.layers.length;

  if (entry.layer) {
    if (layerManager.getLayer(entry.layerId)) return null;
    const index = Math.max(0, Math.min(layerCount, entry.index));
    layerManager.layers.splice(index, 0, entry.layer);
    layerManager.selectLayer(layerManager.getLayer(entry.selectId) ? entry.selectId : entry.layerId);
    return wantInverse
      ? { type: entry.type, layerId: entry.layerId, layer: null, index, selectId: previousSelectedId }
      : null;
  }

  const layer = layerManager.getLayer(entry.layerId);
  if (!layer) return null;
  const index = layerManager.layers.indexOf(layer);
  layerManager.removeLayer(entry.layerId);
  if (layerManager.getLayer(entry.selectId)) layerManager.selectLayer(entry.selectId);
  return wantInverse
    ? { type: entry.type, layerId: entry.layerId, layer, index, selectId: entry.layerId }
    : null;
}

// Moves a layer to `entry.index` in the stack; the inverse moves it back.
function applyLayerOrder(entry, layerManager, wantInverse) {
  const { layers } = layerManager;
  const from = layers.findIndex((l) => l.id === entry.layerId);
  if (from < 0) return null;
  const to = Math.max(0, Math.min(layers.length - 1, entry.index));
  if (from !== to) {
    const [moved] = layers.splice(from, 1);
    layers.splice(to, 0, moved);
  }
  if (layerManager.notifyChange) layerManager.notifyChange();
  return wantInverse ? { type: entry.type, layerId: entry.layerId, index: from } : null;
}

const LAYER_PROP_KEYS = ['name', 'visible', 'opacity', 'blendMode', 'alphaLock'];

// Swaps the stored property values with the layer's current ones.
function applyLayerProps(entry, layer, layerManager, wantInverse) {
  const current = {};
  for (const key of LAYER_PROP_KEYS) {
    if (key in entry.props) {
      current[key] = layer[key];
      layer[key] = entry.props[key];
    }
  }
  if (layerManager.notifyChange) layerManager.notifyChange();
  return wantInverse ? { type: entry.type, layerId: entry.layerId, props: current } : null;
}

// Replaces the layers in `removeIds` with the layers in `insert` (merge down and
// its inverse). The layer objects are carried by reference, never copied.
// `index` is the insert position once the removed layers are gone.
function applyLayerReplace(entry, layerManager, wantInverse) {
  const { layers } = layerManager;
  const removed = layers.filter((l) => entry.removeIds.includes(l.id));
  if (removed.length !== entry.removeIds.length) return null;

  const previousSelectedId = layerManager.selectedLayerId;
  const firstIndex = Math.min(...removed.map((l) => layers.indexOf(l)));
  removed.forEach((l) => layers.splice(layers.indexOf(l), 1));
  layers.splice(Math.max(0, Math.min(layers.length, entry.index)), 0, ...entry.insert);

  if (removed.some((l) => l.id === layerManager.maskViewLayerId)) layerManager.maskViewLayerId = null;
  const fallback = entry.insert.length ? entry.insert[0].id : null;
  layerManager.selectedLayerId = layerManager.getLayer(entry.selectId) ? entry.selectId : fallback;
  if (layerManager.notifyChange) layerManager.notifyChange();

  return wantInverse
    ? {
        type: entry.type,
        removeIds: entry.insert.map((l) => l.id),
        insert: removed,
        index: firstIndex,
        selectId: previousSelectedId
      }
    : null;
}

function applyEntry(entry, layerManager, wantInverse) {
  if (isResizeEntry(entry)) return applyResize(entry, layerManager, wantInverse);
  if (entry.type === 'layer-state') return applyLayerState(entry, layerManager, wantInverse);
  if (entry.type === 'layer-replace') return applyLayerReplace(entry, layerManager, wantInverse);

  const layer = layerManager.getLayer(entry.layerId);
  if (!layer) return null;
  if (entry.type === 'layer-order') return applyLayerOrder(entry, layerManager, wantInverse);
  if (entry.type === 'layer-props') return applyLayerProps(entry, layer, layerManager, wantInverse);
  if (entry.type === 'mask-state') return applyMaskState(entry, layer, wantInverse);
  if (entry.type === 'mask-flags') return applyMaskFlags(entry, layer, wantInverse);
  return applyPixels(entry, layer, wantInverse);
}

export function createUndoRedo({
  layerManager,
  history,
  renderer,
  moveTool,
  getActiveTool,
  onPixelsChanged
}) {
  const applicable = (entry) => isEntryApplicable(entry, layerManager);

  function finish() {
    renderer.requestRender();
    if (getActiveTool() === 'select') moveTool.resetTransformBox();
    onPixelsChanged();
  }

  function undo() {
    const entry = history.popUndoWhere(applicable);
    if (!entry) return;

    // Save current state for Redo
    const redoEntry = applyEntry(entry, layerManager, true);
    if (redoEntry) history.pushRedo(redoEntry);
    finish();
  }

  function redo() {
    const entry = history.popRedoWhere(applicable);
    if (!entry) return;

    // Put the inverse back on the undo stack (keeping the rest of the redo
    // stack) so undo -> redo -> undo keeps working for every entry kind.
    const undoEntry = applyEntry(entry, layerManager, true);
    if (undoEntry) history.pushUndoKeepRedo(undoEntry);
    finish();
  }

  return { undo, redo };
}
