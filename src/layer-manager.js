import {
  MaskCompositor,
  bakeMaskIntoLayer,
  cloneMask,
  createMaskCanvas,
  hasActiveMask,
  normalizeMask
} from './layer-mask.js';
import { showToast } from './toast.js';

/**
 * Manages the layer stack.
 * Each layer: { id, name, visible, canvas (HTMLCanvasElement, document-sized), opacity (0–1),
 *   blendMode (string), alphaLock (boolean), mask ({ canvas, enabled, linked } | null) }
 * See layer-mask.js for the mask representation.
 */
// Layer pixels are read back often (move-tool bounds scan and snapshot, smudge,
// undo ROI swaps), so layers created here use a CPU-backed 2D context. The
// display canvas is intentionally not created this way.
const LAYER_CONTEXT_OPTIONS = { willReadFrequently: true };

export const MERGE_BLEND_WARNING =
  'Layer bên dưới dùng chế độ hòa trộn khác Normal nên kết quả gộp có thể khác hình hiện tại. Vẫn gộp?';

export class LayerManager {
  static _idCounter = 0;

  constructor() {
    /** @type {Array<{id:string, name:string, visible:boolean, canvas:HTMLCanvasElement, opacity:number, blendMode:string, alphaLock:boolean, mask:({canvas:HTMLCanvasElement, enabled:boolean, linked:boolean}|null)}>} */
    this.layers = [];
    this.selectedLayerId = null;
    /**
     * Whether draw tools paint the layer pixels or the selected layer's mask.
     * Use getEditTarget() for the effective value (a layer without a mask is
     * always edited as 'layer').
     * @type {'layer'|'mask'}
     */
    this.editTarget = 'layer';
    /**
     * Layer whose mask is shown as a red overlay on the canvas (mask view), or
     * null. View-only state: it never changes pixels and is not saved.
     * @type {string|null}
     */
    this.maskViewLayerId = null;
    /**
     * Optional HistoryManager. When set, mask structure changes (add, remove,
     * enable/disable, link) record undo entries.
     */
    this.history = null;
    /** Open opacity-drag entry ({ layerId, entry }) that further slider ticks fold into. */
    this._opacityGesture = null;
    this.canvasWidth = 800;
    this.canvasHeight = 600;
    /** Callback fired after any mutation */
    this.onChange = null;
    /** Surfaces user-facing messages (toast); replaceable for tests */
    this.notify = showToast;
    /** Asks a yes/no question; replaceable for tests (the native dialog by default). */
    this.confirm = (message) => window.confirm(message);
    this._notifyScheduled = false;
  }

  setCanvasSize(w, h) {
    this.canvasWidth = w;
    this.canvasHeight = h;
  }

  /**
   * Add a layer. `canvas` must already be sized to canvasWidth×canvasHeight.
   */
  addLayer(name, canvas, opacity = 1, visible = true, blendMode = 'source-over', alphaLock = false, mask = null) {
    const id = 'layer_' + (++LayerManager._idCounter) + '_' + Math.random().toString(36).slice(2, 9);
    const layer = { id, name, visible, canvas, opacity, blendMode, alphaLock: Boolean(alphaLock), mask: normalizeMask(mask) };
    this.layers.push(layer);
    if (!this.selectedLayerId) this.selectedLayerId = id;
    this._notify();
    return id;
  }

