import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readPsd } from 'ag-psd';
import { LayerManager } from '../src/layer-manager.js';
import {
  assertImportMemoryBudget,
  exportLayerPng,
  exportPsd,
  getExportCanvas,
  importPsd
} from '../src/psd-io.js';

vi.mock('ag-psd', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, readPsd: vi.fn(actual.readPsd) };
});

const proto = CanvasRenderingContext2D.prototype;
const W = 4;
const H = 3;
const ALPHAS = [0, 255, 128, 1, 254, 77, 200, 10, 0, 255, 33, 99];

function makeCanvas(w = W, h = H) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

function blobToArrayBuffer(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

/** Makes the mask canvas return known reveal values from getImageData. */
function stubMaskPixels(mask, alphas = ALPHAS) {
  const data = new Uint8ClampedArray(W * H * 4);
  alphas.forEach((a, i) => {
    data[i * 4] = 255; data[i * 4 + 1] = 255; data[i * 4 + 2] = 255; data[i * 4 + 3] = a;
  });
  vi.spyOn(mask.canvas.getContext('2d'), 'getImageData').mockReturnValue({ width: W, height: H, data });
}

async function readBack(blob) {
  const actual = await vi.importActual('ag-psd');
  return actual.readPsd(await blobToArrayBuffer(blob), {
    useImageData: true,
    skipCompositeImageData: true,
    skipThumbnail: true
  });
}

describe('PSD export of layer masks', () => {
  let lm;

  beforeEach(() => {
    lm = new LayerManager();
    lm.setCanvasSize(W, H);
    lm.addLayer('Plain', makeCanvas(), 1, true, 'source-over', false);
    lm.addLayer('Masked', makeCanvas(), 1, true, 'source-over', false);
  });

  afterEach(() => vi.restoreAllMocks());

  it('round-trips mask pixels, bounds and enabled state through a real PSD write and read', async () => {
    const maskedId = lm.layers[1].id;
    const mask = lm.addMask(maskedId);
    stubMaskPixels(mask);

    const psd = await readBack(exportPsd(lm));
    const byName = Object.fromEntries(psd.children.map((c) => [c.name, c]));

    expect(byName.Plain.mask).toBeUndefined();
    const read = byName.Masked.mask;
    expect([read.left, read.top, read.right, read.bottom]).toEqual([0, 0, W, H]);
    expect(read.disabled).toBe(false);
    expect(read.defaultColor).toBe(0);
    expect([read.imageData.width, read.imageData.height]).toEqual([W, H]);
    const gray = Array.from({ length: W * H }, (_, i) => read.imageData.data[i * 4]);
    expect(gray).toEqual(ALPHAS);
  });

  it('writes a disabled mask with the disabled flag', async () => {
    const maskedId = lm.layers[1].id;
    const mask = lm.addMask(maskedId);
    stubMaskPixels(mask);
    lm.toggleMaskEnabled(maskedId);

    const psd = await readBack(exportPsd(lm));
    expect(psd.children[1].mask.disabled).toBe(true);
  });

  it('imports what it exported: pixels, disabled flag and a document-sized canvas', async () => {
    const maskedId = lm.layers[1].id;
    const mask = lm.addMask(maskedId);
    stubMaskPixels(mask);
    lm.toggleMaskEnabled(maskedId);
    const psd = await readBack(exportPsd(lm));
    // Real decoded layers carry imageData; give them the canvases importPsd draws from.
    psd.children.forEach((c) => { c.canvas = makeCanvas(); });
    readPsd.mockReturnValueOnce(psd);
    const put = vi.spyOn(proto, 'putImageData');

    const target = new LayerManager();
    await importPsd({ arrayBuffer: async () => new ArrayBuffer(8) }, target);

    const [plain, masked] = target.layers;
    expect(plain.mask).toBeNull();
    expect(masked.mask.enabled).toBe(false);
    expect(masked.mask.linked).toBe(true);
    expect([masked.mask.canvas.width, masked.mask.canvas.height]).toEqual([W, H]);

    const maskPut = put.mock.calls.find(([image]) => image.width === W && image.height === H);
    const alpha = Array.from({ length: W * H }, (_, i) => maskPut[0].data[i * 4 + 3]);
    expect(alpha).toEqual(ALPHAS);
    expect([maskPut[1], maskPut[2]]).toEqual([0, 0]);
  });

  it('exports layers without masks exactly as before', async () => {
    const psd = await readBack(exportPsd(lm));
    expect(psd.children.every((c) => c.mask === undefined)).toBe(true);
  });
});

describe('importPsd with masks', () => {
  let lm;

  beforeEach(() => {
    lm = new LayerManager();
    readPsd.mockReset();
  });

  afterEach(() => vi.restoreAllMocks());

  it('expands a small mask rectangle into a document-sized canvas filled with defaultColor', async () => {
    const fillRect = vi.spyOn(proto, 'fillRect');
    const put = vi.spyOn(proto, 'putImageData');
    readPsd.mockReturnValueOnce({
      width: 10,
      height: 8,
      children: [{
        name: 'Layer',
        canvas: makeCanvas(10, 8),
        mask: {
          left: 2, top: 3, right: 4, bottom: 4, defaultColor: 255,
          imageData: { width: 2, height: 1, data: new Uint8ClampedArray([0, 0, 0, 255, 90, 90, 90, 255]) }
        }
      }]
    });

    await importPsd({ arrayBuffer: async () => new ArrayBuffer(8) }, lm);

    const mask = lm.layers[0].mask;
    expect([mask.canvas.width, mask.canvas.height, mask.enabled]).toEqual([10, 8, true]);
    expect(fillRect).toHaveBeenCalledWith(0, 0, 10, 8);
    const [image, x, y] = put.mock.calls.find(([img]) => img.width === 2 && img.height === 1);
    expect([x, y, image.data[3], image.data[7]]).toEqual([2, 3, 0, 90]);
  });

  it('leaves layers without a mask unmasked', async () => {
    readPsd.mockReturnValueOnce({ width: 4, height: 3, children: [{ name: 'A', canvas: makeCanvas() }] });
    await importPsd({ arrayBuffer: async () => new ArrayBuffer(8) }, lm);
    expect(lm.layers[0].mask).toBeNull();
  });

  it('counts masks toward the memory budget before allocating anything', async () => {
    const placeholder = {};
    // 3 layers fit (3 x 8192^2 x 4 = 0.8 GB); 3 masks double it past 1.5 GB.
    readPsd.mockReturnValueOnce({
      width: 8192,
      height: 8192,
      children: Array.from({ length: 3 }, (_, i) => ({ name: `L${i}`, canvas: placeholder, mask: {} }))
    });

    await expect(importPsd({ arrayBuffer: async () => new ArrayBuffer(8) }, lm))
      .rejects.toThrow(/3 layers and 3 masks at 8192x8192px/);
    expect(lm.layers).toHaveLength(0);
  });

  it('counts masks of layers nested in groups', async () => {
    const placeholder = {};
    readPsd.mockReturnValueOnce({
      width: 8192,
      height: 8192,
      children: [{
        name: 'Group',
        children: Array.from({ length: 3 }, (_, i) => ({ name: `G${i}`, canvas: placeholder, mask: {} }))
      }]
    });
    await expect(importPsd({ arrayBuffer: async () => new ArrayBuffer(8) }, lm)).rejects.toThrow(/3 masks/);
  });
});

describe('assertImportMemoryBudget with masks', () => {
  it('adds one document-sized canvas per mask and keeps the plain message without masks', () => {
    expect(() => assertImportMemoryBudget(2, 10, 10, 800, 0)).not.toThrow();
    expect(() => assertImportMemoryBudget(2, 10, 10, 800, 1)).toThrow(/2 layers and 1 masks at 10x10px/);
    expect(() => assertImportMemoryBudget(2, 10, 10, 799)).toThrow(/\(2 layers at 10x10px\)/);
  });
});

describe('masks in composite and layer exports', () => {
  let lm;
  let layerId;

  beforeEach(() => {
    lm = new LayerManager();
    lm.setCanvasSize(W, H);
    layerId = lm.addLayer('Masked', makeCanvas(), 1, true, 'source-over', false);
  });

  afterEach(() => vi.restoreAllMocks());

  it('draws the composite through enabled masks only', () => {
    const draws = [];
    vi.spyOn(proto, 'drawImage').mockImplementation(function (src) { draws.push({ src, target: this.canvas }); });
    const layer = lm.getLayer(layerId);
    // What the export canvas itself received (scratch-canvas draws are filtered out).
    const sourcesOf = (exportCanvas) => draws.filter((d) => d.target === exportCanvas).map((d) => d.src);

    let result = getExportCanvas(lm, { scope: 'composite' });
    expect(sourcesOf(result)).toEqual([layer.canvas]);

    lm.addMask(layerId);
    draws.length = 0;
    result = getExportCanvas(lm, { scope: 'composite' });
    expect(sourcesOf(result)).toHaveLength(1);
    expect(sourcesOf(result)[0]).not.toBe(layer.canvas);
    // The mask is applied on a scratch canvas, never on the layer.
    expect(draws.some((d) => d.src === layer.mask.canvas && d.target !== layer.canvas)).toBe(true);

    lm.toggleMaskEnabled(layerId);
    draws.length = 0;
    result = getExportCanvas(lm, { scope: 'selected' });
    expect(sourcesOf(result)).toEqual([layer.canvas]);
  });

  it('exports a layer PNG from the masked pixels', async () => {
    const layer = lm.getLayer(layerId);
    lm.addMask(layerId);
    const exported = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (cb) {
      exported.push(this);
      cb(new Blob(['x'], { type: 'image/png' }));
    });

    await exportLayerPng(layer);
    expect(exported[0]).not.toBe(layer.canvas);

    lm.toggleMaskEnabled(layerId);
    await exportLayerPng(layer);
    expect(exported[1]).toBe(layer.canvas);
  });
});
