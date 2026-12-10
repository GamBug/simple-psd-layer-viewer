// Routes pointer events on the main canvas to the active tool (move, draw,
// gradient, eyedropper, inpaint selection) and the pending inpaint placement.
const DRAW_TOOLS = ['brush', 'eraser', 'smudge'];

// Intermediate stroke samples closer than this (canvas px) to the previous
// applied sample are skipped. It matches the minimum stamp spacing used by the
// brush and smudge tools, so dropping them cannot open a visible gap.
const MIN_STROKE_SAMPLE_DISTANCE = 1.5;

/**
 * Pointer samples for one pointermove, in canvas coordinates.
 * Browsers coalesce several hardware samples into one pointermove; reading them
 * all keeps fast strokes from turning into long straight segments. Falls back to
 * the event itself when getCoalescedEvents is missing or returns nothing.
 * The last sample is always the event's own position, so the stroke end point
 * is identical to the non-coalesced behavior. Mouse pressure stays 0.5 (the
 * "no pressure" sentinel that DrawTools maps to the full brush size).
 *
 * @param {PointerEvent} e
 * @param {(e: PointerEvent) => {x:number, y:number}} getPos
 * @param {number} [minDistance]
 * @returns {Array<{pos: {x:number, y:number}, pressure: number}>}
 */
export function getStrokeSamples(e, getPos, minDistance = MIN_STROKE_SAMPLE_DISTANCE) {
  let events = null;
  if (typeof e.getCoalescedEvents === 'function') {
    const list = e.getCoalescedEvents();
    if (list && list.length > 0) events = list;
  }
  const toSample = (ev) => ({ pos: getPos(ev), pressure: ev.pressure || 0.5 });
  if (!events) return [toSample(e)];

  const samples = [];
  let last = null;
  for (let i = 0; i < events.length - 1; i++) {
    const sample = toSample(events[i]);
    if (last && Math.hypot(sample.pos.x - last.pos.x, sample.pos.y - last.pos.y) < minDistance) continue;
    samples.push(sample);
    last = sample;
  }
  // Always finish at the event's own position.
  samples.push(toSample(e));
  return samples;
}

