import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createPanController } from '../src/pan-controller.js';

// The controller registers document/window listeners, so it is created once.
const canvasArea = document.createElement('div');
const mainCanvas = document.createElement('canvas');
canvasArea.setPointerCapture = vi.fn();
canvasArea.releasePointerCapture = vi.fn();
const renderer = { panOffset: { x: 5, y: 7 }, applyTransform: vi.fn() };
const pan = createPanController({ canvasArea, mainCanvas, renderer });

function pointer(type, init) {
  const e = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(e, { button: 0, clientX: 0, clientY: 0, pointerId: 1 }, init);
  return e;
}

describe('createPanController', () => {
  beforeEach(() => {
    document.body.dataset.activeApp = 'psd';
    window.dispatchEvent(new Event('blur'));
    renderer.panOffset = { x: 5, y: 7 };
    renderer.applyTransform.mockClear();
  });

  it('tracks the Space key and cursor, ignoring typing targets', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }));
    expect(pan.isSpacePressed()).toBe(false);

    document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }));
    expect(pan.isSpacePressed()).toBe(true);
    expect(canvasArea.style.cursor).toBe('grab');

    document.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space' }));
    expect(pan.isSpacePressed()).toBe(false);
    expect(canvasArea.style.cursor).toBe('');
  });

  it('ignores Space when another app is active', () => {
    document.body.dataset.activeApp = 'resize';
    document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }));
    expect(pan.isSpacePressed()).toBe(false);
  });

  it('pans with the right button and releases on pointerup', () => {
    canvasArea.dispatchEvent(pointer('pointerdown', { button: 2, clientX: 100, clientY: 100 }));
    expect(pan.isPanning()).toBe(true);
    expect(canvasArea.style.cursor).toBe('grabbing');

    window.dispatchEvent(pointer('pointermove', { clientX: 130, clientY: 90 }));
    expect(renderer.panOffset).toEqual({ x: 35, y: -3 });
    expect(renderer.applyTransform).toHaveBeenCalled();

    window.dispatchEvent(pointer('pointerup', { button: 2 }));
    expect(pan.isPanning()).toBe(false);
    expect(canvasArea.style.cursor).toBe('');
  });

  it('does not pan on a plain left click', () => {
    canvasArea.dispatchEvent(pointer('pointerdown', { button: 0 }));
    expect(pan.isPanning()).toBe(false);
  });

  it('cancelPan stops panning', () => {
    canvasArea.dispatchEvent(pointer('pointerdown', { button: 1 }));
    pan.cancelPan();
    expect(pan.isPanning()).toBe(false);
  });
});
