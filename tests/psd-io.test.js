import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readPsd } from 'ag-psd';
import { LayerManager } from '../src/layer-manager.js';
import {
  getExportCanvas,
  exportPsd,
  getLayerExportFilename,
  exportLayerPng,
  importPsd,
  estimateRgbaBytes,
  assertImportMemoryBudget
} from '../src/psd-io.js';

vi.mock('ag-psd', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, readPsd: vi.fn(actual.readPsd) };
});

function makeCanvas(width = 4, height = 4) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function fakeFile() {
  return { arrayBuffer: async () => new ArrayBuffer(8) };
}

function blobToArrayBuffer(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

function summarize(lm) {
  return lm.layers.map(({ name, visible, opacity, alphaLock }) => ({ name, visible, opacity, alphaLock }));
}

describe('psd-io Unit Tests', () => {
  let lm;

  beforeEach(() => {
    lm = new LayerManager();
    lm.setCanvasSize(400, 300);
    lm.addTransparentLayer('Layer 1');
    lm.addTransparentLayer('Layer 2');
  });

  it('should generate export canvas with scaled dimensions', () => {
    const exportCanvas = getExportCanvas(lm, { scope: 'composite', scale: 2.0 });
    expect(exportCanvas.width).toBe(800);
    expect(exportCanvas.height).toBe(600);
  });

  it('should generate export canvas for selected layer only', () => {
    const selected = lm.getSelectedLayer();
    const exportCanvas = getExportCanvas(lm, { scope: 'selected', scale: 1.0 });
    expect(exportCanvas.width).toBe(400);
    expect(exportCanvas.height).toBe(300);
  });

  it('should create PSD Blob on exportPsd', () => {
    const blob = exportPsd(lm);
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe('image/vnd.adobe.photoshop');
  });

  it('should format layer export filename with original document name context', () => {
    const fileName1 = getLayerExportFilename('MyDesign.psd', 'Logo Layer', 'png');
    expect(fileName1).toBe('MyDesign_Logo Layer.png');

    const fileName2 = getLayerExportFilename('banner_v1', 'Background', 'jpeg');
    expect(fileName2).toBe('banner_v1_Background.jpg');

    const fileName3 = getLayerExportFilename('', 'Layer 1', 'png');
    expect(fileName3).toBe('document_Layer 1.png');
  });

  it('should export layer to PNG Blob using exportLayerPng', async () => {
    const layer = lm.getSelectedLayer();
    const blob = await exportLayerPng(layer);
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe('image/png');
  });

  it('should support trimmed export option in exportLayerPng', async () => {
    const layer = lm.getSelectedLayer();
    const ctx = layer.canvas.getContext('2d');
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(50, 50, 100, 100);

    const blob = await exportLayerPng(layer, { trim: true });
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe('image/png');
  });
});

describe('importPsd group inheritance', () => {
  let lm;

  beforeEach(() => {
    lm = new LayerManager();
    readPsd.mockReset();
  });

  it('propagates hidden and opacity from ancestor groups to child layers', async () => {
    readPsd.mockReturnValueOnce({
      width: 4,
      height: 4,
      children: [
        {
          name: 'Outer',
          hidden: true,
          opacity: 0.5,
          children: [
            { name: 'Inner', opacity: 0.5, canvas: makeCanvas() },
            { name: 'Inner hidden', hidden: true, canvas: makeCanvas() }
          ]
        },
        { name: 'Visible top', opacity: 1, canvas: makeCanvas() }
      ]
    });

    await importPsd(fakeFile(), lm);

    expect(summarize(lm)).toEqual([
      { name: 'Inner', visible: false, opacity: 0.25, alphaLock: false },
      { name: 'Inner hidden', visible: false, opacity: 0.5, alphaLock: false },
      { name: 'Visible top', visible: true, opacity: 1, alphaLock: false }
    ]);
  });

  it('multiplies opacity and combines hidden flags through nested groups', async () => {
    readPsd.mockReturnValueOnce({
      width: 4,
      height: 4,
      children: [
        {
          name: 'A',
          opacity: 0.5,
          children: [
            {
              name: 'B',
              hidden: true,
              opacity: 0.5,
              children: [{ name: 'C', opacity: 0.5, canvas: makeCanvas() }]
            }
          ]
        }
      ]
    });

    await importPsd(fakeFile(), lm);

    expect(summarize(lm)).toEqual([
      { name: 'C', visible: false, opacity: 0.125, alphaLock: false }
    ]);
  });

  it('keeps a visible group visible and leaves layer opacity unchanged', async () => {
    readPsd.mockReturnValueOnce({
      width: 4,
      height: 4,
      children: [
        {
          name: 'Group',
          opacity: 1,
          children: [{ name: 'Only', opacity: 0.3, canvas: makeCanvas() }]
        }
      ]
    });

    await importPsd(fakeFile(), lm);

    expect(summarize(lm)).toEqual([
      { name: 'Only', visible: true, opacity: 0.3, alphaLock: false }
    ]);
  });
});

describe('importPsd alpha lock', () => {
  let lm;

  beforeEach(() => {
    lm = new LayerManager();
    readPsd.mockReset();
  });

  it('reads alpha lock from transparencyProtected or protected.transparency', async () => {
    readPsd.mockReturnValueOnce({
      width: 4,
      height: 4,
      children: [
        { name: 'Flag', canvas: makeCanvas(), transparencyProtected: true },
        { name: 'Additional info', canvas: makeCanvas(), protected: { transparency: true } },
        { name: 'Free', canvas: makeCanvas(), transparencyProtected: false, protected: { transparency: false } }
      ]
    });

    await importPsd(fakeFile(), lm);

    expect(lm.layers.map(l => [l.name, l.alphaLock])).toEqual([
      ['Flag', true],
      ['Additional info', true],
      ['Free', false]
    ]);
  });
});

describe('importPsd memory guard', () => {
  let lm;

  beforeEach(() => {
    lm = new LayerManager();
    readPsd.mockReset();
  });

  it('rejects an oversized PSD before any layer canvas is created', async () => {
    // The guard runs before canvases are allocated, so placeholder objects stand in for layer canvases.
    const placeholder = {};
    readPsd.mockReturnValueOnce({
      width: 8192,
      height: 8192,
      children: Array.from({ length: 6 }, (_, i) => ({ name: `L${i}`, canvas: placeholder }))
    });

    await expect(importPsd(fakeFile(), lm)).rejects.toThrow(/6 layers at 8192x8192px/);
    expect(lm.layers).toHaveLength(0);
  });

  it('counts layers inside groups toward the estimate', async () => {
    const placeholder = {};
    readPsd.mockReturnValueOnce({
      width: 8192,
      height: 8192,
      children: [
        {
          name: 'Group',
          children: Array.from({ length: 6 }, (_, i) => ({ name: `G${i}`, canvas: placeholder }))
        }
      ]
    });

    await expect(importPsd(fakeFile(), lm)).rejects.toThrow(/6 layers at 8192x8192px/);
  });
});

describe('import memory estimate', () => {
  it('estimates width × height × 4 bytes per layer', () => {
    expect(estimateRgbaBytes(3, 100, 200)).toBe(240000);
  });

  it('accepts the budget boundary and rejects one layer over it', () => {
    // 5 layers at 8192² × 4 ≈ 1.34 GB (allowed); 6 layers ≈ 1.61 GB (rejected).
    expect(() => assertImportMemoryBudget(5, 8192, 8192)).not.toThrow();
    expect(() => assertImportMemoryBudget(6, 8192, 8192)).toThrow(/6 layers at 8192x8192px/);
  });

  it('honors an explicit budget and reports the limit in the message', () => {
    expect(() => assertImportMemoryBudget(2, 10, 10, 800)).not.toThrow();
    expect(() => assertImportMemoryBudget(2, 10, 10, 799)).toThrow(/exceeds the 0\.00 GB limit/);
  });
});

describe('alpha lock PSD export round trip', () => {
  it('writes alpha lock that the PSD reader returns for each layer', async () => {
    const lm2 = new LayerManager();
    lm2.setCanvasSize(4, 4);
    lm2.addLayer('Locked', makeCanvas(4, 4), 1, true, 'source-over', true);
    lm2.addLayer('Free', makeCanvas(4, 4), 1, true, 'source-over', false);

    const actual = await vi.importActual('ag-psd');
    const buffer = await blobToArrayBuffer(exportPsd(lm2));
    const psd = actual.readPsd(buffer, {
      skipLayerImageData: true,
      skipCompositeImageData: true,
      skipThumbnail: true
    });

    const byName = Object.fromEntries(psd.children.map(c => [c.name, c]));
    expect(byName.Locked.transparencyProtected).toBe(true);
    expect(byName.Locked.protected.transparency).toBe(true);
    expect(byName.Free.transparencyProtected).toBe(false);
    expect(byName.Free.protected.transparency).toBe(false);
  });
});

describe('importPsd losses', () => {
  let lm;

  beforeEach(() => {
    lm = new LayerManager();
    readPsd.mockReset();
  });

  const byCode = (losses) => Object.fromEntries(losses.map((l) => [l.code, l]));

  it('reports nothing for a plain layered PSD and still returns the layers', async () => {
    readPsd.mockReturnValueOnce({
      width: 4,
      height: 4,
      children: [
        { name: 'A', canvas: makeCanvas(), blendMode: 'multiply' },
        { name: 'B', canvas: makeCanvas(), blendMode: 'normal' },
        { name: 'C', canvas: makeCanvas() }
      ]
    });

    const result = await importPsd(fakeFile(), lm);

    expect(result.losses).toEqual([]);
    expect(result.layers).toBe(lm.layers);
    expect(lm.layers).toHaveLength(3);
  });

  it('counts flattened groups (nested included) and ignored group masks', async () => {
    readPsd.mockReturnValueOnce({
      width: 4,
      height: 4,
      children: [
        {
          name: 'Outer',
          mask: {},
          children: [
            { name: 'Inner', children: [{ name: 'Leaf', canvas: makeCanvas() }] },
            { name: 'Leaf 2', canvas: makeCanvas() }
          ]
        }
      ]
    });

    const { losses } = await importPsd(fakeFile(), lm);
    const found = byCode(losses);

    expect(found.groups.count).toBe(2);
    expect(found.groups.names).toEqual(['Outer', 'Inner']);
    expect(found.groups.label).toMatch(/nhóm/);
    expect(found.groupMask.count).toBe(1);
    expect(lm.layers).toHaveLength(2);
  });

  it('reports dropped adjustment layers and empty layers without canvases', async () => {
    readPsd.mockReturnValueOnce({
      width: 4,
      height: 4,
      children: [
        { name: 'Curves 1', adjustment: { type: 'curves' } },
        { name: 'Levels 1', adjustment: { type: 'levels' } },
        { name: 'Blank' },
        { name: 'Pixels', canvas: makeCanvas() }
      ]
    });

    const { losses } = await importPsd(fakeFile(), lm);
    const found = byCode(losses);

    expect(found.adjustment.count).toBe(2);
    expect(found.adjustment.names).toEqual(['Curves 1', 'Levels 1']);
    expect(found.empty.count).toBe(1);
    expect(lm.layers.map((l) => l.name)).toEqual(['Pixels']);
  });

  it('names each unsupported blend mode once and maps it to normal', async () => {
    readPsd.mockReturnValueOnce({
      width: 4,
      height: 4,
      children: [
        { name: 'A', canvas: makeCanvas(), blendMode: 'linear dodge' },
        { name: 'B', canvas: makeCanvas(), blendMode: 'linear dodge' },
        { name: 'C', canvas: makeCanvas(), blendMode: 'Vivid Light' },
        { name: 'D', canvas: makeCanvas(), blendMode: 'Soft Light' }
      ]
    });

    const { losses } = await importPsd(fakeFile(), lm);
    const found = byCode(losses);

    expect(found.blendMode.count).toBe(3);
    expect(found.blendMode.names).toEqual(['linear dodge', 'Vivid Light']);
    expect(lm.layers.map((l) => l.blendMode)).toEqual([
      'source-over', 'source-over', 'source-over', 'soft-light'
    ]);
  });

  it('reports rasterized text and smart objects, vector masks, effects and clipping', async () => {
    readPsd.mockReturnValueOnce({
      width: 4,
      height: 4,
      children: [
        { name: 'Title', canvas: makeCanvas(), text: { text: 'hi' } },
        { name: 'Photo', canvas: makeCanvas(), placedLayer: { id: 'x' } },
        { name: 'Shape', canvas: makeCanvas(), vectorMask: { paths: [] } },
        { name: 'Glow', canvas: makeCanvas(), effects: { dropShadow: [{ enabled: true }] } },
        { name: 'Off', canvas: makeCanvas(), effects: { disabled: true, dropShadow: [{}] } },
        { name: 'Clip', canvas: makeCanvas(), clipping: true }
      ]
    });

    const { losses } = await importPsd(fakeFile(), lm);
    const found = byCode(losses);

    expect(found.text.names).toEqual(['Title']);
    expect(found.smartObject.names).toEqual(['Photo']);
    expect(found.vectorMask.names).toEqual(['Shape']);
    expect(found.effects.names).toEqual(['Glow']);
    expect(found.clipping.names).toEqual(['Clip']);
    expect(lm.layers).toHaveLength(6);
  });

  it('reports nothing for a flat PSD without layer records', async () => {
    readPsd.mockReturnValueOnce({ width: 4, height: 4, canvas: makeCanvas() });
    const { losses } = await importPsd(fakeFile(), lm);
    expect(losses).toEqual([]);
    expect(lm.layers.map((l) => l.name)).toEqual(['Background']);
  });
});
