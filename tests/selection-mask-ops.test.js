import { describe, it, expect } from 'vitest';
import {
  clampRadius,
  maskFromRect,
  rasterizePolygon,
  maskFromSelection,
  trimMask,
  dilateMask,
  erodeMask,
  invertMask,
  scaleMaskNearest,
  encodeMaskRle,
  decodeMaskRle,
  sameRle,
  traceMaskOutlines
} from '../src/selection-mask-ops.js';

/** Builds a mask from rows of '#' (selected) and '.' strings. */
function fromRows(rows, x = 0, y = 0) {
  const h = rows.length;
  const w = rows[0].length;
  const data = new Uint8Array(w * h);
  rows.forEach((row, ry) => [...row].forEach((ch, rx) => { data[ry * w + rx] = ch === '#' ? 1 : 0; }));
  return { x, y, w, h, data };
}

/** Renders a mask back to rows, placed on a canvas of cw x ch. */
function toRows(mask, cw, ch) {
  const rows = [];
  for (let y = 0; y < ch; y++) {
    let row = '';
    for (let x = 0; x < cw; x++) {
      const lx = x - mask.x;
      const ly = y - mask.y;
      const on = lx >= 0 && ly >= 0 && lx < mask.w && ly < mask.h && mask.data[ly * mask.w + lx];
      row += on ? '#' : '.';
    }
    rows.push(row);
  }
  return rows;
}

function count(mask) {
  return mask.data.reduce((n, v) => n + v, 0);
}

/** Slow reference: a cell is within `r` of any selected (or unselected) cell. */
function bruteMorph(mask, cw, ch, r, grow) {
  const on = (x, y) => {
    const lx = x - mask.x;
    const ly = y - mask.y;
    return lx >= 0 && ly >= 0 && lx < mask.w && ly < mask.h && mask.data[ly * mask.w + lx] === 1;
  };
  const out = [];
  for (let y = 0; y < ch; y++) {
    let row = '';
    for (let x = 0; x < cw; x++) {
      let hit = false;
      for (let dy = -r; dy <= r && !hit; dy++) {
        for (let dx = -r; dx <= r && !hit; dx++) {
          if (dx * dx + dy * dy > r * r) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (grow) {
            if (nx >= 0 && ny >= 0 && nx < cw && ny < ch && on(nx, ny)) hit = true;
          } else if (nx >= 0 && ny >= 0 && nx < cw && ny < ch && !on(nx, ny)) {
            hit = true;
          }
        }
      }
      row += grow ? (hit ? '#' : '.') : (on(x, y) && !hit ? '#' : '.');
    }
    out.push(row);
  }
  return out;
}

describe('clampRadius', () => {
  it('rounds and clamps to 1..200', () => {
    expect(clampRadius(8)).toBe(8);
    expect(clampRadius('12.6')).toBe(13);
    expect(clampRadius(0)).toBe(1);
    expect(clampRadius(-5)).toBe(1);
    expect(clampRadius(999)).toBe(200);
  });

  it('falls back for non-numeric input', () => {
    expect(clampRadius('abc')).toBe(8);
    expect(clampRadius('', 5)).toBe(5);
    expect(clampRadius(undefined, 5)).toBe(5);
  });
});

describe('trimMask', () => {
  it('returns null for an empty mask', () => {
    expect(trimMask({ x: 0, y: 0, w: 3, h: 3, data: new Uint8Array(9) })).toBeNull();
  });

  it('crops to the selected cells and offsets the origin', () => {
    const m = fromRows([
      '.....',
      '..##.',
      '..#..',
      '.....'
    ], 10, 20);
    const t = trimMask(m);
    expect(t).toMatchObject({ x: 12, y: 21, w: 2, h: 2 });
    expect(Array.from(t.data)).toEqual([1, 1, 1, 0]);
  });

  it('keeps an already tight mask as is', () => {
    const m = maskFromRect(2, 3, 4, 5);
    expect(trimMask(m)).toBe(m);
  });
});

