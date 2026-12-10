// Tracks the currently open document: file handle, display name and the
// unsaved-changes flag. Pure state, no DOM access besides the unload guard.
export function createDocumentState() {
  const state = {
    fileHandle: null,
    fileName: 'document',
    dirty: false,
    markDirty() { state.dirty = true; },
    markClean() { state.dirty = false; },
    isDirty() { return state.dirty; }
  };
  return state;
}

// Warns the user before the tab closes while there are unsaved changes.
export function attachBeforeUnloadGuard(state, win = window) {
  const handler = (e) => {
    if (state.isDirty()) {
      e.preventDefault();
      e.returnValue = '';
    }
  };
  win.addEventListener('beforeunload', handler);
  return () => win.removeEventListener('beforeunload', handler);
}

export const UNSAVED_CHANGES_MESSAGE =
  'Dự án có thay đổi chưa lưu. Tiếp tục sẽ mất thay đổi này. Tiếp tục?';

// Asks before a flow replaces the whole project. A clean document never prompts.
// `confirmFn` is injectable so tests can stub the native dialog.
export function confirmDiscardChanges(state, confirmFn = (message) => window.confirm(message)) {
  if (!state.isDirty()) return true;
  return Boolean(confirmFn(UNSAVED_CHANGES_MESSAGE));
}

// Fingerprint of everything about the layer stack that is not pixel data:
// order, names, visibility, opacity, blend, alpha lock, mask flags and sizes.
// Selecting a layer or switching the edit target leaves it unchanged, so it
// separates real document edits from selection-only UI notifications.
export function layerStructureSignature(layerManager) {
  return JSON.stringify([
    layerManager.canvasWidth,
    layerManager.canvasHeight,
    layerManager.layers.map((l) => [
      l.id, l.name, l.visible, l.opacity, l.blendMode, l.alphaLock,
      l.canvas ? l.canvas.width : 0, l.canvas ? l.canvas.height : 0,
      l.mask ? [l.mask.enabled, l.mask.linked] : null
    ])
  ]);
}

// ── What opening a PSD could not keep ─────────────────────────────────────
// A PSD opened from a file handle is the user's original; writing the editor's
// re-export over it silently loses whatever the importer dropped. The losses
// belong to the current project and to that one handle: they are replaced by
// the next PSD open and cleared when the project is reset. There is only ever
// one open document, so a single record is enough.
let importRecord = null;

const MAX_LOSS_ITEMS = 5;
const MAX_LOSS_NAMES = 3;

/**
 * One-line Vietnamese summary of `importPsd` losses, or '' when there are none.
 * `withNames: false` gives the shorter counts-only form.
 */
export function describeImportLosses(losses, { withNames = true } = {}) {
  if (!Array.isArray(losses) || losses.length === 0) return '';
  const parts = losses.slice(0, MAX_LOSS_ITEMS).map((loss) => {
    const names = Array.isArray(loss.names) ? loss.names : [];
    const shown = names.slice(0, MAX_LOSS_NAMES).join(', ');
    const more = names.length > MAX_LOSS_NAMES ? ', …' : '';
    const detail = withNames && loss.code !== 'groups' && shown ? ` (${shown}${more})` : '';
    return `${loss.count} ${loss.label}${detail}`;
  });
  if (losses.length > MAX_LOSS_ITEMS) parts.push('…');
  return parts.join('; ');
}

/** Remember the losses of the PSD just opened from `fileHandle`. Empty losses clear the record. */
export function setImportLosses(fileHandle, losses) {
  importRecord = Array.isArray(losses) && losses.length > 0
    ? { fileHandle: fileHandle || null, losses, acknowledged: false }
    : null;
}

/** Forget any recorded losses (new project, or a project replaced by an image). */
export function clearImportLosses() {
  importRecord = null;
}

/**
 * Summary of the losses that overwriting `fileHandle` would cause and the user
 * has not accepted yet, or '' when there is nothing to warn about.
 */
export function pendingImportLossSummary(fileHandle) {
  if (!importRecord || !fileHandle || importRecord.fileHandle !== fileHandle) return '';
  if (importRecord.acknowledged) return '';
  return describeImportLosses(importRecord.losses);
}

/** The user accepted overwriting `fileHandle`; stop asking for this document. */
export function acknowledgeImportLosses(fileHandle) {
  if (importRecord && fileHandle && importRecord.fileHandle === fileHandle) {
    importRecord.acknowledged = true;
  }
}

export const overwriteLossMessage = (summary) =>
  `File PSD gốc có phần chưa được hỗ trợ (${summary}). Lưu đè sẽ làm mất chúng. ` +
  'Lưu đè file gốc?\n(Hủy để mở hộp thoại Lưu thành bản mới)';

export const importLossToastMessage = (summary) =>
  `Đã mở PSD, một số thành phần chưa được hỗ trợ: ${summary}`;
