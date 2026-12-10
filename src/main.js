import { HistoryManager } from './history.js';
import { LayerManager } from './layer-manager.js';
import { CanvasRenderer } from './canvas-renderer.js';
import { DrawTools } from './draw-tools.js';
import { InpaintManager, KEEP_EDITABLE_STORAGE_KEY } from './inpaint.js';
import { clampRadius, maskFromSelection } from './selection-mask-ops.js';
import {
  exportLayerPng,
  copyImageToClipboard
} from './psd-io.js';
import { removeBackground } from './bg-remover.js';
import { SaveModalController } from './save-modal.js';
import { ShortcutController } from './shortcuts.js';
import { EyedropperTool } from './eyedropper.js';
import { MoveTool } from './move-tool.js';
import { ResizeApp } from './resize-app.js';
import { createDocumentState, attachBeforeUnloadGuard, layerStructureSignature } from './document-state.js';
import { showToast } from './toast.js';
import { createLayersPanel } from './layers-panel.js';
import { createMaskControls } from './mask-controls.js';
import { createUndoRedo } from './undo-redo.js';
import { createPanController } from './pan-controller.js';
import { setupCanvasPointerRouter } from './canvas-pointer-router.js';
import { createFileIntake } from './file-intake.js';
import { setActiveToolButtons } from './tool-buttons.js';
import { isPsdFile } from './file-utils.js';

// ───────── DOM References ─────────
const mainCanvas = document.getElementById('main-canvas');
const inpaintCanvas = document.getElementById('inpaint-canvas');
const fileInput = document.getElementById('file-input');
const imageFileInput = document.getElementById('image-file-input');
const layersList = document.getElementById('layers-list');
const inpaintHistoryEl = document.getElementById('inpaint-history');
const inpaintHint = document.getElementById('inpaint-hint');
const btnPasteInpaint = document.getElementById('btn-paste-inpaint');
const btnApplyInpaint = document.getElementById('btn-apply-inpaint');
const btnCancelInpaint = document.getElementById('btn-cancel-inpaint');
const refineGroup = document.getElementById('inpaint-refine');
const refinePxInput = document.getElementById('refine-px');
const refineOpButtons = ['btn-expand-selection', 'btn-contract-selection', 'btn-invert-selection']
  .map(id => document.getElementById(id));
const toolbarFeather = document.getElementById('feather-radius');
const panelFeather = document.getElementById('panel-feather-radius');
const panelFeatherValue = document.getElementById('panel-feather-value');
const maskViewToggle = document.getElementById('toggle-mask-view');
const keepEditableToggle = document.getElementById('toggle-keep-editable');
const canvasArea = document.getElementById('canvas-area');
const zoomLevelEl = document.getElementById('zoom-level');
const layerBlendModeSelect = document.getElementById('layer-blend-mode');
const layerOpacityInput = document.getElementById('layer-opacity');
const layerOpacityVal = document.getElementById('layer-opacity-val');
const maskEditIndicator = document.getElementById('mask-edit-indicator');
const inpaintPanelEl = document.getElementById('inpaint-panel');
const selectionBar = document.getElementById('selection-bar');
const btnToggleInpaint = document.getElementById('btn-toggle-inpaint');

// ───────── Global File State ─────────
const docState = createDocumentState();
attachBeforeUnloadGuard(docState);

// Pixel edits that bypass layerManager.onChange (strokes, gradient, AI cutout,
// undo/redo) must still flag the document and refresh the layer thumbnails.
function markPixelsChanged() {
  docState.markDirty();
  layersPanel.update();
}

// ───────── Initialize Core Modules ─────────
const history = new HistoryManager();
const layerManager = new LayerManager();
// Mask add/remove/enable changes record undo entries through the shared history.
layerManager.history = history;
const renderer = new CanvasRenderer(mainCanvas, layerManager);
const drawTools = new DrawTools(layerManager, renderer, history);
const inpaint = new InpaintManager(inpaintCanvas, layerManager, renderer, history);
const eyedropper = new EyedropperTool(layerManager, renderer);
const moveTool = new MoveTool(layerManager, renderer, history);

