import { describe, it, expect, beforeEach, afterAll, beforeAll, vi } from 'vitest';
import { LayerManager } from '../src/layer-manager.js';
import { HistoryManager } from '../src/history.js';
import { createUndoRedo } from '../src/undo-redo.js';
import { createFileIntake } from '../src/file-intake.js';

const W = 40;
const H = 30;

// A canvas stands in for a decoded image: drawImage accepts it and it has a size.
function makeImage(width, height) {
  const img = document.createElement('canvas');
  img.width = width;
  img.height = height;
  return img;
}

function setup() {
  const history = new HistoryManager();
  const layerManager = new LayerManager();
  layerManager.setCanvasSize(W, H);
  layerManager.history = history;
  const docState = { fileName: '', fileHandle: null, markClean: vi.fn() };
  const resetProjectState = vi.fn(() => history.clear());
  const intake = createFileIntake({
    layerManager,
    inpaint: { isActive: false, selection: null, pasteImage: vi.fn() },
    docState,
    showToast: vi.fn(),
    resetProjectState,
    updateInpaintPanel: vi.fn(),
    updateInpaintHistory: vi.fn()
  });
  const api = createUndoRedo({
    layerManager,
    history,
    renderer: { requestRender: vi.fn() },
    moveTool: { resetTransformBox: vi.fn() },
    getActiveTool: () => 'brush',
    onPixelsChanged: vi.fn()
  });
  return { history, layerManager, docState, resetProjectState, intake, api };
}

const names = (lm) => lm.layers.map((l) => l.name);

describe('paste as new layer: undo and redo', () => {
  let ctx;

  beforeEach(() => {
    ctx = setup();
    ctx.layerManager.addTransparentLayer('A');
    ctx.layerManager.addTransparentLayer('B');
    ctx.history.clear();
  });

  it('records one step that undo removes and redo restores as the same layer object', () => {
    const { layerManager: lm, history, intake, api } = ctx;
    lm.selectLayer(lm.layers[0].id);
    const a = lm.layers[0].id;

    intake.pasteAsNewLayer(makeImage(20, 10));
    const pasted = lm.layers[lm.layers.length - 1];
    expect(names(lm)).toEqual(['A', 'B', 'Pasted Layer 3']);
    expect(lm.selectedLayerId).toBe(pasted.id);
    expect(history.undoStack).toHaveLength(1);

    api.undo();
    expect(names(lm)).toEqual(['A', 'B']);
    expect(lm.selectedLayerId).toBe(a);
    expect(history.canUndo).toBe(false);

    api.redo();
    expect(names(lm)).toEqual(['A', 'B', 'Pasted Layer 3']);
    expect(lm.layers[2]).toBe(pasted);
    expect(lm.selectedLayerId).toBe(pasted.id);

    api.undo();
    expect(names(lm)).toEqual(['A', 'B']);
    expect(lm.selectedLayerId).toBe(a);
  });

  it('draws the image into a document-sized layer canvas as before', () => {
    const { layerManager: lm, intake } = ctx;
    const drawSpy = vi.spyOn(CanvasRenderingContext2D.prototype, 'drawImage');
    const img = makeImage(20, 10);
    intake.pasteAsNewLayer(img);
    const pasted = lm.layers[lm.layers.length - 1];
    expect(pasted.canvas.width).toBe(W);
    expect(pasted.canvas.height).toBe(H);
    expect(drawSpy).toHaveBeenCalledWith(img, 0, 0);
    drawSpy.mockRestore();
  });

  it('a new paste after undo clears the redo step', () => {
    const { layerManager: lm, history, intake, api } = ctx;
    intake.pasteAsNewLayer(makeImage(8, 8));
    api.undo();
    expect(history.canRedo).toBe(true);
    intake.pasteAsNewLayer(makeImage(8, 8));
    expect(history.canRedo).toBe(false);
    expect(names(lm)).toEqual(['A', 'B', 'Pasted Layer 3']);
  });

  it('sizes an empty project to the pasted image and undo leaves the layer count at zero', () => {
    const empty = setup();
    const { layerManager: lm, intake, api, history } = empty;
    intake.pasteAsNewLayer(makeImage(30, 20));
    expect(lm.canvasWidth).toBe(30);
    expect(lm.canvasHeight).toBe(20);
    expect(lm.layers).toHaveLength(1);
    expect(history.undoStack).toHaveLength(1);

    api.undo();
    expect(lm.layers).toHaveLength(0);
    expect(lm.selectedLayerId).toBeNull();
    api.redo();
    expect(lm.layers).toHaveLength(1);
    expect(lm.layers[0].canvas.width).toBe(30);
  });
});

