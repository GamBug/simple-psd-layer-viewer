// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';

const exportImageBlob = vi.fn();
vi.mock('../src/psd-io.js', () => ({
  exportImageBlob: (...a) => exportImageBlob(...a),
  saveFileWithPicker: vi.fn(),
  saveToFileHandle: vi.fn()
}));

import { SaveModalController } from '../src/save-modal.js';
import { setImportLosses, clearImportLosses } from '../src/document-state.js';

function setupDom() {
  document.body.innerHTML = `
    <div id="save-modal" class="hidden"></div>
    <button id="btn-close-save-modal"></button><button id="btn-cancel-save"></button>
    <button id="btn-confirm-save"></button>
    <input id="save-filename"><span id="save-filename-ext"></span>
    <img id="save-preview-img"><span id="save-dimensions-label"></span><span id="save-filesize-label"></span>
    <div id="save-quality-group"></div><input id="save-quality" value="90"><span id="save-quality-val"></span>
    <div id="save-matte-group"></div><input id="save-matte-color" value="#ffffff">
    <div id="save-psd-note"></div>`;
}

const deferred = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};

describe('SaveModalController preview', () => {
  let ctrl;
  beforeEach(() => {
    vi.useFakeTimers();
    setupDom();
    exportImageBlob.mockReset();
    URL.createObjectURL = vi.fn(b => `blob:${b.tag}`);
    URL.revokeObjectURL = vi.fn();
    const lm = { layers: [{}], canvasWidth: 10, canvasHeight: 10 };
    ctrl = new SaveModalController(lm, () => 'doc', vi.fn(), vi.fn(), vi.fn(), vi.fn());
    ctrl.saveModal.classList.remove('hidden');
  });

  it('ignores a stale preview that resolves after a newer one', async () => {
    const slow = deferred();
    ctrl.currentSaveFormat = 'png';
    exportImageBlob.mockReturnValueOnce(slow.promise);
    exportImageBlob.mockResolvedValueOnce({ size: 2048, tag: 'new' });

    ctrl.updatePreview();
    await vi.advanceTimersByTimeAsync(150);
    ctrl.updatePreview();
    await vi.advanceTimersByTimeAsync(150);
    expect(ctrl.savePreviewImg.getAttribute('src')).toBe('blob:new');

    slow.resolve({ size: 1, tag: 'old' });
    await vi.advanceTimersByTimeAsync(0);
    expect(ctrl.savePreviewImg.getAttribute('src')).toBe('blob:new');
    expect(ctrl.saveFilesizeLabel.textContent).toBe('2.0 KB');
  });

  it('previews the PSD tab with a PNG blob but reports the PSD size', async () => {
    ctrl.currentSaveFormat = 'psd';
    exportImageBlob.mockImplementation(async (_lm, o) =>
      o.format === 'psd' ? { size: 4096, tag: 'psd' } : { size: 10, tag: 'png' });

    ctrl.updatePreview();
    await vi.advanceTimersByTimeAsync(150);

    expect(ctrl.savePreviewImg.getAttribute('src')).toBe('blob:png');
    expect(ctrl.saveFilesizeLabel.textContent).toBe('4.0 KB');
  });
});

describe('SaveModalController quick save', () => {
  let psdIo;
  let showToast;
  let onSaveSuccess;

  async function makeCtrl(handle) {
    psdIo = await import('../src/psd-io.js');
    psdIo.saveToFileHandle.mockReset();
    exportImageBlob.mockReset();
    exportImageBlob.mockResolvedValue({ size: 1 });
    psdIo.saveToFileHandle.mockResolvedValue(true);
    showToast = vi.fn();
    onSaveSuccess = vi.fn();
    setupDom();
    const lm = { layers: [{}], canvasWidth: 10, canvasHeight: 10 };
    const ctrl = new SaveModalController(lm, () => 'doc', vi.fn(), () => handle, vi.fn(), showToast, onSaveSuccess);
    ctrl.open = vi.fn();
    return ctrl;
  }

  it.each([
    ['photo.png', 'png', 'PNG'],
    ['photo.PNG', 'png', 'PNG'],
    ['photo.jpg', 'jpeg', 'JPEG'],
    ['photo.jpeg', 'jpeg', 'JPEG'],
    ['photo.webp', 'webp', 'WebP'],
    ['scene.psd', 'psd', 'PSD'],
    ['cat.png.psd', 'psd', 'PSD']
  ])('writes %s as %s', async (name, format, label) => {
    const handle = { name };
    const ctrl = await makeCtrl(handle);

    await ctrl.doQuickSave();

    expect(exportImageBlob).toHaveBeenCalledTimes(1);
    expect(exportImageBlob.mock.calls[0][1].format).toBe(format);
    expect(psdIo.saveToFileHandle).toHaveBeenCalledWith(handle, expect.anything());
    expect(onSaveSuccess).toHaveBeenCalled();
    expect(showToast.mock.calls[0][0]).toContain(label);
    expect(showToast.mock.calls[0][0]).toContain(name);
    expect(ctrl.open).not.toHaveBeenCalled();
  });

  it.each(['notes.txt', 'noextension', 'archive.tar.gz', ''])(
    'opens the Save dialog and writes nothing for handle "%s"',
    async (name) => {
      const ctrl = await makeCtrl({ name });

      await ctrl.doQuickSave();

      expect(exportImageBlob).not.toHaveBeenCalled();
      expect(psdIo.saveToFileHandle).not.toHaveBeenCalled();
      expect(ctrl.open).toHaveBeenCalledWith('psd');
    }
  );

  it('opens the Save dialog when there is no handle', async () => {
    const ctrl = await makeCtrl(null);
    await ctrl.doQuickSave();
    expect(psdIo.saveToFileHandle).not.toHaveBeenCalled();
    expect(ctrl.open).toHaveBeenCalledWith('psd');
  });

  it('reopens the dialog on the handle format when the write fails', async () => {
    const ctrl = await makeCtrl({ name: 'a.webp' });
    psdIo.saveToFileHandle.mockResolvedValue(false);
    await ctrl.doQuickSave();
    expect(onSaveSuccess).not.toHaveBeenCalled();
    expect(ctrl.open).toHaveBeenCalledWith('webp');
  });

  it('names the real format in the Save As toast and keeps the real handle', async () => {
    const handle = { name: 'out.png' };
    const ctrl = await makeCtrl(null);
    const setFileHandle = vi.fn();
    ctrl.setFileHandle = setFileHandle;
    ctrl.currentSaveFormat = 'png';
    psdIo.saveFileWithPicker.mockResolvedValue({ success: true, fileHandle: handle, fileName: 'out.png' });

    await ctrl.confirmSave();

    expect(setFileHandle).toHaveBeenCalledWith(handle);
    expect(showToast.mock.calls[0][0]).toContain('PNG');
  });
});