const layersPanel = createLayersPanel({
  layerManager,
  container: layersList,
  showToast,
  exportLayerPng,
  copyImageToClipboard
});

// Current inpaint selection as a bitmap, used to build a mask from the selection.
function getSelectionBitmap() {
  return inpaint.isActive && inpaint.selection ? maskFromSelection(inpaint.selection) : null;
}

// Syncing the controls runs on every layer change, so the visibility check must not rasterize the selection.
const hasSelection = () => Boolean(inpaint.isActive && inpaint.selection && inpaint.selection.w > 0 && inpaint.selection.h > 0);
const maskControls = createMaskControls({ layerManager, getSelectionBitmap, hasSelection, showToast });

// Smudge and gradient only change layer pixels, so they are unavailable while the
// draw tools edit a mask. Their buttons stay clickable so a click can explain why.
const MASK_UNSUPPORTED_TOOLS = new Map([['smudge', 'Smudge'], ['gradient', 'Gradient']]);

// Initialize Modal & Shortcut Controllers
const saveModalController = new SaveModalController(
  layerManager,
  () => docState.fileName,
  (name) => { docState.fileName = name; },
  () => docState.fileHandle,
  (handle) => { docState.fileHandle = handle; },
  showToast,
  () => docState.markClean()
);

const resizeApp = new ResizeApp(showToast);

let activeTool = 'select';

// ───────── Prevent Context Menu on Canvas Area ─────────
canvasArea.addEventListener('contextmenu', (e) => e.preventDefault());

// ───────── Layer Manager -> UI sync ─────────
// Selecting a layer or switching the edit target also fires onChange; only a
// change to the layer stack itself dirties the document. Pixel edits flag it
// through markPixelsChanged / markDirty.
let structureSignature = layerStructureSignature(layerManager);
layerManager.onChange = () => {
  const signature = layerStructureSignature(layerManager);
  if (signature !== structureSignature) {
    structureSignature = signature;
    docState.markDirty();
  }
  if (activeTool === 'select' && !moveTool._isDragging) {
    moveTool.updateTransformOverlay();
  }
  renderer.requestRender();
  layersPanel.schedule();
  syncSelectedLayerPropsUI();
  syncMaskUI();
};

function resetProjectState() {
  history.clear();
  inpaint.clearSelection();
  inpaint.inpaintHistory = [];
  renderer.resetZoom();
  updateZoomDisplay();
  renderer.requestRender();
  layersPanel.update();
  updateInpaintHistory();
  structureSignature = layerStructureSignature(layerManager);
  docState.markClean();
}

const layerPropsEl = document.getElementById('layer-props');
function syncSelectedLayerPropsUI() {
  const selected = layerManager.getSelectedLayer();
  // Blend/opacity/mask controls belong to the selected layer: show them only then.
  if (layerPropsEl) layerPropsEl.hidden = !selected;
  if (selected) {
    layerBlendModeSelect.disabled = false;
    layerOpacityInput.disabled = false;
    layerBlendModeSelect.value = selected.blendMode || 'source-over';
    const pct = Math.round(selected.opacity * 100);
    layerOpacityInput.value = pct;
    layerOpacityVal.textContent = pct + '%';
  } else {
    layerBlendModeSelect.disabled = true;
    layerOpacityInput.disabled = true;
    layerOpacityVal.textContent = '100%';
  }
}

/** Mask edit indicator, tool availability and mask controls follow the layer manager state. */
function syncMaskUI() {
  const editingMask = layerManager.getEditTarget() === 'mask';
  maskEditIndicator.hidden = !editingMask;

  document.querySelectorAll('.tool-btn').forEach((btn) => {
    const blocked = editingMask && MASK_UNSUPPORTED_TOOLS.has(btn.dataset.tool);
    if (btn.dataset.baseTitle === undefined) btn.dataset.baseTitle = btn.title;
    btn.classList.toggle('is-unavailable', blocked);
    if (blocked) btn.setAttribute('aria-disabled', 'true');
    else btn.removeAttribute('aria-disabled');
    btn.title = blocked ? `${btn.dataset.baseTitle}. Không dùng được khi đang sửa mask.` : btn.dataset.baseTitle;
  });

  if (editingMask && MASK_UNSUPPORTED_TOOLS.has(activeTool)) {
    const name = MASK_UNSUPPORTED_TOOLS.get(activeTool);
    selectTool('brush');
    showToast(`${name} không dùng được khi đang sửa mask. Đã chuyển sang Brush.`, 'warning');
  }

  maskControls.sync();
}

