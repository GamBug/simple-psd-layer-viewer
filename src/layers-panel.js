// Layers panel: renders the layer list, thumbnails (layer and mask), rename,
// reorder (buttons + HTML5 drag and drop) and per-layer actions.
// Clicking a thumbnail chooses what the draw tools edit: the layer pixels or the
// layer's mask. On a mask thumbnail Shift+click enables/disables the mask and
// Alt+click toggles the red mask view.
import { ICONS } from './icons.js';

const THUMB_W = 56;
const THUMB_H = 38;

function makeButton(className, content, title, ariaLabel, onClick) {
  const btn = document.createElement('button');
  btn.className = className;
  if (content.startsWith('<svg')) btn.innerHTML = content;
  else btn.textContent = content;
  btn.title = title;
  btn.setAttribute('aria-label', ariaLabel);
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick(e);
  });
  return btn;
}

/** Draws `source` scaled to fit the thumbnail box, centered. `backdrop` fills the box first. */
function drawThumbnail(className, source, backdrop = null) {
  const thumb = document.createElement('canvas');
  thumb.className = className;
  thumb.width = THUMB_W;
  thumb.height = THUMB_H;
  const thumbCtx = thumb.getContext('2d');
  if (backdrop) {
    thumbCtx.fillStyle = backdrop;
    thumbCtx.fillRect(0, 0, THUMB_W, THUMB_H);
  }
  const lw = source.width || 1;
  const lh = source.height || 1;
  const scale = Math.min(THUMB_W / lw, THUMB_H / lh);
  const tw = lw * scale;
  const th = lh * scale;
  thumbCtx.drawImage(source, (THUMB_W - tw) / 2, (THUMB_H - th) / 2, tw, th);
  return thumb;
}

function makeThumbnail(layer) {
  return drawThumbnail('layer-thumb', layer.canvas);
}

// The mask stores its reveal amount in alpha, so drawing it over black gives the
// usual white = visible, black = hidden picture.
function makeMaskThumbnail(layer) {
  return drawThumbnail('layer-thumb mask-thumb', layer.mask.canvas, '#000000');
}

/**
 * A thumbnail wrapped in a button. `pressed` (true/false) makes it a toggle that
 * marks the current edit target; null leaves it a plain button.
 */
function makeThumbButton(className, thumb, pressed, title, ariaLabel, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = className + (pressed ? ' active' : '');
  btn.title = title;
  btn.setAttribute('aria-label', ariaLabel);
  if (pressed !== null) btn.setAttribute('aria-pressed', pressed ? 'true' : 'false');
  btn.appendChild(thumb);
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick(e);
  });
  return btn;
}

