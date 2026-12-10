/** Standalone image resizer. It never reads from or writes to the PSD layer state. */
export class ResizeApp {
  constructor(showToast = () => {}) {
    this.showToast = showToast;
    this.sourceCanvas = document.createElement('canvas');
    this.sourceWidth = 0;
    this.sourceHeight = 0;
    this.sourceName = 'resized-image';
    this.aspectLocked = true;

    this.psdApp = document.getElementById('app');
    this.app = document.getElementById('resize-app');
    this.previewArea = document.getElementById('resize-preview-area');
    this.preview = document.getElementById('resize-preview');
    this.emptyState = document.getElementById('resize-empty-state');
    this.widthInput = document.getElementById('standalone-resize-w');
    this.heightInput = document.getElementById('standalone-resize-h');
    this.qualitySelect = document.getElementById('standalone-resize-quality');
    this.pixelatedInput = document.getElementById('standalone-resize-pixelated');
    this.aspectButton = document.getElementById('standalone-aspect-lock');
    this.fileInput = document.getElementById('resize-file-input');
    this.copyButton = document.getElementById('resize-copy');
    this.downloadButton = document.getElementById('resize-download');
    this.sourceInfo = document.getElementById('resize-source-info');

    document.body.dataset.activeApp = 'psd';
    this._bindAppSwitcher();
    this._bindControls();
    this._bindClipboard();
    this._bindDropZone();
  }

  isActive() {
    return document.body.dataset.activeApp === 'resize';
  }

  switchTo(name) {
    const resizeActive = name === 'resize';
    document.body.dataset.activeApp = resizeActive ? 'resize' : 'psd';
    this.psdApp.classList.toggle('hidden', resizeActive);
    this.app.classList.toggle('hidden', !resizeActive);

    document.querySelectorAll('.suite-tab').forEach((button) => {
      const active = button.dataset.app === name;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });


    // A PSD dialog must not float over the independent Resize workspace.
    if (resizeActive) {
      document.querySelectorAll('.modal-overlay:not(.hidden)').forEach((modal) => modal.classList.add('hidden'));
    }
  }

  _bindAppSwitcher() {
    document.querySelectorAll('.suite-tab').forEach((button) => {
      button.addEventListener('click', () => this.switchTo(button.dataset.app));
    });
  }