document.getElementById('btn-mask-brush-white').addEventListener('click', () => setBrushColor('#ffffff'));
document.getElementById('btn-mask-brush-black').addEventListener('click', () => setBrushColor('#000000'));

function setBrushColor(hex) {
  document.getElementById('brush-color').value = hex;
  drawTools.brushColor = hex;
}

layerBlendModeSelect.addEventListener('change', (e) => {
  const selected = layerManager.getSelectedLayer();
  if (selected) {
    layerManager.setLayerBlendMode(selected.id, e.target.value);
  }
});

layerOpacityInput.addEventListener('input', (e) => {
  const selected = layerManager.getSelectedLayer();
  if (selected) {
    const val = parseInt(e.target.value, 10) / 100;
    layerOpacityVal.textContent = e.target.value + '%';
    layerManager.setLayerOpacity(selected.id, val);
  }
});
// One drag of the slider is one undo step; 'change' fires when the drag is released.
layerOpacityInput.addEventListener('change', () => layerManager.endPropGesture());

// ───────── Toolbar: File & Project Actions ─────────
const fileIntake = createFileIntake({
  layerManager,
  inpaint,
  docState,
  showToast,
  resetProjectState,
  updateInpaintPanel,
  updateInpaintHistory
});

document.getElementById('btn-new-project').addEventListener('click', () => {
  imageFileInput.click();
});

imageFileInput.addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  fileIntake.openImageAsProject(file);
  imageFileInput.value = '';
});

const openPsdFile = () => fileIntake.openPsdWithPicker(() => fileInput.click());

document.getElementById('btn-open').addEventListener('click', openPsdFile);

fileInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  await fileIntake.openPsdFromInput(file);
});

// The empty-state "Chọn file" button opens one picker for PSDs and images.
const anyFileInput = document.getElementById('any-file-input');
anyFileInput?.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (isPsdFile(file)) await fileIntake.openPsdFromInput(file);
  else fileIntake.openImageAsProject(file);
});

document.getElementById('btn-save').addEventListener('click', () => saveModalController.doQuickSave());
document.getElementById('btn-save-as').addEventListener('click', () => saveModalController.open('psd'));
document.getElementById('btn-quick-export').addEventListener('click', () => saveModalController.doQuickExportPng());
document.getElementById('btn-export-options')?.addEventListener('click', () => saveModalController.open('psd'));

// ───────── Toolbar: Zoom & View Controls ─────────
function updateZoomDisplay() {
  if (zoomLevelEl) {
    zoomLevelEl.textContent = Math.round(renderer.zoomScale * 100) + '%';
  }
}

document.getElementById('btn-zoom-in').addEventListener('click', () => {
  renderer.setZoom(renderer.zoomScale + 0.25);
  updateZoomDisplay();
});

document.getElementById('btn-zoom-out').addEventListener('click', () => {
  renderer.setZoom(renderer.zoomScale - 0.25);
  updateZoomDisplay();
});

document.getElementById('btn-zoom-reset').addEventListener('click', () => {
  renderer.resetZoom();
  updateZoomDisplay();
});

canvasArea.addEventListener('wheel', (e) => {
  e.preventDefault();
  const delta = e.deltaY < 0 ? 0.15 : -0.15;
  renderer.setZoom(renderer.zoomScale + delta);
  updateZoomDisplay();
}, { passive: false });

// Pan (Right Click / Middle Click / Spacebar + Drag). Must be created before
// the pointer router so its window listeners run first.
const pan = createPanController({ canvasArea, mainCanvas, renderer });

