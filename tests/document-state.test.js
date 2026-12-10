import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  createDocumentState,
  attachBeforeUnloadGuard,
  confirmDiscardChanges,
  layerStructureSignature,
  UNSAVED_CHANGES_MESSAGE,
  describeImportLosses,
  setImportLosses,
  clearImportLosses,
  pendingImportLossSummary,
  acknowledgeImportLosses,
  overwriteLossMessage,
  importLossToastMessage
} from '../src/document-state.js';

describe('createDocumentState', () => {
  it('starts clean with default name and no handle', () => {
    const s = createDocumentState();
    expect(s.isDirty()).toBe(false);
    expect(s.fileName).toBe('document');
    expect(s.fileHandle).toBeNull();
  });

  it('toggles the dirty flag', () => {
    const s = createDocumentState();
    s.markDirty();
    expect(s.isDirty()).toBe(true);
    s.markClean();
    expect(s.isDirty()).toBe(false);
  });
});

describe('attachBeforeUnloadGuard', () => {
  function fire(win) {
    const e = new Event('beforeunload', { cancelable: true });
    win.dispatchEvent(e);
    return e;
  }

  it('blocks unload only while dirty', () => {
    const s = createDocumentState();
    const win = new EventTarget();
    attachBeforeUnloadGuard(s, win);

    expect(fire(win).defaultPrevented).toBe(false);
    s.markDirty();
    const e = fire(win);
    expect(e.defaultPrevented).toBe(true);
  });

  it('returns a detach function', () => {
    const s = createDocumentState();
    s.markDirty();
    const win = new EventTarget();
    const detach = attachBeforeUnloadGuard(s, win);
    detach();
    expect(fire(win).defaultPrevented).toBe(false);
  });
});

describe('confirmDiscardChanges', () => {
  it('does not prompt for a clean document', () => {
    const s = createDocumentState();
    const confirmFn = vi.fn();
    expect(confirmDiscardChanges(s, confirmFn)).toBe(true);
    expect(confirmFn).not.toHaveBeenCalled();
  });

  it('prompts with the Vietnamese message when dirty and follows the answer', () => {
    const s = createDocumentState();
    s.markDirty();
    const confirmFn = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    expect(confirmDiscardChanges(s, confirmFn)).toBe(false);
    expect(confirmFn).toHaveBeenCalledWith(UNSAVED_CHANGES_MESSAGE);
    expect(UNSAVED_CHANGES_MESSAGE).toBe('Dự án có thay đổi chưa lưu. Tiếp tục sẽ mất thay đổi này. Tiếp tục?');
    expect(confirmDiscardChanges(s, confirmFn)).toBe(true);
  });
});

describe('layerStructureSignature', () => {
  const mk = () => ({
    canvasWidth: 10,
    canvasHeight: 10,
    selectedLayerId: 'a',
    editTarget: 'layer',
    layers: [
      { id: 'a', name: 'A', visible: true, opacity: 1, blendMode: 'source-over', alphaLock: false, canvas: { width: 10, height: 10 }, mask: null },
      { id: 'b', name: 'B', visible: true, opacity: 1, blendMode: 'source-over', alphaLock: false, canvas: { width: 10, height: 10 }, mask: { enabled: true, linked: true } }
    ]
  });

  it('ignores selection, edit target and mask view', () => {
    const lm = mk();
    const before = layerStructureSignature(lm);
    lm.selectedLayerId = 'b';
    lm.editTarget = 'mask';
    lm.maskViewLayerId = 'b';
    expect(layerStructureSignature(lm)).toBe(before);
  });

  it.each([
    ['rename', (lm) => { lm.layers[0].name = 'X'; }],
    ['visibility', (lm) => { lm.layers[0].visible = false; }],
    ['opacity', (lm) => { lm.layers[0].opacity = 0.5; }],
    ['blend', (lm) => { lm.layers[0].blendMode = 'multiply'; }],
    ['alpha lock', (lm) => { lm.layers[0].alphaLock = true; }],
    ['mask toggle', (lm) => { lm.layers[1].mask.enabled = false; }],
    ['mask removal', (lm) => { lm.layers[1].mask = null; }],
    ['reorder', (lm) => { lm.layers.reverse(); }],
    ['delete', (lm) => { lm.layers.pop(); }],
    ['canvas size', (lm) => { lm.canvasWidth = 20; }]
  ])('changes on %s', (_n, mutate) => {
    const lm = mk();
    const before = layerStructureSignature(lm);
    mutate(lm);
    expect(layerStructureSignature(lm)).not.toBe(before);
  });
});

describe('import losses', () => {
  const groups = { code: 'groups', label: 'nhóm layer bị làm phẳng', count: 2, names: ['A', 'B'] };
  const blend = { code: 'blendMode', label: 'layer có blend mode lạ', count: 2, names: ['linear dodge', 'vivid light'] };
  const handle = { name: 'a.psd' };

  beforeEach(() => clearImportLosses());

  it('describes losses with counts and names, and nothing when empty', () => {
    expect(describeImportLosses([])).toBe('');
    expect(describeImportLosses(undefined)).toBe('');
    expect(describeImportLosses([groups, blend]))
      .toBe('2 nhóm layer bị làm phẳng; 2 layer có blend mode lạ (linear dodge, vivid light)');
    expect(describeImportLosses([groups, blend], { withNames: false }))
      .toBe('2 nhóm layer bị làm phẳng; 2 layer có blend mode lạ');
  });

  it('shortens long lists of items and names', () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ code: `c${i}`, label: 'x', count: 1, names: [] }));
    expect(describeImportLosses(many).endsWith('; …')).toBe(true);
    const names = { code: 'adjustment', label: 'y', count: 5, names: ['1', '2', '3', '4', '5'] };
    expect(describeImportLosses([names])).toBe('5 y (1, 2, 3, …)');
  });

  it('warns only for the handle the PSD was opened from, until acknowledged', () => {
    setImportLosses(handle, [groups]);
    expect(pendingImportLossSummary(handle)).toContain('nhóm layer');
    expect(pendingImportLossSummary({ name: 'other.psd' })).toBe('');
    expect(pendingImportLossSummary(null)).toBe('');

    acknowledgeImportLosses({ name: 'other.psd' });
    expect(pendingImportLossSummary(handle)).not.toBe('');

    acknowledgeImportLosses(handle);
    expect(pendingImportLossSummary(handle)).toBe('');
  });

  it('records nothing for empty losses and forgets on clear', () => {
    setImportLosses(handle, []);
    expect(pendingImportLossSummary(handle)).toBe('');
    setImportLosses(handle, [groups]);
    clearImportLosses();
    expect(pendingImportLossSummary(handle)).toBe('');
  });

  it('a new PSD open replaces the acknowledgement', () => {
    setImportLosses(handle, [groups]);
    acknowledgeImportLosses(handle);
    setImportLosses(handle, [groups]);
    expect(pendingImportLossSummary(handle)).not.toBe('');
  });

  it('builds the Vietnamese prompt and toast', () => {
    expect(overwriteLossMessage('X')).toContain('File PSD gốc có phần chưa được hỗ trợ (X). Lưu đè sẽ làm mất chúng.');
    expect(overwriteLossMessage('X')).toContain('Hủy để mở hộp thoại Lưu thành bản mới');
    expect(importLossToastMessage('X')).toBe('Đã mở PSD, một số thành phần chưa được hỗ trợ: X');
  });
});