  /**
   * Create and insert a new blank transparent layer above the current selection.
   */
  addTransparentLayer(name = 'Transparent Layer') {
    const canvas = document.createElement('canvas');
    canvas.width = this.canvasWidth;
    canvas.height = this.canvasHeight;
    // Context attributes are fixed by the first getContext call, so set them now.
    canvas.getContext('2d', LAYER_CONTEXT_OPTIONS);

    const id = 'layer_' + (++LayerManager._idCounter) + '_' + Math.random().toString(36).slice(2, 9);
    const layer = { id, name, visible: true, canvas, opacity: 1, blendMode: 'source-over', alphaLock: false, mask: null };

    const previousSelectedId = this.selectedLayerId;
    const selectedIdx = this.getSelectedIndex();
    if (selectedIdx >= 0) {
      this.layers.splice(selectedIdx + 1, 0, layer);
    } else {
      this.layers.push(layer);
    }

    this.selectedLayerId = id;
    // Undo removes the new layer and selects the layer that was selected before.
    this._record({ type: 'layer-state', layerId: id, layer: null, index: this.layers.indexOf(layer), selectId: previousSelectedId });
    this._notify();
    return id;
  }

  /**
   * Duplicate selected or target layer
   */
  duplicateLayer(id) {
    const source = this.getLayer(id);
    if (!source) return null;

    const dupCanvas = document.createElement('canvas');
    dupCanvas.width = source.canvas.width;
    dupCanvas.height = source.canvas.height;
    const ctx = dupCanvas.getContext('2d', LAYER_CONTEXT_OPTIONS);
    ctx.drawImage(source.canvas, 0, 0);

    const dupId = 'layer_' + (++LayerManager._idCounter) + '_' + Math.random().toString(36).slice(2, 9);
    const newLayer = {
      id: dupId,
      name: source.name + ' copy',
      visible: source.visible,
      canvas: dupCanvas,
      opacity: source.opacity,
      blendMode: source.blendMode,
      alphaLock: Boolean(source.alphaLock),
      // The copy owns an independent mask so editing one layer never changes the other.
      mask: cloneMask(source.mask)
    };

    const idx = this.layers.findIndex(l => l.id === id);
    if (idx >= 0) {
      this.layers.splice(idx + 1, 0, newLayer);
    } else {
      this.layers.push(newLayer);
    }

    this.selectedLayerId = dupId;
    // Undo removes the copy and selects the layer it was made from.
    this._record({ type: 'layer-state', layerId: dupId, layer: null, index: this.layers.indexOf(newLayer), selectId: id });
    this._notify();
    return dupId;
  }

  renameLayer(id, newName) {
    const layer = this.getLayer(id);
    if (layer && newName && newName.trim()) {
      this._changeProps(layer, { name: newName.trim() });
      this._notify();
      return true;
    }
    return false;
  }

  /**
   * Sets opacity (0-1). Ticks of one slider drag fold into a single undo entry
   * while the drag is open; call endPropGesture() when the drag ends.
   */
  setLayerOpacity(id, opacity) {
    const layer = this.getLayer(id);
    if (layer) {
      const next = Math.max(0, Math.min(1, opacity));
      if (layer.opacity !== next) {
        const open = this._opacityGesture;
        const stack = this.history ? this.history.undoStack : null;
        // Fold into the open entry only while it is still the newest undo entry.
        const folds = Boolean(open && open.layerId === id && stack && stack[stack.length - 1] === open.entry);
        if (folds) {
          layer.opacity = next;
        } else {
          const entry = this._changeProps(layer, { opacity: next });
          if (entry) this._opacityGesture = { layerId: id, entry };
        }
      }
      this._notify();
    }
  }

  /** Ends the current opacity drag so the next change starts a new undo step. */
  endPropGesture() {
    this._opacityGesture = null;
  }

  setLayerBlendMode(id, blendMode) {
    const layer = this.getLayer(id);
    if (layer) {
      this._changeProps(layer, { blendMode: blendMode || 'source-over' });
      this._notify();
    }
  }

  /**
   * Removes a layer without recording history (used by undo/redo and internal
   * flows). Use deleteLayer for the user-facing, undoable delete.
   */
  removeLayer(id) {
    const idx = this.layers.findIndex(l => l.id === id);
    if (idx === -1) return;
    this.layers.splice(idx, 1);
    if (this.maskViewLayerId === id) this.maskViewLayerId = null;
    if (this.selectedLayerId === id) {
      this.selectedLayerId = this.layers.length > 0
        ? this.layers[Math.min(idx, this.layers.length - 1)].id
        : null;
    }
    this._notify();
  }

