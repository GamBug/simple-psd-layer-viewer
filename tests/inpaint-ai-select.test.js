import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { LayerManager } from '../src/layer-manager.js';
import { HistoryManager } from '../src/history.js';
import { InpaintManager } from '../src/inpaint.js';

const removeBackground = vi.hoisted(() => vi.fn());
vi.mock('@imgly/background-removal', () => ({ removeBackground }));

const CW = 100;
const CH = 80;

function setup() {
  const layerManager = new LayerManager();
  layerManager.setCanvasSize(CW, CH);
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
  const inpaint = new InpaintManager(document.createElement('canvas'), layerManager, renderer, history);
  inpaint.notify = vi.fn();
  return { layerManager, inpaint, bottomId, targetId };
}

function selectRect(inpaint, x, y, w, h) {
  inpaint.selection = { x, y, w, h, polygon: null };
  inpaint.isActive = true;
}

/** Records every drawImage with its target; draws nothing. */
function recordDraws() {
  const draws = [];
  vi.spyOn(CanvasRenderingContext2D.prototype, 'drawImage').mockImplementation(function (source, ...rest) {
    draws.push({ target: this.canvas, source, args: rest });
  });
  return draws;
}

describe('AI Select reads what the user sees', () => {
  let env;
  let draws;
  beforeEach(() => {
    removeBackground.mockReset();
    removeBackground.mockResolvedValue(null);
    draws = recordDraws();
    env = setup();
  });
  afterEach(() => { vi.restoreAllMocks(); });

  /** Draws that paint a layer (or mask) canvas into the region composite. */
  const intoRegion = () => draws.filter(d => d.source.width === CW && d.source.height === CH);
  /** The draw that copies the region composite into the crop canvas handed to the model. */
  const cropDraw = () => {
    const region = intoRegion()[0].target;
    return draws.find(d => d.source === region);
  };

  it('feeds the model the region composite of the visible layers, not the raw selected layer', async () => {
    const { inpaint, layerManager, targetId } = env;
    selectRect(inpaint, 20, 10, 30, 20);
    draws.length = 0;

    await expect(inpaint.aiAutoSelect()).resolves.toBe(false);

    expect(removeBackground).toHaveBeenCalledTimes(1);
    const fromLayers = intoRegion();
    // Every visible layer is drawn into the composite, only over the selection box.
    expect(fromLayers.map(d => d.source)).toEqual(layerManager.layers.map(l => l.canvas));
    expect(fromLayers[0].args).toEqual([20, 10, 30, 20, 0, 0, 30, 20]);
    // The crop is a copy of that composite; the raw layer canvas is never drawn into it.
    const crop = cropDraw();
    expect(crop.target).not.toBe(fromLayers[0].target);
    expect(crop.target).toMatchObject({ width: 30, height: 20 });
    expect(crop.source).not.toBe(layerManager.getLayer(targetId).canvas);
    expect(crop.args).toEqual([0, 0]);
  });

  it('reads a masked layer through its enabled mask and skips a hidden layer', async () => {
    const { inpaint, layerManager, bottomId, targetId } = env;
    layerManager.addMask(targetId, { fill: 'hide' });
    layerManager.getLayer(bottomId).visible = false;
    selectRect(inpaint, 20, 10, 30, 20);
    draws.length = 0;

    await inpaint.aiAutoSelect();

    const target = layerManager.getLayer(targetId);
    const hidden = layerManager.getLayer(bottomId);
    expect(draws.some(d => d.source === hidden.canvas)).toBe(false);
    // The masked layer is first drawn into the scratch, then cut by its mask, and only
    // that scratch (never the raw layer canvas) reaches the region composite.
    const scratchDraws = draws.filter(d => d.source === target.canvas || d.source === target.mask.canvas);
    expect(scratchDraws.map(d => d.source)).toEqual([target.canvas, target.mask.canvas]);
    const scratch = scratchDraws[0].target;
    expect(draws.filter(d => d.source === scratch)).toHaveLength(1);
    expect(cropDraw().source).not.toBe(target.canvas);
  });

  it('clamps a selection that sticks out of the document and keeps the crop box size', async () => {
    const { inpaint } = env;
    selectRect(inpaint, -10, 70, 30, 20);
    draws.length = 0;

    await inpaint.aiAutoSelect();

    const crop = cropDraw();
    expect(crop.source).toMatchObject({ width: 20, height: 10 });
    expect(crop.target).toMatchObject({ width: 30, height: 20 });
    expect(crop.args).toEqual([10, 0]);
  });

  it('refuses a selection entirely outside the document without calling the model', async () => {
    selectRect(env.inpaint, 500, 500, 30, 20);

    await expect(env.inpaint.aiAutoSelect()).resolves.toBe(false);
    expect(removeBackground).not.toHaveBeenCalled();
  });

  it('still discards the result when the selection is cleared while the model runs', async () => {
    const { inpaint } = env;
    selectRect(inpaint, 20, 10, 30, 20);
    removeBackground.mockImplementation(async () => {
      inpaint.clearSelection();
      return new Blob(['x'], { type: 'image/png' });
    });

    await expect(inpaint.aiAutoSelect()).resolves.toBeNull();
    expect(inpaint.selection).toBeNull();
  });
});
