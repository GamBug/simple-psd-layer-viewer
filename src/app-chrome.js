// Presentation chrome around the editor: the File/Export dropdown menus, the
// empty-document state (controls that need a document stay disabled), and the
// undo/redo buttons reusing the keyboard shortcuts. No editor logic lives here.

const NO_DOC_CONTROLS = [
  '.tool-btn',
  '#btn-save', '#btn-save-as', '#btn-quick-export', '#btn-export-menu', '#btn-export-options',
  '#btn-undo', '#btn-redo',
  '#btn-add-layer', '#btn-duplicate-layer', '#btn-remove-bg', '#btn-merge', '#btn-delete-layer',
  '#layer-blend-mode', '#layer-opacity',
  '#btn-add-mask', '#btn-add-mask-selection', '#btn-apply-mask', '#btn-remove-mask',
  '#btn-paste-inpaint', '#btn-apply-inpaint', '#btn-cancel-inpaint',
  '#btn-copy-inpaint', '#btn-copy-region', '#btn-paste-region', '#btn-ai-select', '#btn-clear-inpaint'
].join(', ');

function fireShortcut(key) {
  document.dispatchEvent(new KeyboardEvent('keydown', {
    key, ctrlKey: true, bubbles: true, cancelable: true
  }));
}

export function initAppChrome(root = document) {
  const cleanups = [];
  const listen = (target, type, handler, options) => {
    target.addEventListener(type, handler, options);
    cleanups.push(() => target.removeEventListener(type, handler, options));
  };

  // Undo/redo buttons reuse the keyboard shortcuts.
  root.getElementById?.('btn-undo')?.addEventListener('click', () => fireShortcut('z'));
  root.getElementById?.('btn-redo')?.addEventListener('click', () => fireShortcut('y'));

  // The empty-state primary action opens the unified PSD/image picker.
  const chooseFile = root.getElementById?.('btn-choose-file');
  const anyFileInput = root.getElementById?.('any-file-input');
  if (chooseFile && anyFileInput) {
    listen(chooseFile, 'click', () => anyFileInput.click());
  }

  // Dropdown menus (File, Export): one open at a time, close on outside
  // click, Escape (returning focus), or choosing an item.
  const menus = [...root.querySelectorAll('[data-menu-wrap]')].map((wrap) => ({
    wrap,
    button: wrap.querySelector('[data-menu-button]'),
    menu: wrap.querySelector('[data-menu]')
  })).filter(({ button, menu }) => button && menu);

  const closeMenus = (except = null) => {
    for (const { button, menu } of menus) {
      const open = menu !== except;
      if (open) {
        menu.hidden = true;
        button.setAttribute('aria-expanded', 'false');
      }
    }
  };

  for (const { button, menu } of menus) {
    listen(button, 'click', () => {
      const willOpen = menu.hidden;
      closeMenus(willOpen ? menu : null);
      menu.hidden = !willOpen;
      button.setAttribute('aria-expanded', String(willOpen));
    });
    listen(menu, 'keydown', (e) => {
      if (e.key === 'Escape') {
        menu.hidden = true;
        button.setAttribute('aria-expanded', 'false');
        button.focus();
      }
    });
    listen(menu, 'click', (e) => {
      if (e.target.closest('button')) {
        menu.hidden = true;
        button.setAttribute('aria-expanded', 'false');
      }
    });
  }
  listen(root, 'click', (e) => {
    if (!e.target.closest?.('[data-menu-wrap]')) closeMenus();
  });
  listen(root, 'keydown', (e) => {
    if (e.key === 'Escape') closeMenus();
  });

  // Empty state follows whether the layers list has any layer: without a
  // document, document-dependent controls are disabled and dimmed.
  const app = root.getElementById?.('app');
  const area = root.getElementById?.('canvas-area');
  const list = root.getElementById?.('layers-list');
  const noDocControls = [...root.querySelectorAll(NO_DOC_CONTROLS)];
  // Inpaint flow buttons are enabled by the inpaint panel itself (they need
  // a selection), so chrome only ever disables them, never re-enables.
  const inpaintControlled = new Set([
    'btn-paste-inpaint', 'btn-apply-inpaint', 'btn-cancel-inpaint', 'btn-ai-select'
  ]);
  const syncEmptyState = () => {
    const hasDoc = (list?.children.length ?? 0) > 0;
    app?.classList.toggle('no-doc', !hasDoc);
    area?.classList.toggle('has-doc', hasDoc);
    for (const control of noDocControls) {
      if (!hasDoc) control.disabled = true;
      else if (!inpaintControlled.has(control.id)) control.disabled = false;
    }
  };
  syncEmptyState();
  let observer = null;
  if (list && typeof MutationObserver !== 'undefined') {
    observer = new MutationObserver(syncEmptyState);
    observer.observe(list, { childList: true });
    cleanups.push(() => observer.disconnect());
  }

  return {
    syncEmptyState,
    destroy() {
      observer?.disconnect();
      for (const cleanup of cleanups) cleanup();
    }
  };
}
