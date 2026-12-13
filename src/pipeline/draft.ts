// The Main portrait's drawing → exactly N × N two-colour cells: each pixel is ink if darker than 50 % grey; ink can be
// thickened by a few pixels on every side (not used since the drawings are block art, 2026-12-13); each cell takes the
// pixels whose centres fall inside it and is ink if at least half of them are. No dither. Matches the pilot converter
// the drawings were reviewed with (research/private_main_avatar/pilot/synth/sheet_synth.py: 1000 px, then 50 %).

export interface Pixels { data: Uint8ClampedArray; width: number; height: number } // RGBA, on white already

/** For each cell along one axis: the pixels whose centres fall inside it. */
function spans(px: number, n: number) {
  const s = px / n, out: number[][] = [];
  for (let c = 0; c < n; c++) {
    const row: number[] = [];
    for (let i = 0; i < px; i++) { const a = (i + 0.5) / s - c - 0.5; if (a > -0.5 && a <= 0.5) row.push(i); }
    out.push(row);
  }
  return out;
}

/** Ink grown by r pixels on every side (a (2r + 1)-pixel square max filter, done as two passes). */
function grow(a: Uint8Array<ArrayBuffer>, w: number, h: number, r: number): Uint8Array<ArrayBuffer> {
  const t = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let k = Math.max(0, x - r), e = Math.min(w - 1, x + r); k <= e && !v; k++) v = a[y * w + k];
      t[y * w + x] = v;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let k = Math.max(0, y - r), e = Math.min(h - 1, y + r); k <= e && !v; k++) v = t[k * w + x];
      out[y * w + x] = v;
    }
  return out;
}

/** 1 = ink, 0 = paper, row by row. `thicken`: pixels of ink added on every side before counting. */
export function toCells(img: Pixels, n = 50, thicken = 0): Uint8Array {
  const { data, width: w, height: h } = img;
  let ink = new Uint8Array(w * h);
  // Pillow's grey: (19595 R + 38470 G + 7471 B) / 65536, rounded
  for (let i = 0; i < w * h; i++) ink[i] = +((data[4 * i] * 19595 + data[4 * i + 1] * 38470 + data[4 * i + 2] * 7471 + 0x8000) >> 16 < 127.5);
  if (thicken > 0) ink = grow(ink, w, h, thicken);
  const xs = spans(w, n), ys = spans(h, n), cells = new Uint8Array(n * n);
  for (let cy = 0; cy < n; cy++)
    for (let cx = 0; cx < n; cx++) {
      let k = 0;
      for (const y of ys[cy]) for (const x of xs[cx]) k += ink[y * w + x];
      cells[cy * n + cx] = +(2 * k >= ys[cy].length * xs[cx].length);
    }
  return cells;
}

/**
 * Removes a picture frame the model sometimes draws around the portrait: ink lines at least 80 % long within 5 cells
 * of the top and one side, or of both sides. The top lines are cleared; so are full bottom lines under paper (not the
 * shoulders), and everything outside a side line on rows where the cell just inside it is paper (hair touching the
 * frame stays). Without such lines the cells are returned unchanged. Matches the pilot's unframe() (sheet_synth.py).
 */
export function unframe(cells: Uint8Array, n = 50): Uint8Array {
  const c = cells.slice(), m = Math.round(n / 10), sideEnd = Math.round(0.8 * n);
  const at = (r: number, k: number) => c[r * n + k];
  const rowShare = (r: number, a: number, b: number) => { let s = 0; for (let k = a; k < b; k++) s += at(r, k); return s / (b - a); };
  const colShare = (k: number) => { let s = 0; for (let r = m; r < sideEnd; r++) s += at(r, k); return s / (sideEnd - m); };
  const top: number[] = [], left: number[] = [], right: number[] = [];
  for (let r = 0; r < m; r++) if (rowShare(r, m, n - m) >= 0.8) top.push(r);
  for (let k = 0; k < m; k++) if (colShare(k) >= 0.8) left.push(k);
  for (let k = n - m; k < n; k++) if (colShare(k) >= 0.8) right.push(k);
  if (!((top.length && (left.length || right.length)) || (left.length && right.length))) return c;
  for (const r of top) c.fill(0, r * n, (r + 1) * n);
  for (let r = n - 1; r > n - 1 - m; r--) {
    if (rowShare(r, 0, n) >= 0.8 && rowShare(r - 1, m, n - m) < 0.5) c.fill(0, r * n, (r + 1) * n);
    else break;
  }
  if (left.length) {
    const k1 = Math.max(...left) + 1;
    for (let r = 0; r < n; r++) if (!at(r, k1)) c.fill(0, r * n, r * n + k1);
  }
  if (right.length) {
    const k0 = Math.min(...right) - 1;
    for (let r = 0; r < n; r++) if (!at(r, k0)) c.fill(0, r * n + k0 + 1, (r + 1) * n);
  }
  return c;
}
