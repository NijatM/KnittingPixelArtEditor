// Pixel-art import: is the picture already pixel art — a few flat colours on a grid, at its own size or enlarged
// by whole or uneven pixel blocks? Then it opens as cells to edit instead of going through the photo styles.
// Pictures that only look like pixel art (drawn by an image model, saved as JPEG, smoothly enlarged, or read through a
// browser that adds noise) have thousands of near-blacks and near-whites: those are snapped to two colours first, and
// a grid whose cells vary in size is followed cell by cell. Photos fail a sampled colour check, which costs little.

export interface PixelArt {
  W: number;
  H: number;
  cells: Uint8Array;  // 0 = ink (the darker colours), 1 = paper
  palette: string[];  // [ink, paper] as "#rrggbb", taken from the image
  colours: number;    // distinct colours in the file (more than two are split into ink and paper by lightness)
  cellAspect: number; // cell width / height in the file (1 unless it was enlarged unevenly)
  scale: [number, number]; // file pixels per cell
  snapped: boolean;   // near-colours were snapped to two
  grid: 'exact' | 'followed' | 'none'; // followed: cells of varying size; none: no cells found, divided evenly
}

export const MAX_COLOURS = 16;
const MAX_W = 250, MAX_H = 300, MIN_SIDE = 4, MAX_FILE_SIDE = 4096; // editor grid limits; bigger files are photos
const TRANSPARENT = 1 << 24; // alpha < 128, read as paper

const keyAt = (d: Uint8ClampedArray, o: number) => (d[o + 3] < 128 ? TRANSPARENT : (d[o] << 16) | (d[o + 1] << 8) | d[o + 2]);
const lum = (k: number) => (k === TRANSPARENT ? 255 : 0.299 * (k >> 16) + 0.587 * ((k >> 8) & 255) + 0.114 * (k & 255));
const hex = (k: number) => (k === TRANSPARENT ? '#ffffff' : '#' + k.toString(16).padStart(6, '0'));

/** First pixel of each cell along an axis. */
type Axis = number[];
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
const blocks = (n: number, k: number): Axis => Array.from({ length: n / k }, (_, i) => i * k);

/** Whole-pixel block size along an axis: the gcd of its length and every colour-change position. */
function blockSize(n: number, edges: Uint8Array) {
  let g = n;
  for (let e = 1; e < n && g > 1; e++) if (edges[e]) g = gcd(g, e);
  return g;
}

/**
 * An enlargement by uneven blocks (n pixels from N cells, N not dividing n): the smallest N whose cell edges,
 * rounded one way for the whole axis, include every colour change. null if none fits the editor.
 */
function uneven(n: number, edges: Uint8Array, max: number): Axis | null {
  const at: number[] = [];
  for (let e = 1; e < n; e++) if (edges[e]) at.push(e);
  for (let N = MIN_SIDE; N <= Math.min(n, max); N++)
    for (const r of [Math.floor, Math.round, Math.ceil]) {
      const starts = Array.from({ length: N }, (_, i) => r(i * n / N)), set = new Set(starts);
      if (at.every(e => set.has(e))) return starts;
    }
  return null;
}

/** Cell index of every pixel along an axis. */
function cellMap(n: number, starts: Axis): Int32Array {
  const m = new Int32Array(n);
  for (let x = 0, c = 0; x < n; x++) { while (c + 1 < starts.length && starts[c + 1] <= x) c++; m[x] = c; }
  return m;
}

/** Ink / paper per colour: the darker side of the best lightness split (Otsu over the few colours) is ink. */
function split(count: Map<number, number>) {
  const cols = [...count].sort((a, b) => lum(a[0]) - lum(b[0])), total = cols.reduce((s, c) => s + c[1], 0);
  let best = 1, bestVar = -1, w0 = 0, m0 = 0;
  const mAll = cols.reduce((s, [k, c]) => s + lum(k) * c, 0);
  for (let i = 1; i < cols.length; i++) {
    w0 += cols[i - 1][1]; m0 += lum(cols[i - 1][0]) * cols[i - 1][1];
    const w1 = total - w0, v = w0 * w1 * (m0 / w0 - (mAll - m0) / w1) ** 2;
    if (v > bestVar) { bestVar = v; best = i; }
  }
  const side = new Map<number, number>(cols.map(([k], i) => [k, i < best ? 0 : 1]));
  const most = (s: number) => cols.filter(([k]) => side.get(k) === s).sort((a, b) => b[1] - a[1])[0][0];
  return { side, palette: [hex(most(0)), hex(most(1))] };
}

