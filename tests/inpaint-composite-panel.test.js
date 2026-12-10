import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { LayerManager } from '../src/layer-manager.js';
import { HistoryManager } from '../src/history.js';
import { createUndoRedo } from '../src/undo-redo.js';
import {
  InpaintManager,
  INPAINT_LAYER_MEMORY_LIMIT_BYTES,
  countInpaintLayers,
  blendMaskFor
} from '../src/inpaint.js';

const CW = 100;
const CH = 80;

function setup({ width = CW, height = CH, keepEditable = true } = {}) {
  const layerManager = new LayerManager();
  layerManager.setCanvasSize(width, height);
  const bottomId = layerManager.addTransparentLayer('Bottom');
  const targetId = layerManager.addTransparentLayer('Target');
  layerManager.selectLayer(targetId);

  const history = new HistoryManager();
  layerManager.history = history;
  const renderer = {
    inpaintPreview: null,
    selectionRect: null,
    selectionPolygon: null,
    selectionMask: null,
    selectionOverlay: null,
    requestRender: vi.fn(),
    render: vi.fn()
  };
  const inpaintCanvas = document.createElement('canvas');
  const inpaint = new InpaintManager(inpaintCanvas, layerManager, renderer, history);
  inpaint.notify = vi.fn();
  inpaint.keepEditable = keepEditable;
  inpaint.featherRadius = 4;

  const undoRedo = createUndoRedo({
    layerManager,
    history,
    renderer,
    moveTool: { resetTransformBox: vi.fn() },
    getActiveTool: () => 'rect-select',
    onPixelsChanged: vi.fn()
  });
  return { layerManager, history, renderer, inpaint, inpaintCanvas, undoRedo, bottomId, targetId };
}

function selectRect(inpaint, x, y, w, h) {
  inpaint.selection = { x, y, w, h, polygon: null };
  inpaint.isActive = true;
  inpaint._syncSelectionOverlay();
}

function paste(inpaint) {
  const image = document.createElement('canvas');
  image.width = 8;
  image.height = 8;
  expect(inpaint.pasteImage(image)).toBe(true);
}

const names = (lm) => lm.layers.map(l => l.name);

/** Records every drawImage with the context state at call time; draws nothing. */
function recordDraws() {
  const draws = [];
  vi.spyOn(CanvasRenderingContext2D.prototype, 'drawImage').mockImplementation(function (source, ...rest) {
    draws.push({
      target: this.canvas,
      source,
      args: rest,
      alpha: this.globalAlpha,
      op: this.globalCompositeOperation
    });
  });
  return draws;
}

