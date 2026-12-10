import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ShortcutController } from '../src/shortcuts.js';

describe('ShortcutController undo shortcuts', () => {
  let undo;
  let redo;
  let deselect;

  beforeEach(() => {
    document.body.innerHTML = '<input id="brush-size" type="range"><input id="text" type="text">';
    document.body.dataset.activeApp = 'psd';
    undo = vi.fn();
    redo = vi.fn();
    deselect = vi.fn();

    new ShortcutController({
      doQuickSave: vi.fn(),
      openSaveModal: vi.fn(),
      doQuickExportPng: vi.fn(),
      openPsdFile: vi.fn(),
      openResizeApp: vi.fn(),
      triggerImageInput: vi.fn(),
      addTransparentLayer: vi.fn(),
      deleteSelectedLayer: vi.fn(),
      selectTool: vi.fn(),
      undo,
      redo,
      adjustBrushSize: vi.fn(),
      deselect,
      resetZoom: vi.fn()
    });
  });

  it('runs deselect when Escape is pressed outside text fields', () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

    expect(deselect).toHaveBeenCalledOnce();
  });

  it('leaves Escape alone inside text fields', () => {
    document.getElementById('text').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

    expect(deselect).not.toHaveBeenCalled();
  });

  it('does not run deselect for Ctrl+Escape', () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', ctrlKey: true, bubbles: true, cancelable: true }));

    expect(deselect).not.toHaveBeenCalled();
  });

  it('runs undo when a range control has focus', () => {
    const event = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
    document.getElementById('brush-size').dispatchEvent(event);

    expect(undo).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves native text-field undo behavior alone', () => {
    const event = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
    document.getElementById('text').dispatchEvent(event);

    expect(undo).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('supports redo with Ctrl+Shift+Z', () => {
    const event = new KeyboardEvent('keydown', { key: 'Z', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);

    expect(redo).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(true);
  });

  it('does not run PSD shortcuts while the Resize app is active', () => {
    document.body.dataset.activeApp = 'resize';
    const event = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);

    expect(undo).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});

describe('ShortcutController inpaint placement keys', () => {
  function setup({ pending }) {
    document.body.innerHTML = '<input id="text" type="text"><button id="btn-cancel">Hủy</button>' +
      '<a id="link" href="#x">link</a><span id="fake-btn" role="button" tabindex="0">b</span>' +
      '<details><summary id="sum">s</summary></details>';
    document.body.dataset.activeApp = 'psd';
    const deselect = vi.fn();
    const confirmPlacement = vi.fn(() => pending);
    const cancelPlacement = vi.fn(() => pending);
    new ShortcutController({
      doQuickSave: vi.fn(), openSaveModal: vi.fn(), doQuickExportPng: vi.fn(), openPsdFile: vi.fn(),
      openResizeApp: vi.fn(), triggerImageInput: vi.fn(), addTransparentLayer: vi.fn(),
      deleteSelectedLayer: vi.fn(), selectTool: vi.fn(), undo: vi.fn(), redo: vi.fn(),
      adjustBrushSize: vi.fn(), deselect, resetZoom: vi.fn(), confirmPlacement, cancelPlacement
    });
    return { deselect, confirmPlacement, cancelPlacement };
  }

  const press = (key) => {
    const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    document.body.dispatchEvent(ev);
    return ev;
  };

  it('Enter applies a pending placement and swallows the key', () => {
    const { confirmPlacement } = setup({ pending: true });
    const ev = press('Enter');
    expect(confirmPlacement).toHaveBeenCalledOnce();
    expect(ev.defaultPrevented).toBe(true);
  });

  it.each(['btn-cancel', 'link', 'fake-btn', 'sum'])(
    'Enter on the focused interactive control #%s activates it instead of applying the placement',
    (id) => {
      const { confirmPlacement } = setup({ pending: true });
      const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      document.getElementById(id).dispatchEvent(ev);
      expect(confirmPlacement).not.toHaveBeenCalled();
      expect(ev.defaultPrevented).toBe(false);
    }
  );

  it('Enter still applies when focus is on a non-interactive element or the document', () => {
    const { confirmPlacement } = setup({ pending: true });
    const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    document.getElementById('text').parentElement.dispatchEvent(ev);
    expect(confirmPlacement).toHaveBeenCalledOnce();
    expect(ev.defaultPrevented).toBe(true);
  });

  it('Escape on a focused button still cancels the pending preview', () => {
    const { cancelPlacement } = setup({ pending: true });
    document.getElementById('btn-cancel').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(cancelPlacement).toHaveBeenCalledOnce();
  });

  it('Enter without a pending placement is left alone', () => {
    const { confirmPlacement } = setup({ pending: false });
    press('Enter');
    // Listeners from earlier controllers stay on document, so only this handler's call is asserted.
    expect(confirmPlacement).toHaveBeenCalledOnce();
    expect(confirmPlacement).toHaveReturnedWith(false);
  });

  it('Escape cancels only the pending preview and keeps the selection', () => {
    const { cancelPlacement, deselect } = setup({ pending: true });
    press('Escape');
    expect(cancelPlacement).toHaveBeenCalledOnce();
    expect(deselect).not.toHaveBeenCalled();
  });

  it('Escape with nothing pending clears the selection', () => {
    const { cancelPlacement, deselect } = setup({ pending: false });
    press('Escape');
    expect(cancelPlacement).toHaveBeenCalledOnce();
    expect(deselect).toHaveBeenCalledOnce();
  });
});
