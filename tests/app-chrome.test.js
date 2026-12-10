import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { initAppChrome } from '../src/app-chrome.js';

const MARKUP = `
  <nav id="suite-nav">
    <div class="menu-wrap" data-menu-wrap>
      <button id="btn-file-menu" data-menu-button aria-haspopup="menu" aria-expanded="false">File</button>
      <div class="menu" data-menu role="menu" hidden>
        <button id="btn-open" role="menuitem"><span>Mở file PSD…</span></button>
        <button id="btn-save" role="menuitem" disabled><span>Lưu</span></button>
      </div>
    </div>
    <button id="btn-undo" disabled>Undo</button>
    <button id="btn-redo" disabled>Redo</button>
    <div class="menu-wrap" data-menu-wrap>
      <button id="btn-export-menu" data-menu-button aria-haspopup="menu" aria-expanded="false" disabled>Xuất</button>
      <div class="menu menu-right" data-menu role="menu" hidden>
        <button id="btn-quick-export" role="menuitem" disabled><span>Xuất PNG nhanh</span></button>
      </div>
    </div>
  </nav>
  <div id="app" class="no-doc">
    <nav id="tool-rail"><button class="tool-btn" disabled>Move</button></nav>
    <section id="canvas-area">
      <button id="btn-choose-file">Chọn file</button>
      <input type="file" id="any-file-input" hidden>
    </section>
    <aside id="side-panels">
      <div id="layers-list"></div>
      <button id="btn-add-layer" disabled>Thêm layer</button>
      <button id="btn-delete-layer" disabled>Xóa</button>
      <button id="btn-paste-inpaint">Dán ảnh</button>
    </aside>
  </div>`;

const menuOf = (btnId) => document.getElementById(btnId).closest('[data-menu-wrap]').querySelector('[data-menu]');
const isOpen = (btnId) => !menuOf(btnId).hidden;

describe('initAppChrome menus', () => {
  let chrome;
  beforeEach(() => {
    document.body.innerHTML = MARKUP;
    chrome = initAppChrome(document);
  });
  afterEach(() => chrome.destroy());

  it('toggles a menu and reports aria-expanded', () => {
    const fileBtn = document.getElementById('btn-file-menu');
    fileBtn.click();
    expect(isOpen('btn-file-menu')).toBe(true);
    expect(fileBtn.getAttribute('aria-expanded')).toBe('true');

    fileBtn.click();
    expect(isOpen('btn-file-menu')).toBe(false);
    expect(fileBtn.getAttribute('aria-expanded')).toBe('false');
  });

  it('closes the other menu when one opens', async () => {
    document.getElementById('layers-list').innerHTML = '<div class="layer-item">L</div>';
    await new Promise((resolve) => setTimeout(resolve, 0));
    document.getElementById('btn-file-menu').click();
    document.getElementById('btn-export-menu').click();
    expect(isOpen('btn-file-menu')).toBe(false);
    expect(isOpen('btn-export-menu')).toBe(true);
  });

  it('closes on an outside click and on choosing an item', () => {
    const fileBtn = document.getElementById('btn-file-menu');
    fileBtn.click();
    document.body.click();
    expect(isOpen('btn-file-menu')).toBe(false);

    fileBtn.click();
    document.getElementById('btn-open').click();
    expect(isOpen('btn-file-menu')).toBe(false);
  });

  it('Escape inside a menu closes it and returns focus to the menu button', () => {
    const fileBtn = document.getElementById('btn-file-menu');
    fileBtn.click();
    const item = document.getElementById('btn-open');
    item.focus();
    item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(isOpen('btn-file-menu')).toBe(false);
    expect(document.activeElement).toBe(fileBtn);
  });
});

describe('initAppChrome empty state', () => {
  let chrome;
  beforeEach(() => {
    document.body.innerHTML = MARKUP;
    chrome = initAppChrome(document);
  });
  afterEach(() => chrome.destroy());

  it('disables document-dependent controls while the layer list is empty', () => {
    expect(document.getElementById('app').classList.contains('no-doc')).toBe(true);
    expect(document.getElementById('canvas-area').classList.contains('has-doc')).toBe(false);
    expect(document.getElementById('btn-save').disabled).toBe(true);
    expect(document.getElementById('btn-export-menu').disabled).toBe(true);
    expect(document.getElementById('btn-undo').disabled).toBe(true);
    expect(document.querySelector('.tool-btn').disabled).toBe(true);
    expect(document.getElementById('btn-paste-inpaint').disabled).toBe(true);
  });

  it('enables them again once a layer appears, without force-enabling inpaint flow buttons', async () => {
    const list = document.getElementById('layers-list');
    list.innerHTML = '<div class="layer-item">Layer 1</div>';
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.getElementById('app').classList.contains('no-doc')).toBe(false);
    expect(document.getElementById('canvas-area').classList.contains('has-doc')).toBe(true);
    expect(document.getElementById('btn-save').disabled).toBe(false);
    expect(document.getElementById('btn-export-menu').disabled).toBe(false);
    expect(document.querySelector('.tool-btn').disabled).toBe(false);
    // The inpaint panel enables its own flow buttons when a selection exists.
    expect(document.getElementById('btn-paste-inpaint').disabled).toBe(true);
  });

  it('disables everything again when the last layer is removed', async () => {
    const list = document.getElementById('layers-list');
    list.innerHTML = '<div class="layer-item">Layer 1</div>';
    await new Promise((resolve) => setTimeout(resolve, 0));
    list.innerHTML = '';
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.getElementById('btn-save').disabled).toBe(true);
    expect(document.querySelector('.tool-btn').disabled).toBe(true);
  });

  it('the choose-file button opens the unified file input', () => {
    const input = document.getElementById('any-file-input');
    const clickSpy = vi.spyOn(input, 'click');
    document.getElementById('btn-choose-file').click();
    expect(clickSpy).toHaveBeenCalledOnce();
  });

  it('undo/redo buttons fire the keyboard shortcuts', async () => {
    // Disabled in the empty state; with a document they become clickable.
    document.getElementById('layers-list').innerHTML = '<div class="layer-item">L</div>';
    await new Promise((resolve) => setTimeout(resolve, 0));
    const seen = [];
    document.addEventListener('keydown', (e) => { if (e.ctrlKey) seen.push(e.key); });
    document.getElementById('btn-undo').click();
    document.getElementById('btn-redo').click();
    expect(seen).toEqual(['z', 'y']);
  });
});
