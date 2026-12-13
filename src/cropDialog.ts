// The square crop dialog: opens on every photo import (and from Main's Re-crop). The square starts at the automatic
// head-and-shoulders framing; drag moves it, a corner resizes it, the wheel or a pinch resizes it around its centre, arrow keys
// and + / − do the same from the keyboard. Cancel · just crop · draw. Nothing starts drawing by itself.
import type { DrawError, ServiceStatus } from './pipeline/cloudPortrait';

/** A square in photo pixels. It may reach past the photo's edges: that part is white in the crop. */
export interface SquareCrop { x: number; y: number; side: number }
export type CropAction = 'cancel' | 'crop' | 'draw';
export interface DrawState { enabled: boolean; note: string }

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

/** A time today as "19:00", another day as "Sun 19:00". */
export function when(iso: string | null) {
  if (!iso) return 'later';
  const d = new Date(iso), now = new Date(), hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === now.toDateString() ? hm : `${d.toLocaleDateString([], { weekday: 'short' })} ${hm}`;
}

/** Whether Draw can be used now, and the line that says so (also the Main tile's reason line). */
export function drawState(s: ServiceStatus): DrawState {
  const sends = 'Draw sends this square to Cloudflare to draw it; nothing is kept. Use a photo of yourself, or one you may use.';
  switch (s.state) {
    case 'open':
      if (s.sessionLeft === 0) return { enabled: false, note: `Your drawings for today are used up · more at ${when(s.resetAt)}.` };
      return { enabled: true, note: s.sessionLeft === null ? sends : `${sends} ${s.sessionLeft} left today.` };
    case 'paused': return { enabled: false, note: `Drawing is paused until ${when(s.resetAt)}.` };
    case 'daily-limit': case 'monthly-limit': return { enabled: false, note: `The site's drawings are used up until ${when(s.resetAt)}.` };
    case 'off': return { enabled: false, note: 'Drawing isn\'t set up on this copy of the site.' };
    case 'unreachable': return { enabled: false, note: 'The drawing service can\'t be reached right now.' };
  }
}

/** Why a drawing didn't come back, for the Main tile's line ('' when the user cancelled it). */
export function drawErrorNote(e: DrawError, resetAt: string | null): string {
  switch (e) {
    case 'session-limit': return `Your drawings for today are used up · more at ${when(resetAt)}.`;
    case 'network-limit': case 'network-sessions': return `The drawings for this network are used up until ${when(resetAt)}.`;
    case 'daily-limit': case 'monthly-limit': return `The site's drawings are used up until ${when(resetAt)}.`;
    case 'paused': return resetAt ? `Drawing is paused until ${when(resetAt)}.` : 'Drawing is paused for a few minutes · try again later.';
    case 'busy': case 'duplicate': return 'Another drawing from this tab is still running · try again in a moment.';
    case 'bad-image': case 'too-large': case 'bad-request': return 'The crop could not be sent · try again, or re-crop.';
    case 'origin': return 'This copy of the site is not allowed to draw.';
    case 'session': return 'Could not start a drawing session · try again.';
    case 'failed': return 'The drawing failed and was not counted · try again.';
    case 'unreachable': return 'The drawing service can\'t be reached right now · check the connection and try again.';
    case 'off': return 'Drawing isn\'t set up on this copy of the site.';
    case 'aborted': return '';
  }
}

/**
 * Open the dialog on `photo` with the square at `start`. `draw` says whether Draw is available (it may arrive after
 * the dialog opens). Resolves with the button pressed and the square at that moment.
 */