describe('Panel thumbnail and Copy ảnh show the composite the user sees', () => {
  let env;
  let draws;
  // The recorder is installed first: the mock binds drawImage when a context is created.
  beforeEach(() => { draws = recordDraws(); env = setup(); });
  afterEach(() => { vi.restoreAllMocks(); });

  /** The composite canvas the panel was last painted from. */
  function panelSource(inpaintCanvas) {
    const call = draws.filter(d => d.target === inpaintCanvas).at(-1);
    expect(call).toBeDefined();
    return call.source;
  }

  it('paints the selection box from every visible layer bottom to top, not from the selected layer alone', () => {
    const { inpaint, inpaintCanvas, layerManager, targetId, bottomId } = env;
    draws.length = 0;
    selectRect(inpaint, 20, 10, 30, 20);
    inpaint._extractToPanel();

    const source = panelSource(inpaintCanvas);
    expect(source).not.toBe(layerManager.getLayer(targetId).canvas);
    expect(source).toMatchObject({ width: 30, height: 20 });
    const fromLayers = draws.filter(d => d.target === source);
    expect(fromLayers.map(d => d.source)).toEqual([
      layerManager.getLayer(bottomId).canvas,
      layerManager.getLayer(targetId).canvas
    ]);
    // Only the selection box is read from each layer.
    expect(fromLayers[0].args).toEqual([20, 10, 30, 20, 0, 0, 30, 20]);
  });

  it('applies opacity and blend mode and skips hidden or fully transparent layers', () => {
    const { inpaint, inpaintCanvas, layerManager, bottomId, targetId } = env;
    const hiddenId = layerManager.addTransparentLayer('Hidden');
    const invisibleId = layerManager.addTransparentLayer('Zero');
    layerManager.getLayer(hiddenId).visible = false;
    layerManager.getLayer(invisibleId).opacity = 0;
    layerManager.getLayer(targetId).opacity = 0.4;
    layerManager.getLayer(targetId).blendMode = 'multiply';
    layerManager.selectLayer(targetId);

    draws.length = 0;
    selectRect(inpaint, 20, 10, 30, 20);
    inpaint._extractToPanel();

    const fromLayers = draws.filter(d => d.target === panelSource(inpaintCanvas));
    expect(fromLayers.map(d => d.source)).toEqual([
      layerManager.getLayer(bottomId).canvas,
      layerManager.getLayer(targetId).canvas
    ]);
    expect(fromLayers[1]).toMatchObject({ alpha: 0.4, op: 'multiply' });
  });

  it('draws a masked layer through its mask but ignores a disabled mask', () => {
    const { inpaint, inpaintCanvas, layerManager, targetId } = env;
    const mask = layerManager.addMask(targetId, { fill: 'hide' });
    expect(mask).toBeTruthy();
    const target = layerManager.getLayer(targetId);

    draws.length = 0;
    selectRect(inpaint, 20, 10, 30, 20);
    inpaint._extractToPanel();
    let source = panelSource(inpaintCanvas);
    const masked = draws.filter(d => d.target === source).at(-1);
    // The layer reaches the composite through the shared region-sized scratch canvas.
    expect(masked.source).not.toBe(target.canvas);
    const scratchDraws = draws.filter(d => d.target === masked.source);
    expect(scratchDraws.map(d => [d.source, d.op])).toEqual([
      [target.canvas, 'source-over'],
      [target.mask.canvas, 'destination-in']
    ]);

    target.mask.enabled = false;
    draws.length = 0;
    inpaint._extractToPanel();
    source = panelSource(inpaintCanvas);
    expect(draws.filter(d => d.target === source).at(-1).source).toBe(target.canvas);
  });

  it('after an Inpaint commit the thumbnail includes the layers below and the patch layer', () => {
    const { inpaint, inpaintCanvas, layerManager } = env;
    selectRect(inpaint, 20, 10, 30, 20);
    paste(inpaint);
    draws.length = 0;

    expect(inpaint.commitPendingPlacement()).toBe(true);

    const created = layerManager.getLayer(layerManager.selectedLayerId);
    expect(created.name).toBe('Inpaint 1');
    const source = panelSource(inpaintCanvas);
    expect(inpaintCanvas).toMatchObject({ width: 30, height: 20 });
    const sources = draws.filter(d => d.target === source).map(d => d.source);
    // Bottom, Target, then the masked Inpaint layer (scratch canvas, never its raw canvas).
    expect(sources).toHaveLength(3);
    expect(sources).not.toContain(created.canvas);
  });

  it('keeps the destructive commit thumbnail on the composite too', () => {
    const e = setup({ keepEditable: false });
    selectRect(e.inpaint, 20, 10, 30, 20);
    paste(e.inpaint);
    draws.length = 0;

    expect(e.inpaint.commitPendingPlacement()).toBe(true);

    const source = panelSource(e.inpaintCanvas);
    expect(draws.filter(d => d.target === source)).toHaveLength(2);
  });

  describe('Copy ảnh', () => {
    let write;
    beforeEach(() => {
      write = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { write }, configurable: true });
      globalThis.ClipboardItem = class { constructor(items) { this.items = items; } };
    });
    afterEach(() => { delete globalThis.ClipboardItem; });

    it('re-composites on copy so a layer hidden after selecting is not copied', async () => {
      const { inpaint, inpaintCanvas, layerManager, bottomId, targetId } = env;
      selectRect(inpaint, 20, 10, 30, 20);
      inpaint._extractToPanel();

      layerManager.getLayer(bottomId).visible = false;
      draws.length = 0;
      expect(await inpaint.copyToClipboard()).toBe(true);

      const source = panelSource(inpaintCanvas);
      expect(draws.filter(d => d.target === source).map(d => d.source))
        .toEqual([layerManager.getLayer(targetId).canvas]);
      expect(write).toHaveBeenCalledTimes(1);
    });

    it('copies the composite, not the patch layer, once the Inpaint layer is selected', async () => {
      const { inpaint, inpaintCanvas, layerManager } = env;
      selectRect(inpaint, 20, 10, 30, 20);
      paste(inpaint);
      inpaint.commitPendingPlacement();
      const created = layerManager.getLayer(layerManager.selectedLayerId);

      draws.length = 0;
      expect(await inpaint.copyToClipboard()).toBe(true);

      const source = panelSource(inpaintCanvas);
      const sources = draws.filter(d => d.target === source).map(d => d.source);
      expect(sources).toHaveLength(3);
      expect(sources).not.toContain(created.canvas);
      expect(write).toHaveBeenCalledTimes(1);
    });

    it('refuses to copy without an active selection', async () => {
      expect(await env.inpaint.copyToClipboard()).toBe(false);
      expect(write).not.toHaveBeenCalled();
    });
  });
});

