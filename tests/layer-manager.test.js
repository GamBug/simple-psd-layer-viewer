import { describe, it, expect, beforeEach, vi } from 'vitest';
import { LayerManager } from '../src/layer-manager.js';

describe('LayerManager Unit Tests', () => {
  let lm;

  beforeEach(() => {
    lm = new LayerManager();
    lm.setCanvasSize(800, 600);
  });

  it('should initialize with default canvas size and empty layers', () => {
    expect(lm.canvasWidth).toBe(800);
    expect(lm.canvasHeight).toBe(600);
    expect(lm.layers.length).toBe(0);
    expect(lm.selectedLayerId).toBeNull();
  });

  it('should add transparent layer correctly', () => {
    const id = lm.addTransparentLayer('Layer 1');
    expect(lm.layers.length).toBe(1);
    expect(lm.selectedLayerId).toBe(id);
    const layer = lm.getLayer(id);
    expect(layer.name).toBe('Layer 1');
    expect(layer.visible).toBe(true);
    expect(layer.opacity).toBe(1);
    expect(layer.blendMode).toBe('source-over');
    expect(layer.canvas.width).toBe(800);
    expect(layer.canvas.height).toBe(600);
  });

  it('should select layer and update selectedLayerId', () => {
    const id1 = lm.addTransparentLayer('Layer 1');
    const id2 = lm.addTransparentLayer('Layer 2');
    expect(lm.selectedLayerId).toBe(id2);

    lm.selectLayer(id1);
    expect(lm.selectedLayerId).toBe(id1);
    expect(lm.getSelectedLayer().id).toBe(id1);
  });

  it('should duplicate layer correctly', () => {
    const id1 = lm.addTransparentLayer('Layer 1');
    const dupId = lm.duplicateLayer(id1);
    expect(lm.layers.length).toBe(2);
    expect(lm.selectedLayerId).toBe(dupId);
    expect(lm.getLayer(dupId).name).toBe('Layer 1 copy');
  });

  it('should toggle layer visibility', () => {
    const id = lm.addTransparentLayer('Layer 1');
    expect(lm.getLayer(id).visible).toBe(true);

    lm.toggleVisibility(id);
    expect(lm.getLayer(id).visible).toBe(false);

    lm.toggleVisibility(id);
    expect(lm.getLayer(id).visible).toBe(true);
  });

  it('should solo a layer and unsolo back to all visible', () => {
    const id1 = lm.addTransparentLayer('Layer 1');
    const id2 = lm.addTransparentLayer('Layer 2');
    const id3 = lm.addTransparentLayer('Layer 3');

    lm.toggleSolo(id2);
    expect(lm.getLayer(id1).visible).toBe(false);
    expect(lm.getLayer(id2).visible).toBe(true);
    expect(lm.getLayer(id3).visible).toBe(false);

    lm.toggleSolo(id2);
    expect(lm.layers.every((l) => l.visible)).toBe(true);
  });

  it('soloing a hidden layer makes only it visible', () => {
    const id1 = lm.addTransparentLayer('Layer 1');
    const id2 = lm.addTransparentLayer('Layer 2');
    lm.toggleVisibility(id2);

    lm.toggleSolo(id2);
    expect(lm.getLayer(id1).visible).toBe(false);
    expect(lm.getLayer(id2).visible).toBe(true);
  });

  it('should move layer up and down', () => {
    const id1 = lm.addTransparentLayer('Layer 1');
    const id2 = lm.addTransparentLayer('Layer 2');

    expect(lm.layers[0].id).toBe(id1);
    expect(lm.layers[1].id).toBe(id2);

    lm.moveLayerDown(id2);
    expect(lm.layers[0].id).toBe(id2);
    expect(lm.layers[1].id).toBe(id1);

    lm.moveLayerUp(id2);
    expect(lm.layers[0].id).toBe(id1);
    expect(lm.layers[1].id).toBe(id2);
  });

  it('should merge selected layer with the layer below it', () => {
    const id1 = lm.addTransparentLayer('Lower Layer');
    const id2 = lm.addTransparentLayer('Upper Layer');
    lm.selectLayer(id2);

    const mergedLayer = lm.mergeDown();
    expect(lm.layers.length).toBe(1);
    expect(mergedLayer.name).toBe('Upper Layer + Lower Layer');
    expect(lm.selectedLayerId).toBe(mergedLayer.id);
  });

  describe('merge down with hidden layers', () => {
    function stack(visible) {
      const lowerId = lm.addTransparentLayer('Lower');
      const upperId = lm.addTransparentLayer('Upper');
      lm.getLayer(lowerId).visible = visible.lower;
      lm.getLayer(upperId).visible = visible.upper;
      lm.selectLayer(upperId);
      lm.history = { push: vi.fn() };
      lm.notify = vi.fn();
      return { lowerId, upperId };
    }

    it.each([
      ['upper hidden', { upper: false, lower: true }],
      ['lower hidden', { upper: true, lower: false }],
      ['both hidden', { upper: false, lower: false }]
    ])('is not offered when the %s: nothing changes, no undo step, the user is told', (_, visible) => {
      const { lowerId, upperId } = stack(visible);
      const before = [...lm.layers];
      const draw = vi.spyOn(CanvasRenderingContext2D.prototype, 'drawImage');

      expect(lm.mergeDown()).toBeNull();

      expect(lm.layers).toEqual(before);
      expect(lm.selectedLayerId).toBe(upperId);
      expect(lm.getLayer(lowerId)).not.toBeNull();
      expect(lm.history.push).not.toHaveBeenCalled();
      expect(draw).not.toHaveBeenCalled();
      expect(lm.notify).toHaveBeenCalledTimes(1);
      expect(lm.notify.mock.calls[0][1]).toBe('warning');
      draw.mockRestore();
    });

    it('still merges two visible layers as a single undo step without a toast', () => {
      stack({ upper: true, lower: true });

      const merged = lm.mergeDown();

      expect(merged.visible).toBe(true);
      expect(lm.layers).toHaveLength(1);
      expect(lm.history.push).toHaveBeenCalledTimes(1);
      expect(lm.notify).not.toHaveBeenCalled();
    });
  });

  describe('merge down over a lower layer with a blend mode', () => {
    function stack({ lowerBlend = 'source-over', upperBlend = 'source-over' } = {}) {
      const lowerId = lm.addTransparentLayer('Lower');
      const upperId = lm.addTransparentLayer('Upper');
      lm.getLayer(lowerId).blendMode = lowerBlend;
      lm.getLayer(upperId).blendMode = upperBlend;
      lm.selectLayer(upperId);
      lm.history = { push: vi.fn() };
      lm.notify = vi.fn();
      lm.confirm = vi.fn(() => true);
      return { lowerId, upperId };
    }

    it('asks with the warning and merges when the user agrees', () => {
      stack({ lowerBlend: 'multiply' });

      const merged = lm.mergeDown();

      expect(lm.confirm).toHaveBeenCalledTimes(1);
      expect(lm.confirm).toHaveBeenCalledWith(
        'Layer bên dưới dùng chế độ hòa trộn khác Normal nên kết quả gộp có thể khác hình hiện tại. Vẫn gộp?'
      );
      expect(merged).not.toBeNull();
      expect(lm.layers).toHaveLength(1);
      expect(lm.history.push).toHaveBeenCalledTimes(1);
    });

    it('changes nothing and records no undo step when the user cancels', () => {
      const { lowerId, upperId } = stack({ lowerBlend: 'screen' });
      lm.confirm = vi.fn(() => false);
      const before = [...lm.layers];
      const draw = vi.spyOn(CanvasRenderingContext2D.prototype, 'drawImage');

      expect(lm.mergeDown()).toBeNull();

      expect(lm.layers).toEqual(before);
      expect(lm.selectedLayerId).toBe(upperId);
      expect(lm.getLayer(lowerId)).not.toBeNull();
      expect(lm.history.push).not.toHaveBeenCalled();
      expect(draw).not.toHaveBeenCalled();
      draw.mockRestore();
    });

    it('does not ask when the lower layer is normal, even if the upper layer is not', () => {
      stack({ upperBlend: 'multiply' });

      expect(lm.mergeDown()).not.toBeNull();
      expect(lm.confirm).not.toHaveBeenCalled();
    });

    it('does not ask about blend when the merge is refused for a hidden layer', () => {
      const { lowerId } = stack({ lowerBlend: 'multiply' });
      lm.getLayer(lowerId).visible = false;

      expect(lm.mergeDown()).toBeNull();
      expect(lm.confirm).not.toHaveBeenCalled();
    });
  });

  it('should remove layer and update selection', () => {
    const id1 = lm.addTransparentLayer('Layer 1');
    const id2 = lm.addTransparentLayer('Layer 2');
    lm.selectLayer(id2);

    lm.removeLayer(id2);
    expect(lm.layers.length).toBe(1);
    expect(lm.selectedLayerId).toBe(id1);
  });

  it('should toggle layer alpha lock', () => {
    const id = lm.addTransparentLayer('Layer 1');
    expect(lm.getLayer(id).alphaLock).toBe(false);

    lm.toggleAlphaLock(id);
    expect(lm.getLayer(id).alphaLock).toBe(true);

    lm.toggleAlphaLock(id);
    expect(lm.getLayer(id).alphaLock).toBe(false);
  });

  it('should reorder layer from one index to another', () => {
    const id1 = lm.addTransparentLayer('Layer 1');
    const id2 = lm.addTransparentLayer('Layer 2');
    const id3 = lm.addTransparentLayer('Layer 3');

    // Currently: [Layer 1, Layer 2, Layer 3]
    lm.reorderLayer(0, 2);
    // Should be: [Layer 2, Layer 3, Layer 1]
    expect(lm.layers[0].id).toBe(id2);
    expect(lm.layers[1].id).toBe(id3);
    expect(lm.layers[2].id).toBe(id1);
  });

  it('preserves alphaLock when duplicating a layer', () => {
    const id = lm.addTransparentLayer('Locked');
    lm.getLayer(id).alphaLock = true;
    const dupId = lm.duplicateLayer(id);
    const dup = lm.getLayer(dupId?.id ?? dupId);
    expect(dup.alphaLock).toBe(true);
  });

  it('preserves alphaLock when merging down', () => {
    const lower = lm.addTransparentLayer('Lower');
    lm.addTransparentLayer('Upper');
    lm.getLayer(lower).alphaLock = true;
    expect(lm.mergeDown().alphaLock).toBe(true);

    lm.clearAll();
    lm.addTransparentLayer('Lower');
    const upper = lm.addTransparentLayer('Upper');
    lm.getLayer(upper).alphaLock = true;
    expect(lm.mergeDown().alphaLock).toBe(true);

    lm.clearAll();
    lm.addTransparentLayer('Lower');
    lm.addTransparentLayer('Upper');
    expect(lm.mergeDown().alphaLock).toBe(false);
  });
});

describe('LayerManager context attributes', () => {
  it('creates new, duplicated and merged layer canvases with willReadFrequently', () => {
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
    const lm = new LayerManager();
    lm.setCanvasSize(40, 30);
    const a = lm.addTransparentLayer('a');
    const b = lm.addTransparentLayer('b');
    lm.duplicateLayer(a);
    lm.selectLayer(b);
    lm.mergeDown();

    const calls = spy.mock.calls.filter((c) => c[0] === '2d');
    expect(calls.length).toBeGreaterThanOrEqual(4);
    expect(calls.every((c) => c[1] && c[1].willReadFrequently === true)).toBe(true);
    spy.mockRestore();
  });
});
