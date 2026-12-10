# Light UI redesign - decisions

- Tokens: all colors, radii, shadows, control height live in `:root` of `src/style.css`. Light only, `color-scheme: light`, no toggle. Accent violet #6d28d9 (white-on-accent about 7:1); text #1f2330 and muted #5b6173 both exceed 4.5:1 on white.
- Layout (Canva-like): app switcher bar, top bar (file actions, undo/redo, zoom), tool options bar (sliders/colors moved out of the top bar), left tool rail (SVG icon + label + hotkey), center canvas on light grey with checkerboard behind transparency, right sidebar (Layers with properties, list, actions; Inpaint below, sidebar scrolls).
- Emphasis: "Save As..." is the filled primary button, "Open" is outlined accent, active tool/tab uses soft violet.
- New in index.html: Undo/Redo buttons (`#btn-undo`, `#btn-redo`) that dispatch Ctrl+Z / Ctrl+Y on `document` through a tiny inline script, so no JS file changed. The same script toggles `.has-doc` on `#canvas-area` (MutationObserver on `#layers-list`) to hide the empty state "Kéo thả PSD hoặc ảnh vào đây để bắt đầu" with Open/New shortcuts; the layers list also shows an `:empty` hint.
- Kept every id, class and data attribute JS uses; tool buttons moved into the rail but keep `.tool-btn`, `data-tool`, aria-pressed. Controls are at least 36px high (rail tools 48px, layer rows 44px). Focus ring, hover, active, disabled states defined. `prefers-reduced-motion` respected.
- Modals (save/export), Resize app and toasts restyled to the same tokens.
- Responsive: breakpoints at 1280 (hide hint text), 1100 (narrower sidebar and rail, icon-only undo/redo), 760 (resize stacks).
- Verification: `npm test` (108 pass), `npm run build` OK; headless Chromium screenshots at 1280x720 and 1024x640 of the empty state checked (no horizontal scroll, layout intact). Not visually verified with a loaded PSD, the save modal, or the Resize tab.

Unresolved: tool options bar shows every option for every tool (needs JS to be contextual); empty-state detection relies on `#layers-list` having children.
