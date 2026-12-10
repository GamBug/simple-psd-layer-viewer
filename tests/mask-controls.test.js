import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMaskControls } from '../src/mask-controls.js';

const MARKUP = `
  <div id="mask-controls" hidden>
    <div id="mask-add-row">
      <button id="btn-add-mask"></button>
      <button id="btn-add-mask-selection" hidden></button>
    </div>
    <div id="mask-edit-row" hidden>
      <button id="btn-apply-mask"></button>
      <button id="btn-remove-mask"></button>
      <button id="btn-toggle-mask" aria-pressed="true"></button>
      <button id="btn-link-mask" aria-pressed="true"></button>
      <input type="checkbox" id="toggle-layer-mask-view">
    </div>
  </div>`;

function setup({ layer = { id: 'a', mask: null }, bitmap = null, hasSelection } = {}) {
  document.body.innerHTML = MARKUP;
  const layerManager = {
    maskViewLayerId: null,
    getSelectedLayer: vi.fn(() => layer),
    addMask: vi.fn(),
    removeMask: vi.fn(),
    toggleMaskEnabled: vi.fn(),
    toggleMaskLinked: vi.fn(),
    toggleMaskView: vi.fn((id) => { layerManager.maskViewLayerId = layerManager.maskViewLayerId === id ? null : id; })
  };
  const getSelectionBitmap = vi.fn(() => bitmap);
  const showToast = vi.fn();
  const controls = createMaskControls({ layerManager, getSelectionBitmap, hasSelection, showToast });
  return { layer, layerManager, getSelectionBitmap, showToast, controls, $: (id) => document.getElementById(id) };
}

describe('createMaskControls', () => {
  let bitmap;
  beforeEach(() => { bitmap = { x: 0, y: 0, w: 2, h: 2, data: new Uint8Array(4).fill(1) }; });

  it('shows only the add row for an unmasked layer and hides everything without a layer', () => {
    const t = setup({ layer: null });
    t.controls.sync();
    expect(t.$('mask-controls').hidden).toBe(true);

    const u = setup({ layer: { id: 'a', mask: null } });
    u.controls.sync();
    expect(u.$('mask-controls').hidden).toBe(false);
    expect(u.$('mask-add-row').hidden).toBe(false);
    expect(u.$('mask-edit-row').hidden).toBe(true);
  });

  it('offers "from selection" only while a selection exists', () => {
    const t = setup({ bitmap: null });
    t.controls.sync();
    expect(t.$('btn-add-mask-selection').hidden).toBe(true);

    const u = setup({ bitmap });
    u.controls.sync();
    expect(u.$('btn-add-mask-selection').hidden).toBe(false);
  });

  it('uses hasSelection for visibility and builds the bitmap only on click', () => {
    const t = setup({ bitmap, hasSelection: () => true });
    t.controls.sync();
    t.controls.sync();
    expect(t.$('btn-add-mask-selection').hidden).toBe(false);
    expect(t.getSelectionBitmap).not.toHaveBeenCalled();

    t.$('btn-add-mask-selection').click();
    expect(t.getSelectionBitmap).toHaveBeenCalledTimes(1);
    expect(t.layerManager.addMask).toHaveBeenCalledWith('a', { fromSelection: bitmap });
  });

  it('adds a reveal-all mask and warns instead of adding when there is no selection', () => {
    const t = setup({ bitmap: null });
    t.$('btn-add-mask').click();
    expect(t.layerManager.addMask).toHaveBeenCalledWith('a', { fill: 'reveal' });

    t.$('btn-add-mask-selection').click();
    expect(t.layerManager.addMask).toHaveBeenCalledTimes(1);
    expect(t.showToast).toHaveBeenCalledWith(expect.stringContaining('chọn'), 'warning');
  });

  it('reports a failed add as an error toast', () => {
    const t = setup();
    t.layerManager.addMask.mockImplementation(() => { throw new TypeError('bad bitmap'); });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    t.$('btn-add-mask').click();
    spy.mockRestore();
    expect(t.showToast).toHaveBeenCalledWith(expect.stringContaining('bad bitmap'), 'error');
  });

  it('mirrors enabled, linked and view state and disables apply for a disabled mask', () => {
    const mask = { enabled: false, linked: true };
    const t = setup({ layer: { id: 'a', mask } });
    t.controls.sync();
    expect(t.$('mask-edit-row').hidden).toBe(false);
    expect(t.$('mask-add-row').hidden).toBe(true);
    expect(t.$('btn-toggle-mask').getAttribute('aria-pressed')).toBe('false');
    expect(t.$('btn-link-mask').getAttribute('aria-pressed')).toBe('true');
    expect(t.$('btn-apply-mask').disabled).toBe(true);

    mask.enabled = true;
    mask.linked = false;
    t.layerManager.maskViewLayerId = 'a';
    t.controls.sync();
    expect(t.$('btn-toggle-mask').getAttribute('aria-pressed')).toBe('true');
    expect(t.$('btn-link-mask').getAttribute('aria-pressed')).toBe('false');
    expect(t.$('btn-apply-mask').disabled).toBe(false);
    expect(t.$('toggle-layer-mask-view').checked).toBe(true);
  });

  it('routes apply, remove, enable, link and view to the layer manager', () => {
    const t = setup({ layer: { id: 'a', mask: { enabled: true, linked: true } } });
    t.$('btn-apply-mask').click();
    expect(t.layerManager.removeMask).toHaveBeenLastCalledWith('a', { apply: true });
    t.$('btn-remove-mask').click();
    expect(t.layerManager.removeMask).toHaveBeenLastCalledWith('a');
    t.$('btn-toggle-mask').click();
    expect(t.layerManager.toggleMaskEnabled).toHaveBeenCalledWith('a');
    t.$('btn-link-mask').click();
    expect(t.layerManager.toggleMaskLinked).toHaveBeenCalledWith('a');
    t.$('toggle-layer-mask-view').click();
    expect(t.layerManager.toggleMaskView).toHaveBeenCalledWith('a');
  });

  it('does not apply a disabled mask', () => {
    const t = setup({ layer: { id: 'a', mask: { enabled: false, linked: true } } });
    t.$('btn-apply-mask').click();
    expect(t.layerManager.removeMask).not.toHaveBeenCalled();
  });
});
