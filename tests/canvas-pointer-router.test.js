import { describe, it, expect, beforeEach, vi } from 'vitest';
import { getStrokeSamples, setupCanvasPointerRouter } from '../src/canvas-pointer-router.js';

const getPos = (e) => ({ x: e.clientX, y: e.clientY });
const pt = (x, y, pressure = 0.5) => ({ clientX: x, clientY: y, pressure });

describe('getStrokeSamples', () => {
  it('falls back to the event itself when getCoalescedEvents is missing', () => {
    const samples = getStrokeSamples(pt(10, 20, 0.5), getPos);
    expect(samples).toEqual([{ pos: { x: 10, y: 20 }, pressure: 0.5 }]);
  });

  it('falls back to the event itself when the coalesced list is empty', () => {
    const e = { ...pt(10, 20), getCoalescedEvents: () => [] };
    expect(getStrokeSamples(e, getPos)).toEqual([{ pos: { x: 10, y: 20 }, pressure: 0.5 }]);
  });

  it('returns every coalesced sample in order and ends at the event position', () => {
    const e = {
      ...pt(40, 0),
      getCoalescedEvents: () => [pt(10, 0), pt(20, 0), pt(30, 0), pt(40, 0)]
    };
    expect(getStrokeSamples(e, getPos).map((s) => s.pos.x)).toEqual([10, 20, 30, 40]);
  });

  it('drops intermediate samples closer than the minimum distance but keeps the end point', () => {
    const e = {
      ...pt(10, 0),
      getCoalescedEvents: () => [pt(1, 0), pt(1.5, 0), pt(2, 0), pt(5, 0), pt(10, 0)]
    };
    expect(getStrokeSamples(e, getPos).map((s) => s.pos.x)).toEqual([1, 5, 10]);
  });

  it('collapses a slow sub-threshold movement to the single end point', () => {
    const e = {
      ...pt(0.9, 0),
      getCoalescedEvents: () => [pt(0.3, 0), pt(0.6, 0), pt(0.9, 0)]
    };
    // The first sample has no predecessor so it is kept; the rest are too close.
    expect(getStrokeSamples(e, getPos).map((s) => s.pos.x)).toEqual([0.3, 0.9]);
  });

  it('keeps per-sample pressure and maps missing pressure to the mouse default 0.5', () => {
    const e = {
      ...pt(30, 0, 0.8),
      getCoalescedEvents: () => [pt(10, 0, 0.2), { clientX: 20, clientY: 0, pressure: 0 }, pt(30, 0, 0.8)]
    };
    expect(getStrokeSamples(e, getPos).map((s) => s.pressure)).toEqual([0.2, 0.5, 0.8]);
  });
});

describe('pointer router stroke handling', () => {
  let activeTool;
  let mainCanvas;
  let drawTools;
  let router;

  beforeEach(() => {
    activeTool = 'brush';
  });

  // Window listeners cannot be removed, so one router serves the whole block and
  // its mocks are reset per test.
  mainCanvas = document.createElement('canvas');
  mainCanvas.setPointerCapture = vi.fn();
  mainCanvas.releasePointerCapture = vi.fn();
  drawTools = {
    _isDrawing: false,
    brushSize: 16,
    onMouseDown: vi.fn(),
    onMouseMove: vi.fn(),
    onMouseUp: vi.fn()
  };
  router = setupCanvasPointerRouter({
    mainCanvas,
    canvasArea: document.createElement('div'),
    renderer: { getCanvasPos: getPos, requestRender: vi.fn(), zoomScale: 1 },
    moveTool: {},
    drawTools,
    inpaint: {
      hasPendingPlacement: () => false,
      onPlacementPointerMove: () => false,
      onPlacementPointerUp: () => false
    },
    eyedropper: {},
    pan: { isSpacePressed: () => false, isPanning: () => false, cancelPan: () => {} },
    getActiveTool: () => activeTool,
    getGradientOptions: () => ({}),
    onColorPicked: () => {},
    markDirty: () => {},
    markPixelsChanged: () => {},
    updateInpaintPanel: () => {},
    updateInpaintHistory: () => {}
  });

  function fire(target, type, props) {
    const ev = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(ev, props);
    target.dispatchEvent(ev);
    return ev;
  }

  beforeEach(() => {
    drawTools._isDrawing = false;
    drawTools.onMouseDown.mockClear();
    drawTools.onMouseMove.mockClear();
    mainCanvas.setPointerCapture.mockClear();
  });

  it('exposes the commitPlacement hook', () => {
    expect(typeof router.commitPlacement).toBe('function');
  });

  it('captures the pointer on pointerdown and keeps mouse pressure at 0.5', () => {
    fire(mainCanvas, 'pointerdown', { button: 0, pointerId: 7, clientX: 5, clientY: 6, pressure: 0.5 });
    expect(mainCanvas.setPointerCapture).toHaveBeenCalledWith(7);
    expect(drawTools.onMouseDown).toHaveBeenCalledWith({ x: 5, y: 6 }, 'brush', 0.5);
  });

  it('feeds every coalesced sample of a pointermove to the stroke', () => {
    drawTools._isDrawing = true;
    fire(window, 'pointermove', {
      clientX: 60, clientY: 0, pressure: 0.5,
      getCoalescedEvents: () => [pt(20, 0), pt(40, 0), pt(60, 0)]
    });
    expect(drawTools.onMouseMove.mock.calls.map((c) => c[0].x)).toEqual([20, 40, 60]);
    expect(drawTools.onMouseMove.mock.calls.every((c) => c[1] === 'brush' && c[2] === 0.5)).toBe(true);
  });

  it('uses the single event when coalesced events are unsupported', () => {
    drawTools._isDrawing = true;
    fire(window, 'pointermove', { clientX: 33, clientY: 44, pressure: 0.5 });
    expect(drawTools.onMouseMove).toHaveBeenCalledTimes(1);
    expect(drawTools.onMouseMove).toHaveBeenCalledWith({ x: 33, y: 44 }, 'brush', 0.5);
  });

  it('does not draw on pointermove when no stroke is active', () => {
    fire(window, 'pointermove', {
      clientX: 60, clientY: 0, pressure: 0.5,
      getCoalescedEvents: () => [pt(20, 0), pt(60, 0)]
    });
    expect(drawTools.onMouseMove).not.toHaveBeenCalled();
  });

  it('coalesces for eraser and smudge too', () => {
    drawTools._isDrawing = true;
    for (const tool of ['eraser', 'smudge']) {
      activeTool = tool;
      drawTools.onMouseMove.mockClear();
      fire(window, 'pointermove', {
        clientX: 30, clientY: 0, pressure: 0.5,
        getCoalescedEvents: () => [pt(10, 0), pt(30, 0)]
      });
      expect(drawTools.onMouseMove.mock.calls.map((c) => [c[0].x, c[1]])).toEqual([[10, tool], [30, tool]]);
    }
  });
});