  _bindControls() {
    document.getElementById('resize-open').addEventListener('click', () => this.fileInput.click());
    document.getElementById('resize-paste').addEventListener('click', () => this.pasteFromClipboard());
    this.copyButton.addEventListener('click', () => this.copyResult());
    this.downloadButton.addEventListener('click', () => this.downloadResult());

    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      if (file) this.loadBlob(file, file.name);
      this.fileInput.value = '';
    });

    this.aspectButton.addEventListener('click', () => {
      this.aspectLocked = !this.aspectLocked;
      this.aspectButton.classList.toggle('active', this.aspectLocked);
      this.aspectButton.setAttribute('aria-pressed', String(this.aspectLocked));
    });

    this.widthInput.addEventListener('input', () => {
      const width = this._validDimension(this.widthInput.value);
      if (width && this.aspectLocked && this.sourceWidth) {
        this.heightInput.value = Math.max(1, Math.round(width * this.sourceHeight / this.sourceWidth));
      }
      this.render();
    });

    this.heightInput.addEventListener('input', () => {
      const height = this._validDimension(this.heightInput.value);
      if (height && this.aspectLocked && this.sourceHeight) {
        this.widthInput.value = Math.max(1, Math.round(height * this.sourceWidth / this.sourceHeight));
      }
      this.render();
    });

    this.qualitySelect.addEventListener('change', () => this.render());
    this.pixelatedInput?.addEventListener('change', () => this.render());

    document.querySelectorAll('[data-resize-pct]').forEach((button) => {
      button.addEventListener('click', () => {
        if (!this.sourceWidth) return;
        const scale = Number(button.dataset.resizePct);
        this.widthInput.value = Math.max(1, Math.round(this.sourceWidth * scale));
        this.heightInput.value = Math.max(1, Math.round(this.sourceHeight * scale));
        this.render();
      });
    });

    document.querySelectorAll('[data-resize-w][data-resize-h]').forEach((button) => {
      button.addEventListener('click', () => {
        this.widthInput.value = button.dataset.resizeW;
        this.heightInput.value = button.dataset.resizeH;
        this.render();
      });
    });
  }

  _bindClipboard() {
    document.addEventListener('paste', (event) => {
      if (!this.isActive()) return;
      const imageItem = [...(event.clipboardData?.items || [])].find((item) => item.type.startsWith('image/'));
      if (!imageItem) return;
      event.preventDefault();
      const blob = imageItem.getAsFile();
      if (blob) this.loadBlob(blob, 'clipboard-image.png');
    });

    document.addEventListener('keydown', (event) => {
      if (!this.isActive() || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'c') return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target?.tagName)) return;
      event.preventDefault();
      this.copyResult();
    });
  }

  _bindDropZone() {
    this.previewArea.addEventListener('dragover', (event) => {
      event.preventDefault();
      this.previewArea.classList.add('dragover');
    });
    this.previewArea.addEventListener('dragleave', () => this.previewArea.classList.remove('dragover'));
    this.previewArea.addEventListener('drop', (event) => {
      event.preventDefault();
      this.previewArea.classList.remove('dragover');
      const file = [...(event.dataTransfer?.files || [])].find((item) => item.type.startsWith('image/'));
      if (file) this.loadBlob(file, file.name);
    });
  }

  async pasteFromClipboard() {
    if (!navigator.clipboard?.read) {
      this.showToast('Trình duyệt không cho đọc clipboard bằng nút. Hãy dùng Ctrl+V.', 'error');
      return false;
    }
    try {
      const clipboardItems = await navigator.clipboard.read();
      for (const item of clipboardItems) {
        const imageType = item.types.find((type) => type.startsWith('image/'));
        if (imageType) {
          await this.loadBlob(await item.getType(imageType), 'clipboard-image.png');
          return true;
        }
      }
      this.showToast('Clipboard không có ảnh.', 'error');
    } catch (error) {
      this.showToast('Không đọc được clipboard. Hãy cấp quyền hoặc dùng Ctrl+V.', 'error');
    }
    return false;
  }

  loadBlob(blob, name = 'image.png') {
    if (!blob?.type?.startsWith('image/')) return Promise.resolve(false);
    return new Promise((resolve) => {
      const image = new Image();
      const url = URL.createObjectURL(blob);
      image.onload = () => {
        this.sourceCanvas.width = image.naturalWidth || image.width;
        this.sourceCanvas.height = image.naturalHeight || image.height;
        this.sourceCanvas.getContext('2d').drawImage(image, 0, 0);
        this.sourceWidth = this.sourceCanvas.width;
        this.sourceHeight = this.sourceCanvas.height;
        this.sourceName = name.replace(/\.[^/.]+$/, '') || 'resized-image';
        this.widthInput.value = this.sourceWidth;
        this.heightInput.value = this.sourceHeight;
        this.sourceInfo.textContent = `Ảnh nguồn: ${this.sourceWidth} × ${this.sourceHeight} px`;
        this.emptyState.classList.add('hidden');
        this.preview.classList.remove('hidden');
        this.copyButton.disabled = false;
        this.downloadButton.disabled = false;
        this.render();
        URL.revokeObjectURL(url);
        resolve(true);
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        this.showToast('Không thể đọc ảnh.', 'error');
        resolve(false);
      };
      image.src = url;
    });
  }

  render() {
    if (!this.sourceWidth) return false;
    const width = this._validDimension(this.widthInput.value);
    const height = this._validDimension(this.heightInput.value);
    if (!width || !height) return false;

    this.preview.width = width;
    this.preview.height = height;
    const context = this.preview.getContext('2d');
    const pixelated = Boolean(this.pixelatedInput?.checked);
    context.imageSmoothingEnabled = !pixelated;
    if (!pixelated) context.imageSmoothingQuality = this.qualitySelect.value;
    context.clearRect(0, 0, width, height);
    context.drawImage(this.sourceCanvas, 0, 0, width, height);
    return true;
  }

  async copyResult() {
    if (!this.render()) return false;
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
      this.showToast('Trình duyệt không hỗ trợ copy ảnh. Có thể dùng Tải PNG.', 'error');
      return false;
    }
    try {
      const blob = await this._toBlob();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      this.showToast('Đã copy ảnh resize vào clipboard.', 'success');
      return true;
    } catch (error) {
      this.showToast('Không copy được ảnh. Hãy cấp quyền clipboard hoặc dùng Tải PNG.', 'error');
      return false;
    }
  }

  async downloadResult() {
    if (!this.render()) return false;
    const blob = await this._toBlob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${this.sourceName}-${this.preview.width}x${this.preview.height}.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  }

  _toBlob() {
    return new Promise((resolve, reject) => {
      this.preview.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Canvas export failed')), 'image/png');
    });
  }

  _validDimension(value) {
    const number = Number.parseInt(value, 10);
    return Number.isInteger(number) && number >= 1 && number <= 12000 ? number : 0;
  }
}