export function cropDialog(photo: HTMLCanvasElement, start: SquareCrop, opts: { hint: string; draw: Promise<DrawState>; title: string })
  : Promise<{ action: CropAction; crop: SquareCrop }> {
  const dlg = $<HTMLDialogElement>('#cropdlg'), cv = $<HTMLCanvasElement>('#cropcanvas'), g = cv.getContext('2d')!;
  const drawBtn = $<HTMLButtonElement>('#cropdraw'), cropBtn = $<HTMLButtonElement>('#cropjust'), note = $('#cropnote');
  const W = photo.width, H = photo.height;
  $('#croptitle').textContent = opts.title;
  $('#crophint').textContent = opts.hint;
  $('#crophint').hidden = !opts.hint;
  note.textContent = 'Checking whether drawing is available…';
  drawBtn.disabled = true;
  cropBtn.classList.add('accent');
  drawBtn.classList.remove('accent');

  // The world the canvas shows: the photo and the starting square, plus a margin; the square stays inside it.
  const x0 = Math.min(0, start.x), y0 = Math.min(0, start.y);
  const x1 = Math.max(W, start.x + start.side), y1 = Math.max(H, start.y + start.side), pad = 0.04 * Math.max(x1 - x0, y1 - y0);
  const V = { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
  const minSide = Math.min(128, W, H);
  let crop = { ...start };
  let view = { s: 1, ox: 0, oy: 0 }; // photo px → canvas css px

  const clamp = (c: SquareCrop): SquareCrop => {
    const side = Math.max(minSide, Math.min(c.side, V.w, V.h));
    return { side, x: Math.min(Math.max(c.x, V.x), V.x + V.w - side), y: Math.min(Math.max(c.y, V.y), V.y + V.h - side) };
  };
  crop = clamp(crop);

  function layout() {
    const r = cv.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    cv.width = Math.max(1, Math.round(r.width * dpr));
    cv.height = Math.max(1, Math.round(r.height * dpr));
    const s = Math.min(r.width / V.w, r.height / V.h);
    view = { s, ox: (r.width - V.w * s) / 2 - V.x * s, oy: (r.height - V.h * s) / 2 - V.y * s };
    paint();
  }
  function paint() {
    const dpr = cv.width / Math.max(1, cv.getBoundingClientRect().width || 1);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(document.documentElement);
    g.fillStyle = css.getPropertyValue('--bg').trim() || '#0b0b0b';
    g.fillRect(0, 0, cv.width / dpr, cv.height / dpr);
    const { s, ox, oy } = view, cx = ox + crop.x * s, cy = oy + crop.y * s, cs = crop.side * s;
    g.fillStyle = '#fff'; // what the crop holds past the photo's edges
    g.fillRect(cx, cy, cs, cs);
    g.imageSmoothingQuality = 'high';
    g.drawImage(photo, ox, oy, W * s, H * s);
    g.fillStyle = 'rgba(11,11,11,0.62)'; // dim everything outside the square
    g.beginPath();
    g.rect(0, 0, cv.width / dpr, cv.height / dpr);
    g.rect(cx, cy, cs, cs);
    g.fill('evenodd');
    g.strokeStyle = '#f4f4f4';
    g.lineWidth = 1.5;
    g.strokeRect(cx, cy, cs, cs);
    const k = Math.min(18, cs / 4);
    g.lineWidth = 4;
    for (const [px, py, dx, dy] of [[cx, cy, 1, 1], [cx + cs, cy, -1, 1], [cx, cy + cs, 1, -1], [cx + cs, cy + cs, -1, -1]]) {
      g.beginPath();
      g.moveTo(px, py + dy * k); g.lineTo(px, py); g.lineTo(px + dx * k, py);
      g.stroke();
    }
  }
  const set = (c: SquareCrop) => { crop = clamp(c); paint(); };
  const toPhoto = (e: PointerEvent | WheelEvent) => {
    const r = cv.getBoundingClientRect();
    return { x: (e.clientX - r.left - view.ox) / view.s, y: (e.clientY - r.top - view.oy) / view.s };
  };
  /** Resize around the centre, keeping it where it is (as far as the edges allow). */
  const scaleBy = (f: number) => {
    const side = Math.max(minSide, Math.min(crop.side * f, V.w, V.h)), cx = crop.x + crop.side / 2, cy = crop.y + crop.side / 2;
    set({ x: cx - side / 2, y: cy - side / 2, side });
  };

  // Pointers: one moves the square or drags a corner; two pinch.
  const pts = new Map<number, { x: number; y: number }>();
  type Gesture =
    | { kind: 'move'; px: number; py: number; c: SquareCrop }
    | { kind: 'corner'; ax: number; ay: number; dx: number; dy: number }
    | { kind: 'pinch'; d0: number; mx: number; my: number; c: SquareCrop };
  let gest: Gesture | null = null;
  const pinchOf = () => {
    const [a, b] = [...pts.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
  };
  const onDown = (e: PointerEvent) => {
    cv.setPointerCapture(e.pointerId);
    const p = toPhoto(e);
    pts.set(e.pointerId, p);
    if (pts.size === 2) { const q = pinchOf(); gest = { kind: 'pinch', d0: Math.max(1, q.d), mx: q.mx, my: q.my, c: { ...crop } }; return; }
    if (pts.size > 2) return;
    const reach = (e.pointerType === 'touch' ? 26 : 14) / view.s;
    const corners = [[crop.x, crop.y, -1, -1], [crop.x + crop.side, crop.y, 1, -1], [crop.x, crop.y + crop.side, -1, 1], [crop.x + crop.side, crop.y + crop.side, 1, 1]];
    const hit = corners.find(([x, y]) => Math.abs(p.x - x) <= reach && Math.abs(p.y - y) <= reach);
    // A corner: the opposite corner stays put. dx/dy point from it towards the dragged one.
    gest = hit
      ? { kind: 'corner', ax: hit[0] - hit[2] * crop.side, ay: hit[1] - hit[3] * crop.side, dx: hit[2], dy: hit[3] }
      : { kind: 'move', px: p.x, py: p.y, c: { ...crop } };
  };
  const onMove = (e: PointerEvent) => {
    if (!pts.has(e.pointerId)) { cursorAt(e); return; }
    const p = toPhoto(e);
    pts.set(e.pointerId, p);
    if (!gest) return;
    if (gest.kind === 'move') set({ ...gest.c, x: gest.c.x + p.x - gest.px, y: gest.c.y + p.y - gest.py });
    else if (gest.kind === 'corner') {
      const { ax, ay, dx, dy } = gest;
      const room = Math.min(dx < 0 ? ax - V.x : V.x + V.w - ax, dy < 0 ? ay - V.y : V.y + V.h - ay);
      const side = Math.max(minSide, Math.min(room, Math.max(dx * (p.x - ax), dy * (p.y - ay))));
      set({ side, x: dx < 0 ? ax - side : ax, y: dy < 0 ? ay - side : ay });
    } else if (pts.size === 2) {
      const q = pinchOf(), c = gest.c, side = c.side * (q.d / gest.d0);
      const cx = c.x + c.side / 2 + (q.mx - gest.mx), cy = c.y + c.side / 2 + (q.my - gest.my);
      set({ x: cx - side / 2, y: cy - side / 2, side });
    }
  };
  const onUp = (e: PointerEvent) => {
    pts.delete(e.pointerId);
    // Lifting one finger of a pinch carries on as a move from where the other one is.
    if (pts.size === 1) { const [p] = [...pts.values()]; gest = { kind: 'move', px: p.x, py: p.y, c: { ...crop } }; }
    else if (!pts.size) gest = null;
  };
  /** The mouse cursor says what a drag would do. */
  const cursorAt = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    const p = toPhoto(e), reach = 14 / view.s;
    const nearX = Math.abs(p.x - crop.x) <= reach ? -1 : Math.abs(p.x - crop.x - crop.side) <= reach ? 1 : 0;
    const nearY = Math.abs(p.y - crop.y) <= reach ? -1 : Math.abs(p.y - crop.y - crop.side) <= reach ? 1 : 0;
    cv.style.cursor = nearX && nearY ? (nearX === nearY ? 'nwse-resize' : 'nesw-resize') : 'move';
  };
  const onWheel = (e: WheelEvent) => { e.preventDefault(); scaleBy(e.deltaY > 0 ? 1.04 : 1 / 1.04); };
  const onKey = (e: KeyboardEvent) => {
    const step = crop.side * (e.shiftKey ? 0.1 : 0.02);
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (moves[e.key]) { e.preventDefault(); set({ ...crop, x: crop.x + moves[e.key][0], y: crop.y + moves[e.key][1] }); }
    else if (e.key === '+' || e.key === '=') { e.preventDefault(); scaleBy(1.05); }
    else if (e.key === '-' || e.key === '_') { e.preventDefault(); scaleBy(1 / 1.05); }
  };

  const ro = new ResizeObserver(layout);
  cv.addEventListener('pointerdown', onDown);
  cv.addEventListener('pointermove', onMove);
  cv.addEventListener('pointerup', onUp);
  cv.addEventListener('pointercancel', onUp);
  cv.addEventListener('wheel', onWheel, { passive: false });
  cv.addEventListener('keydown', onKey);

  let open = true;
  opts.draw.then(d => {
    if (!open) return;
    note.textContent = d.note;
    drawBtn.disabled = !d.enabled;
    drawBtn.classList.toggle('accent', d.enabled);
    cropBtn.classList.toggle('accent', !d.enabled);
  });

  dlg.returnValue = '';
  dlg.showModal();
  ro.observe(cv);
  cv.focus({ preventScroll: true });

  return new Promise(resolve => {
    dlg.addEventListener('close', () => {
      open = false;
      ro.disconnect();
      cv.removeEventListener('pointerdown', onDown);
      cv.removeEventListener('pointermove', onMove);
      cv.removeEventListener('pointerup', onUp);
      cv.removeEventListener('pointercancel', onUp);
      cv.removeEventListener('wheel', onWheel);
      cv.removeEventListener('keydown', onKey);
      const v = dlg.returnValue;
      resolve({ action: v === 'draw' || v === 'crop' ? v : 'cancel', crop: { ...crop } });
    }, { once: true });
  });
}
