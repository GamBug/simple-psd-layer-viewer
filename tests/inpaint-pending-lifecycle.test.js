import { describe, it, expect, afterEach, vi } from 'vitest';
import { LayerManager } from '../src/layer-manager.js';
import { HistoryManager } from '../src/history.js';
import { createUndoRedo } from '../src/undo-redo.js';
import { InpaintManager } from '../src/inpaint.js';

function setup() {
  const layerManager = new LayerManager();
  layerManager.setCanvasSize(100, 80);
  layerManager.addTransparentLayer('Bottom');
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
  const inpaint = new InpaintManager(document.createElement('canvas'), layerManager, renderer, history);
  inpaint.notify = vi.fn();
  // Mirrors main.js: every undo/redo refreshes the inpaint panel.
  const undoRedo = createUndoRedo({
    layerManager,
    history,
    renderer,
    moveTool: { resetTransformBox: vi.fn() },
    getActiveTool: () => 'rect-select',
    onPixelsChanged: () => inpaint.refreshPanel()
  });
  return { layerManager, history, renderer, inpaint, undoRedo };
}

function selectAndPaste(inpaint) {
  inpaint.selection = { x: 20, y: 10, w: 30, h: 20, polygon: null };
  inpaint.isActive = true;
  inpaint._syncSelectionOverlay();
  const image = document.createElement('canvas');
  image.width = 8;
  image.height = 8;
  expect(inpaint.pasteImage(image)).toBe(true);
}

describe('pending placement whose target layer disappears', () => {
  it('undoing the creation of the target layer cancels the placement and keeps the selection', () => {
    const { layerManager, inpaint, renderer, undoRedo } = setup();
    layerManager.addTransparentLayer('Target');
    selectAndPaste(inpaint);
    expect(inpaint.hasPendingPlacement()).toBe(true);

    undoRedo.undo();

    expect(layerManager.layers.map(l => l.name)).toEqual(['Bottom']);
    expect(inpaint.hasPendingPlacement()).toBe(false);
    expect(renderer.inpaintPreview).toBeNull();
    expect(inpaint.selection).toMatchObject({ x: 20, y: 10, w: 30, h: 20 });
    expect(inpaint.notify).toHaveBeenCalledTimes(1);
    expect(inpaint.notify.mock.calls[0][1]).toBe('warning');
  });

  it('keeps the placement when the undone step does not touch its layer', () => {
    const { layerManager, inpaint, undoRedo } = setup();
    const bottomId = layerManager.layers[0].id;
    layerManager.addTransparentLayer('Other');
    layerManager.selectLayer(bottomId);
    selectAndPaste(inpaint);

    undoRedo.undo();

    expect(layerManager.layers.map(l => l.name)).toEqual(['Bottom']);
    expect(inpaint.hasPendingPlacement()).toBe(true);
    expect(inpaint.notify).not.toHaveBeenCalled();
  });

  it('undoing the deletion of the target layer cancels the placement', () => {
    const { layerManager, inpaint, undoRedo } = setup();
    const targetId = layerManager.addTransparentLayer('Target');
    layerManager.deleteLayer(targetId);
    // Undo restores the layer; paste onto it, then undo the restore's inverse via redo.
    undoRedo.undo();
    expect(layerManager.getLayer(targetId)).not.toBeNull();
    layerManager.selectLayer(targetId);
    selectAndPaste(inpaint);

    undoRedo.redo();

    expect(layerManager.getLayer(targetId)).toBeNull();
    expect(inpaint.hasPendingPlacement()).toBe(false);
  });

  it('applying a placement whose layer was removed reports it once and clears the pending state', () => {
    const { layerManager, inpaint } = setup();
    const targetId = layerManager.addTransparentLayer('Target');
    selectAndPaste(inpaint);
    layerManager.removeLayer(targetId);

    expect(inpaint.commitPendingPlacement()).toBe(false);

    expect(inpaint.hasPendingPlacement()).toBe(false);
    expect(inpaint.notify).toHaveBeenCalledTimes(1);
  });
});

describe('panel composite scratch canvases', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  function maskedSetup() {
    const env = setup();
    const targetId = env.layerManager.addTransparentLayer('Target');
    env.layerManager.addMask(targetId, { fill: 'hide' });
    env.layerManager.selectLayer(targetId);
    return { ...env, targetId };
  }

  function select(inpaint, x, y, w, h) {
    inpaint.selection = { x, y, w, h, polygon: null };
    inpaint.isActive = true;
  }

  it('never creates a document-sized scratch canvas for a masked layer', () => {
    const { inpaint } = maskedSetup();
    const created = [];
    const create = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag, ...rest) => {
      const el = create(tag, ...rest);
      if (tag === 'canvas') created.push(el);
      return el;
    });

    select(inpaint, 20, 10, 30, 20);
    inpaint._extractToPanel();

    expect(created.length).toBeGreaterThan(0);
    for (const canvas of created) {
      expect(canvas.width).toBeLessThanOrEqual(30);
      expect(canvas.height).toBeLessThanOrEqual(20);
    }
  });

  it('reuses the same scratch canvases across refreshes', () => {
    const { inpaint } = maskedSetup();
    select(inpaint, 20, 10, 30, 20);
    inpaint._extractToPanel();
    const create = vi.spyOn(document, 'createElement');

    inpaint.refreshPanel();
    inpaint.refreshPanel();

    expect(create.mock.calls.filter(([tag]) => tag === 'canvas')).toHaveLength(0);
  });

  it('draws the masked layer through its mask from the region only, keeping the old draw order', () => {
    const { inpaint, layerManager, targetId } = maskedSetup();
    const target = layerManager.getLayer(targetId);
    const draws = [];
    vi.spyOn(CanvasRenderingContext2D.prototype, 'drawImage').mockImplementation(function (source, ...args) {
      draws.push({ target: this.canvas, source, args, op: this.globalCompositeOperation });
    });

    select(inpaint, 20, 10, 30, 20);
    inpaint._extractToPanel();

    const maskedDraws = draws.filter(d => d.source === target.canvas || d.source === target.mask.canvas);
    expect(maskedDraws.map(d => [d.source, d.op])).toEqual([
      [target.canvas, 'source-over'],
      [target.mask.canvas, 'destination-in']
    ]);
    for (const d of maskedDraws) expect(d.args).toEqual([20, 10, 30, 20, 0, 0, 30, 20]);
    // The masked region reaches the composite from the scratch canvas at offset 0.
    const scratch = maskedDraws[0].target;
    const intoComposite = draws.find(d => d.source === scratch);
    expect(intoComposite.args).toEqual([0, 0, 30, 20, 0, 0, 30, 20]);
  });

  it('releases the scratch canvases when the selection is cleared and recreates them on demand', () => {
    const { inpaint } = maskedSetup();
    select(inpaint, 20, 10, 30, 20);
    inpaint._extractToPanel();
    const region = inpaint._regionCanvas;
    const scratch = inpaint._regionCompositor._canvas;
    expect(region).toBeTruthy();
    expect(scratch).toBeTruthy();

    inpaint.clearSelection();

    expect(inpaint._regionCanvas).toBeNull();
    expect(inpaint._regionCompositor._canvas).toBeNull();
    expect([region.width, region.height, scratch.width, scratch.height]).toEqual([0, 0, 0, 0]);

    select(inpaint, 5, 5, 10, 10);
    inpaint._extractToPanel();
    expect(inpaint._regionCanvas).toMatchObject({ width: 10, height: 10 });
  });
});
