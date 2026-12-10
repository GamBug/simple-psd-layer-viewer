import { describe, it, expect, beforeEach, vi } from 'vitest';
import { LayerManager } from '../src/layer-manager.js';
import { HistoryManager } from '../src/history.js';
import { createUndoRedo, isEntryApplicable } from '../src/undo-redo.js';

const W = 40;
const H = 30;
const LAYER_BYTES = W * H * 4;

function setup(history = new HistoryManager()) {
  const lm = new LayerManager();
  lm.setCanvasSize(W, H);
  lm.history = history;
  const onChange = vi.fn();
  lm.onChange = onChange;
  const api = createUndoRedo({
    layerManager: lm,
    history,
    renderer: { requestRender: vi.fn() },
    moveTool: { resetTransformBox: vi.fn() },
    getActiveTool: () => 'brush',
    onPixelsChanged: vi.fn()
  });
  return { lm, history, api, onChange };
}

const names = (lm) => lm.layers.map((l) => l.name);

describe('structural undo / redo', () => {
  let lm, history, api, a, b, c;

  beforeEach(() => {
    ({ lm, history, api } = setup());
    a = lm.addTransparentLayer('A');
    b = lm.addTransparentLayer('B');
    c = lm.addTransparentLayer('C');
    history.clear(); // three layers are the starting point
  });

  describe('add layer', () => {
    it('undo removes the new layer and reselects the previous one; redo brings the same layer back', () => {
      lm.selectLayer(a);
      const id = lm.addTransparentLayer('New');
      const layer = lm.getLayer(id);
      expect(names(lm)).toEqual(['A', 'New', 'B', 'C']);

      api.undo();
      expect(names(lm)).toEqual(['A', 'B', 'C']);
      expect(lm.selectedLayerId).toBe(a);
      api.redo();
      expect(lm.layers[1]).toBe(layer);
      expect(lm.selectedLayerId).toBe(id);
      api.undo();
      expect(names(lm)).toEqual(['A', 'B', 'C']);
    });
  });

  describe('delete layer', () => {
    it('undo restores the same layer object, with its mask, at the same index and selects it', () => {
      lm.addMask(b);
      history.clear();
      const layer = lm.getLayer(b);
      const mask = layer.mask;
      lm.selectLayer(b);

      expect(lm.deleteLayer(b)).toBe(true);
      expect(names(lm)).toEqual(['A', 'C']);
      expect(history.undoStack).toHaveLength(1);

      api.undo();
      expect(names(lm)).toEqual(['A', 'B', 'C']);
      expect(lm.layers[1]).toBe(layer);
      expect(lm.layers[1].mask).toBe(mask);
      expect(lm.selectedLayerId).toBe(b);
    });

    it('cycles undo, redo, undo and restores the selection each time', () => {
      lm.selectLayer(c);
      lm.deleteLayer(c);
      expect(lm.selectedLayerId).toBe(b);

      api.undo();
      expect(lm.selectedLayerId).toBe(c);
      expect(lm.layers[2].id).toBe(c);
      api.redo();
      expect(names(lm)).toEqual(['A', 'B']);
      expect(lm.selectedLayerId).toBe(b);
      api.undo();
      expect(names(lm)).toEqual(['A', 'B', 'C']);
      expect(lm.selectedLayerId).toBe(c);
    });

    it('deletes the bottom layer and restores it at index 0', () => {
      lm.deleteLayer(a);
      expect(names(lm)).toEqual(['B', 'C']);
      api.undo();
      expect(names(lm)).toEqual(['A', 'B', 'C']);
    });

    it('records nothing for an unknown id', () => {
      expect(lm.deleteLayer('missing')).toBe(false);
      expect(history.canUndo).toBe(false);
    });

    it('raw removeLayer stays out of history', () => {
      lm.removeLayer(c);
      expect(history.canUndo).toBe(false);
    });
  });

  describe('duplicate layer', () => {
    it('undo removes the copy and selects the source; redo restores the same copy', () => {
      lm.selectLayer(b);
      const copyId = lm.duplicateLayer(b);
      const copy = lm.getLayer(copyId);
      expect(names(lm)).toEqual(['A', 'B', 'B copy', 'C']);

      api.undo();
      expect(names(lm)).toEqual(['A', 'B', 'C']);
      expect(lm.selectedLayerId).toBe(b);
      api.redo();
      expect(lm.layers[2]).toBe(copy);
      expect(lm.selectedLayerId).toBe(copyId);
      api.undo();
      expect(names(lm)).toEqual(['A', 'B', 'C']);
    });

    it('keeps the copy mask independent through the cycle', () => {
      lm.addMask(b);
      history.clear();
      const copyId = lm.duplicateLayer(b);
      const copyMask = lm.getLayer(copyId).mask;
      api.undo();
      api.redo();
      expect(lm.getLayer(copyId).mask).toBe(copyMask);
      expect(lm.getLayer(copyId).mask).not.toBe(lm.getLayer(b).mask);
    });
  });

  describe('merge down', () => {
    it('undo restores both original layers and removes the merged one', () => {
      lm.addMask(c);
      history.clear();
      const upper = lm.getLayer(c);
      const lower = lm.getLayer(b);
      lm.selectLayer(c);

      const merged = lm.mergeDown();
      expect(names(lm)).toEqual(['A', 'C + B']);
      expect(history.undoStack).toHaveLength(1);

      api.undo();
      expect(lm.layers[1]).toBe(lower);
      expect(lm.layers[2]).toBe(upper);
      expect(upper.mask).not.toBeNull();
      expect(lm.getLayer(merged.id)).toBeNull();
      expect(lm.selectedLayerId).toBe(c);
    });

    it('cycles undo, redo, undo with the same layer objects', () => {
      lm.selectLayer(c);
      const merged = lm.mergeDown();
      const original = [...lm.layers];

      api.undo();
      expect(names(lm)).toEqual(['A', 'B', 'C']);
      api.redo();
      expect(lm.layers).toEqual(original);
      expect(lm.layers[1]).toBe(merged);
      expect(lm.selectedLayerId).toBe(merged.id);
      api.undo();
      expect(names(lm)).toEqual(['A', 'B', 'C']);
      expect(lm.selectedLayerId).toBe(c);
    });

    it('does not consume a step when there is nothing to merge', () => {
      lm.selectLayer(a);
      expect(lm.mergeDown()).toBeNull();
      expect(history.canUndo).toBe(false);
    });

    it('cannot be applied once the merged layer is gone', () => {
      lm.selectLayer(c);
      const merged = lm.mergeDown();
      lm.removeLayer(merged.id);
      expect(isEntryApplicable(history.undoStack[0], lm)).toBe(false);
    });
  });

  describe('reorder', () => {
    it('move up and move down are one step each and undo/redo/undo', () => {
      lm.moveLayerUp(a);
      expect(names(lm)).toEqual(['B', 'A', 'C']);
      lm.moveLayerDown(c);
      expect(names(lm)).toEqual(['B', 'C', 'A']);
      expect(history.undoStack).toHaveLength(2);

      api.undo();
      expect(names(lm)).toEqual(['B', 'A', 'C']);
      api.undo();
      expect(names(lm)).toEqual(['A', 'B', 'C']);
      api.redo();
      api.redo();
      expect(names(lm)).toEqual(['B', 'C', 'A']);
      api.undo();
      expect(names(lm)).toEqual(['B', 'A', 'C']);
    });

    it('records a drag reorder only when asked, and restores the old index', () => {
      lm.reorderLayer(0, 2);
      expect(history.canUndo).toBe(false);
      expect(names(lm)).toEqual(['B', 'C', 'A']);
      lm.reorderLayer(2, 0, { record: true });
      expect(names(lm)).toEqual(['A', 'B', 'C']);
      expect(history.undoStack[0]).toMatchObject({ type: 'layer-order', layerId: a, index: 2 });
      api.undo();
      expect(names(lm)).toEqual(['B', 'C', 'A']);
      api.redo();
      expect(names(lm)).toEqual(['A', 'B', 'C']);
      api.undo();
      expect(names(lm)).toEqual(['B', 'C', 'A']);
    });

    it('records nothing for moves that do not change the order', () => {
      lm.moveLayerUp(c);
      lm.moveLayerDown(a);
      lm.reorderLayer(1, 1, { record: true });
      expect(history.canUndo).toBe(false);
    });

    it('leaves the selection alone', () => {
      lm.selectLayer(b);
      lm.moveLayerUp(a);
      api.undo();
      expect(lm.selectedLayerId).toBe(b);
    });
  });

  describe('layer properties', () => {
    it('undoes rename, visibility, alpha lock and blend mode, one step each', () => {
      lm.renameLayer(a, 'Renamed');
      lm.toggleVisibility(a);
      lm.toggleAlphaLock(a);
      lm.setLayerBlendMode(a, 'multiply');
      expect(history.undoStack).toHaveLength(4);
      const layer = lm.getLayer(a);

      api.undo();
      expect(layer.blendMode).toBe('source-over');
      api.undo();
      expect(layer.alphaLock).toBe(false);
      api.undo();
      expect(layer.visible).toBe(true);
      api.undo();
      expect(layer.name).toBe('A');

      api.redo();
      api.redo();
      api.redo();
      api.redo();
      expect(layer).toMatchObject({ name: 'Renamed', visible: false, alphaLock: true, blendMode: 'multiply' });
      api.undo();
      expect(layer.blendMode).toBe('source-over');
    });

    it('does not record unchanged or rejected values', () => {
      lm.renameLayer(a, 'A');
      expect(lm.renameLayer(a, '   ')).toBe(false);
      lm.setLayerBlendMode(a, 'source-over');
      lm.setLayerOpacity(a, 1);
      expect(history.canUndo).toBe(false);
    });

    it('folds the ticks of one opacity drag into one step', () => {
      [0.9, 0.7, 0.5, 0.3].forEach((v) => lm.setLayerOpacity(a, v));
      expect(history.undoStack).toHaveLength(1);
      lm.endPropGesture();
      lm.setLayerOpacity(a, 0.2);
      expect(history.undoStack).toHaveLength(2);

      api.undo();
      expect(lm.getLayer(a).opacity).toBe(0.3);
      api.undo();
      expect(lm.getLayer(a).opacity).toBe(1);
      api.redo();
      expect(lm.getLayer(a).opacity).toBe(0.3);
      api.undo();
      expect(lm.getLayer(a).opacity).toBe(1);
    });

    it('starts a new opacity step after another history entry, an undo, or another layer', () => {
      lm.setLayerOpacity(a, 0.8);
      lm.toggleVisibility(a);
      lm.setLayerOpacity(a, 0.6);
      expect(history.undoStack).toHaveLength(3);

      lm.setLayerOpacity(b, 0.5);
      lm.setLayerOpacity(b, 0.4);
      expect(history.undoStack).toHaveLength(4);

      api.undo();
      lm.setLayerOpacity(b, 0.3);
      expect(history.undoStack).toHaveLength(4);
      api.undo();
      expect(lm.getLayer(b).opacity).toBe(1);
    });

    it('clamps opacity before comparing', () => {
      lm.setLayerOpacity(a, 5);
      expect(history.canUndo).toBe(false);
      expect(lm.getLayer(a).opacity).toBe(1);
    });

    it('does nothing to the history without one attached', () => {
      const bare = new LayerManager();
      bare.setCanvasSize(W, H);
      const id = bare.addTransparentLayer('X');
      bare.setLayerOpacity(id, 0.5);
      bare.setLayerOpacity(id, 0.4);
      bare.toggleVisibility(id);
      expect(bare.getLayer(id)).toMatchObject({ opacity: 0.4, visible: false });
    });
  });

  describe('notifications', () => {
    it('notifies the layer manager listener when a structural entry is applied', async () => {
      const ctx = setup();
      const id = ctx.lm.addTransparentLayer('X');
      ctx.lm.moveLayerUp(id);
      ctx.lm.renameLayer(id, 'Y');
      await Promise.resolve();
      ctx.onChange.mockClear();
      ctx.api.undo();
      await Promise.resolve();
      expect(ctx.onChange).toHaveBeenCalledTimes(1);
    });
  });

  describe('mixed sequences', () => {
    it('paint, delete, undo, undo steps back through the delete and then the paint', () => {
      const ctx = lm.getLayer(b).canvas.getContext('2d');
      const put = vi.spyOn(ctx, 'putImageData');
      history.push({ type: 'draw', layerId: b, x: 0, y: 0, w: 4, h: 4, imageData: ctx.getImageData(0, 0, 4, 4) });
      lm.selectLayer(b);
      lm.deleteLayer(b);
      expect(lm.getLayer(b)).toBeNull();

      api.undo();
      expect(lm.getLayer(b)).not.toBeNull();
      expect(put).not.toHaveBeenCalled();
      api.undo();
      expect(put).toHaveBeenCalledTimes(1);
      expect(history.canUndo).toBe(false);

      api.redo();
      api.redo();
      expect(lm.getLayer(b)).toBeNull();
    });

    it('undoing a delete is consistent after unrelated later layer operations were undone first', () => {
      lm.deleteLayer(a);
      lm.moveLayerUp(c); // no-op (top)
      lm.moveLayerDown(c);
      lm.renameLayer(b, 'B2');
      expect(names(lm)).toEqual(['C', 'B2']);

      api.undo();
      api.undo();
      expect(names(lm)).toEqual(['B', 'C']);
      api.undo();
      expect(names(lm)).toEqual(['A', 'B', 'C']);
      expect(lm.layers[0].id).toBe(a);
    });

    it('skips an entry that cannot be applied without consuming the next step', () => {
      lm.renameLayer(a, 'A2');
      lm.moveLayerUp(b); // B above C
      lm.removeLayer(b); // bypasses history: the order entry is now stale
      expect(names(lm)).toEqual(['A2', 'C']);

      api.undo();
      expect(lm.getLayer(a).name).toBe('A');
      expect(history.canUndo).toBe(false);
    });

    it('skips a delete entry when the layer already exists, keeping the stack usable', () => {
      lm.renameLayer(a, 'A2');
      const entry = { type: 'layer-state', layerId: a, layer: lm.getLayer(a), index: 0, selectId: a };
      history.push(entry);
      expect(isEntryApplicable(entry, lm)).toBe(false);
      api.undo();
      expect(lm.getLayer(a).name).toBe('A');
    });

    it('merge, delete, undo, undo, redo, redo ends in the same state as before', () => {
      lm.selectLayer(c);
      const merged = lm.mergeDown();
      lm.deleteLayer(a);
      const finalIds = lm.layers.map((l) => l.id);
      expect(finalIds).toEqual([merged.id]);

      api.undo();
      api.undo();
      expect(names(lm)).toEqual(['A', 'B', 'C']);
      api.redo();
      api.redo();
      expect(lm.layers.map((l) => l.id)).toEqual(finalIds);
    });

    it('a new action clears the redo stack including detached layers', () => {
      lm.deleteLayer(a);
      api.undo();
      api.redo();
      api.undo();
      expect(history.redoStack).toHaveLength(1);
      lm.renameLayer(b, 'B2');
      expect(history.redoStack).toHaveLength(0);
      expect(history.estimatedMemoryBytes).toBe(history.undoStack.reduce((n, e) => n + e._bytes, 0));
    });

    it('drops the mask view of a merged layer and does not bring it back on undo', () => {
      lm.addMask(c);
      history.clear();
      lm.selectLayer(c);
      lm.toggleMaskView(c);
      lm.mergeDown();
      expect(lm.maskViewLayerId).toBeNull();
      api.undo();
      expect(lm.maskViewLayerId).toBeNull();
      expect(lm.getLayer(c).mask).not.toBeNull();
    });
  });
});