describe('dilateMask', () => {
  it('grows a single cell into a disc (radius 1 is a plus)', () => {
    const m = fromRows(['#'], 3, 3);
    const grown = dilateMask(m, 1, 7, 7);
    expect(toRows(grown, 7, 7)).toEqual([
      '.......',
      '.......',
      '...#...',
      '..###..',
      '...#...',
      '.......',
      '.......'
    ]);
    expect(grown).toMatchObject({ x: 2, y: 2, w: 3, h: 3 });
    expect(count(grown)).toBe(5);
  });

  it('matches a brute-force reference on a random mask', () => {
    const cw = 21;
    const ch = 17;
    let seed = 7;
    const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const data = new Uint8Array(9 * 8);
    for (let i = 0; i < data.length; i++) data[i] = rand() > 0.55 ? 1 : 0;
    const mask = trimMask({ x: 6, y: 4, w: 9, h: 8, data });
    for (const r of [1, 2, 3, 5]) {
      expect(toRows(dilateMask(mask, r, cw, ch), cw, ch)).toEqual(bruteMorph(mask, cw, ch, r, true));
    }
  });

  it('clips to the canvas when the selection touches the edge', () => {
    const m = maskFromRect(0, 0, 3, 3);
    const grown = dilateMask(m, 4, 8, 8);
    expect(grown.x).toBe(0);
    expect(grown.y).toBe(0);
    expect(grown.w).toBeLessThanOrEqual(8);
    expect(grown.h).toBeLessThanOrEqual(8);
    expect(toRows(grown, 8, 8)).toEqual(bruteMorph(m, 8, 8, 4, true));
  });

  it('handles a radius larger than the canvas', () => {
    const m = maskFromRect(2, 2, 2, 2);
    const grown = dilateMask(m, 200, 10, 6);
    expect(grown).toMatchObject({ x: 0, y: 0, w: 10, h: 6 });
    expect(count(grown)).toBe(60);
  });

  it('returns null for an empty mask and the same mask for radius 0', () => {
    expect(dilateMask({ x: 0, y: 0, w: 2, h: 2, data: new Uint8Array(4) }, 3, 10, 10)).toBeNull();
    const m = maskFromRect(1, 1, 2, 2);
    expect(dilateMask(m, 0, 10, 10)).toBe(m);
  });

  it('grows a full-canvas mask without change', () => {
    const m = maskFromRect(0, 0, 6, 5);
    const grown = dilateMask(m, 3, 6, 5);
    expect(grown).toMatchObject({ x: 0, y: 0, w: 6, h: 5 });
    expect(count(grown)).toBe(30);
  });
});

describe('erodeMask', () => {
  it('shrinks a rectangle by the radius on every free side', () => {
    const m = maskFromRect(4, 4, 8, 6);
    const shrunk = erodeMask(m, 2, 30, 30);
    expect(shrunk).toMatchObject({ x: 6, y: 6, w: 4, h: 2 });
    expect(count(shrunk)).toBe(8);
  });

  it('matches a brute-force reference on a random mask', () => {
    const cw = 22;
    const ch = 18;
    let seed = 11;
    const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const w = 14;
    const h = 11;
    const data = new Uint8Array(w * h);
    for (let i = 0; i < data.length; i++) data[i] = rand() > 0.2 ? 1 : 0;
    const mask = trimMask({ x: 3, y: 3, w, h, data });
    for (const r of [1, 2]) {
      const got = erodeMask(mask, r, cw, ch);
      const want = bruteMorph(mask, cw, ch, r, false);
      expect(got ? toRows(got, cw, ch) : want.map(() => '.'.repeat(cw))).toEqual(want);
    }
  });

  it('returns null when the radius is larger than the selection', () => {
    expect(erodeMask(maskFromRect(5, 5, 6, 6), 50, 40, 40)).toBeNull();
    expect(erodeMask(maskFromRect(5, 5, 4, 4), 2, 40, 40)).toBeNull();
  });

  it('does not erode from the canvas border', () => {
    const m = maskFromRect(0, 0, 10, 8);
    expect(erodeMask(m, 3, 10, 8)).toMatchObject({ x: 0, y: 0, w: 10, h: 8 });

    const corner = maskFromRect(0, 0, 8, 8);
    // Only the two free sides shrink.
    expect(erodeMask(corner, 2, 20, 20)).toMatchObject({ x: 0, y: 0, w: 6, h: 6 });
  });

  it('returns null for an empty mask and the mask itself for radius 0', () => {
    expect(erodeMask({ x: 0, y: 0, w: 2, h: 2, data: new Uint8Array(4) }, 1, 5, 5)).toBeNull();
    const m = maskFromRect(1, 1, 3, 3);
    expect(erodeMask(m, 0, 10, 10)).toBe(m);
  });

  it('splits a thin bridge apart', () => {
    const m = fromRows([
      '###...###',
      '###...###',
      '#########',
      '###...###',
      '###...###'
    ]);
    // Radius 1 cuts the single-row bridge between the two blocks.
    const out = erodeMask(m, 1, 9, 5);
    const rows = toRows(out, 9, 5);
    expect(rows.every(r => r[4] === '.')).toBe(true);
  });
});