// ---------------------------------------------------------------- nearly two colours
const NEAR = 48;          // RGB distance that still counts as one of the two colours
const MIN_APART = 120;    // … which must be this far apart
const MIN_BLEND = 0.98;   // share of pixels near either one or in between (smoothed edges)
const FLAT = 0.93;        // share near either one: flat enough to open even without cells …
const SMOOTHED = 0.65;    // … and for a smoothly enlarged picture, which must have cells
const SAMPLES = 60000;

type RGB = [number, number, number];
const rgb = (k: number): RGB => (k === TRANSPARENT ? [255, 255, 255] : [k >> 16, (k >> 8) & 255, k & 255]);
const dist = (a: RGB, b: RGB) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The two colours of a picture that is nearly all two flat colours, or null (a photo, or really more colours). */
function twoColours(d: Uint8ClampedArray): { two: [number, number]; flat: boolean } | null {
  const n = d.length / 4, step = Math.max(1, Math.floor(n / SAMPLES)), px: RGB[] = [];
  const bins = new Map<number, number[]>(); // 16 levels per channel → count and colour sums
  for (let i = 0; i < n; i += step) {
    const c = rgb(keyAt(d, i * 4)), b = ((c[0] >> 4) << 8) | ((c[1] >> 4) << 4) | (c[2] >> 4);
    px.push(c);
    const s = bins.get(b) ?? [0, 0, 0, 0];
    s[0]++; s[1] += c[0]; s[2] += c[1]; s[3] += c[2];
    bins.set(b, s);
  }
  const top = [...bins.values()].sort((a, b) => b[0] - a[0]).map(s => [s[1] / s[0], s[2] / s[0], s[3] / s[0]] as RGB);
  const A = top[0], B = top.find(c => dist(c, A) >= MIN_APART);
  if (!B) return null;
  const ab = dist(A, B);
  let near = 0, blend = 0;
  for (const c of px) {
    const da = dist(c, A), db = dist(c, B);
    if (Math.min(da, db) <= NEAR) near++;
    else if (da + db <= ab * 1.1) blend++; // on the way from one to the other
  }
  if (near < px.length * SMOOTHED || near + blend < px.length * MIN_BLEND) return null;
  // Almost black and almost white are meant as black and white.
  const key = (c: RGB) => (c.every(v => v <= 24) ? 0 : c.every(v => v >= 231) ? 0xffffff : (Math.round(c[0]) << 16) | (Math.round(c[1]) << 8) | Math.round(c[2]));
  return { two: [key(A), key(B)], flat: near >= px.length * FLAT };
}

const MIN_FIT = 0.2; // 1 = every run a whole number of cells; photos stay at 0, hand-drawn-looking grids reach 0.2–0.5
/** Cell size (file px) of a two-colour picture from the lengths of its runs, which sit near whole multiples of it
 *  even when the grid drifts. null when they don't. */
function cellSize(key: Uint32Array, w: number, h: number): number | null {
  const len = new Float64Array(Math.max(w, h) + 1);
  const scan = (n: number, m: number, at: (i: number, j: number) => number) => {
    for (let j = 0; j < m; j++) {
      let from = -1; // the runs touching the border may be cut: skipped
      for (let i = 1; i < n; i++) if (key[at(i, j)] !== key[at(i - 1, j)]) { if (from >= 0) len[i - from]++; from = i; }
    }
  };
  scan(w, h, (i, j) => j * w + i);
  scan(h, w, (i, j) => i * w + j);
  const fits: [number, number][] = []; // cell size, score
  const lo = Math.max(3, w / MAX_W, h / MAX_H), hi = Math.min(w, h) / 8;
  for (let p = lo; p <= hi; p *= 1.01) {
    let s = 0, n = 0;
    for (let l = 1; l < Math.min(len.length, p * 4.5); l++) if (len[l]) { s += len[l] * (l < p / 2 ? -1 : Math.cos(2 * Math.PI * l / p)); n += len[l]; }
    fits.push([p, n ? s / n : 0]);
  }
  const top = Math.max(0, ...fits.map(f => f[1]));
  if (top < MIN_FIT) return null;
  // A half or a third of the cell fits nearly as well: take the largest size that does, at its own peak.
  let i = fits.findLastIndex(f => f[1] >= top * 0.8);
  while (i > 0 && fits[i - 1][1] > fits[i][1]) i--;
  return fits[i][0];
}