// ───────── Toolbar: Tool Selection ─────────
function selectTool(toolName) {
  if (MASK_UNSUPPORTED_TOOLS.has(toolName) && layerManager.getEditTarget() === 'mask') {
    showToast(`${MASK_UNSUPPORTED_TOOLS.get(toolName)} không dùng được khi đang sửa mask. Bấm vào ảnh layer để sửa pixel.`, 'warning');
    return;
  }
  // A tool hotkey behaves like clicking a toolbar button: confirm the pending
  // inpaint image instead of silently discarding it.
  // (Creating an Inpaint layer already toasts its own message.)
  if (inpaint.hasPendingPlacement() && pointerRouter.commitPlacement() && !inpaint.lastCommitCreatedLayer) {
    showToast('Đã áp dụng ảnh inpaint vào layer.', 'success');
  }

  activeTool = toolName;
  setActiveToolButtons(toolName);
  // The options bar shows/hides per tool and shifts the canvas.
  renderer.invalidateRect();

  renderer.cursorPreview = { show: false };
  renderer.gradientPreview = null;
  renderer.requestRender();

  if (activeTool !== 'rect-select' && activeTool !== 'lasso') {
    inpaint.clearSelection();
    updateInpaintPanel();
  }

  if (activeTool === 'select') moveTool.activate();
  else moveTool.deactivate();
}

document.querySelectorAll('.tool-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    selectTool(btn.dataset.tool);
  });
});

// ───────── Toolbar: Settings Controls ─────────
document.getElementById('brush-size').addEventListener('input', (e) => {
  drawTools.brushSize = parseInt(e.target.value, 10);
});

document.getElementById('brush-color').addEventListener('input', (e) => {
  drawTools.brushColor = e.target.value;
});

document.getElementById('brush-softness').addEventListener('input', (e) => {
  drawTools.softness = parseInt(e.target.value, 10) / 100;
});

document.getElementById('brush-strength').addEventListener('input', (e) => {
  drawTools.strength = parseInt(e.target.value, 10) / 100;
});

// The options-bar slider and the Inpaint panel slider edit the same feather value.
function setFeather(value) {
  const radius = parseInt(value, 10);
  if (!Number.isFinite(radius)) return;
  inpaint.setFeatherRadius(radius);
  toolbarFeather.value = String(radius);
  panelFeather.value = String(radius);
  panelFeatherValue.textContent = String(radius);
}
toolbarFeather.addEventListener('input', (e) => setFeather(e.target.value));
panelFeather.addEventListener('input', (e) => setFeather(e.target.value));

['brush-size', 'brush-color', 'brush-softness', 'brush-strength', 'feather-radius', 'panel-feather-radius', 'gradient-color2', 'gradient-mode'].forEach(id => {
  const el = document.getElementById(id);
  if (el) {
    el.addEventListener('change', (e) => e.target.blur());
  }
});

// ───────── Layer Panel Actions ─────────
document.getElementById('btn-add-layer').addEventListener('click', () => {
  const name = 'Layer ' + (layerManager.layers.length + 1);
  layerManager.addTransparentLayer(name);
});

document.getElementById('btn-duplicate-layer').addEventListener('click', () => {
  const selected = layerManager.getSelectedLayer();
  if (!selected) {
    alert('Hãy chọn một lớp để nhân bản.');
    return;
  }
  layerManager.duplicateLayer(selected.id);
});

