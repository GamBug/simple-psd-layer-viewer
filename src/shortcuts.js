// Keep native editing behavior in fields where the user can type text.
// Range/color/select controls are editor controls, so global shortcuts
// (including Ctrl/Cmd+Z) must still work while they have focus.
export function isTextEditingTarget(target) {
  const tag = target?.tagName;
  const inputType = tag === 'INPUT' ? (target.type || 'text').toLowerCase() : '';
  return tag === 'TEXTAREA' ||
    (tag === 'INPUT' && ['text', 'search', 'url', 'email', 'password', 'number'].includes(inputType));
}

// Enter activates a focused button, link or summary natively, so the global
// Enter shortcut must not hijack it (e.g. Enter on "Hủy" must cancel, not apply).
export function isNativeEnterTarget(target) {
  if (!target || typeof target.closest !== 'function') return false;
  return Boolean(target.closest('button, a[href], summary, [role="button"]'));
}

// Global shortcuts pause while the independent Resize app or any modal dialog is active.
export function isGlobalShortcutsPaused() {
  if (document.body.dataset.activeApp && document.body.dataset.activeApp !== 'psd') return true;
  return Boolean(document.querySelector('.modal-overlay:not(.hidden)'));
}

export class ShortcutController {
  constructor({
    doQuickSave,
    openSaveModal,
    doQuickExportPng,
    openPsdFile,
    openResizeApp,
    triggerImageInput,
    addTransparentLayer,
    deleteSelectedLayer,
    selectTool,
    undo,
    redo,
    adjustBrushSize,
    deselect,
    resetZoom,
    confirmPlacement,
    cancelPlacement
  }) {
    this.handlers = {
      doQuickSave,
      openSaveModal,
      doQuickExportPng,
      openPsdFile,
      openResizeApp,
      triggerImageInput,
      addTransparentLayer,
      deleteSelectedLayer,
      selectTool,
      undo,
      redo,
      adjustBrushSize,
      deselect,
      resetZoom,
      confirmPlacement,
      cancelPlacement
    };

    this.bindGlobalShortcuts();
  }

  bindGlobalShortcuts() {
    document.addEventListener('keydown', (e) => {
      if (isGlobalShortcutsPaused()) return;
      if (isTextEditingTarget(e.target)) return;

      const key = typeof e.key === 'string' ? e.key.toLowerCase() : '';
      const isCmdOrCtrl = e.ctrlKey || e.metaKey;

      // Ctrl+S / Cmd+S → Quick Save
      if (isCmdOrCtrl && !e.shiftKey && !e.altKey && key === 's') {
        e.preventDefault();
        this.handlers.doQuickSave();
        return;
      }

      // Ctrl+Shift+S / Cmd+Shift+S → Save As...
      if (isCmdOrCtrl && e.shiftKey && !e.altKey && key === 's') {
        e.preventDefault();
        this.handlers.openSaveModal('psd');
        return;
      }

      // Ctrl+Shift+E / Cmd+Shift+E → Quick Export PNG
      if (isCmdOrCtrl && e.shiftKey && key === 'e') {
        e.preventDefault();
        this.handlers.doQuickExportPng();
        return;
      }

      // Ctrl+O / Cmd+O → Open PSD
      if (isCmdOrCtrl && !e.shiftKey && !e.altKey && key === 'o') {
        e.preventDefault();
        this.handlers.openPsdFile();
        return;
      }

      // Ctrl+Alt+I / Cmd+Alt+I → Switch to the independent Resize app
      if (isCmdOrCtrl && e.altKey && key === 'i') {
        e.preventDefault();
        this.handlers.openResizeApp();
        return;
      }

      // Ctrl+N / Cmd+N → New Project from Image
      if (isCmdOrCtrl && !e.shiftKey && key === 'n') {
        e.preventDefault();
        this.handlers.triggerImageInput();
        return;
      }

      // Ctrl+Shift+N / Cmd+Shift+N → Add Transparent Layer
      if (isCmdOrCtrl && e.shiftKey && key === 'n') {
        e.preventDefault();
        this.handlers.addTransparentLayer();
        return;
      }

      // Ctrl+D / Cmd+D → Deselect / Clear Inpaint Selection
      if (isCmdOrCtrl && !e.shiftKey && key === 'd') {
        e.preventDefault();
        if (this.handlers.deselect) this.handlers.deselect();
        return;
      }

      // Redo: Ctrl+Y or Ctrl+Shift+Z
      if ((isCmdOrCtrl && key === 'y') || (isCmdOrCtrl && e.shiftKey && key === 'z')) {
        e.preventDefault();
        this.handlers.redo();
        return;
      }

      // Undo: Ctrl+Z
      if (isCmdOrCtrl && !e.shiftKey && key === 'z') {
        e.preventDefault();
        this.handlers.undo();
        return;
      }

      // Enter → Apply a pending inpaint placement unless a button has focus (handlers return true when they consumed it)
      if (key === 'enter' && !isCmdOrCtrl && !e.altKey && !e.shiftKey) {
        if (isNativeEnterTarget(e.target)) return;
        if (this.handlers.confirmPlacement && this.handlers.confirmPlacement()) e.preventDefault();
        return;
      }

      // Escape → cancel only a pending inpaint preview (keeping the selection),
      // otherwise clear the inpaint selection
      if (key === 'escape' && !isCmdOrCtrl && !e.altKey && !e.shiftKey) {
        if (this.handlers.cancelPlacement && this.handlers.cancelPlacement()) return;
        if (this.handlers.deselect) this.handlers.deselect();
        return;
      }

      // Single key tool hotkeys (Photoshop standard)
      if (!isCmdOrCtrl && !e.altKey) {
        if (key === 'v') {
          this.handlers.selectTool('select');
        } else if (key === 'b') {
          this.handlers.selectTool('brush');
        } else if (key === 's') {
          this.handlers.selectTool('smudge');
        } else if (key === 'e') {
          this.handlers.selectTool('eraser');
        } else if (key === 'r') {
          this.handlers.selectTool('rect-select');
        } else if (key === 'a') {
          this.handlers.selectTool('lasso');
        } else if (key === 'g') {
          this.handlers.selectTool('gradient');
        } else if (key === 'i') {
          this.handlers.selectTool('eyedropper');
        } else if (key === 'f') {
          if (this.handlers.resetZoom) this.handlers.resetZoom();
        } else if (e.key === '[') {
          if (this.handlers.adjustBrushSize) this.handlers.adjustBrushSize(-5);
        } else if (e.key === ']') {
          if (this.handlers.adjustBrushSize) this.handlers.adjustBrushSize(5);
        } else if (e.key === 'Delete') {
          e.preventDefault();
          this.handlers.deleteSelectedLayer();
        }
      }
    });
  }
}
