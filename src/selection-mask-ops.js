/**
 * Pure mask math for selection refinement (expand, contract, invert, outline).
 *
 * A mask is `{ x, y, w, h, data }` where `data` is a Uint8Array of w*h cells
 * (1 = selected) positioned at (x, y) in canvas coordinates. Functions never
 * mutate their input; results are tight (bounding box recomputed) or null when
 * nothing is selected.
 *
 * Expand and contract use an exact Euclidean distance transform
 * (Felzenszwalb & Huttenlocher, two separable 1-D passes), so cost is linear in
 * the working area and independent of the radius.
 */

export const MIN_REFINE_RADIUS = 1;
export const MAX_REFINE_RADIUS = 200;
export const DEFAULT_REFINE_RADIUS = 8;

const FAR = 1e20;

/** Parses a user-entered radius into an integer within [MIN, MAX]. */
export function clampRadius(value, fallback = DEFAULT_REFINE_RADIUS) {
  if (value === '' || value === null || value === undefined) return fallback;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(MIN_REFINE_RADIUS, Math.min(MAX_REFINE_RADIUS, n));
}

export function maskFromRect(x, y, w, h) {
  return { x, y, w, h, data: new Uint8Array(w * h).fill(1) };
}

/**
 * Rasterizes a polygon (canvas coordinates) into a w*h grid anchored at (x0, y0).
 * Uses the non-zero winding rule sampled at pixel centers, like canvas fill().
 */
export function rasterizePolygon(points, x0, y0, w, h) {
  const out = new Uint8Array(w * h);
  const n = points.length;
  if (n < 3 || w <= 0 || h <= 0) return out;

  const edges = [];
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    if (a.y === b.y) continue;
    edges.push(a.y < b.y
      ? { ylo: a.y, yhi: b.y, xa: a.x, ya: a.y, slope: (b.x - a.x) / (b.y - a.y), dir: 1 }
      : { ylo: b.y, yhi: a.y, xa: a.x, ya: a.y, slope: (b.x - a.x) / (b.y - a.y), dir: -1 });
  }

  const crossings = [];
  for (let py = 0; py < h; py++) {
    const yc = y0 + py + 0.5;
    crossings.length = 0;
    for (const e of edges) {
      if (yc < e.ylo || yc >= e.yhi) continue;
      crossings.push({ x: e.xa + (yc - e.ya) * e.slope, dir: e.dir });
    }
    if (crossings.length < 2) continue;
    crossings.sort((p, q) => p.x - q.x);

    let winding = 0;
    for (let k = 0; k < crossings.length - 1; k++) {
      winding += crossings[k].dir;
      if (winding === 0) continue;
      const from = Math.max(0, Math.ceil(crossings[k].x - 0.5 - x0));
      const to = Math.min(w, Math.ceil(crossings[k + 1].x - 0.5 - x0));
      for (let px = from; px < to; px++) out[py * w + px] = 1;
    }
  }
  return out;
}

/** Converts a selection ({x,y,w,h,polygon?,mask?}) to a mask. */
export function maskFromSelection(selection) {
  const { x, y, w, h } = selection;
  if (selection.mask) return { x, y, w, h, data: selection.mask };
  if (selection.polygon && selection.polygon.length > 2) {
    return { x, y, w, h, data: rasterizePolygon(selection.polygon, x, y, w, h) };
  }
  return maskFromRect(x, y, w, h);
}

/** Crops the mask to the bounding box of its selected cells. Null when empty. */
export function trimMask(mask) {
  const { w, h, data } = mask;
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (!data[row + x]) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;

  const nw = maxX - minX + 1;
  const nh = maxY - minY + 1;
  if (nw === w && nh === h) return mask;
  const out = new Uint8Array(nw * nh);
  for (let y = 0; y < nh; y++) {
    const start = (y + minY) * w + minX;
    out.set(data.subarray(start, start + nw), y * nw);
  }
  return { x: mask.x + minX, y: mask.y + minY, w: nw, h: nh, data: out };
}

/** 1-D squared distance transform of `f` into `d`; v and z are scratch buffers. */
function distance1d(f, n, d, v, z) {
  let k = 0;
  v[0] = 0;
  z[0] = -FAR;
  z[1] = FAR;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = FAR;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const dq = q - v[k];
    d[q] = dq * dq + f[v[k]];
  }
}

