import { isGlobalShortcutsPaused, isTextEditingTarget } from './shortcuts.js';

// Each row must match a live binding in shortcuts.js, a tool hotkey in index.html
// (tool-rail kbd labels, wired by main.js), or the Space-drag pan in pan-controller.js.
// Tokens are joined with "+" for display; tests dispatch every keyed row.
export const SHORTCUT_GROUPS = [
  {
    title: 'Công cụ',
    rows: [
      { keys: ['V'], label: 'Di chuyển và chọn layer' },
      { keys: ['B'], label: 'Cọ vẽ' },
      { keys: ['S'], label: 'Làm mờ và pha màu (Smudge)' },
      { keys: ['E'], label: 'Tẩy' },
      { keys: ['I'], label: 'Lấy màu (Eyedropper)' },
      { keys: ['R'], label: 'Chọn hình chữ nhật (Inpaint)' },
      { keys: ['A'], label: 'Lasso chọn tự do (Inpaint)' },
      { keys: ['G'], label: 'Gradient' },
      { keys: ['['], label: 'Giảm kích thước cọ' },
      { keys: [']'], label: 'Tăng kích thước cọ' }
    ]
  },
  {
    title: 'Chỉnh sửa',
    rows: [
      { keys: ['Ctrl', 'Z'], label: 'Hoàn tác' },
      { keys: ['Ctrl', 'Y'], label: 'Làm lại' },
      { keys: ['Ctrl', 'Shift', 'Z'], label: 'Làm lại (phím thay thế)' },
      { keys: ['Delete'], label: 'Xóa layer đang chọn' },
      { keys: ['Ctrl', 'Shift', 'N'], label: 'Thêm layer trong suốt' },
      { keys: ['Ctrl', 'N'], label: 'Tạo project mới từ ảnh' },
      { keys: ['Ctrl', 'O'], label: 'Mở file PSD' },
      { keys: ['Ctrl', 'S'], label: 'Lưu nhanh' },
      { keys: ['Ctrl', 'Shift', 'S'], label: 'Lưu thành... (Save As)' },
      { keys: ['Ctrl', 'Shift', 'E'], label: 'Xuất PNG nhanh' }
    ]
  },
  {
    title: 'Inpaint',
    rows: [
      { keys: ['Enter'], label: 'Áp dụng ảnh inpaint đang chờ' },
      { keys: ['Esc'], label: 'Hủy xem trước, hoặc bỏ vùng chọn' },
      { keys: ['Ctrl', 'D'], label: 'Bỏ vùng chọn' }
    ]
  },
  {
    title: 'Xem',
    rows: [
      { keys: ['F'], label: 'Về zoom 100%' },
      { keys: ['Space'], label: 'Giữ và kéo chuột để di chuyển khung nhìn' },
      { keys: ['Ctrl', 'Alt', 'I'], label: 'Chuyển sang Image Resize' },
      { keys: ['?'], label: 'Mở bảng phím tắt này' }
    ]
  }
];

export class ShortcutsHelpController {
  constructor({ doc = document, dialog, body, closeButton, trigger }) {
    if (!dialog || !body || !closeButton || !trigger) {
      throw new Error('Shortcuts help markup is missing (dialog, body, close button or trigger).');
    }
    this.doc = doc;
    this.dialog = dialog;
    this.closeButton = closeButton;
    this.trigger = trigger;
    this.isOpen = false;
    this.opener = null;

    renderShortcutGroups(doc, body);

    this.onKeydown = (e) => this.handleKeydown(e);
    this.onTriggerClick = () => this.open(this.trigger);
    this.onCloseClick = () => this.close();
    this.onDialogClick = (e) => {
      if (e.target === this.dialog) this.close();
    };

    // Capture phase so Esc can be consumed before shortcuts.js sees it on the bubble phase.
    doc.addEventListener('keydown', this.onKeydown, true);
    trigger.addEventListener('click', this.onTriggerClick);
    closeButton.addEventListener('click', this.onCloseClick);
    dialog.addEventListener('click', this.onDialogClick);
  }

  open(opener = this.doc.activeElement) {
    if (this.isOpen) return;
    this.isOpen = true;
    this.opener = opener;
    this.dialog.classList.remove('hidden');
    this.closeButton.focus();
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.dialog.classList.add('hidden');
    const opener = this.opener;
    this.opener = null;
    if (opener?.isConnected && typeof opener.focus === 'function') opener.focus();
  }

  handleKeydown(e) {
    if (this.isOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      } else if (e.key === 'Tab') {
        // The dialog is aria-modal and has one focusable control, so keep focus inside it.
        e.preventDefault();
        this.closeButton.focus();
      }
      return;
    }

    if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isTextEditingTarget(e.target) || isGlobalShortcutsPaused()) return;
    this.open();
  }

  destroy() {
    this.doc.removeEventListener('keydown', this.onKeydown, true);
    this.trigger.removeEventListener('click', this.onTriggerClick);
    this.closeButton.removeEventListener('click', this.onCloseClick);
    this.dialog.removeEventListener('click', this.onDialogClick);
    this.close();
  }
}

function renderShortcutGroups(doc, container) {
  const groups = SHORTCUT_GROUPS.map((group) => {
    const section = doc.createElement('section');
    section.className = 'shortcut-group';
    const title = doc.createElement('h4');
    title.textContent = group.title;
    section.append(title, ...group.rows.map((row) => renderRow(doc, row)));
    return section;
  });
  container.replaceChildren(...groups);
}

function renderRow(doc, row) {
  const line = doc.createElement('div');
  line.className = 'shortcut-row';

  const label = doc.createElement('span');
  label.className = 'shortcut-label';
  label.textContent = row.label;

  const keys = doc.createElement('span');
  keys.className = 'shortcut-keys';
  row.keys.forEach((key, i) => {
    if (i > 0) keys.append('+');
    const kbd = doc.createElement('kbd');
    kbd.textContent = key;
    keys.append(kbd);
  });

  line.append(label, keys);
  return line;
}

export function initShortcutsHelp(doc = document) {
  return new ShortcutsHelpController({
    doc,
    dialog: doc.getElementById('shortcuts-help'),
    body: doc.getElementById('shortcuts-help-body'),
    closeButton: doc.getElementById('btn-close-shortcuts-help'),
    trigger: doc.getElementById('btn-shortcuts-help')
  });
}
