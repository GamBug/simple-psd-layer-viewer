// Reflects the active tool on the toolbar buttons (class + aria-pressed).
export function setActiveToolButtons(toolName, root = document) {
  root.querySelectorAll('.tool-btn').forEach((b) => {
    const isActive = b.dataset.tool === toolName;
    b.classList.toggle('active', isActive);
    b.setAttribute('aria-pressed', String(isActive));
  });
}
