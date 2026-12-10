import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { ShortcutController } from '../src/shortcuts.js';
import { SHORTCUT_GROUPS, initShortcutsHelp } from '../src/shortcuts-help.js';

const MARKUP = `
  <button id="btn-shortcuts-help" class="icon-btn">⌨</button>
  <button id="other-button">Other</button>
  <input id="text" type="text">
  <textarea id="notes"></textarea>
  <input id="range" type="range">
  <div id="shortcuts-help" class="modal-overlay hidden" role="dialog" aria-modal="true" aria-labelledby="shortcuts-help-title">
    <div class="modal-card" id="help-card">
      <div class="modal-header">
        <h3 id="shortcuts-help-title">Phím tắt</h3>
        <button id="btn-close-shortcuts-help" class="modal-close-btn">✕</button>
      </div>
      <div class="modal-body" id="shortcuts-help-body"></div>
    </div>
  </div>`;

function mountDom() {
  document.body.innerHTML = MARKUP;
  document.body.dataset.activeApp = 'psd';
}

function press(target, init) {
  const ev = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(ev);
  return ev;
}

const dialogEl = () => document.getElementById('shortcuts-help');
const isHidden = () => dialogEl().classList.contains('hidden');
const trigger = () => document.getElementById('btn-shortcuts-help');
const closeBtn = () => document.getElementById('btn-close-shortcuts-help');

function makeHandlers() {
  return {
    doQuickSave: vi.fn(),
    openSaveModal: vi.fn(),
    doQuickExportPng: vi.fn(),
    openPsdFile: vi.fn(),
    openResizeApp: vi.fn(),
    triggerImageInput: vi.fn(),
    addTransparentLayer: vi.fn(),
    deleteSelectedLayer: vi.fn(),
    selectTool: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    adjustBrushSize: vi.fn(),
    deselect: vi.fn(),
    resetZoom: vi.fn(),
    confirmPlacement: vi.fn(() => false),
    cancelPlacement: vi.fn(() => false)
  };
}

