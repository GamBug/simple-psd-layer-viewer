// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';

const importPsd = vi.fn();
vi.mock('../src/psd-io.js', () => ({ importPsd: (...a) => importPsd(...a) }));

import { createFileIntake } from '../src/file-intake.js';
import {
  createDocumentState,
  UNSAVED_CHANGES_MESSAGE,
  clearImportLosses,
  pendingImportLossSummary
} from '../src/document-state.js';
import { LayerManager } from '../src/layer-manager.js';
import { layerStructureSignature } from '../src/document-state.js';

function setup({ dirty = false, pickerHost, confirmAnswer = true, fetchFn } = {}) {
  const docState = createDocumentState();
  if (dirty) docState.markDirty();
  const confirmFn = vi.fn(() => confirmAnswer);
  const alertFn = vi.fn();
  const showToast = vi.fn();
  const resetProjectState = vi.fn(() => docState.markClean());
  const intake = createFileIntake({
    layerManager: { clearAll: vi.fn(), setCanvasSize: vi.fn(), addLayer: vi.fn(() => 1), selectLayer: vi.fn(), layers: [] },
    inpaint: { isActive: false, selection: null },
    docState,
    showToast,
    resetProjectState,
    updateInpaintPanel: vi.fn(),
    updateInpaintHistory: vi.fn(),
    confirmFn,
    alertFn,
    pickerHost,
    ...(fetchFn ? { fetchFn } : {})
  });
  return { docState, confirmFn, alertFn, showToast, resetProjectState, intake };
}

const psdFile = (name = 'a.psd') => new File([new Uint8Array(4)], name);

function pickerHostFor(file, handleName = 'a.psd') {
  const handle = { name: handleName, getFile: vi.fn(async () => file) };
  return { handle, host: { showOpenFilePicker: vi.fn(async () => [handle]) } };
}

beforeEach(() => {
  clearImportLosses();
  importPsd.mockReset();
  importPsd.mockResolvedValue(undefined);
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
});

describe('replacing the project asks only when there are unsaved changes', () => {
  it('opens a PSD from the file input without asking when clean', async () => {
    const t = setup();
    expect(await t.intake.openPsdFromInput(psdFile())).toBe(true);
    expect(t.confirmFn).not.toHaveBeenCalled();
    expect(importPsd).toHaveBeenCalledTimes(1);
  });

  it('asks with the Vietnamese message when dirty and imports on confirm', async () => {
    const t = setup({ dirty: true });
    expect(await t.intake.openPsdFromInput(psdFile())).toBe(true);
    expect(t.confirmFn).toHaveBeenCalledWith(UNSAVED_CHANGES_MESSAGE);
    expect(importPsd).toHaveBeenCalledTimes(1);
    expect(t.docState.isDirty()).toBe(false);
  });

  it('keeps everything untouched when the user cancels a PSD open', async () => {
    const t = setup({ dirty: true, confirmAnswer: false });
    t.docState.fileName = 'keep';
    expect(await t.intake.openPsdFromInput(psdFile())).toBe(false);
    expect(importPsd).not.toHaveBeenCalled();
    expect(t.resetProjectState).not.toHaveBeenCalled();
    expect(t.docState.fileName).toBe('keep');
    expect(t.docState.isDirty()).toBe(true);
  });

  it('cancelling the image open (Ctrl+N) loads nothing', () => {
    const t = setup({ dirty: true, confirmAnswer: false });
    expect(t.intake.openImageAsProject(new File(['x'], 'p.png', { type: 'image/png' }))).toBe(false);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(t.docState.isDirty()).toBe(true);
  });

  it('confirming the image open starts loading it', () => {
    const t = setup({ dirty: true });
    expect(t.intake.openImageAsProject(new File(['x'], 'p.png', { type: 'image/png' }))).toBe(true);
    expect(t.confirmFn).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  });

  it('opens an image without asking when clean', () => {
    const t = setup();
    t.intake.openImageAsProject(new File(['x'], 'p.png', { type: 'image/png' }));
    expect(t.confirmFn).not.toHaveBeenCalled();
  });
});

