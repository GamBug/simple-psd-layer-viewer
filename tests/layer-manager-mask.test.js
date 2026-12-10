import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { LayerManager } from '../src/layer-manager.js';
import { HistoryManager } from '../src/history.js';

const proto = CanvasRenderingContext2D.prototype;

describe('LayerManager masks', () => {
  let lm;
  let history;
  let id;

  beforeEach(() => {
    lm = new LayerManager();
    lm.setCanvasSize(40, 30);
    history = new HistoryManager();
    lm.history = history;
    id = lm.addTransparentLayer('Layer');
    history.clear(); // setup is not part of the history under test
  });

  afterEach(() => vi.restoreAllMocks());

  it('leaves layers without a mask untouched', () => {
    expect(lm.getLayer(id).mask).toBeNull();
    expect(lm.getMask(id)).toBeNull();
    expect(lm.getEditTarget()).toBe('layer');
  });

  it('adds a revealing document-sized mask and targets it', () => {
    const fillRect = vi.spyOn(proto, 'fillRect');
    const mask = lm.addMask(id);

    expect(mask).toBe(lm.getMask(id));
    expect([mask.canvas.width, mask.canvas.height]).toEqual([40, 30]);
    expect([mask.enabled, mask.linked]).toEqual([true, true]);
    expect(fillRect).toHaveBeenCalledWith(0, 0, 40, 30);
    expect(lm.getEditTarget()).toBe('mask');
  });

  it('adds a hiding mask without painting', () => {
    const fillRect = vi.spyOn(proto, 'fillRect');
    lm.addMask(id, { fill: 'hide' });
    expect(fillRect).not.toHaveBeenCalled();
  });

  it('adds a mask from a selection bitmap', () => {
    const put = vi.spyOn(proto, 'putImageData');
    lm.addMask(id, { fromSelection: { x: 1, y: 2, w: 2, h: 1, data: Uint8Array.from([1, 0]) } });
    const [image, x, y] = put.mock.calls[0];
    expect([x, y, image.data[3], image.data[7]]).toEqual([1, 2, 255, 0]);
  });

  it('refuses a second mask, an unknown layer and a bad fill', () => {
    const other = lm.addTransparentLayer('Other');
    history.clear();
    lm.addMask(id);
    expect(lm.addMask(id)).toBeNull();
    expect(lm.addMask('missing')).toBeNull();
    expect(() => lm.addMask(other, { fill: 'x' })).toThrow(/Invalid mask fill/);
    expect(history.undoStack).toHaveLength(1);
  });

  it('falls back to the layer target when the selected layer has no mask', () => {
    lm.addMask(id);
    const other = lm.addTransparentLayer('No mask');
    expect(lm.selectedLayerId).toBe(other);
    expect(lm.getEditTarget()).toBe('layer');
    lm.selectLayer(id);
    expect(lm.getEditTarget()).toBe('mask');
    lm.setEditTarget('layer');
    expect(lm.getEditTarget()).toBe('layer');
    lm.setEditTarget('bogus');
    expect(lm.editTarget).toBe('layer');
  });

  it('does not steal the edit target when masking an unselected layer', () => {
    const other = lm.addTransparentLayer('Selected');
    lm.addMask(id);
    expect(lm.selectedLayerId).toBe(other);
    expect(lm.editTarget).toBe('layer');
  });

  it('records add, remove and flag changes in history', () => {
    lm.addMask(id);
    lm.toggleMaskEnabled(id);
    lm.toggleMaskLinked(id);
    lm.removeMask(id);
    expect(history.undoStack.map((e) => e.type)).toEqual(['mask-state', 'mask-flags', 'mask-flags', 'mask-state']);
    expect(history.undoStack[0].mask).toBeNull();
    expect(history.undoStack[1]).toMatchObject({ enabled: true, linked: true });
    expect(history.undoStack[3].mask).not.toBeNull();
  });

  it('works without a history', () => {
    lm.history = null;
    expect(() => { lm.addMask(id); lm.toggleMaskEnabled(id); lm.removeMask(id); }).not.toThrow();
  });

  it('toggles enabled and linked', () => {
    lm.addMask(id);
    expect(lm.toggleMaskEnabled(id)).toBe(true);
    expect(lm.getMask(id).enabled).toBe(false);
    lm.toggleMaskEnabled(id);
    expect(lm.getMask(id).enabled).toBe(true);
    lm.toggleMaskLinked(id);
    expect(lm.getMask(id).linked).toBe(false);
    expect(lm.toggleMaskEnabled('missing')).toBe(false);
    expect(lm.toggleMaskEnabled(lm.addTransparentLayer('Plain'))).toBe(false);
  });

  describe('removeMask', () => {
    it('discards the mask without touching pixels', () => {
      lm.addMask(id);
      const draw = vi.spyOn(lm.getLayer(id).canvas.getContext('2d'), 'drawImage');
      expect(lm.removeMask(id)).toBe(true);
      expect(lm.getMask(id)).toBeNull();
      expect(lm.getEditTarget()).toBe('layer');
      expect(draw).not.toHaveBeenCalled();
      expect(history.undoStack.at(-1).imageData).toBeUndefined();
    });

    it('applies an enabled mask into the layer pixels and keeps the old pixels for undo', () => {
      const mask = lm.addMask(id);
      const layerCtx = lm.getLayer(id).canvas.getContext('2d');
      const calls = [];
      vi.spyOn(layerCtx, 'drawImage').mockImplementation((src) => {
        calls.push([src, layerCtx.globalCompositeOperation]);
      });
      lm.removeMask(id, { apply: true });

      expect(calls).toEqual([[mask.canvas, 'destination-in']]);
      const entry = history.undoStack.at(-1);
      expect([entry.imageData.width, entry.imageData.height]).toEqual([40, 30]);
      expect(entry.mask).toBe(mask);
    });

    it('discards a disabled mask on apply because it was not visible', () => {
      lm.addMask(id);
      lm.toggleMaskEnabled(id);
      const draw = vi.spyOn(lm.getLayer(id).canvas.getContext('2d'), 'drawImage');
      lm.removeMask(id, { apply: true });
      expect(draw).not.toHaveBeenCalled();
      expect(history.undoStack.at(-1).imageData).toBeUndefined();
    });

    it('ignores alpha lock when applying', () => {
      lm.addMask(id);
      lm.getLayer(id).alphaLock = true;
      const draw = vi.spyOn(lm.getLayer(id).canvas.getContext('2d'), 'drawImage');
      lm.removeMask(id, { apply: true });
      expect(draw).toHaveBeenCalledTimes(1);
    });

    it('returns false for layers without a mask', () => {
      expect(lm.removeMask(id)).toBe(false);
      expect(lm.removeMask('missing')).toBe(false);
    });
  });

  describe('duplicateLayer', () => {
    it('copies the mask into an independent canvas and keeps its flags', () => {
      const mask = lm.addMask(id);
      lm.toggleMaskEnabled(id);
      const dupId = lm.duplicateLayer(id);
      const dupMask = lm.getMask(dupId);

      expect(dupMask).not.toBe(mask);
      expect(dupMask.canvas).not.toBe(mask.canvas);
      expect([dupMask.canvas.width, dupMask.canvas.height]).toEqual([40, 30]);
      expect([dupMask.enabled, dupMask.linked]).toEqual([false, true]);
    });

    it('gives a mask-less layer a null mask', () => {
      expect(lm.getMask(lm.duplicateLayer(id))).toBeNull();
    });
  });

  describe('mergeDown', () => {
    it('draws both layers through their enabled masks and produces an unmasked layer', () => {
      const lower = id;
      const upper = lm.addTransparentLayer('Upper');
      lm.addMask(lower);
      lm.addMask(upper);
      const lowerLayer = lm.getLayer(lower);
      const upperLayer = lm.getLayer(upper);
      const maskCanvases = [lowerLayer.mask.canvas, upperLayer.mask.canvas];
      const draw = vi.spyOn(proto, 'drawImage').mockImplementation(function (src) {
        draw.calls.push({ src, op: this.globalCompositeOperation, target: this.canvas });
      });
      draw.calls = [];

      const merged = lm.mergeDown();

      expect(merged.mask).toBeNull();
      const maskDraws = draw.calls.filter((c) => c.op === 'destination-in');
      expect(maskDraws.map((c) => c.src)).toEqual(maskCanvases);
      // Layer pixels are drawn onto scratch canvases, never onto the layers themselves.
      expect(draw.calls.some((c) => c.target === lowerLayer.canvas || c.target === upperLayer.canvas)).toBe(false);
    });

    it('ignores disabled masks when merging', () => {
      const lower = id;
      const upper = lm.addTransparentLayer('Upper');
      lm.addMask(lower);
      lm.toggleMaskEnabled(lower);
      const sources = [lm.getLayer(lower).canvas, lm.getLayer(upper).canvas];
      const draw = vi.spyOn(proto, 'drawImage');

      lm.mergeDown();

      expect(draw.mock.calls.map((c) => c[0])).toEqual(sources);
    });
  });

  it('accepts a mask through addLayer and normalizes it', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 40;
    canvas.height = 30;
    const maskCanvas = document.createElement('canvas');
    const newId = lm.addLayer('Imported', canvas, 1, true, 'source-over', false, { canvas: maskCanvas, enabled: false });
    expect(lm.getMask(newId)).toEqual({ canvas: maskCanvas, enabled: false, linked: true });
  });

  it('resets the edit target on clearAll', () => {
    lm.addMask(id);
    lm.clearAll();
    expect(lm.editTarget).toBe('layer');
  });
});
