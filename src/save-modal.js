import { exportImageBlob, saveFileWithPicker, saveToFileHandle } from './psd-io.js';
import {
  acknowledgeImportLosses,
  overwriteLossMessage,
  pendingImportLossSummary
} from './document-state.js';

// Formats a file handle can be quick-saved as, keyed by its real extension.
const QUICK_SAVE_FORMATS = {
  psd: { format: 'psd', label: 'PSD' },
  png: { format: 'png', label: 'PNG' },
  jpg: { format: 'jpeg', label: 'JPEG' },
  jpeg: { format: 'jpeg', label: 'JPEG' },
  webp: { format: 'webp', label: 'WebP' }
};

/** Quick-save format for a file name, or null when its extension is missing or unsupported. */
export function quickSaveFormatForName(name) {
  const match = /\.([^./\\]+)$/.exec(String(name || ''));
  if (!match) return null;
  return QUICK_SAVE_FORMATS[match[1].toLowerCase()] || null;
}

export class SaveModalController {
  constructor(layerManager, getFileName, setFileName, getFileHandle, setFileHandle, showToast, onSaveSuccess = null,
    // Native dialog by default; tests inject a stub.
    confirmFn = (message) => window.confirm(message)) {
    this.layerManager = layerManager;
    this.getFileName = getFileName;
    this.setFileName = setFileName;
    this.getFileHandle = getFileHandle;
    this.setFileHandle = setFileHandle;
    this.showToast = showToast;
    this.onSaveSuccess = onSaveSuccess;
    this.confirmFn = confirmFn;

    this.currentSaveFormat = 'psd';
    this.currentSaveScale = 1.0;
    this.savePreviewObjectUrl = null;
    this.previewDebounceTimer = null;
    this.previewSeq = 0;

    this._initDom();
    this._bindEvents();
  }

  _initDom() {
    this.saveModal = document.getElementById('save-modal');
    this.btnCloseSaveModal = document.getElementById('btn-close-save-modal');
    this.btnCancelSave = document.getElementById('btn-cancel-save');
    this.btnConfirmSave = document.getElementById('btn-confirm-save');

    this.saveFilenameInput = document.getElementById('save-filename');
    this.saveFilenameExt = document.getElementById('save-filename-ext');
    this.savePreviewImg = document.getElementById('save-preview-img');
    this.saveDimensionsLabel = document.getElementById('save-dimensions-label');
    this.saveFilesizeLabel = document.getElementById('save-filesize-label');

    this.saveQualityGroup = document.getElementById('save-quality-group');
    this.saveQualityInput = document.getElementById('save-quality');
    this.saveQualityVal = document.getElementById('save-quality-val');

    this.saveMatteGroup = document.getElementById('save-matte-group');
    this.saveMatteColorInput = document.getElementById('save-matte-color');
    this.savePsdNote = document.getElementById('save-psd-note');
  }

