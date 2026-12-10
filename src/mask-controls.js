// Compact mask controls in the layer properties section: add a mask (reveal all
// or from the current selection) and, for a masked layer, apply, remove,
// enable/disable, link/unlink and the red mask view. The markup lives in
// index.html; this module wires it to the layer manager and keeps it in sync.

/**
 * @param {object} options
 * @param {import('./layer-manager.js').LayerManager} options.layerManager
 * @param {() => ({x:number,y:number,w:number,h:number,data:ArrayLike<number>}|null)} options.getSelectionBitmap
 *   Current selection as a bitmap (non-zero cells = selected), or null.
 * @param {() => boolean} [options.hasSelection]
 *   Cheap "is there a selection" check used by every sync; building the bitmap is
 *   only done when the user clicks. Defaults to testing `getSelectionBitmap()`.
 * @param {(message: string, type?: string) => void} options.showToast
 * @param {Document|HTMLElement} [options.root]
 */
export function createMaskControls({
  layerManager,
  getSelectionBitmap,
  hasSelection = () => Boolean(getSelectionBitmap()),
  showToast,
  root = document
}) {
  const $ = (id) => root.querySelector(`#${id}`);
  const group = $('mask-controls');
  const addRow = $('mask-add-row');
  const editRow = $('mask-edit-row');
  const addBtn = $('btn-add-mask');
  const addFromSelectionBtn = $('btn-add-mask-selection');
  const applyBtn = $('btn-apply-mask');
  const removeBtn = $('btn-remove-mask');
  const enabledBtn = $('btn-toggle-mask');
  const linkBtn = $('btn-link-mask');
  const viewCheck = $('toggle-layer-mask-view');

  function addMask(fromSelection) {
    const layer = layerManager.getSelectedLayer();
    if (!layer || layer.mask) return;
    try {
      if (fromSelection) {
        const bitmap = getSelectionBitmap();
        if (!bitmap) {
          showToast('Hãy chọn một vùng bằng Rect hoặc Lasso trước.', 'warning');
          return;
        }
        layerManager.addMask(layer.id, { fromSelection: bitmap });
      } else {
        layerManager.addMask(layer.id, { fill: 'reveal' });
      }
    } catch (err) {
      console.error('Failed to add mask:', err);
      showToast(`Không thể thêm mask: ${err.message}`, 'error');
    }
  }

  function withMaskedLayer(action) {
    const layer = layerManager.getSelectedLayer();
    if (layer && layer.mask) action(layer);
  }

  addBtn.addEventListener('click', () => addMask(false));
  addFromSelectionBtn.addEventListener('click', () => addMask(true));

  applyBtn.addEventListener('click', () => withMaskedLayer((layer) => {
    // The button is disabled for a disabled mask; applying one would only discard it.
    if (!layer.mask.enabled) return;
    layerManager.removeMask(layer.id, { apply: true });
    showToast('Đã áp dụng mask vào pixel của layer. Có thể hoàn tác (Ctrl+Z).', 'success');
  }));

  removeBtn.addEventListener('click', () => withMaskedLayer((layer) => {
    layerManager.removeMask(layer.id);
    showToast('Đã xóa mask. Có thể hoàn tác (Ctrl+Z).', 'info');
  }));

  enabledBtn.addEventListener('click', () => withMaskedLayer((layer) => layerManager.toggleMaskEnabled(layer.id)));
  linkBtn.addEventListener('click', () => withMaskedLayer((layer) => layerManager.toggleMaskLinked(layer.id)));
  viewCheck.addEventListener('change', () => withMaskedLayer((layer) => {
    // The checkbox already flipped; only toggle when the manager disagrees.
    if ((layerManager.maskViewLayerId === layer.id) !== viewCheck.checked) layerManager.toggleMaskView(layer.id);
  }));

  /** Refreshes visibility and pressed/disabled states from the current layer and selection. */
  function sync() {
    const layer = layerManager.getSelectedLayer();
    const mask = layer ? layer.mask : null;

    group.hidden = !layer;
    addRow.hidden = Boolean(mask);
    editRow.hidden = !mask;
    addFromSelectionBtn.hidden = !hasSelection();
    if (!mask) return;

    const on = Boolean(mask.enabled);
    const linked = Boolean(mask.linked);
    enabledBtn.setAttribute('aria-pressed', String(on));
    enabledBtn.classList.toggle('active', on);
    enabledBtn.title = on ? 'Mask đang bật. Bấm để tắt (Shift+bấm vào mask)' : 'Mask đang tắt. Bấm để bật';
    linkBtn.setAttribute('aria-pressed', String(linked));
    linkBtn.classList.toggle('active', linked);
    linkBtn.title = linked
      ? 'Mask đi cùng layer khi di chuyển. Bấm để bỏ liên kết'
      : 'Mask đứng yên khi di chuyển layer. Bấm để liên kết';
    applyBtn.disabled = !on;
    applyBtn.title = on ? 'Áp dụng mask vào pixel của layer rồi bỏ mask' : 'Hãy bật mask trước khi áp dụng';
    viewCheck.checked = layerManager.maskViewLayerId === layer.id;
  }

  return { sync };
}
