// The Main portrait's Worker. The page sends a square crop (PNG) and enumerated face attributes; the Worker adds the
// fixed prompt and one bundled team character as the style reference, asks FLUX.2 klein 4B for a 256 px drawing, and
// returns it. Open to everyone: an anonymous guest session, caps in one Durable Object (quota.ts), nothing stored.
//
//   GET  /v1/status     availability, reset time, drawings left (Authorization optional)
//   POST /v1/session    a new guest session token
//   POST /v1/portraits  body: the crop as PNG (square, 128–511 px, ≤ 1 MiB); headers: Authorization: Bearer <token>,
//                       X-Request-Id (one per click), X-Portrait-Reference (a character's nickname),
//                       X-Portrait-Glasses (yes | no), X-Portrait-Facial (none | moustache | goatee | beard)
import type { Env } from './env';
import { FACIAL, prompt, type Attributes, type Facial } from './prompt';
import type { Outcome, Refusal } from './quota';
import { REFERENCES } from './references';

export { PortraitQuota } from './quota';

const MODEL = '@cf/black-forest-labs/flux-2-klein-4b';
const SIZE = 256;                 // drawing size (the model's minimum): already block art, converted 1:1-ish to 50 × 50
const MAX_BODY = 1024 * 1024;
const MODEL_TIMEOUT_MS = 90e3;
const HEADERS = 'Authorization, Content-Type, X-Request-Id, X-Portrait-Reference, X-Portrait-Glasses, X-Portrait-Facial';

type Cors = Record<string, string>;