describe('Stacked Inpaint layers and the memory limit', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('stacks a refinement inside the previous patch box directly above it with the next name', () => {
    const env = setup();
    const { inpaint, layerManager, history, undoRedo } = env;
    selectRect(inpaint, 20, 10, 30, 20);
    paste(inpaint);
    inpaint.commitPendingPlacement();
    const first = layerManager.getLayer(layerManager.selectedLayerId);

    // A selection fully inside the first patch box, made while the Inpaint layer is selected.
    selectRect(inpaint, 25, 15, 10, 8);
    paste(inpaint);
    inpaint.commitPendingPlacement();

    expect(names(layerManager)).toEqual(['Bottom', 'Target', 'Inpaint 1', 'Inpaint 2']);
    expect(layerManager.getLayer(layerManager.selectedLayerId).name).toBe('Inpaint 2');
    expect(history.undoStack).toHaveLength(2);

    undoRedo.undo();
    expect(names(layerManager)).toEqual(['Bottom', 'Target', 'Inpaint 1']);
    expect(layerManager.selectedLayerId).toBe(first.id);
  });

  it('never reuses a name after an Inpaint layer was removed from the middle', () => {
    const env = setup();
    const { inpaint, layerManager } = env;
    for (let i = 0; i < 3; i++) {
      selectRect(inpaint, 20, 10, 30, 20);
      paste(inpaint);
      inpaint.commitPendingPlacement();
    }
    const second = layerManager.layers.find(l => l.name === 'Inpaint 2');
    layerManager.removeLayer(second.id);
    layerManager.selectLayer(layerManager.layers.find(l => l.name === 'Inpaint 3').id);

    selectRect(inpaint, 20, 10, 30, 20);
    paste(inpaint);
    inpaint.commitPendingPlacement();
    expect(names(layerManager).filter(n => n.startsWith('Inpaint'))).toEqual(['Inpaint 1', 'Inpaint 3', 'Inpaint 4']);
  });

  it('counts only generated Inpaint names', () => {
    expect(countInpaintLayers([])).toBe(0);
    expect(countInpaintLayers([
      { name: 'Inpaint 1' }, { name: 'Inpaint 12' }, { name: 'Inpaint copy' },
      { name: 'My Inpaint 3' }, { name: 'inpaint 4' }, {}
    ])).toBe(2);
  });

  it('keeps the estimate exact across several stacked layers and refuses the one that crosses the limit', () => {
    // 5000 x 5000 x 4 = 100 MB per canvas; every Inpaint layer adds its canvas plus its mask.
    const perCanvas = 5000 * 5000 * 4;
    const env = setup({ width: 5000, height: 5000 });
    const { inpaint, layerManager, history } = env;
    const baseBytes = 2 * perCanvas;

    for (let n = 1; n <= 3; n++) {
      selectRect(inpaint, 20, 10, 30, 20);
      paste(inpaint);
      expect(inpaint.commitPendingPlacement()).toBe(true);
      expect(inpaint.lastCommitCreatedLayer).toBe(true);
      expect(layerManager.getLayer(layerManager.selectedLayerId).name).toBe(`Inpaint ${n}`);
      // Layers + masks currently held: two base layers and n patches with a mask each.
      expect(baseBytes + n * 2 * perCanvas).toBeLessThanOrEqual(INPAINT_LAYER_MEMORY_LIMIT_BYTES);
    }
    expect(inpaint.notify).not.toHaveBeenCalledWith(expect.anything(), 'warning');

    // Held now: 2 + 3*2 = 8 canvases = 800 MB; one more layer and mask needs 1.00 GB, exactly the
    // limit, which is allowed. The one after that needs 1.20 GB.
    selectRect(inpaint, 20, 10, 30, 20);
    paste(inpaint);
    expect(inpaint.commitPendingPlacement()).toBe(true);
    expect(inpaint.lastCommitCreatedLayer).toBe(true);
    expect(countInpaintLayers(layerManager.layers)).toBe(4);

    selectRect(inpaint, 20, 10, 30, 20);
    paste(inpaint);
    const undoDepth = history.undoStack.length;
    expect(inpaint.commitPendingPlacement()).toBe(true);
    expect(inpaint.lastCommitCreatedLayer).toBe(false);
    expect(countInpaintLayers(layerManager.layers)).toBe(4);
    expect(history.undoStack).toHaveLength(undoDepth + 1);
    expect(history.undoStack.at(-1).type).toBe('inpaint');

    const message = inpaint.notify.mock.calls.find(([, kind]) => kind === 'warning')[0];
    expect(message).toContain('đang có 4 layer Inpaint');
    expect(message).toContain('1.20 GB');
    expect(message).toContain('giới hạn 1.00 GB');
  });
});