describe('invertMask', () => {
  it('selects exactly the cells the mask did not', () => {
    const m = fromRows(['##', '#.'], 1, 1);
    const inv = invertMask(m, 4, 3);
    expect(count(inv)).toBe(4 * 3 - 3);
    expect(toRows(inv, 4, 3)).toEqual(['####', '#..#', '#.##']);
  });

  it('inverts twice back to the original', () => {
    const m = trimMask(fromRows(['.##.', '.##.', '....'], 2, 1));
    const back = invertMask(invertMask(m, 8, 6), 8, 6);
    expect(back).toMatchObject({ x: m.x, y: m.y, w: m.w, h: m.h });
    expect(Array.from(back.data)).toEqual(Array.from(m.data));
  });

  it('returns null when the mask covers the whole canvas', () => {
    expect(invertMask(maskFromRect(0, 0, 5, 4), 5, 4)).toBeNull();
  });

  it('turns an empty mask into the full canvas', () => {
    const inv = invertMask({ x: 0, y: 0, w: 2, h: 2, data: new Uint8Array(4) }, 6, 5);
    expect(inv).toMatchObject({ x: 0, y: 0, w: 6, h: 5 });
    expect(count(inv)).toBe(30);
  });

  it('recomputes the bounding box when a selection touches an edge', () => {
    // Mask covers the left half; its inverse is the right half only.
    const inv = invertMask(maskFromRect(0, 0, 4, 6), 10, 6);
    expect(inv).toMatchObject({ x: 4, y: 0, w: 6, h: 6 });
  });
});

describe('rasterizePolygon / maskFromSelection', () => {
  it('fills an axis-aligned square at pixel centers', () => {
    const poly = [{ x: 2, y: 2 }, { x: 6, y: 2 }, { x: 6, y: 5 }, { x: 2, y: 5 }];
    const grid = rasterizePolygon(poly, 2, 2, 4, 3);
    expect(Array.from(grid)).toEqual(new Array(12).fill(1));
  });

  it('fills a triangle and leaves the outside empty', () => {
    const poly = [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 0, y: 8 }];
    const grid = rasterizePolygon(poly, 0, 0, 8, 8);
    const m = { x: 0, y: 0, w: 8, h: 8, data: grid };
    // Pixel centers right of the hypotenuse are outside.
    expect(toRows(m, 8, 8)[0]).toBe('#######.');
    expect(toRows(m, 8, 8)[4]).toBe('###.....');
    expect(toRows(m, 8, 8)[7]).toBe('........');
    expect(grid[7 * 8 + 7]).toBe(0);
  });

  it('returns an empty grid for fewer than three points', () => {
    expect(Array.from(rasterizePolygon([{ x: 0, y: 0 }, { x: 3, y: 3 }], 0, 0, 4, 4))).toEqual(new Array(16).fill(0));
  });

  it('prefers an existing mask, then polygon, then rect', () => {
    const base = { x: 1, y: 1, w: 2, h: 2 };
    const mask = new Uint8Array([1, 0, 0, 1]);
    expect(maskFromSelection({ ...base, polygon: null, mask }).data).toBe(mask);
    expect(Array.from(maskFromSelection({ ...base, polygon: null }).data)).toEqual([1, 1, 1, 1]);
    const poly = [{ x: 1, y: 1 }, { x: 3, y: 1 }, { x: 3, y: 3 }, { x: 1, y: 3 }];
    expect(Array.from(maskFromSelection({ ...base, polygon: poly }).data)).toEqual([1, 1, 1, 1]);
  });
});

describe('scaleMaskNearest', () => {
  it('returns the same data when sizes match', () => {
    const data = new Uint8Array([1, 0, 0, 1]);
    expect(scaleMaskNearest(data, 2, 2, 2, 2)).toBe(data);
  });

  it('doubles and halves with nearest sampling', () => {
    const up = scaleMaskNearest(new Uint8Array([1, 0, 0, 1]), 2, 2, 4, 4);
    expect(Array.from(up)).toEqual([
      1, 1, 0, 0,
      1, 1, 0, 0,
      0, 0, 1, 1,
      0, 0, 1, 1
    ]);
    expect(Array.from(scaleMaskNearest(up, 4, 4, 2, 2))).toEqual([1, 0, 0, 1]);
  });
});

