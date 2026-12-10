import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createLayersPanel } from '../src/layers-panel.js';

function makeLayer(id, name, extra = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = 100;
  canvas.height = 50;
  return { id, name, canvas, visible: true, alphaLock: false, ...extra };
}

describe('createLayersPanel', () => {
  let container, layerManager, frames, panel, showToast, exportLayerPng, copyImageToClipboard;

  beforeEach(() => {
    document.body.innerHTML = '<div id="list"></div>';
    container = document.getElementById('list');
    layerManager = {
      layers: [makeLayer('a', 'Bottom'), makeLayer('b', 'Top')],
      selectedLayerId: 'b',
      renameLayer: vi.fn(),
      selectLayer: vi.fn(),
      getEditTarget: vi.fn(() => 'layer'),
      setEditTarget: vi.fn(),
      toggleMaskEnabled: vi.fn(),
      toggleMaskView: vi.fn(),
      toggleVisibility: vi.fn(),
      toggleAlphaLock: vi.fn(),
      moveLayerUp: vi.fn(),
      moveLayerDown: vi.fn(),
      reorderLayer: vi.fn()
    };
    frames = [];
    showToast = vi.fn();
    exportLayerPng = vi.fn(async () => 'blob');
    copyImageToClipboard = vi.fn(async () => {});
    panel = createLayersPanel({
      layerManager, container, showToast, exportLayerPng, copyImageToClipboard,
      requestFrame: (cb) => { frames.push(cb); return frames.length; }
    });
  });

  const items = () => [...container.querySelectorAll('.layer-item')];
  const nameOf = (item) => item.querySelector('.layer-name')?.textContent;

  it('renders top layer first with selection and a11y attributes', () => {
    panel.update();
    const list = items();
    expect(list.map(nameOf)).toEqual(['Top', 'Bottom']);
    expect(list[0].classList.contains('selected')).toBe(true);
    expect(list[0].getAttribute('aria-selected')).toBe('true');
    expect(list[0].getAttribute('tabindex')).toBe('0');
    expect(list[1].getAttribute('tabindex')).toBe('-1');
    expect(list[0].dataset.index).toBe('1');
    expect(list[0].querySelector('.layer-thumb')).not.toBeNull();
  });

  it('disables move-up on the top layer and move-down on the bottom layer', () => {
    panel.update();
    const [top, bottom] = items();
    const [up] = top.querySelectorAll('.layer-order-btn');
    const bottomBtns = bottom.querySelectorAll('.layer-order-btn');
    expect(up.disabled).toBe(true);
    expect(bottomBtns[1].disabled).toBe(true);
  });

  it('wires per-layer buttons without selecting the layer', () => {
    panel.update();
    const top = items()[0];
    top.querySelector('.layer-eye').click();
    top.querySelector('.layer-lock').click();
    expect(layerManager.toggleVisibility).toHaveBeenCalledWith('b');
    expect(layerManager.toggleAlphaLock).toHaveBeenCalledWith('b');
    expect(layerManager.selectLayer).not.toHaveBeenCalled();
    top.click();
    expect(layerManager.selectLayer).toHaveBeenCalledWith('b');
  });

  it('moves selection with arrow keys', () => {
    panel.update();
    const [top, bottom] = items();
    bottom.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(layerManager.selectLayer).toHaveBeenLastCalledWith('b');
    top.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(layerManager.selectLayer).toHaveBeenLastCalledWith('a');
  });

  it('reorders layers on drop and ignores a drop onto itself', () => {
    panel.update();
    const [top, bottom] = items();
    const drop = (el, from) => {
      const e = new Event('drop', { bubbles: true, cancelable: true });
      e.dataTransfer = { getData: () => from };
      el.dispatchEvent(e);
    };
    drop(top, '0');
    expect(layerManager.reorderLayer).toHaveBeenCalledWith(0, 1, { record: true });
    layerManager.reorderLayer.mockClear();
    drop(bottom, '0');
    drop(bottom, 'garbage');
    expect(layerManager.reorderLayer).not.toHaveBeenCalled();
  });

  it('copies a layer to the clipboard and reports success or failure', async () => {
    panel.update();
    items()[0].querySelector('.layer-export').click();
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledTimes(1));
    expect(copyImageToClipboard).toHaveBeenCalledWith('blob');
    expect(showToast.mock.calls[0][1]).toBe('success');

    vi.spyOn(console, 'error').mockImplementation(() => {});
    exportLayerPng.mockRejectedValueOnce(new Error('boom'));
    items()[0].querySelector('.layer-export').click();
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledTimes(2));
    expect(showToast.mock.calls[1][1]).toBe('error');
  });

  describe('rename', () => {
    function startRename() {
      panel.update();
      const span = items()[0].querySelector('.layer-name');
      span.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      return container.querySelector('.layer-name-input');
    }

    it('commits on Enter exactly once even though removal triggers blur', () => {
      const input = startRename();
      input.value = 'Renamed';
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      input.dispatchEvent(new Event('blur'));
      expect(layerManager.renameLayer).toHaveBeenCalledTimes(1);
      expect(layerManager.renameLayer).toHaveBeenCalledWith('b', 'Renamed');
      expect(container.querySelector('.layer-name-input')).toBeNull();
    });

    it('does not commit on Escape, even when blur follows', () => {
      const input = startRename();
      input.value = 'Discarded';
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      input.dispatchEvent(new Event('blur'));
      expect(layerManager.renameLayer).not.toHaveBeenCalled();
      expect(container.querySelector('.layer-name-input')).toBeNull();
    });

    it('commits on blur', () => {
      const input = startRename();
      input.value = 'ByBlur';
      input.dispatchEvent(new Event('blur'));
      expect(layerManager.renameLayer).toHaveBeenCalledWith('b', 'ByBlur');
    });

    it('starts from F2 on the focused item', () => {
      panel.update();
      items()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }));
      expect(container.querySelector('.layer-name-input').value).toBe('Top');
    });
  });

  describe('schedule', () => {
    it('coalesces many requests into one rebuild per frame', () => {
      panel.schedule();
      panel.schedule();
      panel.schedule();
      expect(frames).toHaveLength(1);
      expect(items()).toHaveLength(0);

      frames[0]();
      expect(items()).toHaveLength(2);

      panel.schedule();
      expect(frames).toHaveLength(2);
    });
  });
  describe('keyboard focus', () => {
    it('keeps focus on the same row button after the list is rebuilt', () => {
      layerManager.layers[1].mask = { canvas: document.createElement('canvas'), enabled: true, linked: true };
      panel.update();
      const maskBtn = items()[0].querySelector('.mask-thumb-btn');
      maskBtn.focus();
      expect(document.activeElement).toBe(maskBtn);

      panel.update();

      const rebuilt = items()[0].querySelector('.mask-thumb-btn');
      expect(rebuilt).not.toBe(maskBtn);
      expect(document.activeElement).toBe(rebuilt);
    });

    it('restores the right one of two buttons that share a class', () => {
      panel.update();
      const down = items()[0].querySelectorAll('.layer-order-btn')[1];
      down.focus();
      panel.update();
      expect(document.activeElement).toBe(items()[0].querySelectorAll('.layer-order-btn')[1]);
    });

    it('does not steal focus when it was outside the list or the layer is gone', () => {
      panel.update();
      const outside = document.createElement('button');
      document.body.appendChild(outside);
      outside.focus();
      panel.update();
      expect(document.activeElement).toBe(outside);

      items()[0].querySelector('.layer-eye').focus();
      layerManager.layers = [layerManager.layers[0]];
      panel.update();
      expect(container.contains(document.activeElement)).toBe(false);
    });
  });
});