describe('quick save over an imported PSD with unsupported content', () => {
  let psdIo;
  let showToast;
  let confirmFn;
  const losses = [{ code: 'groups', label: 'nhóm layer bị làm phẳng', count: 2, names: ['A', 'B'] }];

  async function makeCtrl(handle, answer = true) {
    psdIo = await import('../src/psd-io.js');
    psdIo.saveToFileHandle.mockReset();
    exportImageBlob.mockReset();
    exportImageBlob.mockResolvedValue({ size: 1 });
    psdIo.saveToFileHandle.mockResolvedValue(true);
    showToast = vi.fn();
    confirmFn = vi.fn(() => answer);
    setupDom();
    const lm = { layers: [{}], canvasWidth: 10, canvasHeight: 10 };
    const ctrl = new SaveModalController(lm, () => 'doc', vi.fn(), () => handle, vi.fn(), showToast, vi.fn(), confirmFn);
    ctrl.open = vi.fn();
    return ctrl;
  }

  beforeEach(() => clearImportLosses());

  it('asks in Vietnamese with the losses listed, then overwrites on OK', async () => {
    const handle = { name: 'orig.psd' };
    setImportLosses(handle, losses);
    const ctrl = await makeCtrl(handle, true);

    await ctrl.doQuickSave();

    expect(confirmFn).toHaveBeenCalledTimes(1);
    const message = confirmFn.mock.calls[0][0];
    expect(message).toContain('File PSD gốc có phần chưa được hỗ trợ (2 nhóm layer bị làm phẳng)');
    expect(message).toContain('Lưu đè sẽ làm mất chúng');
    expect(psdIo.saveToFileHandle).toHaveBeenCalledWith(handle, expect.anything());
    expect(ctrl.open).not.toHaveBeenCalled();
  });

  it('opens Save As and writes nothing when the user cancels', async () => {
    const handle = { name: 'orig.psd' };
    setImportLosses(handle, losses);
    const ctrl = await makeCtrl(handle, false);

    await ctrl.doQuickSave();

    expect(exportImageBlob).not.toHaveBeenCalled();
    expect(psdIo.saveToFileHandle).not.toHaveBeenCalled();
    expect(ctrl.open).toHaveBeenCalledWith('psd');
  });

  it('keeps asking after Cancel and stops after the user accepted once', async () => {
    const handle = { name: 'orig.psd' };
    setImportLosses(handle, losses);
    const ctrl = await makeCtrl(handle, false);

    await ctrl.doQuickSave();
    await ctrl.doQuickSave();
    expect(confirmFn).toHaveBeenCalledTimes(2);
    expect(psdIo.saveToFileHandle).not.toHaveBeenCalled();

    confirmFn.mockReturnValue(true);
    await ctrl.doQuickSave();
    await ctrl.doQuickSave();
    await ctrl.doQuickSave();
    expect(confirmFn).toHaveBeenCalledTimes(3);
    expect(psdIo.saveToFileHandle).toHaveBeenCalledTimes(3);
  });

  it('does not ask when the PSD import lost nothing', async () => {
    const handle = { name: 'orig.psd' };
    setImportLosses(handle, []);
    const ctrl = await makeCtrl(handle);

    await ctrl.doQuickSave();

    expect(confirmFn).not.toHaveBeenCalled();
    expect(psdIo.saveToFileHandle).toHaveBeenCalledTimes(1);
  });

  it('does not ask for a handle that did not come from opening the PSD', async () => {
    setImportLosses({ name: 'orig.psd' }, losses);
    const ctrl = await makeCtrl({ name: 'export.png' });

    await ctrl.doQuickSave();

    expect(confirmFn).not.toHaveBeenCalled();
    expect(psdIo.saveToFileHandle).toHaveBeenCalledTimes(1);
  });

  it('does not ask once a new project cleared the losses', async () => {
    const handle = { name: 'orig.psd' };
    setImportLosses(handle, losses);
    clearImportLosses();
    const ctrl = await makeCtrl(handle);

    await ctrl.doQuickSave();

    expect(confirmFn).not.toHaveBeenCalled();
  });
});