  _bindEvents() {
    this.btnCloseSaveModal.addEventListener('click', () => this.close());
    this.btnCancelSave.addEventListener('click', () => this.close());

    document.querySelectorAll('.format-tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.currentSaveFormat = btn.dataset.format;
        document.querySelectorAll('.format-tab-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        this.updateFields();
        this.updatePreview();
      });
    });

    document.querySelectorAll('.scale-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.currentSaveScale = parseFloat(btn.dataset.scale);
        document.querySelectorAll('.scale-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        this.updatePreview();
      });
    });

    document.querySelectorAll('input[name="save-scope"]').forEach(r => {
      r.addEventListener('change', () => this.updatePreview());
    });

    this.saveQualityInput.addEventListener('input', () => this.updatePreview());
    this.saveMatteColorInput.addEventListener('input', () => this.updatePreview());
    this.saveFilenameInput.addEventListener('input', () => {
      this.setFileName(this.saveFilenameInput.value.trim() || 'document');
    });

    this.btnConfirmSave.addEventListener('click', () => this.confirmSave());
  }

  open(defaultFormat = 'psd') {
    if (this.layerManager.layers.length === 0) {
      alert('Không có layer nào để lưu.');
      return;
    }

    this.currentSaveFormat = defaultFormat;
    this.currentSaveScale = 1.0;
    this.saveFilenameInput.value = this.getFileName() || 'document';

    document.querySelectorAll('.format-tab-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.format === this.currentSaveFormat);
    });

    document.querySelectorAll('.scale-btn').forEach(btn => {
      btn.classList.toggle('active', parseFloat(btn.dataset.scale) === 1.0);
    });

    this.updateFields();
    this.updatePreview();
    this.saveModal.classList.remove('hidden');
  }

  close() {
    clearTimeout(this.previewDebounceTimer);
    this.previewSeq++;
    this.saveModal.classList.add('hidden');
    if (this.savePreviewObjectUrl) {
      URL.revokeObjectURL(this.savePreviewObjectUrl);
      this.savePreviewObjectUrl = null;
    }
  }

  updateFields() {
    const ext = this.currentSaveFormat === 'jpeg' ? '.jpg' : `.${this.currentSaveFormat}`;
    this.saveFilenameExt.textContent = ext;

    const isJpeg = this.currentSaveFormat === 'jpeg';
    const isWebp = this.currentSaveFormat === 'webp';
    const isPsd = this.currentSaveFormat === 'psd';

    this.saveQualityGroup.classList.toggle('hidden', !(isJpeg || isWebp));
    this.saveMatteGroup.classList.toggle('hidden', !isJpeg);
    this.savePsdNote.classList.toggle('hidden', !isPsd);
  }

  updatePreview() {
    clearTimeout(this.previewDebounceTimer);
    const seq = ++this.previewSeq;
    this.saveFilesizeLabel.textContent = 'Đang tính…';

    this.previewDebounceTimer = setTimeout(async () => {
      if (this.saveModal.classList.contains('hidden')) return;

      const scope = document.querySelector('input[name="save-scope"]:checked')?.value || 'composite';
      const quality = parseInt(this.saveQualityInput.value, 10) / 100;
      const matteColor = this.currentSaveFormat === 'jpeg' ? this.saveMatteColorInput.value : null;

      this.saveQualityVal.textContent = Math.round(quality * 100) + '%';

      const srcW = this.layerManager.canvasWidth;
      const srcH = this.layerManager.canvasHeight;
      const targetW = Math.max(1, Math.round(srcW * this.currentSaveScale));
      const targetH = Math.max(1, Math.round(srcH * this.currentSaveScale));
      this.saveDimensionsLabel.textContent = `${targetW} × ${targetH} px`;

      try {
        const exportOptions = {
          format: this.currentSaveFormat,
          quality,
          scope,
          scale: this.currentSaveScale,
          matteColor
        };
        const blob = await exportImageBlob(this.layerManager, exportOptions);
        // PSD blobs cannot be rendered by <img>; preview a PNG composite instead.
        const previewBlob = this.currentSaveFormat === 'psd'
          ? await exportImageBlob(this.layerManager, { ...exportOptions, format: 'png' })
          : blob;

        if (seq !== this.previewSeq || this.saveModal.classList.contains('hidden')) return;

        if (this.savePreviewObjectUrl) {
          URL.revokeObjectURL(this.savePreviewObjectUrl);
        }
        this.savePreviewObjectUrl = URL.createObjectURL(previewBlob);
        this.savePreviewImg.src = this.savePreviewObjectUrl;

        const kb = blob.size / 1024;
        if (kb < 1024) {
          this.saveFilesizeLabel.textContent = `${kb.toFixed(1)} KB`;
        } else {
          this.saveFilesizeLabel.textContent = `${(kb / 1024).toFixed(2)} MB`;
        }
      } catch (err) {
        if (seq !== this.previewSeq) return;
        console.error('Failed to generate preview:', err);
        this.saveFilesizeLabel.textContent = 'Lỗi tính dung lượng';
      }
    }, 100);
  }

  async confirmSave() {
    const filename = this.saveFilenameInput.value.trim() || 'document';
    this.setFileName(filename);
    const scope = document.querySelector('input[name="save-scope"]:checked')?.value || 'composite';
    const quality = parseInt(this.saveQualityInput.value, 10) / 100;
    const matteColor = this.currentSaveFormat === 'jpeg' ? this.saveMatteColorInput.value : null;

    this.btnConfirmSave.disabled = true;
    this.btnConfirmSave.textContent = 'Đang lưu…';

    try {
      const blob = await exportImageBlob(this.layerManager, {
        format: this.currentSaveFormat,
        quality,
        scope,
        scale: this.currentSaveScale,
        matteColor
      });

      const result = await saveFileWithPicker(blob, filename, this.currentSaveFormat);
      if (result.success) {
        if (result.fileHandle) {
          this.setFileHandle(result.fileHandle);
        }
        this.setFileName(result.fileName.replace(/\.[^/.]+$/, ''));
        this.close();
        if (this.onSaveSuccess) this.onSaveSuccess();
        const saved = quickSaveFormatForName(result.fileName);
        const label = saved ? `${saved.label} ` : '';
        this.showToast(`Đã lưu file ${label}"${result.fileName}"`, 'success');
      }
    } catch (err) {
      console.error('Save failed:', err);
      alert('Lỗi lưu file: ' + err.message);
    } finally {
      this.btnConfirmSave.disabled = false;
      this.btnConfirmSave.textContent = 'Lưu file';
    }
  }

  async doQuickSave() {
    if (this.layerManager.layers.length === 0) {
      alert('Không có layer nào để lưu.');
      return;
    }

    const currentFileHandle = this.getFileHandle();
    // The handle's own extension decides the bytes, so a PNG chosen in Save As is
    // never overwritten with PSD data. An unknown extension falls to the dialog.
    const target = currentFileHandle ? quickSaveFormatForName(currentFileHandle.name) : null;
    if (target) {
      // The handle may be the user's original PSD, which the editor cannot
      // rewrite faithfully. Declining never writes: it opens Save As instead.
      const lossSummary = pendingImportLossSummary(currentFileHandle);
      if (lossSummary) {
        if (!this.confirmFn(overwriteLossMessage(lossSummary))) {
          this.open(target.format);
          return;
        }
        acknowledgeImportLosses(currentFileHandle);
      }
      try {
        const blob = await exportImageBlob(this.layerManager, { format: target.format });
        const ok = await saveToFileHandle(currentFileHandle, blob);
        if (ok) {
          if (this.onSaveSuccess) this.onSaveSuccess();
          this.showToast(`Đã lưu đè file ${target.label} "${currentFileHandle.name}"`, 'success');
          return;
        }
      } catch (err) {
        console.warn('Quick save to file handle failed, opening Save As modal:', err);
      }
    }

    this.open(target ? target.format : 'psd');
  }

  async doQuickExportPng() {
    if (this.layerManager.layers.length === 0) {
      alert('Không có layer nào để xuất.');
      return;
    }

    try {
      const blob = await exportImageBlob(this.layerManager, { format: 'png', scope: 'composite', scale: 1.0 });
      const defaultName = (this.getFileName() || 'document') + '_export';
      const result = await saveFileWithPicker(blob, defaultName, 'png');
      if (result.success) {
        this.showToast(`Đã xuất PNG "${result.fileName}"`, 'success');
      }
    } catch (err) {
      console.error('Quick export failed:', err);
      alert('Lỗi xuất nhanh PNG: ' + err.message);
    }
  }
}