document.getElementById('btn-remove-bg').addEventListener('click', async () => {
  const selected = layerManager.getSelectedLayer();
  if (!selected) {
    alert('Hãy chọn một lớp để xóa nền.');
    return;
  }

  const btn = document.getElementById('btn-remove-bg');
  const origHtml = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = 'Đang xóa nền…';

  const ctx = selected.canvas.getContext('2d');
  const beforeData = ctx.getImageData(0, 0, selected.canvas.width, selected.canvas.height);

  try {
    const success = await removeBackground(selected.canvas, (pct) => {
      btn.textContent = `AI ${Math.round(pct * 100)}%`;
    });

    if (success) {
      history.push({
        type: 'bg-remove',
        layerId: selected.id,
        imageData: beforeData
      });
      renderer.requestRender();
      markPixelsChanged();
    }
  } catch (err) {
    console.error('AI background removal error:', err);
    alert('Xóa nền bằng AI thất bại: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = origHtml;
  }
});

document.getElementById('btn-merge').addEventListener('click', () => {
  const idx = layerManager.getSelectedIndex();
  if (idx <= 0) {
    alert('Hãy chọn một lớp có lớp khác ở bên dưới để gộp.');
    return;
  }
  // A refused merge (for example a hidden layer) changes nothing, so keep the selection.
  if (!layerManager.mergeDown()) return;
  inpaint.clearSelection();
  updateInpaintPanel();
});

document.getElementById('btn-delete-layer').addEventListener('click', () => deleteSelectedLayer());

function deleteSelectedLayer() {
  const selected = layerManager.getSelectedLayer();
  if (selected) {
    layerManager.deleteLayer(selected.id);
    inpaint.clearSelection();
    updateInpaintPanel();
  }
}

// ───────── Inpaint Panel Actions ─────────
function flashButtonText(btn, text) {
  const orig = btn.innerHTML;
  btn.textContent = text;
  setTimeout(() => { btn.innerHTML = orig; }, 1200);
}

document.getElementById('btn-copy-inpaint').addEventListener('click', async () => {
  const ok = await inpaint.copyToClipboard();
  if (ok) {
    flashButtonText(document.getElementById('btn-copy-inpaint'), 'Đã copy!');
  } else {
    showToast('Không copy được ảnh vào clipboard. Hãy chọn một vùng trước.', 'error');
  }
});

document.getElementById('btn-copy-region').addEventListener('click', async () => {
  const ok = await inpaint.copyRegionCoordinates();
  if (ok) {
    flashButtonText(document.getElementById('btn-copy-region'), 'Đã copy vị trí!');
  } else {
    showToast('Hãy chọn một vùng trước để copy vị trí.', 'warning');
  }
});

document.getElementById('btn-paste-region').addEventListener('click', async () => {
  const ok = await inpaint.pasteRegionCoordinates();
  if (ok) {
    flashButtonText(document.getElementById('btn-paste-region'), 'Đã dán vị trí!');
    updateInpaintPanel();
    updateInpaintHistory();
    const sel = inpaint.selection;
    if (sel && sel.polygon) selectTool('lasso');
    else selectTool('rect-select');
  } else {
    showToast('Chưa có vị trí vùng chọn nào được copy. Hãy copy vị trí trước.', 'warning');
  }
});

document.getElementById('btn-clear-inpaint').addEventListener('click', () => {
  inpaint.clearSelection();
  updateInpaintPanel();
});

// ───────── Selection refinement ─────────
const REFINE_FAILURE_TOASTS = {
  pending: 'Hãy áp dụng hoặc hủy ảnh đã dán trước khi chỉnh vùng chọn.',
  'no-selection': 'Hãy chọn một vùng trước khi tinh chỉnh.'
};

function runRefine(label, run, emptyMessage) {
  const result = run();
  if (!result.ok) {
    const message = result.reason === 'empty' ? emptyMessage : REFINE_FAILURE_TOASTS[result.reason];
    showToast(message || `Không thể ${label}.`, 'warning');
    return;
  }
  updateInpaintPanel();
  updateInpaintHistory();
}

function readRefineRadius() {
  const radius = clampRadius(refinePxInput.value);
  refinePxInput.value = String(radius);
  return radius;
}

refinePxInput.addEventListener('change', readRefineRadius);
document.getElementById('btn-expand-selection').addEventListener('click', () => {
  const radius = readRefineRadius();
  runRefine('mở rộng vùng chọn', () => inpaint.expandSelection(radius),
    'Không thể mở rộng vùng chọn.');
});
document.getElementById('btn-contract-selection').addEventListener('click', () => {
  const radius = readRefineRadius();
  runRefine('thu hẹp vùng chọn', () => inpaint.contractSelection(radius),
    'Vùng chọn quá nhỏ để thu hẹp thêm. Hãy giảm số pixel.');
});
document.getElementById('btn-invert-selection').addEventListener('click', () => {
  runRefine('đảo ngược vùng chọn', () => inpaint.invertSelection(),
    'Vùng chọn đã phủ toàn bộ ảnh, không còn gì để đảo ngược.');
});
maskViewToggle.addEventListener('change', () => inpaint.setMaskView(maskViewToggle.checked));

// "Giữ chỉnh sửa được": commit the pasted image as a masked layer. On by default;
// the choice is remembered, but storage may be unavailable (private mode, quota).
function loadKeepEditable() {
  try {
    return localStorage.getItem(KEEP_EDITABLE_STORAGE_KEY) !== '0';
  } catch (err) {
    return true;
  }
}

keepEditableToggle.checked = loadKeepEditable();
inpaint.keepEditable = keepEditableToggle.checked;
keepEditableToggle.addEventListener('change', () => {
  inpaint.keepEditable = keepEditableToggle.checked;
  try {
    localStorage.setItem(KEEP_EDITABLE_STORAGE_KEY, keepEditableToggle.checked ? '1' : '0');
  } catch (err) {
    console.warn('Could not save the Inpaint layer option:', err);
  }
});

// Interacting with the refinement controls must never count as "click outside"
// that commits a pending inpaint image. Window capture runs before the router's
// document capture handler.
window.addEventListener('pointerdown', (e) => {
  if (e.target.closest && e.target.closest('#inpaint-refine')) e.stopPropagation();
}, true);

document.getElementById('btn-ai-select').addEventListener('click', async () => {
  if (!inpaint.isActive || !inpaint.selection) {
    showToast('Hãy chọn một vùng bằng Rect (R) hoặc Lasso (A) trước, rồi dùng AI chọn vùng để tinh chỉnh.', 'warning');
    return;
  }

  const btn = document.getElementById('btn-ai-select');
  const origHtml = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = 'AI…';

  try {
    const success = await inpaint.aiAutoSelect((pct) => {
      btn.textContent = `AI ${Math.round(pct * 100)}%`;
    });

    if (success === null) {
      showToast('Đã bỏ qua kết quả AI vì vùng chọn đã thay đổi.', 'info');
    } else if (success) {
      updateInpaintPanel();
      updateInpaintHistory();
      selectTool('lasso');
    } else {
      showToast('AI không nhận diện được vật thể rõ ràng trong vùng chọn.', 'warning');
    }
  } catch (err) {
    console.error('AI auto-select failed:', err);
    showToast('AI chọn vùng thất bại: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = origHtml;
  }
});

// ───────── Pointer Events on Main Canvas (Drawing, Move, Eyedropper, Inpaint) ─────────
const pointerRouter = setupCanvasPointerRouter({
  mainCanvas,
  canvasArea,
  renderer,
  moveTool,
  drawTools,
  inpaint,
  eyedropper,
  pan,
  getActiveTool: () => activeTool,
  getGradientOptions: () => ({
    c1: document.getElementById('brush-color').value,
    c2: document.getElementById('gradient-color2').value,
    mode: document.getElementById('gradient-mode').value
  }),
  onColorPicked: (hex) => {
    setBrushColor(hex);
    showToast(`Đã lấy màu ${hex.toUpperCase()}`, 'info');
  },
  markDirty: () => docState.markDirty(),
  markPixelsChanged,
  updateInpaintPanel,
  updateInpaintHistory
});

// ───────── Undo / Redo Controllers ─────────
const undoRedo = createUndoRedo({
  layerManager,
  history,
  renderer,
  moveTool,
  getActiveTool: () => activeTool,
  onPixelsChanged: () => {
    markPixelsChanged();
    // Undo/redo changes layer pixels behind the selection; keep the panel thumbnail in sync.
    inpaint.refreshPanel();
    updateInpaintPanel();
    // Undo/redo can add or remove a mask, which changes the edit target.
    syncMaskUI();
  }
});

// Initialize Keyboard Shortcut Controller
new ShortcutController({
  doQuickSave: () => saveModalController.doQuickSave(),
  openSaveModal: (fmt) => saveModalController.open(fmt),
  doQuickExportPng: () => saveModalController.doQuickExportPng(),
  openPsdFile: () => openPsdFile(),
  openResizeApp: () => resizeApp.switchTo('resize'),
  triggerImageInput: () => imageFileInput.click(),
  addTransparentLayer: () => document.getElementById('btn-add-layer').click(),
  deleteSelectedLayer: () => deleteSelectedLayer(),
  selectTool: (tool) => selectTool(tool),
  undo: () => undoRedo.undo(),
  redo: () => undoRedo.redo(),
  adjustBrushSize: (delta) => {
    const input = document.getElementById('brush-size');
    if (input) {
      const val = Math.max(1, Math.min(100, parseInt(input.value, 10) + delta));
      input.value = val;
      drawTools.brushSize = val;
    }
  },
  deselect: () => {
    inpaint.clearSelection();
    updateInpaintPanel();
  },
  confirmPlacement: () => applyPendingPlacement(),
  cancelPlacement: () => cancelPendingPlacement(),
  resetZoom: () => {
    renderer.resetZoom();
    updateZoomDisplay();
  }
});

// ───────── Drag & Drop and Paste ─────────
fileIntake.attachDropHandlers(canvasArea);
fileIntake.attachPasteHandler();

// Opened from the file manager via the Ubuntu launcher: load the PSD in
// `?open=<token>` once, then drop the token from the URL.
if (new URLSearchParams(window.location.search).has('open')) {
  const search = window.location.search;
  window.history.replaceState(null, '', window.location.pathname + window.location.hash);
  fileIntake.openPsdFromUrlSearch(search);
}

// ───────── Inpaint Panel Rendering ─────────
// The panel stays collapsed until a selection exists (or the user opens it).
let inpaintUserExpanded = false;
btnToggleInpaint?.addEventListener('click', () => {
  inpaintUserExpanded = inpaintPanelEl.classList.contains('collapsed');
  updateInpaintPanel();
});

function updateInpaintPanel() {
  const hasSelection = Boolean(inpaint.isActive && inpaint.selection);
  const pending = inpaint.hasPendingPlacement();

  inpaintHint.style.display = hasSelection ? 'none' : 'block';
  inpaintCanvas.style.display = hasSelection ? 'block' : 'none';

  // Selection refinement floats next to the selection on the canvas.
  if (selectionBar) {
    selectionBar.hidden = !hasSelection;
    if (hasSelection) positionSelectionBar();
  }

  const panelExpanded = hasSelection || inpaintUserExpanded;
  inpaintPanelEl?.classList.toggle('collapsed', !panelExpanded);
  btnToggleInpaint?.setAttribute('aria-expanded', String(panelExpanded));

  btnPasteInpaint.hidden = pending;
  btnPasteInpaint.disabled = !hasSelection;
  btnApplyInpaint.hidden = !pending;
  btnCancelInpaint.hidden = !pending;
  // "Mask from selection" is offered only while a selection exists.
  maskControls.sync();

  // Refinement needs a selection; reshaping is blocked while a pasted image is pending.
  refineGroup.disabled = !hasSelection;
  for (const btn of refineOpButtons) btn.disabled = pending;
  refinePxInput.disabled = pending;
  maskViewToggle.disabled = pending;
}

/** Places the floating refinement bar just below the selection, clamped inside the canvas area. */
function positionSelectionBar() {
  if (!selectionBar || selectionBar.hidden || !inpaint.selection) return;
  const sel = inpaint.selection;
  const areaRect = canvasArea.getBoundingClientRect();
  const rect = mainCanvas.getBoundingClientRect();
  const barW = selectionBar.offsetWidth;
  const barH = selectionBar.offsetHeight;
  if (!areaRect.width || !rect.width || !barW || !barH) {
    selectionBar.style.left = '50%';
    selectionBar.style.top = '12px';
    selectionBar.style.transform = 'translateX(-50%)';
    return;
  }
  const scaleX = rect.width / (mainCanvas.width || 1);
  const scaleY = rect.height / (mainCanvas.height || 1);
  const centerX = rect.left - areaRect.left + (sel.x + sel.w / 2) * scaleX;
  const belowY = rect.top - areaRect.top + (sel.y + sel.h) * scaleY + 10;
  const aboveY = rect.top - areaRect.top + sel.y * scaleY - barH - 10;
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));
  selectionBar.style.transform = 'none';
  selectionBar.style.left = `${clamp(centerX - barW / 2, 8, areaRect.width - barW - 8)}px`;
  selectionBar.style.top = `${clamp(belowY + barH <= areaRect.height - 8 ? belowY : aboveY, 8, areaRect.height - barH - 8)}px`;
}