describe('dropping a file on the canvas', () => {
  function drop(t, file) {
    const area = document.createElement('div');
    t.intake.attachDropHandlers(area);
    const e = new Event('drop', { cancelable: true });
    e.dataTransfer = { files: [file], items: [] };
    area.dispatchEvent(e);
    // Let the async handler finish.
    return new Promise((r) => setTimeout(r, 0));
  }

  it('does nothing when the user cancels a dropped PSD', async () => {
    const t = setup({ dirty: true, confirmAnswer: false });
    await drop(t, psdFile());
    expect(t.confirmFn).toHaveBeenCalledWith(UNSAVED_CHANGES_MESSAGE);
    expect(importPsd).not.toHaveBeenCalled();
    expect(t.resetProjectState).not.toHaveBeenCalled();
  });

  it('does nothing when the user cancels a dropped image', async () => {
    const t = setup({ dirty: true, confirmAnswer: false });
    await drop(t, new File(['x'], 'p.png', { type: 'image/png' }));
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('imports a dropped PSD after confirmation', async () => {
    const t = setup({ dirty: true });
    await drop(t, psdFile('d.psd'));
    expect(importPsd).toHaveBeenCalledTimes(1);
    expect(t.docState.fileName).toBe('d.psd');
  });

  it('does not ask for unsupported files', async () => {
    const t = setup({ dirty: true, confirmAnswer: false });
    await drop(t, new File(['x'], 'notes.txt', { type: 'text/plain' }));
    expect(t.confirmFn).not.toHaveBeenCalled();
  });
});

describe('opening a PSD through the picker', () => {
  it('shows the real import error and does not reopen the picker', async () => {
    const { host } = pickerHostFor(psdFile('big.psd'));
    const t = setup({ pickerHost: host });
    const fallback = vi.fn();
    importPsd.mockRejectedValue(new Error('PSD quá lớn: vượt ngân sách bộ nhớ'));

    expect(await t.intake.openPsdWithPicker(fallback)).toBe(false);

    expect(t.alertFn).toHaveBeenCalledTimes(1);
    expect(t.alertFn.mock.calls[0][0]).toContain('PSD quá lớn: vượt ngân sách bộ nhớ');
    expect(fallback).not.toHaveBeenCalled();
    expect(t.resetProjectState).not.toHaveBeenCalled();
    expect(t.docState.fileHandle).toBeNull();
  });

  it('stores the handle and name on success', async () => {
    const { host, handle } = pickerHostFor(psdFile('ok.psd'));
    const t = setup({ pickerHost: host });
    const fallback = vi.fn();
    expect(await t.intake.openPsdWithPicker(fallback)).toBe(true);
    expect(t.docState.fileHandle).toBe(handle);
    expect(t.docState.fileName).toBe('ok.psd');
    expect(fallback).not.toHaveBeenCalled();
  });

  it('does not ask before the picker and does not import when the user cancels the confirm', async () => {
    const { host } = pickerHostFor(psdFile());
    const t = setup({ pickerHost: host, dirty: true, confirmAnswer: false });
    expect(await t.intake.openPsdWithPicker(vi.fn())).toBe(false);
    expect(host.showOpenFilePicker).toHaveBeenCalledTimes(1);
    expect(importPsd).not.toHaveBeenCalled();
  });

  it('stays silent when the picker is dismissed', async () => {
    const host = { showOpenFilePicker: vi.fn().mockRejectedValue(Object.assign(new Error('x'), { name: 'AbortError' })) };
    const t = setup({ pickerHost: host });
    const fallback = vi.fn();
    expect(await t.intake.openPsdWithPicker(fallback)).toBe(false);
    expect(fallback).not.toHaveBeenCalled();
    expect(t.alertFn).not.toHaveBeenCalled();
  });

  it('falls back to the file input only when the picker itself fails', async () => {
    const host = { showOpenFilePicker: vi.fn().mockRejectedValue(new Error('SecurityError')) };
    const t = setup({ pickerHost: host });
    const fallback = vi.fn();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await t.intake.openPsdWithPicker(fallback);
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it('falls back to the file input when the API is missing', async () => {
    const t = setup({ pickerHost: {} });
    const fallback = vi.fn();
    await t.intake.openPsdWithPicker(fallback);
    expect(fallback).toHaveBeenCalledTimes(1);
  });
});

describe('selection-only layer manager changes', () => {
  function layerManagerWithTwoLayers() {
    const lm = new LayerManager();
    lm.setCanvasSize(8, 8);
    lm.addTransparentLayer('A');
    lm.addTransparentLayer('B');
    return lm;
  }

  it('keep the structure signature stable while real edits change it', () => {
    const lm = layerManagerWithTwoLayers();
    const base = layerStructureSignature(lm);

    lm.selectLayer(lm.layers[0].id);
    lm.addMask(lm.layers[0].id);
    const withMask = layerStructureSignature(lm);
    expect(withMask).not.toBe(base);

    lm.setEditTarget('layer');
    lm.toggleMaskView(lm.layers[0].id);
    lm.selectLayer(lm.layers[1].id);
    expect(layerStructureSignature(lm)).toBe(withMask);

    lm.toggleVisibility(lm.layers[1].id);
    expect(layerStructureSignature(lm)).not.toBe(withMask);
  });
});

describe('opening a PSD that lost content', () => {
  const losses = [{ code: 'groups', label: 'nhóm layer bị làm phẳng', count: 3, names: ['G'] }];

  it('toasts a short warning, and records the losses against the handle', async () => {
    const { host, handle } = pickerHostFor(psdFile('g.psd'), 'g.psd');
    const t = setup({ pickerHost: host });
    importPsd.mockResolvedValue({ layers: [], losses });

    expect(await t.intake.openPsdWithPicker(vi.fn())).toBe(true);

    const warning = t.showToast.mock.calls.find(([, type]) => type === 'warning');
    expect(warning[0]).toBe('Đã mở PSD, một số thành phần chưa được hỗ trợ: 3 nhóm layer bị làm phẳng');
    expect(pendingImportLossSummary(handle)).toContain('nhóm layer');
  });

  it('shows no warning when nothing was lost', async () => {
    const { host, handle } = pickerHostFor(psdFile());
    const t = setup({ pickerHost: host });
    importPsd.mockResolvedValue({ layers: [], losses: [] });

    await t.intake.openPsdWithPicker(vi.fn());

    expect(t.showToast.mock.calls.some(([, type]) => type === 'warning')).toBe(false);
    expect(pendingImportLossSummary(handle)).toBe('');
  });

  it('forgets the losses when the project is replaced by an image', async () => {
    const { host, handle } = pickerHostFor(psdFile());
    const t = setup({ pickerHost: host });
    importPsd.mockResolvedValue({ layers: [], losses });
    await t.intake.openPsdWithPicker(vi.fn());
    expect(pendingImportLossSummary(handle)).not.toBe('');

    const canvas = document.createElement('canvas');
    canvas.width = 2;
    canvas.height = 2;
    t.intake.createNewProjectFromImage(canvas, 'x.png');

    expect(pendingImportLossSummary(handle)).toBe('');
  });

  it('keeps nothing when the import fails', async () => {
    const { host, handle } = pickerHostFor(psdFile());
    const t = setup({ pickerHost: host });
    importPsd.mockRejectedValue(new Error('boom'));
    await t.intake.openPsdWithPicker(vi.fn());
    expect(pendingImportLossSummary(handle)).toBe('');
  });
});

describe('opening a PSD passed by the Ubuntu launcher (?open=)', () => {
  const okResponse = (name) => ({
    ok: true,
    status: 200,
    headers: { get: (h) => (h === 'x-filename' ? encodeURIComponent(name) : null) },
    blob: async () => new Blob([new Uint8Array(4)], { type: 'image/vnd.adobe.photoshop' })
  });

  it('does nothing without an open parameter', async () => {
    const fetchFn = vi.fn();
    const t = setup({ fetchFn });
    expect(await t.intake.openPsdFromUrlSearch('?other=1')).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('fetches /__open__/<token> and keeps the original file name', async () => {
    const fetchFn = vi.fn(async () => okResponse('ảnh gốc.psd'));
    const t = setup({ fetchFn });
    expect(await t.intake.openPsdFromUrlSearch('?open=tok123_-')).toBe(true);
    expect(fetchFn).toHaveBeenCalledWith('/__open__/tok123_-');
    expect(importPsd.mock.calls[0][0].name).toBe('ảnh gốc.psd');
  });

  it('reports an error and imports nothing when the fetch fails', async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 404, headers: { get: () => null } }));
    const t = setup({ fetchFn });
    expect(await t.intake.openPsdFromUrlSearch('?open=missing')).toBe(false);
    expect(t.alertFn).toHaveBeenCalledTimes(1);
    expect(importPsd).not.toHaveBeenCalled();
  });

  it('rejects a token with path traversal before fetching', async () => {
    const fetchFn = vi.fn();
    const t = setup({ fetchFn });
    expect(await t.intake.openPsdFromUrlSearch('?open=..%2F..%2Fetc%2Fpasswd')).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