export function createLayersPanel({
  layerManager,
  container,
  showToast,
  exportLayerPng,
  copyImageToClipboard,
  requestFrame = (cb) => requestAnimationFrame(cb)
}) {
  function startRename(layer, nameSpan) {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'layer-name-input';
    input.value = layer.name;

    // Removing the focused input fires blur, so guard against committing
    // twice (Enter) or committing after a cancel (Escape).
    let renameDone = false;
    const finishRename = (commit) => {
      if (renameDone) return;
      renameDone = true;
      if (commit) layerManager.renameLayer(layer.id, input.value);
      update();
    };

    input.addEventListener('blur', () => finishRename(true));
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') finishRename(true);
      if (ev.key === 'Escape') finishRename(false);
    });

    nameSpan.replaceWith(input);
    input.focus();
    input.select();
  }

  function attachDragReorder(item, originalIndex) {
    item.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', String(originalIndex));
      item.classList.add('dragging');
    });
    item.addEventListener('dragover', (e) => {
      e.preventDefault();
      item.classList.add('drag-over');
    });
    item.addEventListener('dragleave', () => {
      item.classList.remove('drag-over');
    });
    item.addEventListener('drop', (e) => {
      e.preventDefault();
      item.classList.remove('drag-over');
      const fromIdx = parseInt(e.dataTransfer.getData('text/plain'), 10);
      if (!isNaN(fromIdx) && fromIdx !== originalIndex) {
        layerManager.reorderLayer(fromIdx, originalIndex, { record: true });
      }
    });
    item.addEventListener('dragend', () => {
      item.classList.remove('dragging');
    });
  }

  function buildItem(layer, originalIndex, totalLayers) {
    const item = document.createElement('div');
    const isSelected = layer.id === layerManager.selectedLayerId;
    item.className = 'layer-item' + (isSelected ? ' selected' : '');
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', isSelected ? 'true' : 'false');
    item.setAttribute('tabindex', isSelected ? '0' : '-1');
    item.setAttribute('draggable', 'true');
    item.dataset.index = String(originalIndex);
    item.dataset.layerId = layer.id;

    attachDragReorder(item, originalIndex);

    const eyeBtn = makeButton(
      'layer-eye',
      layer.visible ? ICONS.eye : ICONS.eyeOff,
      'Ẩn/hiện lớp · Alt+bấm: chỉ hiện lớp này',
      layer.visible ? `Ẩn lớp ${layer.name}` : `Hiện lớp ${layer.name}`,
      (e) => {
        if (e?.altKey) layerManager.toggleSolo(layer.id);
        else layerManager.toggleVisibility(layer.id);
      }
    );

    const lockBtn = makeButton(
      'layer-lock' + (layer.alphaLock ? ' active' : ''),
      layer.alphaLock ? ICONS.lock : ICONS.unlock,
      layer.alphaLock ? 'Mở khóa pixel trong suốt' : 'Khóa pixel trong suốt',
      layer.alphaLock ? `Mở khóa pixel trong suốt của ${layer.name}` : `Khóa pixel trong suốt của ${layer.name}`,
      () => layerManager.toggleAlphaLock(layer.id)
    );

    const editTarget = isSelected ? layerManager.getEditTarget() : null;
    const hasMask = Boolean(layer.mask);

    const layerThumbBtn = makeThumbButton(
      'layer-thumb-btn', makeThumbnail(layer), hasMask ? isSelected && editTarget === 'layer' : null,
      hasMask ? 'Sửa layer (pixel của layer)' : 'Layer',
      hasMask ? `Sửa pixel của ${layer.name}` : `Layer ${layer.name}`,
      () => {
        layerManager.selectLayer(layer.id);
        layerManager.setEditTarget('layer');
      }
    );

    let maskThumbBtn = null;
    if (hasMask) {
      const { enabled, linked } = layer.mask;
      maskThumbBtn = makeThumbButton(
        'mask-thumb-btn' + (enabled ? '' : ' mask-off') + (linked ? '' : ' mask-unlinked'),
        makeMaskThumbnail(layer), isSelected && editTarget === 'mask',
        `Mask (${enabled ? 'đang bật' : 'đang tắt'}, ${linked ? 'liên kết' : 'không liên kết'}). ` +
          'Bấm để sửa mask, Shift+bấm để bật/tắt, Alt+bấm để xem mask.',
        `Sửa mask của ${layer.name}`,
        (e) => {
          if (e.altKey) {
            layerManager.selectLayer(layer.id);
            layerManager.toggleMaskView(layer.id);
          } else if (e.shiftKey) {
            layerManager.toggleMaskEnabled(layer.id);
          } else {
            layerManager.selectLayer(layer.id);
            layerManager.setEditTarget('mask');
          }
        }
      );
    }

    const nameSpan = document.createElement('span');
    nameSpan.className = 'layer-name';
    nameSpan.textContent = layer.name;
    nameSpan.title = 'Nhấp đúp hoặc F2 để đổi tên';
    const triggerRename = () => startRename(layer, nameSpan);
    nameSpan.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      triggerRename();
    });

    const upBtn = makeButton(
      'layer-order-btn', ICONS.chevronUp, 'Đưa lớp lên', `Đưa ${layer.name} lên`,
      () => layerManager.moveLayerUp(layer.id)
    );
    upBtn.disabled = (originalIndex === totalLayers - 1);

    const downBtn = makeButton(
      'layer-order-btn', ICONS.chevronDown, 'Đưa lớp xuống', `Đưa ${layer.name} xuống`,
      () => layerManager.moveLayerDown(layer.id)
    );
    downBtn.disabled = (originalIndex === 0);

    const exportBtn = makeButton(
      'layer-export', ICONS.copy, 'Copy lớp dưới dạng PNG',
      `Copy ${layer.name} dưới dạng PNG`,
      async () => {
        try {
          const blob = await exportLayerPng(layer);
          await copyImageToClipboard(blob);
          showToast(`Đã copy layer "${layer.name}" vào clipboard`, 'success');
        } catch (err) {
          console.error('Failed to copy layer:', err);
          showToast(`Không thể copy layer: ${err.message}`, 'error');
        }
      }
    );

    item.addEventListener('click', () => {
      layerManager.selectLayer(layer.id);
    });

    item.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (originalIndex < totalLayers - 1) {
          layerManager.selectLayer(layerManager.layers[originalIndex + 1].id);
        }
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (originalIndex > 0) {
          layerManager.selectLayer(layerManager.layers[originalIndex - 1].id);
        }
      } else if (e.key === 'F2') {
        e.preventDefault();
        triggerRename();
      }
    });

    item.append(eyeBtn, lockBtn, layerThumbBtn);
    if (maskThumbBtn) item.append(maskThumbBtn);
    item.append(nameSpan, upBtn, downBtn, exportBtn);
    return item;
  }

  // The list is rebuilt on every change, which would drop keyboard focus from the
  // row button that was just activated. Remember it by layer and button class.
  function captureFocus() {
    const active = document.activeElement;
    if (!active || !container.contains(active)) return null;
    const item = active.closest('.layer-item');
    if (!item) return null;
    if (active === item) return { id: item.dataset.layerId, cls: null, nth: 0 };
    if (active.tagName !== 'BUTTON') return null;
    const cls = active.classList[0];
    return { id: item.dataset.layerId, cls, nth: [...item.querySelectorAll(`button.${cls}`)].indexOf(active) };
  }

  function restoreFocus(saved) {
    if (!saved) return;
    const item = [...container.children].find((el) => el.dataset.layerId === saved.id);
    if (!item) return;
    const target = saved.cls ? item.querySelectorAll(`button.${saved.cls}`)[saved.nth] : item;
    if (target && !target.disabled) target.focus({ preventScroll: true });
  }

  function update() {
    const savedFocus = captureFocus();
    const fragment = document.createDocumentFragment();
    const reversed = [...layerManager.layers].reverse();
    const totalLayers = layerManager.layers.length;

    for (let i = 0; i < reversed.length; i++) {
      fragment.appendChild(buildItem(reversed[i], totalLayers - 1 - i, totalLayers));
    }
    container.replaceChildren(fragment);
    restoreFocus(savedFocus);
  }

  // onChange can fire many times per frame (e.g. opacity slider drags); the
  // rebuild is coalesced so it runs at most once per animation frame.
  let frame = 0;
  function schedule() {
    if (frame) return;
    frame = requestFrame(() => {
      frame = 0;
      update();
    });
  }

  return { update, schedule };
}