// Zoom and pan rewrite the canvas transform style; keep the bar glued to the selection.
if (typeof MutationObserver !== 'undefined' && selectionBar) {
  new MutationObserver(() => positionSelectionBar()).observe(mainCanvas, { attributes: true, attributeFilter: ['style'] });
}
window.addEventListener('resize', () => positionSelectionBar());

/** Commits the pending inpaint image (button / Enter). Returns true when something was applied. */
function applyPendingPlacement() {
  if (!inpaint.hasPendingPlacement()) return false;
  return pointerRouter.commitPlacement();
}

/** Drops only the pending preview and keeps the selection (button / Esc). */
function cancelPendingPlacement() {
  if (!inpaint.cancelPendingPlacement()) return false;
  updateInpaintPanel();
  showToast('Đã hủy ảnh inpaint. Vùng chọn vẫn được giữ lại.', 'info');
  return true;
}

/** Reads an image from the system clipboard and feeds it through the normal paste flow. */
async function pasteInpaintFromClipboard() {
  if (!inpaint.isActive || !inpaint.selection) {
    showToast('Hãy chọn một vùng trước khi dán ảnh.', 'warning');
    return;
  }
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const type = item.types.find(t => t.startsWith('image/'));
      if (!type) continue;
      const blob = await item.getType(type);
      const dt = new DataTransfer();
      dt.items.add(new File([blob], 'clipboard.png', { type }));
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return;
    }
    showToast('Clipboard không có ảnh. Hãy copy ảnh AI rồi dán lại.', 'warning');
  } catch (err) {
    console.warn('Clipboard read failed:', err);
    showToast('Không đọc được clipboard. Hãy nhấn Ctrl+V để dán ảnh.', 'warning');
  }
}

