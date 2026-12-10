// Pan (right click / middle click / Space + drag) of the canvas viewport.
const SPACE_BLOCKING_TAGS = ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'];

export function createPanController({ canvasArea, mainCanvas, renderer }) {
  let panning = false;
  let spacePressed = false;
  let panStartX = 0;
  let panStartY = 0;

  function updateCursor() {
    let cursor = '';
    if (panning) cursor = 'grabbing';
    else if (spacePressed) cursor = 'grab';
    canvasArea.style.cursor = cursor;
    mainCanvas.style.cursor = cursor;
  }

  document.addEventListener('keydown', (e) => {
    if (document.body.dataset.activeApp !== 'psd') return;
    if (e.code === 'Space' && !SPACE_BLOCKING_TAGS.includes(e.target.tagName)) {
      e.preventDefault();
      if (!spacePressed) {
        spacePressed = true;
        updateCursor();
      }
    }
  });

  document.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      spacePressed = false;
      updateCursor();
    }
  });

  window.addEventListener('blur', () => {
    spacePressed = false;
    panning = false;
    updateCursor();
  });

  canvasArea.addEventListener('pointerdown', (e) => {
    if (e.button === 2 || e.button === 1 || (e.button === 0 && spacePressed)) {
      e.preventDefault();
      panning = true;
      panStartX = e.clientX - renderer.panOffset.x;
      panStartY = e.clientY - renderer.panOffset.y;
      updateCursor();
      canvasArea.setPointerCapture(e.pointerId);
    }
  });

  window.addEventListener('pointermove', (e) => {
    if (panning) {
      renderer.panOffset.x = e.clientX - panStartX;
      renderer.panOffset.y = e.clientY - panStartY;
      renderer.applyTransform();
    }
  });

  window.addEventListener('pointerup', (e) => {
    if (panning && (e.button === 2 || e.button === 1 || e.button === 0)) {
      panning = false;
      updateCursor();
      try { canvasArea.releasePointerCapture(e.pointerId); } catch (ex) { /* capture already released */ }
    }
  });

  return {
    isPanning: () => panning,
    isSpacePressed: () => spacePressed,
    // Used by pointercancel: stops the pan without touching pointer capture.
    cancelPan() {
      if (panning) {
        panning = false;
        updateCursor();
      }
    }
  };
}