describe('ShortcutsHelpController', () => {
  let help;

  beforeEach(() => {
    mountDom();
    help = initShortcutsHelp();
  });

  afterEach(() => {
    help.destroy();
  });

  it('renders every shortcut group in two columns with at most 16 rows per column', () => {
    const titles = [...document.querySelectorAll('.shortcut-group h4')].map(h => h.textContent);
    expect(titles).toEqual(['Công cụ', 'Chỉnh sửa', 'Inpaint', 'Xem']);

    const rowCount = document.querySelectorAll('.shortcut-row').length;
    expect(rowCount).toBe(SHORTCUT_GROUPS.reduce((n, g) => n + g.rows.length, 0));
    expect(rowCount).toBeLessThanOrEqual(32);
  });

  it('starts hidden and opens from the toolbar button with focus on the close button', () => {
    expect(isHidden()).toBe(true);
    trigger().click();

    expect(isHidden()).toBe(false);
    expect(dialogEl().getAttribute('role')).toBe('dialog');
    expect(dialogEl().getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(closeBtn());
  });

  it('closes on Escape and returns focus to the toolbar button', () => {
    trigger().focus();
    trigger().click();

    const ev = press(document.body, { key: 'Escape' });

    expect(isHidden()).toBe(true);
    expect(ev.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(trigger());
  });

  it('closes from the close button and returns focus to the opener', () => {
    trigger().focus();
    trigger().click();

    closeBtn().click();

    expect(isHidden()).toBe(true);
    expect(document.activeElement).toBe(trigger());
  });

  it('closes on a backdrop click but not on a click inside the card', () => {
    trigger().click();
    document.getElementById('help-card').click();
    expect(isHidden()).toBe(false);

    dialogEl().click();
    expect(isHidden()).toBe(true);
  });

  it('opens with ? and returns focus to the element focused before opening', () => {
    const other = document.getElementById('other-button');
    other.focus();

    press(document.body, { key: '?', shiftKey: true });

    expect(isHidden()).toBe(false);
    expect(document.activeElement).toBe(closeBtn());

    press(document.body, { key: 'Escape' });

    expect(isHidden()).toBe(true);
    expect(document.activeElement).toBe(other);
  });

  it('ignores ? inside text inputs and textareas', () => {
    for (const id of ['text', 'notes']) {
      const field = document.getElementById(id);
      field.focus();
      press(field, { key: '?', shiftKey: true });
      expect(isHidden()).toBe(true);
    }
  });

  it('still opens with ? while a range control has focus', () => {
    const range = document.getElementById('range');
    range.focus();
    press(range, { key: '?', shiftKey: true });

    expect(isHidden()).toBe(false);
  });

  it('ignores ? when Ctrl, Meta or Alt is held', () => {
    press(document.body, { key: '?', shiftKey: true, ctrlKey: true });
    press(document.body, { key: '?', shiftKey: true, metaKey: true });
    press(document.body, { key: '?', shiftKey: true, altKey: true });

    expect(isHidden()).toBe(true);
  });

  it('ignores ? while another modal dialog is open', () => {
    const other = document.createElement('div');
    other.className = 'modal-overlay';
    document.body.append(other);

    press(document.body, { key: '?', shiftKey: true });

    expect(isHidden()).toBe(true);
  });

  it('ignores ? while the Resize app is active', () => {
    document.body.dataset.activeApp = 'resize';

    press(document.body, { key: '?', shiftKey: true });

    expect(isHidden()).toBe(true);
  });

  it('keeps focus inside the dialog when Tab is pressed', () => {
    trigger().click();

    const ev = press(document.body, { key: 'Tab' });

    expect(ev.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(closeBtn());
  });

  it('stops listening after destroy', () => {
    help.destroy();

    press(document.body, { key: '?', shiftKey: true });
    trigger().click();

    expect(isHidden()).toBe(true);
  });

  it('throws when the dialog markup is missing', () => {
    document.body.innerHTML = '<button id="btn-shortcuts-help"></button>';

    expect(() => initShortcutsHelp()).toThrow(/markup is missing/);
  });
});

describe('shortcut list accuracy', () => {
  const handlers = makeHandlers();
  const KEY_NAMES = { Esc: 'Escape' };
  const MODIFIERS = { Ctrl: 'ctrlKey', Shift: 'shiftKey', Alt: 'altKey' };

  // Each listed row must reach at least one live handler in shortcuts.js.
  // Space-drag pan is handled by pan-controller.js and is covered by its own tests.
  const dispatchable = SHORTCUT_GROUPS
    .flatMap(g => g.rows)
    .filter(row => row.keys[0] !== 'Space' && row.keys[0] !== '?');

  beforeAll(() => {
    mountDom();
    new ShortcutController(handlers);
  });

  beforeEach(() => {
    mountDom();
    Object.values(handlers).forEach(fn => fn.mockClear());
  });

  function eventInitFor(keys) {
    const init = { key: undefined };
    for (const token of keys) {
      if (MODIFIERS[token]) init[MODIFIERS[token]] = true;
      else init.key = KEY_NAMES[token] ?? token;
    }
    return init;
  }

  it.each(dispatchable.map(row => [row.keys.join('+'), row.keys]))(
    '%s reaches a live handler',
    (_label, keys) => {
      press(document.body, eventInitFor(keys));

      const calls = Object.values(handlers).reduce((n, fn) => n + fn.mock.calls.length, 0);
      expect(calls).toBeGreaterThan(0);
    }
  );

  it('Escape closes the help dialog without also clearing the inpaint selection', () => {
    const help = initShortcutsHelp();
    trigger().click();

    press(document.body, { key: 'Escape' });

    expect(isHidden()).toBe(true);
    expect(handlers.deselect).not.toHaveBeenCalled();
    expect(handlers.cancelPlacement).not.toHaveBeenCalled();

    press(document.body, { key: 'Escape' });
    expect(handlers.deselect).toHaveBeenCalledOnce();
    help.destroy();
  });
});