btnPasteInpaint.addEventListener('click', () => {
  btnPasteInpaint.blur();
  pasteInpaintFromClipboard();
});
btnApplyInpaint.addEventListener('click', () => applyPendingPlacement());
btnCancelInpaint.addEventListener('click', () => cancelPendingPlacement());

function updateInpaintHistory() {
  inpaintHistoryEl.innerHTML = '';

  for (let i = inpaint.inpaintHistory.length - 1; i >= 0; i--) {
    const entry = inpaint.inpaintHistory[i];
    const item = document.createElement('div');
    item.className = 'inpaint-history-item';

    const time = new Date(entry.timestamp).toLocaleTimeString();
    item.textContent = `${entry.layerName} · ${entry.w}×${entry.h} @ (${entry.x}, ${entry.y}) · ${time}`;
    item.title = 'Bấm để chọn lại vùng này';

    item.addEventListener('click', () => {
      inpaint.revisitHistoryEntry(i);
      updateInpaintPanel();
      const sel = inpaint.selection;
      if (sel && sel.polygon) selectTool('lasso');
      else selectTool('rect-select');
    });

    inpaintHistoryEl.appendChild(item);
  }
}

// ───────── Initial Render ─────────
setActiveToolButtons(activeTool);
renderer.requestRender();
updateInpaintPanel();
updateZoomDisplay();
syncSelectedLayerPropsUI();
syncMaskUI();