/** Cell edges along an axis: about p apart, drawn to where the colours change (dynamic programming). */
function followGrid(e: Float64Array, n: number, p: number): Axis {
  const r = Math.max(1, Math.round(p * 0.12)), pull = new Float64Array(n + 1);
  for (let x = 1; x < n; x++) for (let k = -r; k <= r; k++) if (x + k > 0 && x + k < n) pull[x] += e[x + k] * (1 - Math.abs(k) / (r + 1));
  const peaks = [...pull].filter(v => v > 0).sort((a, b) => b - a), ref = peaks[Math.floor(n / p / 2)] || peaks[0] || 1;
  const lo = Math.max(1, Math.floor(p * 0.6)), hi = Math.ceil(p * 1.5);
  const score = new Float64Array(n + 1).fill(-Infinity), prev = new Int32Array(n + 1);
  score[0] = 0;
  for (let x = lo; x <= n; x++) {
    const gain = x === n ? 0 : Math.min(1.5, Math.sqrt(pull[x] / ref));
    for (let g = lo; g <= Math.min(hi, x); g++) {
      const edge = x === n || g === x; // the first and last cell may be cut by the border
      const v = score[x - g] + gain - (edge && g < p ? 1 : 6) * (g / p - 1) ** 2 - 0.35; // each extra line costs a little
      if (v > score[x]) { score[x] = v; prev[x] = x - g; }
    }
  }
  const starts: Axis = [];
  for (let x = n; x > 0;) { x = prev[x]; starts.unshift(x); }
  return starts;
}

/** Cells of a two-colour picture on a given grid, by majority; and the share of pixels that differ from them. */
function vote(key: Uint32Array, w: number, h: number, xs: Axis, ys: Axis, ink: number) {
  const W = xs.length, H = ys.length, mx = cellMap(w, xs), my = cellMap(h, ys);
  const inks = new Int32Array(W * H), all = new Int32Array(W * H), cells = new Uint8Array(W * H);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = my[y] * W + mx[x]; all[c]++; inks[c] += +(key[y * w + x] === ink); }
  let off = 0;
  for (let c = 0; c < cells.length; c++) { cells[c] = inks[c] * 2 >= all[c] ? 0 : 1; off += cells[c] ? inks[c] : all[c] - inks[c]; }
  return { cells, off: off / (w * h) };
}

const MAX_OFF = 0.06, MIN_CELLS = 16; // a followed grid must redraw the picture this well
const NO_GRID_CELLS = 100; // a two-colour drawing without cells: this many on its long side

/** A snapped picture whose cells are not all the same size, or that has none. */
function loosePixelArt(key: Uint32Array, w: number, h: number, two: [number, number], flat: boolean): PixelArt | null {
  const ink = lum(two[0]) <= lum(two[1]) ? two[0] : two[1], paper = ink === two[0] ? two[1] : two[0];
  const art = (xs: Axis, ys: Axis, cells: Uint8Array, grid: PixelArt['grid']): PixelArt =>
    ({ W: xs.length, H: ys.length, cells, palette: [hex(ink), hex(paper)], colours: 2, cellAspect: 1, scale: [w / xs.length, h / ys.length], snapped: true, grid });
  const p = cellSize(key, w, h);
  if (p) {
    const ex = new Float64Array(w), ey = new Float64Array(h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const k = key[y * w + x];
      if (x && k !== key[y * w + x - 1]) ex[x]++;
      if (y && k !== key[(y - 1) * w + x]) ey[y]++;
    }
    const xs = followGrid(ex, w, p), ys = followGrid(ey, h, p), v = vote(key, w, h, xs, ys, ink);
    if (xs.length >= MIN_CELLS && ys.length >= MIN_CELLS && xs.length <= MAX_W && ys.length <= MAX_H && v.off <= MAX_OFF) return art(xs, ys, v.cells, 'followed');
  }
  if (!flat) return null;
  const fits = w <= MAX_W && h <= MAX_H, s = fits ? 1 : NO_GRID_CELLS / Math.max(w, h);
  const even = (n: number): Axis => { const N = Math.max(MIN_SIDE, Math.round(n * s)); return Array.from({ length: N }, (_, i) => Math.floor(i * n / N)); };
  const xs = even(w), ys = even(h);
  return art(xs, ys, vote(key, w, h, xs, ys, ink).cells, fits ? 'exact' : 'none');
}

