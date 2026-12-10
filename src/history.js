import { maskCanvasBytes } from './layer-mask.js';

/**
 * Undo & Redo History Manager.
 * Stores layer ImageData snapshots and state entries.
 * Includes memory awareness to prevent canvas buffer memory leaks.
 */
export class HistoryManager {
  constructor(maxSize = 80, maxMemoryBytes = 500 * 1024 * 1024) { // 500MB max memory limit
    this.undoStack = [];
    this.redoStack = [];
    this.maxSize = maxSize;
    this.maxMemoryBytes = maxMemoryBytes;
    this.estimatedMemoryBytes = 0;
  }

  /**
   * Estimate memory usage of an entry.
   */
  _estimateEntrySize(entry) {
    let bytes = 0;
    let known = false;
    if (entry.imageData && entry.imageData.data) {
      bytes += entry.imageData.data.byteLength || entry.imageData.data.length;
      known = true;
    } else if (entry.layers && Array.isArray(entry.layers)) {
      // Resize snapshots keep a copy of each layer canvas and, when masked, of its mask canvas.
      bytes += entry.layers.reduce((acc, l) => acc + (l.w * l.h * 4) + maskCanvasBytes({ canvas: l.maskCanvas }), 0);
      known = true;
    }
    // A detached layer (a deleted layer, or one held for redo after its creation was undone)
    // keeps its canvas and mask alive. A layer swap (merge down) holds every inserted layer.
    const detached = Array.isArray(entry.insert) ? entry.insert.slice() : [];
    if (entry.layer) detached.push(entry.layer);
    for (const layer of detached) {
      if (!layer || !layer.canvas) continue;
      bytes += layer.canvas.width * layer.canvas.height * 4 + maskCanvasBytes(layer.mask);
      known = true;
    }
    // A move of a layer with a linked mask also keeps the mask's previous pixels.
    if (entry.maskImageData && entry.maskImageData.data) {
      bytes += entry.maskImageData.data.byteLength || entry.maskImageData.data.length;
      known = true;
    }
    // A detached mask (removed, or held for redo) keeps a document-sized canvas alive.
    const maskBytes = maskCanvasBytes(entry.mask);
    if (maskBytes) {
      bytes += maskBytes;
      known = true;
    }
    return known ? bytes : 1024; // baseline fallback
  }

  /**
   * Push an undo entry and clear redo stack.
   * Entry kinds:
   *  - pixel edits: `{ type, layerId, target?: 'layer'|'mask', imageData, x?, y?, w?, h? }`
   *    (`target` defaults to 'layer'; 'mask' edits the layer's mask canvas);
   *  - `{ type: 'mask-state', layerId, mask, imageData? }`: the mask object to put back
   *    (or null for none) and optionally the full layer pixels to restore with it;
   *  - `{ type: 'mask-flags', layerId, enabled, linked }`;
   *  - `{ type: 'layer-state', layerId, layer, index, selectId }`: `layer` null removes the layer,
   *    a layer object puts it back at `index`; `selectId` is selected afterwards;
   *  - `{ type: 'layer-replace', removeIds, insert, index, selectId }`: removes the layers in
   *    `removeIds` and inserts the layer objects in `insert` at `index` (merge down and its inverse);
   *  - `{ type: 'layer-order', layerId, index }`: moves the layer to `index`;
   *  - `{ type: 'layer-props', layerId, props }`: `props` holds the values to put back
   *    (any of name, visible, opacity, blendMode, alphaLock);
   *  - resize snapshots with `layers`, `canvasWidth`, `canvasHeight`.
   * @param {object} entry
   */
  push(entry) {
    const entryBytes = this._estimateEntrySize(entry);
    entry._bytes = entryBytes;

    // Clear redo stack on new action
    this.clearRedo();

    this.undoStack.push(entry);
    this.estimatedMemoryBytes += entryBytes;

    this._evictIfOverLimit();
  }

  /**
   * Push the inverse of a redone entry back onto the undo stack. Unlike
   * `push`, the remaining redo entries stay valid, so undo -> redo -> undo works.
   * @param {object} entry
   */
  pushUndoKeepRedo(entry) {
    const entryBytes = this._estimateEntrySize(entry);
    entry._bytes = entryBytes;
    this.undoStack.push(entry);
    this.estimatedMemoryBytes += entryBytes;
    this._evictIfOverLimit();
  }

  _evictIfOverLimit() {
    while (
      (this.undoStack.length + this.redoStack.length > this.maxSize) ||
      (this.estimatedMemoryBytes > this.maxMemoryBytes && (this.undoStack.length + this.redoStack.length) > 1)
    ) {
      if (this.undoStack.length > 1) {
        const removed = this.undoStack.shift();
        if (removed && removed._bytes) {
          this.estimatedMemoryBytes -= removed._bytes;
        }
      } else if (this.redoStack.length > 0) {
        const removed = this.redoStack.shift();
        if (removed && removed._bytes) {
          this.estimatedMemoryBytes -= removed._bytes;
        }
      } else {
        break;
      }
    }
  }

  /**
   * Pop and return the most recent undo entry.
   */
  popUndo() {
    const entry = this.undoStack.pop();
    if (entry && entry._bytes) {
      this.estimatedMemoryBytes -= entry._bytes;
    }
    return entry || null;
  }

  /**
   * Pop undo entries until one satisfies `isApplicable`. Entries that fail the
   * check can no longer be applied (e.g. their layer was deleted), so they are
   * discarded rather than left to block the stack.
   * @param {(entry: object) => boolean} isApplicable
   * @returns {object|null} The first applicable entry, or null if none remain.
   */
  popUndoWhere(isApplicable) {
    let entry = this.popUndo();
    while (entry && !isApplicable(entry)) {
      entry = this.popUndo();
    }
    return entry;
  }

  /**
   * Push an entry onto the redo stack.
   */
  pushRedo(entry) {
    const entryBytes = this._estimateEntrySize(entry);
    entry._bytes = entryBytes;
    this.redoStack.push(entry);
    this.estimatedMemoryBytes += entryBytes;
    this._evictIfOverLimit();
  }

  /**
   * Pop and return the most recent redo entry.
   */
  popRedo() {
    const entry = this.redoStack.pop();
    if (entry && entry._bytes) {
      this.estimatedMemoryBytes -= entry._bytes;
    }
    return entry || null;
  }

  /**
   * Pop redo entries until one satisfies `isApplicable`. Entries that fail the
   * check (e.g. their layer was deleted after the undo) are discarded so they
   * do not block the redo stack.
   * @param {(entry: object) => boolean} isApplicable
   * @returns {object|null} The first applicable entry, or null if none remain.
   */
  popRedoWhere(isApplicable) {
    let entry = this.popRedo();
    while (entry && !isApplicable(entry)) {
      entry = this.popRedo();
    }
    return entry;
  }

  clearRedo() {
    for (const entry of this.redoStack) {
      if (entry && entry._bytes) {
        this.estimatedMemoryBytes -= entry._bytes;
      }
    }
    this.redoStack.length = 0;
  }

  clear() {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.estimatedMemoryBytes = 0;
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }
}