  /**
   * User-facing delete as one undo step: undo puts the layer back at the same
   * index, with its mask, and selects it again.
   * @returns {boolean} Whether a layer was removed.
   */
  deleteLayer(id) {
    const layer = this.getLayer(id);
    if (!layer) return false;
    const index = this.layers.indexOf(layer);
    this.removeLayer(id);
    this._record({ type: 'layer-state', layerId: id, layer, index, selectId: id });
    return true;
  }

  getLayer(id) {
    return this.layers.find(l => l.id === id) || null;
  }

  getSelectedLayer() {
    return this.layers.find(l => l.id === this.selectedLayerId) || null;
  }

  getSelectedIndex() {
    return this.layers.findIndex(l => l.id === this.selectedLayerId);
  }

  selectLayer(id) {
    if (this.getLayer(id)) {
      this.selectedLayerId = id;
      this._notify();
    }
  }

  toggleVisibility(id) {
    const layer = this.getLayer(id);
    if (layer) {
      this._changeProps(layer, { visible: !layer.visible });
      this._notify();
    }
  }

  /**
   * Solo: show only this layer. Soloing the already-soloed layer shows every
   * layer again. Each visibility change is its own undoable props entry,
   * matching toggleVisibility.
   */
  toggleSolo(id) {
    const layer = this.getLayer(id);
    if (!layer || this.layers.length < 2) return;
    const others = this.layers.filter((l) => l.id !== id);
    const isSolo = layer.visible && others.every((l) => !l.visible);
    this._changeProps(layer, { visible: true });
    for (const other of others) this._changeProps(other, { visible: isSolo });
    this._notify();
  }

  toggleAlphaLock(id) {
    const layer = this.getLayer(id);
    if (layer) {
      this._changeProps(layer, { alphaLock: !layer.alphaLock });
      this._notify();
    }
  }

  /**
   * Moves the layer at `fromIndex` so it ends up at `toIndex`. Nothing is
   * recorded unless `record` is set, because internal flows (for example the
   * Inpaint layer) push their own entry.
   */
  reorderLayer(fromIndex, toIndex, { record = false } = {}) {
    if (fromIndex < 0 || fromIndex >= this.layers.length) return;
    if (toIndex < 0 || toIndex >= this.layers.length) return;
    if (fromIndex === toIndex) return;

    const [moved] = this.layers.splice(fromIndex, 1);
    this.layers.splice(toIndex, 0, moved);
    // Undo moves the layer back to where it came from.
    if (record) this._record({ type: 'layer-order', layerId: moved.id, index: fromIndex });
    this._notify();
  }

  moveLayerUp(id) {
    const idx = this.layers.findIndex(l => l.id === id);
    if (idx < 0 || idx >= this.layers.length - 1) return;
    this.reorderLayer(idx, idx + 1, { record: true });
  }

  moveLayerDown(id) {
    const idx = this.layers.findIndex(l => l.id === id);
    if (idx <= 0) return;
    this.reorderLayer(idx, idx - 1, { record: true });
  }