describe('Inpaint layer versus destructive commit on a semi-transparent patch', () => {
  /** What the layer stack shows for one pixel: source-over of (patch, alpha * mask) on the backdrop. */
  function layerOverBackdrop(backdrop, patch, mask) {
    const pa = (patch[3] / 255) * (mask / 255);
    return patch.slice(0, 3).map((c, i) => c * pa + backdrop[i] * (1 - pa));
  }

  it('matches the destructive blend within one level for an opaque patch over an opaque backdrop', () => {
    const { inpaint } = setup();
    const w = 6;
    const h = 1;
    const original = new ImageData(w, h);
    const patch = new ImageData(w, h);
    for (let i = 0; i < w; i++) {
      original.data.set([200, 40, 10, 255], i * 4);
      patch.data.set([10, 120, 250, 255], i * 4);
    }
    const blend = blendMaskFor({ w, h }, 2);
    const ctx = { putImageData: vi.fn() };
    const destructive = inpaint._applyWithFeathering(ctx, patch, 0, 0, w, h, null, original, null);

    for (let i = 0; i < w; i++) {
      const mask = Math.round(blend[i] * 255);
      const shown = layerOverBackdrop(original.data.slice(i * 4, i * 4 + 3), patch.data.slice(i * 4, i * 4 + 4), mask);
      for (let c = 0; c < 3; c++) {
        expect(Math.abs(destructive.data[i * 4 + c] - shown[c])).toBeLessThanOrEqual(1);
      }
    }
  });
});