/**
 * Squared distance from every cell to the nearest source cell. `grid` holds 0
 * at sources and FAR elsewhere and is overwritten with the result.
 */
function squaredDistanceTransform(grid, w, h) {
  const size = Math.max(w, h);
  const f = new Float64Array(size);
  const d = new Float64Array(size);
  const v = new Int32Array(size);
  const z = new Float64Array(size + 1);

  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
    distance1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) f[x] = grid[row + x];
    distance1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) grid[row + x] = d[x];
  }
}

function sanitizeRadius(radius) {
  const r = Math.floor(Number(radius));
  return Number.isFinite(r) && r > 0 ? r : 0;
}

/**
 * Grows the selection by `radius` pixels (round, Euclidean). The result is
 * clipped to the canvas. Returns null when the input mask is empty.
 */
export function dilateMask(mask, radius, canvasW, canvasH) {
  const r = sanitizeRadius(radius);
  const source = trimMask(mask);
  if (!source) return null;
  if (r === 0) return source;

  const x0 = Math.max(0, source.x - r);
  const y0 = Math.max(0, source.y - r);
  const x1 = Math.min(canvasW, source.x + source.w + r);
  const y1 = Math.min(canvasH, source.y + source.h + r);
  const w = x1 - x0;
  const h = y1 - y0;

  const grid = new Float32Array(w * h).fill(FAR);
  for (let y = 0; y < source.h; y++) {
    for (let x = 0; x < source.w; x++) {
      if (source.data[y * source.w + x]) {
        grid[(y + source.y - y0) * w + (x + source.x - x0)] = 0;
      }
    }
  }
  squaredDistanceTransform(grid, w, h);

  const limit = r * r;
  const data = new Uint8Array(w * h);
  for (let i = 0; i < data.length; i++) data[i] = grid[i] <= limit ? 1 : 0;
  return trimMask({ x: x0, y: y0, w, h, data });
}

/**
 * Shrinks the selection by `radius` pixels. Canvas borders do not erode the
 * selection: a selection touching an edge keeps that edge (like Photoshop with
 * "apply effect at canvas bounds" off). Returns null when nothing remains.
 */
export function erodeMask(mask, radius, canvasW, canvasH) {
  const r = sanitizeRadius(radius);
  const source = trimMask(mask);
  if (!source) return null;
  if (r === 0) return source;

  // One ring of background around the mask, only where the canvas continues.
  // Nearest outside background is always reachable through that ring.
  const x0 = Math.max(0, source.x - 1);
  const y0 = Math.max(0, source.y - 1);
  const x1 = Math.min(canvasW, source.x + source.w + 1);
  const y1 = Math.min(canvasH, source.y + source.h + 1);
  const w = x1 - x0;
  const h = y1 - y0;

  const grid = new Float32Array(w * h).fill(0);
  for (let y = 0; y < source.h; y++) {
    for (let x = 0; x < source.w; x++) {
      if (source.data[y * source.w + x]) {
        grid[(y + source.y - y0) * w + (x + source.x - x0)] = FAR;
      }
    }
  }
  squaredDistanceTransform(grid, w, h);

  const limit = r * r;
  const data = new Uint8Array(w * h);
  for (let y = 0; y < source.h; y++) {
    for (let x = 0; x < source.w; x++) {
      if (!source.data[y * source.w + x]) continue;
      const gi = (y + source.y - y0) * w + (x + source.x - x0);
      if (grid[gi] > limit) data[gi] = 1;
    }
  }
  return trimMask({ x: x0, y: y0, w, h, data });
}

/** Selects everything on the canvas that the mask does not. Null when the mask covers the canvas. */
export function invertMask(mask, canvasW, canvasH) {
  const data = new Uint8Array(canvasW * canvasH).fill(1);
  for (let y = 0; y < mask.h; y++) {
    const cy = y + mask.y;
    if (cy < 0 || cy >= canvasH) continue;
    for (let x = 0; x < mask.w; x++) {
      const cx = x + mask.x;
      if (cx < 0 || cx >= canvasW) continue;
      if (mask.data[y * mask.w + x]) data[cy * canvasW + cx] = 0;
    }
  }
  return trimMask({ x: 0, y: 0, w: canvasW, h: canvasH, data });
}

/** Binary mask cells to a 0..1 float grid. */
export function maskToCoverage(data) {
  const out = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i] ? 1 : 0;
  return out;
}