function json(status: number, body: unknown, cors: Cors) {
  return new Response(JSON.stringify(body), {
    status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

const STATUS: Record<Refusal, number> = {
  session: 401, duplicate: 409, busy: 409, 'session-limit': 429, 'network-limit': 429, 'network-sessions': 429,
  'daily-limit': 429, 'monthly-limit': 429, paused: 503,
};

const bearer = (req: Request) => /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(req.headers.get('Authorization') ?? '')?.[1] ?? null;
const quota = (env: Env) => env.QUOTA.get(env.QUOTA.idFromName('global'));
// Set by Cloudflare at the edge; only hashed (with a daily salt) in quota.ts.
const clientIp = (req: Request) => req.headers.get('CF-Connecting-IP') ?? 'unknown';

/** Width and height from a PNG's signature and IHDR chunk, or null if it isn't a PNG. */
function pngSize(buf: ArrayBuffer): { w: number; h: number } | null {
  if (buf.byteLength < 33) return null;
  const b = new Uint8Array(buf), v = new DataView(buf);
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (sig.some((x, i) => b[i] !== x)) return null;
  if (v.getUint32(8) !== 13 || String.fromCharCode(...b.subarray(12, 16)) !== 'IHDR') return null;
  return { w: v.getUint32(16), h: v.getUint32(20) };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<never>((_, reject) => (t = setTimeout(() => reject(new Error('timeout')), ms)))])
    .finally(() => clearTimeout(t));
}

/** One model call: the crop as image 0, the reference as image 1, the fixed prompt. Returns the base64 image. */
async function draw(env: Env, photo: ArrayBuffer, reference: ArrayBuffer, a: Attributes, seed: number): Promise<string> {
  const form = new FormData();
  form.append('prompt', prompt(a));
  form.append('width', String(SIZE));
  form.append('height', String(SIZE));
  form.append('seed', String(seed));
  form.append('input_image_0', new Blob([photo], { type: 'image/png' }), 'photo.png');
  form.append('input_image_1', new Blob([reference], { type: 'image/png' }), 'style.png');
  const multipart = new Response(form);
  const run = env.AI.run as unknown as (model: string, input: unknown) => Promise<{ image?: unknown }>;
  const out = await withTimeout(
    run.call(env.AI, MODEL, { multipart: { body: multipart.body, contentType: multipart.headers.get('Content-Type') } }),
    MODEL_TIMEOUT_MS,
  );
  if (typeof out?.image !== 'string' || !out.image.length || out.image.length > 4e6) throw new Error('no image in the model output');
  return out.image;
}

// Cloudflare's error when the account's free daily neurons are used up (code 4006).
const isExhausted = (e: unknown) => /4006|daily free allocation|neuron/i.test(String(e));

async function portrait(req: Request, env: Env, ctx: ExecutionContext, cors: Cors): Promise<Response> {
  const token = bearer(req);
  if (!token) return json(401, { error: 'session' }, cors);
  const id = req.headers.get('X-Request-Id') ?? '';
  const refName = req.headers.get('X-Portrait-Reference') ?? '';
  const glasses = req.headers.get('X-Portrait-Glasses');
  const facial = req.headers.get('X-Portrait-Facial') as Facial;
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id) || !Object.hasOwn(REFERENCES, refName) || (glasses !== 'yes' && glasses !== 'no')
    || !FACIAL.includes(facial)) return json(400, { error: 'bad-request' }, cors);
  if ((req.headers.get('Content-Type') ?? '').split(';')[0].trim() !== 'image/png') return json(415, { error: 'bad-image' }, cors);
  // A fixed length is required, so nothing past the limit is ever read.
  const length = Number(req.headers.get('Content-Length'));
  if (!length) return json(411, { error: 'bad-request' }, cors);
  if (length > MAX_BODY) return json(413, { error: 'too-large' }, cors);
  const photo = await req.arrayBuffer();
  if (photo.byteLength > MAX_BODY) return json(413, { error: 'too-large' }, cors);
  const size = pngSize(photo);
  if (!size || size.w !== size.h || size.w < 128 || size.w > 511) return json(415, { error: 'bad-image' }, cors);

  const ip = clientIp(req), q = quota(env);
  const r = await q.reserve(token, id, ip);
  if ('refused' in r) return json(STATUS[r.refused], { error: r.refused, resetAt: r.resetAt }, cors);
  const seed = crypto.getRandomValues(new Uint32Array(1))[0] % 2 ** 31;
  let outcome: Outcome = 'failed', res: Response;
  try {
    const image = await draw(env, photo, REFERENCES[refName], { glasses: glasses === 'yes', facial }, seed);
    outcome = 'ok';
    res = json(200, { image, seed, left: r.left }, cors);
  } catch (e) {
    outcome = isExhausted(e) ? 'exhausted' : 'failed';
    // Only the error text (never the request's content).
    console.error(`drawing ${outcome}: ${String(e).slice(0, 200)}`);
    res = outcome === 'exhausted' ? json(503, { error: 'paused' }, cors) : json(502, { error: 'failed' }, cors);
  }
  ctx.waitUntil(q.settle(token, id, ip, outcome));
  return res;
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url), origin = req.headers.get('Origin') ?? '';
    const allowed = env.ALLOWED_ORIGINS.split(/\s+/).includes(origin);
    if (!url.pathname.startsWith('/v1/')) return new Response('Not found', { status: 404 });
    if (!allowed) return json(403, { error: 'origin' }, {});
    const cors: Cors = { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
    if (req.method === 'OPTIONS')
      return new Response(null, {
        status: 204,
        headers: { ...cors, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': HEADERS, 'Access-Control-Max-Age': '600' },
      });
    try {
      if (url.pathname === '/v1/status' && req.method === 'GET') return json(200, await quota(env).status(bearer(req)), cors);
      if (url.pathname === '/v1/session' && req.method === 'POST') {
        const s = await quota(env).openSession(clientIp(req));
        return 'refused' in s ? json(STATUS[s.refused], { error: s.refused, resetAt: s.resetAt }, cors) : json(200, s, cors);
      }
      if (url.pathname === '/v1/portraits' && req.method === 'POST') return await portrait(req, env, ctx, cors);
      return json(404, { error: 'not-found' }, cors);
    } catch (e) {
      console.error(`error: ${String(e).slice(0, 200)}`);
      return json(500, { error: 'failed' }, cors);
    }
  },
} satisfies ExportedHandler<Env>;