describe('new project from image', () => {
  it('leaves no undo entry, even when earlier steps existed', () => {
    const { layerManager: lm, history, docState, resetProjectState, intake, api } = setup();
    lm.addTransparentLayer('Old');
    lm.addTransparentLayer('Older');
    expect(history.canUndo).toBe(true);

    intake.createNewProjectFromImage(makeImage(64, 48), 'photo.png');
    expect(resetProjectState).toHaveBeenCalledTimes(1);
    expect(history.canUndo).toBe(false);
    expect(history.canRedo).toBe(false);
    expect(history.estimatedMemoryBytes).toBe(0);
    expect(names(lm)).toEqual(['Background (photo)']);
    expect(lm.canvasWidth).toBe(64);
    expect(lm.canvasHeight).toBe(48);

    api.undo();
    expect(names(lm)).toEqual(['Background (photo)']);
    expect(docState.markClean).not.toHaveBeenCalled();
  });

  it('marks the new project clean after the layer-change notification', async () => {
    const { layerManager: lm, docState, intake } = setup();
    intake.createNewProjectFromImage(makeImage(16, 16), 'shot.jpg');
    expect(lm.layers[0].name).toBe('Background (shot)');
    await Promise.resolve();
    expect(docState.markClean).toHaveBeenCalledTimes(1);
  });
});

describe('add image as layer through the paste handler', () => {
  let ctx;
  let OriginalImage;
  let originalCreate;
  let originalRevoke;

  beforeAll(() => {
    OriginalImage = globalThis.Image;
    originalCreate = URL.createObjectURL;
    originalRevoke = URL.revokeObjectURL;
    // Browsers decode images asynchronously; this stub fires onload with a fixed size.
    globalThis.Image = function FakeImage() {
      const img = makeImage(24, 16);
      Object.defineProperty(img, 'src', {
        set() {
          queueMicrotask(() => img.onload && img.onload());
        }
      });
      return img;
    };
    URL.createObjectURL = vi.fn(() => 'blob:test');
    URL.revokeObjectURL = vi.fn();
    // One intake for the whole block: the paste listener stays on document.
    ctx = setup();
    ctx.intake.attachPasteHandler();
  });

  afterAll(() => {
    globalThis.Image = OriginalImage;
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    delete document.body.dataset.activeApp;
  });

  beforeEach(() => {
    ctx.layerManager.clearAll();
    ctx.layerManager.addTransparentLayer('Base');
    ctx.history.clear();
    document.body.dataset.activeApp = 'psd';
  });

  function dispatchImagePaste() {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    const blob = new Blob(['png'], { type: 'image/png' });
    Object.defineProperty(event, 'clipboardData', {
      value: { items: [{ type: 'image/png', getAsFile: () => blob }] }
    });
    document.dispatchEvent(event);
    return event;
  }

  const flushLoad = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('adds the image as one undoable layer; undo, redo, undo', async () => {
    const { layerManager: lm, history, api } = ctx;
    const base = lm.layers[0].id;
    const event = dispatchImagePaste();
    expect(event.defaultPrevented).toBe(true);
    await flushLoad();

    expect(names(lm)).toEqual(['Base', 'Pasted Layer 2']);
    const pasted = lm.layers[1];
    expect(lm.selectedLayerId).toBe(pasted.id);
    expect(history.undoStack).toHaveLength(1);

    api.undo();
    expect(names(lm)).toEqual(['Base']);
    expect(lm.selectedLayerId).toBe(base);

    api.redo();
    expect(names(lm)).toEqual(['Base', 'Pasted Layer 2']);
    expect(lm.layers[1]).toBe(pasted);

    api.undo();
    expect(names(lm)).toEqual(['Base']);
    expect(history.canRedo).toBe(true);
  });

  it('ignores image pastes while another app is active', async () => {
    const { layerManager: lm, history } = ctx;
    document.body.dataset.activeApp = 'other';
    dispatchImagePaste();
    await flushLoad();
    expect(names(lm)).toEqual(['Base']);
    expect(history.canUndo).toBe(false);
  });
});
