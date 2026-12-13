// The Main portrait's Worker. The page sends a square crop (PNG); the Worker asks a vision model (Gemma 4) for a short
// description of the person and their hair type, then FLUX.2 dev for a 512 px portrait of 50 × 50 blocks drawn from the
// crop and that description in the style of three team avatars with that hair type (examples.ts), and returns it. Open
// to everyone: an anonymous guest session, caps in one Durable Object (quota.ts), nothing stored.
//
//   GET  /v1/status     availability, reset time, drawings left (Authorization optional)
//   POST /v1/session    a new guest session token
//   POST /v1/portraits  body: the crop as PNG (square, 128–511 px, ≤ 1 MiB); headers: Authorization: Bearer <token>,
//                       X-Request-Id (one per click). Pages from before 2026-12-13 also send X-Portrait-Reference,
//                       -Glasses and -Facial: accepted and ignored.
import type { Env } from './env';
import { EXAMPLES } from './examples';
import { DESCRIBE, type Hair, prompt, readDescription } from './prompt';
import type { Outcome, Refusal } from './quota';
// references.ts and assets/references/ (the 40 team characters at 384 px, the 2026-12-12 recipe) are not sent to the
// model; kept for a quick rollback.

export { PortraitQuota } from './quota';

const MODEL = '@cf/black-forest-labs/flux-2-dev';
const VISION = '@cf/google/gemma-4-26b-a4b-it';
const SIZE = 512;                 // one 512 × 512 output tile, the same price as 256; the page reduces it to 50 × 50
// Priced per step: 12 steps draw as well as the default in a third of the time (≈ 10 s). Each step costs one output
// tile and four input tiles (the crop and the three examples).
const STEPS = 12;
const DESCRIBE_TIMEOUT_MS = 20e3;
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

const run = (env: Env) => env.AI.run.bind(env.AI) as unknown as (model: string, input: unknown) => Promise<Record<string, unknown>>;

function base64(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

/** The vision model's description of the person in the crop and their hair type (≈ 7 neurons), or '' and 'short' on
 *  any error: then the drawing goes ahead from the photo alone. */
async function describe(env: Env, photo: ArrayBuffer): Promise<{ description: string; hair: Hair }> {
  try {
    const out = await withTimeout(run(env)(VISION, {
      messages: [{ role: 'user', content: [
        { type: 'image_url', image_url: { url: `data:image/png;base64,${base64(photo)}` } },
        { type: 'text', text: DESCRIBE },
      ] }],
      max_completion_tokens: 400,
      temperature: 0.2,
      chat_template_kwargs: { enable_thinking: false },
    }), DESCRIBE_TIMEOUT_MS);
    const choice = (out?.choices as { message?: { content?: unknown } }[] | undefined)?.[0];
    const raw = choice?.message?.content ?? out?.response, read = readDescription(raw);
    // Counts only, never the text or the hair type (visible in `npx wrangler tail`, not stored).
    if (read.description) console.log(`description: ${read.description.split(' ').length} words`);
    else console.error(`description unusable (${typeof raw === 'string' ? `${raw.length} chars` : typeof raw}): drawn from the photo alone`);
    return read;
  } catch (e) {
    console.error(`description skipped: ${String(e).slice(0, 200)}`);
    return { description: '', hair: 'short' };
  }
}

/** One drawing: the crop as image 0, the examples for the hair type as images 1–3, the prompt with the description.
 *  Returns the base64 image. */
async function draw(env: Env, photo: ArrayBuffer, { description, hair }: { description: string; hair: Hair }, seed: number): Promise<string> {
  const form = new FormData();
  form.append('prompt', prompt(description));
  form.append('width', String(SIZE));
  form.append('height', String(SIZE));
  form.append('seed', String(seed));
  form.append('steps', String(STEPS));
  form.append('input_image_0', new Blob([photo], { type: 'image/png' }), 'photo.png');
  EXAMPLES[hair].forEach((png, i) => form.append(`input_image_${i + 1}`, new Blob([png], { type: 'image/png' }), `example-${i + 1}.png`));
  const multipart = new Response(form);
  const out = await withTimeout(
    run(env)(MODEL, { multipart: { body: multipart.body, contentType: multipart.headers.get('Content-Type') } }),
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
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) return json(400, { error: 'bad-request' }, cors);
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
    const image = await draw(env, photo, await describe(env, photo), seed);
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
