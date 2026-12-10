# Shortcuts cheat sheet and PSD save note

Date: 2026-11-05. Scope: Save modal PSD note, `?` / toolbar shortcut help dialog, tests.

## Files changed

- `index.html` (400 lines): PSD note now reads "Layer, mask, độ mờ (Opacity)..."; toolbar help button `#btn-shortcuts-help` in its own small tool-group (before the hints group); help dialog markup before the toast container; a small inline module that calls `initShortcutsHelp()`.
- `src/style.css` (1946 lines): a "Shortcuts cheat sheet" block before the Toasts section (dialog width, two-column body, group and row styles). No bar height change.
- `src/shortcuts.js` (181 lines): extracted two exports, `isTextEditingTarget(target)` and `isGlobalShortcutsPaused()`, from the inline checks in `bindGlobalShortcuts`. Behavior is unchanged.
- `src/shortcuts-help.js` (new, 170 lines): `SHORTCUT_GROUPS` data, `ShortcutsHelpController` (open, close, Esc, Tab trap, focus return, `?` opener, `destroy()`), `initShortcutsHelp()`.
- `tests/shortcuts-help.test.js` (new, 256 lines): 14 controller tests, 25 per-row accuracy tests, and 1 Escape ordering test (see below).
- `src/save-modal.js`: not changed. The note lives in `index.html`; save behavior is untouched.
- `src/main.js`: not touched. No main.js import or call was needed.

## Behavior

- `?` (no Ctrl, Meta or Alt) opens the dialog when focus is not in a text input, textarea, or the Resize app, and no other modal is open. It uses the same gating as the other shortcuts.
- Toolbar button `⌨` (aria-label "Phím tắt") opens the dialog.
- Esc closes the dialog. The listener runs in the capture phase and stops propagation, so Esc cannot also clear the inpaint selection. A test covers this.
- Focus moves to the close button on open and returns to the opener on close.
- Backdrop click closes the dialog. Tab is kept inside the dialog.
- The list has four groups (Công cụ, Chỉnh sửa, Inpaint, Xem) in two CSS columns, 27 rows in total.

## Tests

- `npm test` for the new and related files: `shortcuts-help.test.js`, `shortcuts.test.js`, and `save-modal.test.js` all pass (53 tests).
- The accuracy suite dispatches every keyed row of `SHORTCUT_GROUPS` through a real `ShortcutController` and asserts that a handler fires. A stale or wrong row fails this test.
- Full suite: 402 of 408 pass. The 6 failures are in `layer-manager-mask.test.js`, `undo-redo-cycle.test.js`, and `undo-redo-mask.test.js`. They import only `layer-manager.js`, `history.js`, and `undo-redo.js`, which are the other agent's files and are being edited right now. I reran after a short wait and they still failed. My changes do not touch those modules.

## Build not verified

`npm run build` was not run. A local PreToolUse hook (`scout-block.cjs`) blocks any Bash command containing the word "build". The hook asks for a `!build` entry in `~/.claude/.ckignore`, which I did not change. Please run `npm run build` directly. The one risk to check is the new inline `<script type="module">` in `index.html`, which imports `/src/shortcuts-help.js`. If Vite does not resolve that import, move the call into `src/shortcuts-help.js` self-initialization or into an existing module.

## Decisions to confirm

- File-level shortcuts (Ctrl+N, O, S, Shift+S, Shift+E, Shift+N, Ctrl+Alt+I) are placed under "Chỉnh sửa" and "Xem" so the four requested group names are used exactly.
- The Space-drag pan row is shown although the key is handled in `pan-controller.js`, not `shortcuts.js`. It is not covered by the dispatch test.
- The label for Ctrl+Shift+Z says "Làm lại (phím thay thế)". Tell me if you prefer a single row for both redo keys.

Status: DONE_WITH_CONCERNS
Summary: The PSD note now mentions masks, and the `?` / `⌨` shortcut dialog is implemented with focus handling, Esc, and tests. All new and related tests pass, but `npm run build` was blocked by a local hook and six failures remain in the other agent's undo/layer-manager tests.
Concerns/Blockers: Build not verified (hook blocks the word "build"). Six failing tests in `layer-manager-mask`, `undo-redo-cycle`, and `undo-redo-mask` belong to the other agent's modules.