  /**
   * Merge the selected layer with the layer directly below it as one undo step.
   * Returns null when there is nothing to merge, or when either layer is hidden:
   * the merge bakes what is displayed, so a hidden layer would either pop into
   * view or be silently dropped. Nothing changes in that case; the user is told
   * to show the layers first.
   *
   * A lower layer with a blend mode other than normal changes the picture: the
   * merged layer is plain normal, so the lower layer's blend (for example multiply)
   * no longer acts on what lies beneath it. The user is asked first; declining
   * returns null with no change and no undo entry. Exactness cannot be restored
   * by baking, because that blend needs the backdrop, which is not part of the pair.
   *
   * An upper layer with a non-normal blend does not ask: its blend is applied
   * against the lower layer, which is what "merge down" means and what Photoshop
   * does. It only differs where the lower layer is transparent, where the upper
   * pixels stay as plain colour instead of blending with the content further down.
   */
  mergeDown() {
    const idx = this.getSelectedIndex();
    if (idx <= 0) return null;

    const upper = this.layers[idx];
    const lower = this.layers[idx - 1];
    if (!upper.visible || !lower.visible) {
      this.notify('Không gộp được layer đang ẩn. Hãy bật hiển thị cả hai layer rồi gộp lại.', 'warning');
      return null;
    }
    const lowerBlend = lower.blendMode || 'source-over';
    if (lowerBlend !== 'source-over' && !this.confirm(MERGE_BLEND_WARNING)) return null;

    const merged = document.createElement('canvas');
    merged.width = this.canvasWidth;
    merged.height = this.canvasHeight;
    const ctx = merged.getContext('2d', LAYER_CONTEXT_OPTIONS);

    // Enabled masks are baked into the result (a layer without an enabled mask
    // draws its own canvas), so the merged layer looks like the two it replaces
    // and carries no mask. Disabled masks are discarded, as they were not visible.
    const compositor = new MaskCompositor();

    // Draw lower layer first
    ctx.globalAlpha = lower.opacity;
    ctx.globalCompositeOperation = lower.blendMode || 'source-over';
    ctx.drawImage(compositor.resolve(lower), 0, 0);

    // Then upper layer on top
    ctx.globalAlpha = upper.opacity;
    ctx.globalCompositeOperation = upper.blendMode || 'source-over';
    ctx.drawImage(compositor.resolve(upper), 0, 0);

    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    const newLayer = {
      id: 'layer_' + (++LayerManager._idCounter) + '_' + Math.random().toString(36).slice(2, 9),
      name: upper.name + ' + ' + lower.name,
      visible: true,
      canvas: merged,
      opacity: 1,
      blendMode: 'source-over',
      alphaLock: Boolean(upper.alphaLock || lower.alphaLock),
      mask: null
    };

    this.layers.splice(idx - 1, 2, newLayer);
    if (this.maskViewLayerId === upper.id || this.maskViewLayerId === lower.id) this.maskViewLayerId = null;
    this.selectedLayerId = newLayer.id;
    // Undo swaps the merged layer for the two originals (kept alive by the entry) and selects the upper one.
    this._record({ type: 'layer-replace', removeIds: [newLayer.id], insert: [lower, upper], index: idx - 1, selectId: upper.id });
    this._notify();
    return newLayer;
  }

  // ────────── Layer masks ──────────

  /** The layer's mask object ({ canvas, enabled, linked }) or null. */
  getMask(id) {
    const layer = this.getLayer(id);
    return layer && layer.mask ? layer.mask : null;
  }

  /**
   * What draw tools should paint: 'mask' only when the selected layer has a
   * mask and the mask was chosen as target, otherwise 'layer'.
   */
  getEditTarget() {
    if (this.editTarget !== 'mask') return 'layer';
    const layer = this.getSelectedLayer();
    return layer && layer.mask ? 'mask' : 'layer';
  }

  setEditTarget(target) {
    const next = target === 'mask' ? 'mask' : 'layer';
    if (this.editTarget === next) return;
    this.editTarget = next;
    this._notify();
  }

  /** Shows or hides the red mask-view overlay for a layer that has a mask. Returns the new state. */
  toggleMaskView(id) {
    const layer = this.getLayer(id);
    if (!layer || !layer.mask) return false;
    this.maskViewLayerId = this.maskViewLayerId === id ? null : id;
    this._notify();
    return this.maskViewLayerId === id;
  }