describe('history memory with structural entries', () => {
  it('counts the canvases and masks a delete entry keeps alive', () => {
    const { lm, history } = setup();
    const a = lm.addTransparentLayer('A');
    lm.addTransparentLayer('B');
    history.clear();
    lm.addMask(a);
    history.clear();
    lm.deleteLayer(a);
    expect(history.estimatedMemoryBytes).toBe(LAYER_BYTES * 2);
  });

  it('counts both original layers of a merge entry and not the live merged layer', () => {
    const { lm, history } = setup();
    lm.addTransparentLayer('A');
    lm.addTransparentLayer('B');
    history.clear();
    lm.mergeDown();
    expect(history.estimatedMemoryBytes).toBe(LAYER_BYTES * 2);
  });

  it('moves the accounting with the entry between undo and redo stacks', () => {
    const { lm, history, api } = setup();
    lm.addTransparentLayer('A');
    lm.addTransparentLayer('B');
    history.clear();
    lm.mergeDown();
    api.undo();
    expect(history.estimatedMemoryBytes).toBe(LAYER_BYTES); // redo entry holds the merged layer
    api.redo();
    expect(history.estimatedMemoryBytes).toBe(LAYER_BYTES * 2);
    api.undo();
    expect(history.estimatedMemoryBytes).toBe(LAYER_BYTES);
    history.clear();
    expect(history.estimatedMemoryBytes).toBe(0);
  });

  it('evicts the oldest entries first when detached layers exceed the byte budget', () => {
    const { lm, history, api } = setup(new HistoryManager(80, LAYER_BYTES * 3));
    const ids = [1, 2, 3, 4, 5].map((n) => lm.addTransparentLayer('L' + n));
    history.clear();

    ids.slice(0, 4).forEach((id) => lm.deleteLayer(id)); // 4 entries x 1 layer, budget fits 3
    expect(history.undoStack).toHaveLength(3);
    expect(history.undoStack.map((e) => e.layerId)).toEqual(ids.slice(1, 4));
    expect(history.estimatedMemoryBytes).toBe(LAYER_BYTES * 3);

    // The evicted delete simply cannot be undone: the remaining three still work.
    api.undo();
    api.undo();
    api.undo();
    expect(lm.layers.map((l) => l.name)).toEqual(['L2', 'L3', 'L4', 'L5']);
    expect(history.canUndo).toBe(false);
    expect(history.estimatedMemoryBytes).toBe(history.redoStack.reduce((n, e) => n + e._bytes, 0));
  });

  it('keeps a single oversized entry instead of dropping the newest step', () => {
    const { lm, history } = setup(new HistoryManager(80, LAYER_BYTES / 2));
    const a = lm.addTransparentLayer('A');
    lm.addTransparentLayer('B');
    history.clear();
    lm.deleteLayer(a);
    expect(history.undoStack).toHaveLength(1);
  });

  it('enforces the entry-count limit with structural entries', () => {
    const { lm, history } = setup(new HistoryManager(5, 1e12));
    const id = lm.addTransparentLayer('A');
    history.clear();
    for (let i = 0; i < 12; i++) lm.toggleVisibility(id);
    expect(history.undoStack).toHaveLength(5);
  });

  it('keeps byte accounting exact after eviction and a full undo of what is left', () => {
    const { lm, history, api } = setup(new HistoryManager(4, 1e12));
    const ids = [1, 2, 3, 4, 5, 6].map((n) => lm.addTransparentLayer('L' + n));
    history.clear();
    ids.forEach((id) => lm.deleteLayer(id));
    expect(history.undoStack).toHaveLength(4);
    expect(history.estimatedMemoryBytes).toBe(LAYER_BYTES * 4);
    while (history.canUndo) api.undo();
    while (history.canRedo) api.redo();
    expect(history.estimatedMemoryBytes).toBe(LAYER_BYTES * 4);
    expect(lm.layers).toHaveLength(0);
  });
});