/** Nearest-neighbor resample of a mask grid. Returns the input when sizes match. */
export function scaleMaskNearest(data, w, h, nw, nh) {
  if (w === nw && h === nh) return data;
  const out = new Uint8Array(nw * nh);
  for (let y = 0; y < nh; y++) {
    const sy = Math.min(h - 1, Math.floor((y + 0.5) * h / nh));
    for (let x = 0; x < nw; x++) {
      const sx = Math.min(w - 1, Math.floor((x + 0.5) * w / nw));
      out[y * nw + x] = data[sy * w + sx];
    }
  }
  return out;
}

/** Run-length encodes cells as alternating run lengths, starting with a (possibly empty) run of zeros. */
export function encodeMaskRle(data) {
  const runs = [];
  let current = 0;
  let run = 0;
  for (let i = 0; i < data.length; i++) {
    const bit = data[i] ? 1 : 0;
    if (bit === current) {
      run++;
    } else {
      runs.push(run);
      current = bit;
      run = 1;
    }
  }
  runs.push(run);
  return runs;
}

/** Inverse of encodeMaskRle. Returns null for malformed input or a length mismatch. */
export function decodeMaskRle(runs, length) {
  if (!Array.isArray(runs) || !Number.isInteger(length) || length < 0) return null;
  const out = new Uint8Array(length);
  let pos = 0;
  let bit = 0;
  for (const run of runs) {
    if (!Number.isInteger(run) || run < 0 || pos + run > length) return null;
    if (bit) out.fill(1, pos, pos + run);
    pos += run;
    bit ^= 1;
  }
  return pos === length ? out : null;
}

/** True when two run-length lists are identical. */
export function sameRle(a, b) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const EAST = 1, SOUTH = 2, WEST = 4, NORTH = 8;
const STEP = {
  [EAST]: [1, 0],
  [SOUTH]: [0, 1],
  [WEST]: [-1, 0],
  [NORTH]: [0, -1]
};
// Preference order per heading: turn right, straight, turn left.
const TURN_ORDER = {
  [EAST]: [SOUTH, EAST, NORTH],
  [SOUTH]: [WEST, SOUTH, EAST],
  [WEST]: [NORTH, WEST, SOUTH],
  [NORTH]: [EAST, NORTH, WEST]
};

/**
 * Traces every boundary of the mask (outer outlines and holes) as closed loops
 * of corner points in canvas coordinates. Edges between selected and
 * unselected cells are followed exactly, so the loops can be drawn with a
 * continuous dashed stroke and the even-odd rule.
 */
export function traceMaskOutlines(mask) {
  const { x: ox, y: oy, w, h, data } = mask;
  const stride = w + 1;
  const outgoing = new Map();
  const add = (vx, vy, dir) => {
    const key = vy * stride + vx;
    outgoing.set(key, (outgoing.get(key) || 0) | dir);
  };
  const on = (x, y) => x >= 0 && y >= 0 && x < w && y < h && data[y * w + x] !== 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!data[y * w + x]) continue;
      if (!on(x, y - 1)) add(x, y, EAST);
      if (!on(x + 1, y)) add(x + 1, y, SOUTH);
      if (!on(x, y + 1)) add(x + 1, y + 1, WEST);
      if (!on(x - 1, y)) add(x, y + 1, NORTH);
    }
  }

  const loops = [];
  for (const [startKey, startBits] of outgoing) {
    let bits = startBits;
    while (bits) {
      // Start a loop on any remaining outgoing edge of this vertex.
      let heading = [EAST, SOUTH, WEST, NORTH].find(d => bits & d);
      const loop = [];
      let key = startKey;
      let lastHeading = 0;
      while (true) {
        const available = outgoing.get(key) || 0;
        if (!(available & heading)) break;
        outgoing.set(key, available & ~heading);
        const vx = key % stride;
        const vy = (key - vx) / stride;
        if (heading !== lastHeading) loop.push({ x: ox + vx, y: oy + vy });
        lastHeading = heading;
        const [dx, dy] = STEP[heading];
        key = (vy + dy) * stride + (vx + dx);
        const next = outgoing.get(key) || 0;
        const nextHeading = TURN_ORDER[heading].find(d => next & d);
        if (!nextHeading) break;
        heading = nextHeading;
      }
      if (loop.length >= 3) loops.push(loop);
      bits = outgoing.get(startKey) || 0;
    }
  }
  return loops;
}