  /**
   * Adds a mask to a layer that has none; when that layer is selected the mask becomes the edit target.
   * @param {string} id
   * @param {{ fill?: 'reveal'|'hide', fromSelection?: {x:number,y:number,w:number,h:number,data:ArrayLike<number>} }} [options]
   *   `fromSelection` reveals the selected cells and hides the rest; otherwise
   *   `fill` (default 'reveal') sets a uniform mask.
   * @returns {object|null} The new mask, or null when the layer is missing or already masked.
   */
  addMask(id, { fill = 'reveal', fromSelection = null } = {}) {
    const layer = this.getLayer(id);
    if (!layer || layer.mask) return null;

    const canvas = createMaskCanvas(layer.canvas.width, layer.canvas.height, { fill, selection: fromSelection });
    layer.mask = { canvas, enabled: true, linked: true };
    if (id === this.selectedLayerId) this.editTarget = 'mask';
    this._record({ type: 'mask-state', layerId: id, mask: null });
    this._notify();
    return layer.mask;
  }

  /**
   * Removes a layer's mask.
   * @param {string} id
   * @param {{ apply?: boolean }} [options] `apply` bakes an enabled mask into the
   *   layer pixels first (alpha lock is ignored: this is an explicit command).
   *   A disabled mask is discarded without changing pixels in either mode.
   * @returns {boolean} Whether a mask was removed.
   */
  removeMask(id, { apply = false } = {}) {
    const layer = this.getLayer(id);
    if (!layer || !layer.mask) return false;

    const entry = { type: 'mask-state', layerId: id, mask: layer.mask };
    if (apply && hasActiveMask(layer)) {
      const { width, height } = layer.canvas;
      entry.imageData = layer.canvas.getContext('2d').getImageData(0, 0, width, height);
      bakeMaskIntoLayer(layer);
    }
    layer.mask = null;
    if (this.maskViewLayerId === id) this.maskViewLayerId = null;
    if (id === this.selectedLayerId) this.editTarget = 'layer';
    this._record(entry);
    this._notify();
    return true;
  }

  toggleMaskEnabled(id) {
    return this._changeMaskFlags(id, (mask) => ({ enabled: !mask.enabled }));
  }

  toggleMaskLinked(id) {
    return this._changeMaskFlags(id, (mask) => ({ linked: !mask.linked }));
  }

  _changeMaskFlags(id, change) {
    const layer = this.getLayer(id);
    if (!layer || !layer.mask) return false;
    const { mask } = layer;
    this._record({ type: 'mask-flags', layerId: id, enabled: mask.enabled, linked: mask.linked });
    Object.assign(mask, change(mask));
    this._notify();
    return true;
  }

  _record(entry) {
    this._opacityGesture = null;
    if (this.history) this.history.push(entry);
  }

  /**
   * Applies simple layer property changes (name, visible, opacity, blendMode,
   * alphaLock) and records the previous values as one undo entry. Unchanged
   * values record nothing.
   * @returns {object|null} The recorded entry, or null when nothing changed.
   */
  _changeProps(layer, changes) {
    const before = {};
    let changed = false;
    for (const [key, value] of Object.entries(changes)) {
      if (layer[key] === value) continue;
      before[key] = layer[key];
      layer[key] = value;
      changed = true;
    }
    if (!changed) return null;
    const entry = { type: 'layer-props', layerId: layer.id, props: before };
    this._record(entry);
    return entry;
  }

  /** Schedules the onChange callback; used by undo/redo after it edits layers directly. */
  notifyChange() {
    this._notify();
  }

  clearAll() {
    this.layers = [];
    this.selectedLayerId = null;
    this.editTarget = 'layer';
    this.maskViewLayerId = null;
    LayerManager._idCounter = 0;
    this._notify();
  }

  _notify() {
    if (!this.onChange) return;
    if (this._notifyScheduled) return;
    this._notifyScheduled = true;
    Promise.resolve().then(() => {
      this._notifyScheduled = false;
      if (this.onChange) this.onChange();
    });
  }
}
