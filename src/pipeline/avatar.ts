// Face measures from the photo that the clean avatar uses to pick its parts (clean.ts): the mouth kind and the
// facial-hair kind. (They came from the image-driven avatar style, since removed.)
import { OVAL, bounds, pt, pts, type Pt } from './landmarks';
import { polygon } from './raster';
import { NOSE, mouthOpenness, mouthWidth, type Face } from './stamps';
import { FACIAL_HAIR_MIN } from './features';
import { SEG, type Prepared } from './types';

/** Median work-image tone (or plain grey) of the cheek skin between the eyes and the nose base: the reference for "dark". */
function cheekTone(p: Prepared, g: Float32Array, tone = p.work.tone): number {
  const { f, w, h, seg } = p.work, eyeY = (pt(g, 33)[1] + pt(g, 263)[1]) / 2 * f, baseY = pt(g, NOSE.base)[1] * f;
  const o = bounds(pts(g, OVAL)), v: number[] = [];
  for (let y = Math.max(0, Math.floor(eyeY + (baseY - eyeY) * 0.3)); y < Math.min(h, baseY); y++)
    for (let x = Math.max(0, Math.floor(o.x0 * f)); x < Math.min(w, o.x1 * f); x++)
      if (seg[y * w + x] === SEG.FACE) v.push(tone[y * w + x]);
  if (!v.length) return 160;
  v.sort((a, b) => a - b);
  return v[v.length >> 1];
}

/** Share of the face pixels inside a grid-space polygon that are clearly darker than the cheeks. */
function darkShare(p: Prepared, poly: Pt[], ref: number, margin = 30): number {
  const { f, w, h, tone, seg } = p.work, m = new Uint8Array(w * h);
  polygon(m, w, h, poly.map(([x, y]): Pt => [x * f, y * f]));
  let n = 0, d = 0;
  for (let i = 0; i < m.length; i++)
    if (m[i] && (seg[i] === SEG.FACE || seg[i] === SEG.BODY || seg[i] === SEG.HAIR)) { n++; d += +(tone[i] < ref - margin); }
  return n < 8 ? 0 : d / n;
}

/** open (lips apart) · smile (corners above the middle) · line. */
export function avatarMouth(f: Face): 'open' | 'smile' | 'line' {
  const mw = mouthWidth(f), l = pt(f.lm, 61), r = pt(f.lm, 291), cy = (pt(f.lm, 13)[1] + pt(f.lm, 14)[1]) / 2;
  if (mw >= 5 && mouthOpenness(f) > 0.1) return 'open';
  return (cy - (l[1] + r[1]) / 2) / mw > 0.05 ? 'smile' : 'line';
}

/** Moustache zone, nose base → mouth line (measured for darkness). */
function moustache(f: Face): Pt[] {
  const l = pt(f.lm, 61), r = pt(f.lm, 291), top = pt(f.lm, NOSE.base)[1] + 0.7, w = mouthWidth(f);
  const y1 = Math.max((pt(f.lm, 13)[1] + pt(f.lm, 14)[1]) / 2 + 0.3, top + 1.6);
  return [[l[0] - w * 0.02, y1], [l[0] + w * 0.16, top], [r[0] - w * 0.16, top], [r[0] + w * 0.02, y1]];
}

/** Goatee zone, lower lip → chin, about half the mouth wide (measured for darkness). */
function goatee(f: Face): Pt[] {
  const c = pt(f.lm, 17), chin = pt(f.lm, 152), w = mouthWidth(f), top = c[1] + 0.9, bot = Math.max(top + 1, chin[1] - 0.6);
  return [[c[0] - w * 0.28, top], [c[0] + w * 0.28, top], [c[0] + w * 0.08, bot], [c[0] - w * 0.08, bot]];
}

/**
 * Facial hair for the clean avatar's matching: none, a moustache, a goatee (chin only) or a beard (the jaw sides
 * dark too), from the same lower-face cue and zones as the moustache and goatee drawn here.
 */
export function facialHairKind(p: Prepared): 'none' | 'moustache' | 'goatee' | 'beard' {
  const lm = p.lm;
  if (!lm || p.facialHair < FACIAL_HAIR_MIN) return 'none';
  const f: Face = { lm, W: p.W, H: p.H }, ref = cheekTone(p, lm);
  // below the mouth corners, out to the jaw line, on both sides
  const jaw = [pts(lm, [61, 136, 150, 149, 176]), pts(lm, [291, 365, 379, 378, 400])].map(z => darkShare(p, z, ref));
  if (Math.min(...jaw) >= 0.5) return 'beard';
  return darkShare(p, goatee(f), ref) >= 0.3 && darkShare(p, moustache(f), ref) < 0.6 ? 'goatee' : 'moustache';
}