describe('pointer router click-outside rule for a pending inpaint placement', () => {
  let pending;
  let spacePressed;
  let mainCanvas;
  let inpaint;
  let updateInpaintPanel;

  // Document listeners cannot be removed, so one router serves the whole block.
  document.body.innerHTML = `
    <canvas id="main"></canvas>
    <div id="inpaint-flow"><button id="btn-apply-inpaint">Apply</button><button id="btn-cancel-inpaint">Hủy</button></div>
    <button id="btn-clear-inpaint">Bỏ chọn</button>
    <button id="btn-shortcuts-help">?</button>
    <div id="shortcuts-help" class="modal-overlay"><div class="modal-card"><button id="btn-close">x</button></div></div>
    <button id="btn-tool">Tool</button>`;
  mainCanvas = document.getElementById('main');
  inpaint = {
    hasPendingPlacement: () => pending,
    commitPendingPlacement: vi.fn(() => true),
    onPlacementPointerMove: () => false,
    onPlacementPointerUp: () => false
  };
  updateInpaintPanel = vi.fn();
  setupCanvasPointerRouter({
    mainCanvas,
    canvasArea: document.createElement('div'),
    renderer: { getCanvasPos: getPos, requestRender: vi.fn(), zoomScale: 1 },
    moveTool: {},
    drawTools: {},
    inpaint,
    eyedropper: {},
    pan: { isSpacePressed: () => spacePressed, isPanning: () => false, cancelPan: () => {} },
    getActiveTool: () => 'select',
    getGradientOptions: () => ({}),
    onColorPicked: () => {},
    markDirty: () => {},
    markPixelsChanged: () => {},
    updateInpaintPanel,
    updateInpaintHistory: () => {}
  });

  function pointerDown(id, props = {}) {
    const ev = new Event('pointerdown', { bubbles: true, cancelable: true });
    Object.assign(ev, { button: 0, pointerId: 1, ...props });
    document.getElementById(id).dispatchEvent(ev);
  }

  beforeEach(() => {
    pending = true;
    spacePressed = false;
    inpaint.commitPendingPlacement.mockClear();
    updateInpaintPanel.mockClear();
  });

  it('commits when a toolbar or layer control outside the inpaint flow is pressed', () => {
    pointerDown('btn-tool');
    expect(inpaint.commitPendingPlacement).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the Apply / Cancel buttons', 'btn-cancel-inpaint'],
    ['the Bỏ chọn button, which cancels like Ctrl+D', 'btn-clear-inpaint'],
    ['the button that opens the shortcuts help', 'btn-shortcuts-help'],
    ['the inside of a modal dialog (shortcuts help close button)', 'btn-close']
  ])('leaves the pending image alone for %s', (_, id) => {
    pointerDown(id);
    expect(inpaint.commitPendingPlacement).not.toHaveBeenCalled();
  });

  it('ignores the modal overlay backdrop itself', () => {
    pointerDown('shortcuts-help');
    expect(inpaint.commitPendingPlacement).not.toHaveBeenCalled();
  });

  it('does not commit on a right or middle button press or while Space-panning', () => {
    pointerDown('btn-tool', { button: 2 });
    pointerDown('btn-tool', { button: 1 });
    spacePressed = true;
    pointerDown('btn-tool');
    expect(inpaint.commitPendingPlacement).not.toHaveBeenCalled();
  });

  it('does nothing when no placement is pending', () => {
    pending = false;
    pointerDown('btn-tool');
    expect(inpaint.commitPendingPlacement).not.toHaveBeenCalled();
  });

  it('refreshes the panel when the commit is refused because the placement was dropped', () => {
    inpaint.commitPendingPlacement.mockImplementationOnce(() => { pending = false; return false; });
    pointerDown('btn-tool');
    expect(updateInpaintPanel).toHaveBeenCalledTimes(1);
  });
});
