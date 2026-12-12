// The Main portrait's link to the Worker (server/cloudflare). Only a square crop of the photo is sent, re-encoded
// here as a 480 × 480 PNG (no metadata), and only when the user presses Draw. The Worker returns a 256 px drawing,
// which becomes exactly 50 × 50 cells here (draft.ts). Without VITE_PORTRAIT_WORKER_URL the feature is off.
import { toCells } from './draft';

const WORKER = ((import.meta.env.VITE_PORTRAIT_WORKER_URL as string | undefined) ?? '').replace(/\/+$/, '');
export const portraitService = WORKER !== '';
export const CELLS = 50;
const CROP_PX = 480;   // under the model's 512 px input limit
const KEY = 'portrait-session';

export type Facial = 'none' | 'moustache' | 'goatee' | 'beard';
/** What the browser's face analysis tells the Worker: a team character as the style reference, and two attributes. */
export interface DrawingAsk { reference: string; glasses: boolean; facial: Facial }

export type ServiceState = 'open' | 'paused' | 'daily-limit' | 'monthly-limit' | 'off' | 'unreachable';
export interface ServiceStatus { state: ServiceState; resetAt: string | null; dayLeft: number | null; sessionLeft: number | null }

export type DrawError = 'session-limit' | 'network-limit' | 'network-sessions' | 'daily-limit' | 'monthly-limit' | 'paused' | 'busy' | 'duplicate'
  | 'bad-image' | 'too-large' | 'bad-request' | 'origin' | 'session' | 'failed' | 'unreachable' | 'off' | 'aborted';
export type DrawResult =
  | { ok: true; cells: Uint8Array; seed: number; left: number }
  | { ok: false; error: DrawError; resetAt: string | null };

interface Session { token: string; expiresAt: string }

// The guest session lives in sessionStorage: this tab only, gone when it closes.
function stored(): Session | null {
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Session | null;
    return s && Date.parse(s.expiresAt) > Date.now() + 60e3 ? s : null;
  } catch { return null; }
}

async function call(path: string, init: RequestInit = {}): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const res = await fetch(WORKER + path, { ...init, cache: 'no-store' });
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function openSession(): Promise<Session | { error: DrawError; resetAt: string | null }> {
  const r = await call('/v1/session', { method: 'POST' });
  if (r.status === 200 && typeof r.json?.token === 'string') {
    const s = { token: r.json.token, expiresAt: String(r.json.expiresAt) };
    sessionStorage.setItem(KEY, JSON.stringify(s));
    return s;
  }
  return { error: (r.json?.error as DrawError) ?? 'failed', resetAt: (r.json?.resetAt as string) ?? null };
}

/** Whether drawing is possible now, and how many drawings are left (today, and in this guest session). */
export async function serviceStatus(): Promise<ServiceStatus> {
  if (!portraitService) return { state: 'off', resetAt: null, dayLeft: null, sessionLeft: null };
  try {
    const s = stored(), r = await call('/v1/status', s ? { headers: { Authorization: `Bearer ${s.token}` } } : {});
    if (r.status !== 200 || !r.json) throw new Error(String(r.status));
    const j = r.json as unknown as ServiceStatus;
    return { state: j.state, resetAt: j.resetAt, dayLeft: j.dayLeft, sessionLeft: s ? j.sessionLeft : null };
  } catch {
    return { state: 'unreachable', resetAt: null, dayLeft: null, sessionLeft: null };
  }
}

/**
 * The square crop (sx, sy, side in source pixels) as an opaque 480 × 480 PNG on white. The square may reach past
 * the photo: only the overlap is drawn (Safari draws nothing when the source rectangle leaves the image).
 */
export async function squarePng(src: HTMLCanvasElement, sx: number, sy: number, side: number): Promise<Blob> {
  const c = document.createElement('canvas');
  c.width = c.height = CROP_PX;
  const g = c.getContext('2d')!, k = CROP_PX / side;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, CROP_PX, CROP_PX);
  const x0 = Math.max(0, sx), y0 = Math.max(0, sy), x1 = Math.min(src.width, sx + side), y1 = Math.min(src.height, sy + side);
  if (x1 > x0 && y1 > y0) {
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, x0, y0, x1 - x0, y1 - y0, (x0 - sx) * k, (y0 - sy) * k, (x1 - x0) * k, (y1 - y0) * k);
  }
  return new Promise((ok, fail) => c.toBlob(b => (b ? ok(b) : fail(new Error('png'))), 'image/png'));
}

/** The Worker's base64 drawing → 50 × 50 cells (1 = ink), composited on white. */
async function cellsOf(base64: string): Promise<Uint8Array> {
  const bytes = Uint8Array.from(atob(base64), ch => ch.charCodeAt(0));
  const bmp = await createImageBitmap(new Blob([bytes]));
  if (bmp.width < CELLS || bmp.height < CELLS) throw new Error('drawing too small');
  const c = document.createElement('canvas'); // not OffscreenCanvas: iPhones before iOS 16.4 lack its 2D context
  c.width = bmp.width; c.height = bmp.height;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(bmp, 0, 0);
  bmp.close();
  const cells = toCells(g.getImageData(0, 0, c.width, c.height), CELLS);
  if (cells.length !== CELLS * CELLS) throw new Error('cells');
  return cells;
}

/**
 * One drawing (uses one of the day's drawings). The caller makes one call per click and ignores the answer if the
 * photo or crop changed meanwhile (or aborts with `signal`). An expired session is renewed once, with the same
 * request id, so a click never draws twice.
 */
export async function requestDrawing(png: Blob, ask: DrawingAsk, signal?: AbortSignal): Promise<DrawResult> {
  if (!portraitService) return { ok: false, error: 'off', resetAt: null };
  const id = crypto.randomUUID();
  try {
    for (let attempt = 0; ; attempt++) {
      let s = stored();
      if (!s) {
        const n = await openSession();
        if ('error' in n) return { ok: false, ...n };
        s = n;
      }
      const r = await call('/v1/portraits', {
        method: 'POST', body: png, signal,
        headers: {
          Authorization: `Bearer ${s.token}`, 'Content-Type': 'image/png', 'X-Request-Id': id,
          'X-Portrait-Reference': ask.reference, 'X-Portrait-Glasses': ask.glasses ? 'yes' : 'no', 'X-Portrait-Facial': ask.facial,
        },
      });
      if (r.status === 401 && attempt === 0) { sessionStorage.removeItem(KEY); continue; }
      if (r.status === 200 && typeof r.json?.image === 'string')
        return { ok: true, cells: await cellsOf(r.json.image), seed: Number(r.json.seed), left: Number(r.json.left) };
      return { ok: false, error: (r.json?.error as DrawError) ?? 'failed', resetAt: (r.json?.resetAt as string) ?? null };
    }
  } catch (e) {
    if (signal?.aborted) return { ok: false, error: 'aborted', resetAt: null };
    return { ok: false, error: e instanceof TypeError ? 'unreachable' : 'failed', resetAt: null };
  }
}
