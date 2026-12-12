// The Main portrait's drawing → exactly N × N two-colour cells: each pixel is ink if darker than 50 % grey; each cell
// takes the pixels whose centres fall inside it and is ink if at least half of them are. No dither. Identical to the
// pilot converter the drawings were reviewed with (Pillow's BOX resize, then 50 %).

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

/** 1 = ink, 0 = paper, row by row. */
export function toCells(img: Pixels, n = 50): Uint8Array {
  const { data, width: w, height: h } = img, ink = new Uint8Array(w * h);
  // Pillow's grey: (19595 R + 38470 G + 7471 B) / 65536, rounded
  for (let i = 0; i < w * h; i++) ink[i] = +((data[4 * i] * 19595 + data[4 * i + 1] * 38470 + data[4 * i + 2] * 7471 + 0x8000) >> 16 < 127.5);
  const xs = spans(w, n), ys = spans(h, n), cells = new Uint8Array(n * n);
  for (let cy = 0; cy < n; cy++)
    for (let cx = 0; cx < n; cx++) {
      let k = 0;
      for (const y of ys[cy]) for (const x of xs[cx]) k += ink[y * w + x];
      cells[cy * n + cx] = +(2 * k >= ys[cy].length * xs[cx].length);
    }
  return cells;
}