export function setupCanvasPointerRouter({
  mainCanvas,
  canvasArea,
  renderer,
  moveTool,
  drawTools,
  inpaint,
  eyedropper,
  pan,
  getActiveTool,
  getGradientOptions,
  onColorPicked,
  markDirty,
  markPixelsChanged,
  updateInpaintPanel,
  updateInpaintHistory
}) {
  function commitPlacement() {
    if (!inpaint.commitPendingPlacement()) {
      // The placement can be dropped without committing (its target layer is gone);
      // the panel must leave the Apply/Cancel step in that case too.
      if (!inpaint.hasPendingPlacement()) updateInpaintPanel();
      return false;
    }
    markDirty();
    updateInpaintPanel();
    updateInpaintHistory();
    return true;
  }

  function hideCursorPreview() {
    if (renderer.cursorPreview && renderer.cursorPreview.show) {
      renderer.cursorPreview = { show: false };
      renderer.requestRender();
    }
  }

  function finishGradient(pos) {
    drawTools.onGradientEnd(pos);
    renderer.gradientPreview = null;
    renderer.requestRender();
    markPixelsChanged();
  }

  mainCanvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || pan.isSpacePressed()) return;
    const pos = renderer.getCanvasPos(e);

    if (inpaint.hasPendingPlacement()) {
      if (inpaint.onPlacementPointerDown(pos, renderer.zoomScale)) {
        e.preventDefault();
        mainCanvas.setPointerCapture(e.pointerId);
      } else {
        commitPlacement();
      }
      return;
    }

    mainCanvas.setPointerCapture(e.pointerId);
    const pressure = e.pressure || 0.5;
    const activeTool = getActiveTool();

    switch (activeTool) {
      case 'select':
        moveTool.onMouseDown(pos);
        break;
      case 'eyedropper':
        onColorPicked(eyedropper.sampleColor(pos));
        break;
      case 'brush':
      case 'eraser':
      case 'smudge':
        drawTools.onMouseDown(pos, activeTool, pressure);
        break;
      case 'gradient': {
        const { c1, c2, mode } = getGradientOptions();
        drawTools.onGradientStart(pos, c1, c2, mode);
        break;
      }
      case 'rect-select':
        inpaint.onMouseDown(pos, false);
        break;
      case 'lasso':
        inpaint.onMouseDown(pos, true);
        break;
    }
  });

  window.addEventListener('pointermove', (e) => {
    const pos = renderer.getCanvasPos(e);
    const activeTool = getActiveTool();

    if (inpaint.onPlacementPointerMove(pos, e.shiftKey)) return;

    // Circle Cursor Preview overlay
    const isOverCanvas = (e.target === mainCanvas);
    if (isOverCanvas && DRAW_TOOLS.includes(activeTool)) {
      renderer.cursorPreview = { x: pos.x, y: pos.y, size: drawTools.brushSize, show: true };
      renderer.requestRender();
    } else {
      hideCursorPreview();
    }

    if (pan.isSpacePressed() || pan.isPanning()) return;

    switch (activeTool) {
      case 'select':
        if (moveTool._isDragging) moveTool.onMouseMove(pos, e.shiftKey);
        break;
      case 'brush':
      case 'eraser':
      case 'smudge':
        if (drawTools._isDrawing) {
          for (const sample of getStrokeSamples(e, renderer.getCanvasPos.bind(renderer))) {
            drawTools.onMouseMove(sample.pos, activeTool, sample.pressure);
          }
        }
        break;
      case 'gradient':
        if (drawTools._gradientStart) {
          drawTools.onGradientMove(pos);
          renderer.gradientPreview = drawTools.getGradientPreview();
          renderer.requestRender();
        }
        break;
      case 'rect-select':
        if (inpaint._isSelecting) inpaint.onMouseMove(pos, false);
        break;
      case 'lasso':
        if (inpaint._isSelecting) inpaint.onMouseMove(pos, true);
        break;
    }
  });

  window.addEventListener('pointercancel', (e) => {
    try { mainCanvas.releasePointerCapture(e.pointerId); } catch (ex) { /* capture already released */ }
    try { canvasArea.releasePointerCapture(e.pointerId); } catch (ex) { /* capture already released */ }
    pan.cancelPan();
    if (inpaint.onPlacementPointerUp()) return;

    // Finalize in-progress interactions the same way pointerup does.
    if (moveTool._isDragging && moveTool.onMouseUp()) markPixelsChanged();
    if (drawTools._isDrawing) {
      drawTools.onMouseUp();
      markPixelsChanged();
    }
    if (drawTools._gradientStart) finishGradient(renderer.getCanvasPos(e));
    if (inpaint._isSelecting) {
      inpaint.clearSelection();
      updateInpaintPanel();
    }
  });

  window.addEventListener('pointerup', async (e) => {
    try { mainCanvas.releasePointerCapture(e.pointerId); } catch (ex) { /* capture already released */ }
    if (pan.isSpacePressed() || pan.isPanning() || e.button !== 0) return;
    if (inpaint.onPlacementPointerUp()) return;
    const pos = renderer.getCanvasPos(e);

    switch (getActiveTool()) {
      case 'select':
        if (moveTool._isDragging && moveTool.onMouseUp()) markPixelsChanged();
        break;
      case 'brush':
      case 'eraser':
      case 'smudge':
        if (drawTools._isDrawing) {
          drawTools.onMouseUp();
          markPixelsChanged();
        }
        break;
      case 'gradient':
        if (drawTools._gradientStart) finishGradient(pos);
        break;
      case 'rect-select':
      case 'lasso':
        if (inpaint._isSelecting) {
          await inpaint.onMouseUp(pos, getActiveTool() === 'lasso');
          updateInpaintPanel();
          updateInpaintHistory();
        }
        break;
    }
  });

  mainCanvas.addEventListener('pointerleave', hideCursorPreview);

  // Clicking anywhere outside the main canvas also confirms a pending inpaint.
  // Capture phase makes sure toolbar/layer actions see the already committed state.
  // These areas leave the pending image alone:
  //  - the inpaint flow buttons (Paste / Apply / Cancel) decide the outcome themselves;
  //  - "Bỏ chọn" cancels the preview and the selection, the same as Ctrl+D;
  //  - modal dialogs (shortcuts help, save) and the button that opens the help.
  // Only a primary-button click confirms: right/middle button and Space drags pan the view.
  const KEEP_PENDING_SELECTOR = '#inpaint-flow, #btn-clear-inpaint, #btn-shortcuts-help, .modal-overlay';
  document.addEventListener('pointerdown', (e) => {
    if (!inpaint.hasPendingPlacement() || e.target === mainCanvas) return;
    if (e.button !== 0 || pan.isSpacePressed()) return;
    if (e.target.closest && e.target.closest(KEEP_PENDING_SELECTOR)) return;
    commitPlacement();
  }, true);

  return { commitPlacement };
}