describe('mask run-length encoding', () => {
  it('round-trips arbitrary data', () => {
    const data = new Uint8Array([0, 0, 1, 1, 1, 0, 1, 0, 0, 0]);
    const runs = encodeMaskRle(data);
    expect(runs).toEqual([2, 3, 1, 1, 3]);
    expect(Array.from(decodeMaskRle(runs, data.length))).toEqual(Array.from(data));
  });

  it('starts with a zero-length run when the data begins selected', () => {
    expect(encodeMaskRle(new Uint8Array([1, 1, 0]))).toEqual([0, 2, 1]);
    expect(Array.from(decodeMaskRle([0, 2, 1], 3))).toEqual([1, 1, 0]);
  });

  it('rejects malformed or mismatched input', () => {
    expect(decodeMaskRle([2, 3], 6)).toBeNull();
    expect(decodeMaskRle([4, 4], 6)).toBeNull();
    expect(decodeMaskRle([1.5, 1], 3)).toBeNull();
    expect(decodeMaskRle([-1, 4], 3)).toBeNull();
    expect(decodeMaskRle('nope', 3)).toBeNull();
  });

  it('compares run lists', () => {
    expect(sameRle([1, 2], [1, 2])).toBe(true);
    expect(sameRle([1, 2], [1, 3])).toBe(false);
    expect(sameRle(null, null)).toBe(true);
    expect(sameRle([1], null)).toBe(false);
  });
});

describe('traceMaskOutlines', () => {
  function shoelace(loop) {
    let sum = 0;
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      sum += a.x * b.y - b.x * a.y;
    }
    return sum / 2;
  }

  it('returns the four corners of a rectangle in canvas coordinates', () => {
    const loops = traceMaskOutlines(maskFromRect(3, 4, 5, 2));
    expect(loops).toHaveLength(1);
    const pts = loops[0].map(p => `${p.x},${p.y}`).sort();
    expect(pts).toEqual(['3,4', '3,6', '8,4', '8,6']);
  });

  it('produces a hole loop for a ring', () => {
    const ring = fromRows([
      '#####',
      '#...#',
      '#...#',
      '#####'
    ]);
    const loops = traceMaskOutlines(ring);
    expect(loops).toHaveLength(2);
    const areas = loops.map(l => Math.abs(shoelace(l))).sort((a, b) => a - b);
    expect(areas).toEqual([6, 20]);
  });

  it('keeps disjoint blobs as separate loops', () => {
    const loops = traceMaskOutlines(fromRows(['##...##', '##...##']));
    expect(loops).toHaveLength(2);
  });

  it('encloses exactly the selected area for an L shape', () => {
    const loops = traceMaskOutlines(fromRows(['#..', '#..', '###']));
    expect(loops).toHaveLength(1);
    expect(Math.abs(shoelace(loops[0]))).toBe(5);
  });

  it('handles a single cell and an empty mask', () => {
    expect(traceMaskOutlines(fromRows(['#']))).toHaveLength(1);
    expect(traceMaskOutlines({ x: 0, y: 0, w: 3, h: 3, data: new Uint8Array(9) })).toEqual([]);
  });

  it('does not lose area at a diagonal touch', () => {
    const loops = traceMaskOutlines(fromRows(['#.', '.#']));
    const total = loops.reduce((sum, l) => sum + Math.abs(shoelace(l)), 0);
    expect(total).toBe(2);
  });
});

describe('performance on large masks', () => {
  it('dilates and erodes a 2000x1500 disc quickly', () => {
    const w = 2000;
    const h = 1500;
    const data = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (Math.hypot(x - 1000, y - 750) < 600) data[y * w + x] = 1;
      }
    }
    const mask = { x: 0, y: 0, w, h, data };
    const start = performance.now();
    const grown = dilateMask(mask, 150, w, h);
    const shrunk = erodeMask(mask, 150, w, h);
    const elapsed = performance.now() - start;
    expect(grown.w).toBeGreaterThan(1200);
    expect(shrunk.w).toBeLessThan(1200);
    expect(elapsed).toBeLessThan(5000);
  });
});
