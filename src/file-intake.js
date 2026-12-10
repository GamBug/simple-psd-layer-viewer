// Getting images and PSDs into the editor: new project from an image, drag and
// drop onto the canvas area, and Ctrl+V paste.
import { importPsd } from './psd-io.js';
import {
  confirmDiscardChanges,
  describeImportLosses,
  importLossToastMessage,
  setImportLosses,
  clearImportLosses
} from './document-state.js';
import {
  stripExtension,
  classifyDroppedFile,
  getDroppedFileHandle
} from './file-utils.js';

export function createFileIntake({
  layerManager,
  inpaint,
  docState,
  showToast,
  resetProjectState: resetProjectStateCallback,
  updateInpaintPanel,
  updateInpaintHistory,
  // Native dialog by default; tests inject a stub.
  confirmFn = (message) => window.confirm(message),
  // Reports a failed PSD open; tests inject a stub.
  alertFn = (message) => window.alert(message),
  pickerHost = typeof window === 'undefined' ? null : window,
  // Fetches the PSD handed over by the Ubuntu launcher (`?open=<token>`);
  // tests inject a stub.
  fetchFn = (...args) => fetch(...args)
}) {
  // Starting any new project forgets what the previous PSD import could not keep.
  function resetProjectState() {
    clearImportLosses();
    resetProjectStateCallback();
  }

  // False when the user declined to throw away unsaved changes.
  function confirmDiscard() {
    return confirmDiscardChanges(docState, confirmFn);
  }

  // Replaces the project with a PSD. Import errors are shown with their real
  // message; the caller never falls back to another picker on failure.
  async function loadPsdFile(file, fileHandle) {
    let result;
    try {
      result = await importPsd(file, layerManager);
    } catch (err) {
      console.error('Failed to open PSD:', err);
      alertFn('Error opening PSD file: ' + err.message);
      return false;
    }
    docState.fileHandle = fileHandle;
    docState.fileName = file.name;
    resetProjectState();
    showToast(`Đã mở file "${file.name}"`, 'success');
    // Tied to the handle, so Ctrl+S on the original file can warn before it
    // overwrites something the editor could not keep.
    const losses = result?.losses ?? [];
    setImportLosses(fileHandle, losses);
    if (losses.length > 0) {
      showToast(importLossToastMessage(describeImportLosses(losses, { withNames: false })), 'warning');
    }
    return true;
  }

  // Used by the PSD file input fallback (the file is already chosen).
  async function openPsdFromInput(file) {
    if (!confirmDiscard()) return false;
    return loadPsdFile(file, null);
  }

  // Opens the PSD the Ubuntu launcher handed over as `?open=<token>`: the
  // launcher's local server exposes the real file at `/__open__/<token>` and
  // sends the original name in the percent-encoded X-Filename header. No
  // `open` parameter (plain web use) is a no-op.
  async function openPsdFromUrlSearch(search) {
    const token = new URLSearchParams(search).get('open');
    if (!token || !/^[A-Za-z0-9_-]+$/.test(token)) return false;
    let file;
    try {
      const res = await fetchFn(`/__open__/${encodeURIComponent(token)}`);
      if (!res.ok) throw new Error(`Server trả về ${res.status} khi mở file được truyền vào.`);
      const encodedName = res.headers?.get?.('x-filename');
      let name = 'opened.psd';
      if (encodedName) {
        try { name = decodeURIComponent(encodedName); } catch { name = encodedName; }
      }
      name = name.split(/[\\/]/).pop() || name;
      const blob = await res.blob();
      file = new File([blob], name, { type: blob.type || 'image/vnd.adobe.photoshop' });
    } catch (err) {
      console.error('Failed to open PSD passed by launcher:', err);
      alertFn('Error opening PSD file: ' + err.message);
      return false;
    }
    return openPsdFromInput(file);
  }

  // Opens a PSD through the native picker. Only the picker itself may fall back
  // to `fallbackToInput`; an import failure is reported, not retried.
  async function openPsdWithPicker(fallbackToInput) {
    if (!pickerHost || !('showOpenFilePicker' in pickerHost)) {
      fallbackToInput();
      return false;
    }
    let handle;
    let file;
    try {
      [handle] = await pickerHost.showOpenFilePicker({
        types: [
          {
            description: 'Photoshop Document (*.psd)',
            accept: {
              'image/vnd.adobe.photoshop': ['.psd'],
              'application/x-photoshop': ['.psd'],
              'application/photoshop': ['.psd']
            }
          }
        ],
        multiple: false
      });
      file = await handle.getFile();
    } catch (err) {
      if (err && err.name === 'AbortError') return false;
      console.warn('Native open file picker failed, falling back to file input:', err);
      fallbackToInput();
      return false;
    }
    if (!confirmDiscard()) return false;
    return loadPsdFile(file, handle);
  }

  function createNewProjectFromImage(img, filename) {
    layerManager.clearAll();
    layerManager.setCanvasSize(img.width, img.height);

    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    canvas.getContext('2d').drawImage(img, 0, 0);

    const name = 'Background (' + stripExtension(filename) + ')';
    const id = layerManager.addLayer(name, canvas);
    layerManager.selectLayer(id);

    resetProjectState();
    // layerManager notifies in a microtask and would re-flag the project dirty;
    // clean again once that notification has run.
    queueMicrotask(() => docState.markClean());
  }

  // Loads a File as an image element; calls onLoad(img) then revokes the URL.
  function loadImageFile(file, onLoad, errorMessage) {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      onLoad(img);
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      if (errorMessage) alert(errorMessage);
    };
    img.src = url;
  }

  // Used by the "new project" file input.
  function openImageAsProject(file) {
    if (!confirmDiscard()) return false;
    loadImageFile(file, (img) => {
      docState.fileName = stripExtension(file.name);
      docState.fileHandle = null;
      createNewProjectFromImage(img, file.name);
    }, 'Error loading image file.');
    return true;
  }

  function pasteAsNewLayer(img) {
    if (layerManager.layers.length === 0) {
      layerManager.setCanvasSize(img.width, img.height);
    }

    const canvas = document.createElement('canvas');
    canvas.width = layerManager.canvasWidth;
    canvas.height = layerManager.canvasHeight;
    canvas.getContext('2d').drawImage(img, 0, 0);

    const name = 'Pasted Layer ' + (layerManager.layers.length + 1);
    const previousSelectedId = layerManager.selectedLayerId;
    const id = layerManager.addLayer(name, canvas);
    recordAddedLayer(id, previousSelectedId);
    layerManager.selectLayer(id);
  }

  // Records a layer that addLayer just appended (top of the stack) as one undo
  // step, using the same layer-state entry as addTransparentLayer and the
  // Inpaint commit. Undo removes the layer and selects the previous selection;
  // redo puts the same layer object back at the same index.
  function recordAddedLayer(id, previousSelectedId) {
    const index = layerManager.layers.findIndex((l) => l.id === id);
    if (index < 0 || !layerManager.history) return;
    layerManager.history.push({ type: 'layer-state', layerId: id, layer: null, index, selectId: previousSelectedId });
  }

  function attachDropHandlers(canvasArea) {
    canvasArea.addEventListener('dragover', (e) => {
      e.preventDefault();
      canvasArea.classList.add('dragover');
    });

    canvasArea.addEventListener('dragleave', () => {
      canvasArea.classList.remove('dragover');
    });

    canvasArea.addEventListener('drop', async (e) => {
      e.preventDefault();
      canvasArea.classList.remove('dragover');

      const file = e.dataTransfer.files[0];
      if (!file) return;

      const kind = classifyDroppedFile(file);
      if (kind !== 'psd' && kind !== 'image') return;
      // Asked before any await so the drop data is still readable.
      if (!confirmDiscard()) return;

      if (kind === 'psd') {
        const droppedHandle = await getDroppedFileHandle(e.dataTransfer.items?.[0]);
        await loadPsdFile(file, droppedHandle);
      } else {
        loadImageFile(file, (img) => {
          // A flattened export must never overwrite the dropped image itself, so
          // the handle is discarded and Ctrl+S opens the Save dialog instead.
          docState.fileHandle = null;
          docState.fileName = stripExtension(file.name);
          createNewProjectFromImage(img, file.name);
        }, 'Error loading dropped image.');
      }
    });
  }

  function attachPasteHandler() {
    document.addEventListener('paste', (e) => {
      if (document.body.dataset.activeApp !== 'psd') return;
      const items = e.clipboardData?.items;
      if (!items) return;

      for (const item of items) {
        if (!item.type.startsWith('image/')) continue;
        e.preventDefault();
        const blob = item.getAsFile();
        if (!blob) continue;

        loadImageFile(blob, (img) => {
          if (inpaint.isActive && inpaint.selection) {
            inpaint.pasteImage(img);
            updateInpaintPanel();
            updateInpaintHistory();
            showToast('Kéo ảnh inpaint đến vị trí mong muốn, rồi click ra ngoài để xác nhận.', 'info');
          } else {
            pasteAsNewLayer(img);
          }
        });
        break;
      }
    });
  }

  return {
    createNewProjectFromImage,
    openImageAsProject,
    openPsdFromInput,
    openPsdFromUrlSearch,
    openPsdWithPicker,
    pasteAsNewLayer,
    attachDropHandlers,
    attachPasteHandler
  };
}