/** Reads the image at its own size and returns it as cells, or null when it looks like a photo. */
export function pixelArtOf(img: CanvasImageSource & { naturalWidth: number; naturalHeight: number }): PixelArt | null {
  const w = img.naturalWidth, h = img.naturalHeight;
  if (w < MIN_SIDE || h < MIN_SIDE || w > MAX_FILE_SIDE || h > MAX_FILE_SIDE) return null;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 0, 0);
  return readPixelArt(ctx.getImageData(0, 0, w, h).data, w, h);
}

/** The same from RGBA pixels. */
export function readPixelArt(d: Uint8ClampedArray, w: number, h: number): PixelArt | null {
  const colours = new Set<number>();
  for (let o = 0; o < d.length && colours.size <= MAX_COLOURS; o += 4) colours.add(keyAt(d, o));
  if (colours.size < 2) return null;
  const near = colours.size > 2 ? twoColours(d) : null, two = near?.two;
  if (!two && colours.size > MAX_COLOURS) return null;
  const key = new Uint32Array(w * h);
  if (two) {
    const a = rgb(two[0]), b = rgb(two[1]);
    for (let i = 0; i < key.length; i++) { const p = rgb(keyAt(d, i * 4)); key[i] = dist(p, a) <= dist(p, b) ? two[0] : two[1]; }
  } else for (let i = 0; i < key.length; i++) key[i] = keyAt(d, i * 4);
  const exact = exactPixelArt(key, w, h);
  if (!near) return exact;
  // A noisy file read pixel for pixel may still be an enlargement with uneven cells.
  if (exact && (exact.scale[0] > 1 || exact.scale[1] > 1)) return { ...exact, snapped: true };
  return loosePixelArt(key, w, h, near.two, near.flat) ?? (colours.size <= MAX_COLOURS ? exact : null);
}

/** Flat colours on a regular grid, checked by redrawing. */
function exactPixelArt(key: Uint32Array, w: number, h: number): PixelArt | null {
  const count = new Map<number, number>();
  for (const k of key) count.set(k, (count.get(k) ?? 0) + 1);
  if (count.size < 2) return null;
  // Grid: where colours change along rows and columns.
  const ex = new Uint8Array(w), ey = new Uint8Array(h);
  for (let y = 0; y < h; y++)
    for (let x = 1; x < w; x++) if (key[y * w + x] !== key[y * w + x - 1]) ex[x] = 1;
  for (let y = 1; y < h; y++)
    for (let x = 0; x < w; x++) if (key[y * w + x] !== key[(y - 1) * w + x]) { ey[y] = 1; break; }
  // A file that fits the editor opens pixel for pixel (or by an exact enlargement shared by both axes, e.g. a 100 px
  // export of a 50 × 50); a bigger one must be an enlargement, by whole blocks or, failing that, uneven ones.
  const gx = blockSize(w, ex), gy = blockSize(h, ey);
  let xs: Axis | null, ys: Axis | null;
  if (w <= MAX_W && h <= MAX_H) {
    let k = gcd(gx, gy);
    if (w / k < 8 || h / k < 8) k = 1; // a few big flat shapes: keep the file's own pixels
    xs = blocks(w, k); ys = blocks(h, k);
  } else if (w / gx <= MAX_W && h / gy <= MAX_H) { xs = blocks(w, gx); ys = blocks(h, gy); }
  else { xs = uneven(w, ex, MAX_W); ys = uneven(h, ey, MAX_H); }
  if (!xs || !ys) return null;
  const W = xs.length, H = ys.length, mx = cellMap(w, xs), my = cellMap(h, ys);
  const middle = (a: Axis, n: number, i: number) => Math.floor((a[i] + (i + 1 < a.length ? a[i + 1] : n) - 1) / 2);
  // Each cell takes its middle pixel; the picture redrawn from the cells must match the file (≤ 1 % off).
  const ck = new Uint32Array(W * H);
  for (let j = 0; j < H; j++)
    for (let i = 0; i < W; i++) ck[j * W + i] = key[middle(ys, h, j) * w + middle(xs, w, i)];
  let off = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) off += +(key[y * w + x] !== ck[my[y] * W + mx[x]]);
  if (off > w * h * 0.01) return null;
  const { side, palette } = split(count), cells = Uint8Array.from(ck, k => side.get(k)!);
  return { W, H, cells, palette, colours: count.size, cellAspect: +((w / W) / (h / H)).toFixed(2), scale: [w / W, h / H], snapped: false, grid: 'exact' };
}
