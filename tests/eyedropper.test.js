import { describe, it, expect, vi } from 'vitest';
import { EyedropperTool } from '../src/eyedropper.js';

describe('EyedropperTool', () => {
  it('requests a read-optimised context for its 1x1 sample canvas', () => {
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
    new EyedropperTool({ layers: [], canvasWidth: 10, canvasHeight: 10 }, {});
    expect(spy).toHaveBeenCalledWith('2d', { willReadFrequently: true });
    spy.mockRestore();
  });

  it('returns a lowercase hex string for the sampled pixel', () => {
    const tool = new EyedropperTool({ layers: [], canvasWidth: 10, canvasHeight: 10 }, {});
    expect(tool.sampleColor({ x: 3, y: 4 })).toMatch(/^#[0-9a-f]{6}$/);
  });
});
