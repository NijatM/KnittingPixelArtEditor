// Local tests for the Worker (`npm test`): starts `wrangler dev` with wrangler.test.jsonc (fake model, low caps,
// fresh local storage) and checks sessions, validation, caps (daily and 31-day), duplicates, parallel clicks and failures.
// Needs no Cloudflare account and makes no model calls.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { prompt } from '../src/prompt.ts';

const DIR = new URL('..', import.meta.url).pathname, PORT = 8799, BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = 'http://localhost:5173';
let failed = 0;
const check = (name, ok, got) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  (got ${JSON.stringify(got)})`}`); if (!ok) failed++; };

/** A grey w × h PNG with some noise (so it doesn't compress to nothing). */
function png(w, h) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]), crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = Buffer.alloc((w + 1) * h);
  for (let i = 0; i < raw.length; i++) raw[i] = i % (w + 1) === 0 ? 0 : (128 + ((i * 2654435761) >>> 27)) & 255;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

async function call(path, { method = 'GET', token, headers = {}, body, origin = ORIGIN, ip = '10.0.0.1' } = {}) {
  const h = { 'CF-Connecting-IP': ip, ...headers };
  if (origin) h.Origin = origin;
  if (token) h.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers: h, body });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, headers: res.headers };
}

const PHOTO = png(480, 480);
const draw = (token, id, over = {}, body = PHOTO, ip) => call('/v1/portraits', {
  method: 'POST', token, ip, body,
  headers: { 'Content-Type': 'image/png', 'X-Request-Id': id, 'X-Portrait-Reference': 'shag', 'X-Portrait-Glasses': 'yes', 'X-Portrait-Facial': 'beard', ...over },
});
const session = async ip => (await call('/v1/session', { method: 'POST', ip })).json?.token;
const mode = m => fetch(`${BASE}/__mock/mode?m=${m}`);
const seed = (ago, n) => fetch(`${BASE}/__mock/seed?ago=${ago}&n=${n}`);
const utcMidnight = daysAhead => new Date(Date.parse(new Date().toISOString().slice(0, 10)) + daysAhead * 24 * 3600e3).toISOString();

async function withServer(run) {
  const state = mkdtempSync(join(tmpdir(), 'portrait-test-'));
  const p = spawn('npx', ['wrangler', 'dev', '-c', 'wrangler.test.jsonc', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', state],
    { cwd: DIR, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  let log = ''; p.stdout.on('data', d => (log += d)); p.stderr.on('data', d => (log += d));
  try {
    for (let i = 0; ; i++) {
      try { await fetch(`${BASE}/v1/status`); break; } catch { if (i > 120) throw new Error(`wrangler dev did not start:\n${log}`); }
      await new Promise(r => setTimeout(r, 250));
    }
    await run();
  } finally {
    p.kill('SIGINT'); await new Promise(r => setTimeout(r, 500)); rmSync(state, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- phase 1: access, validation, caps
await withServer(async () => {
  check('no Origin → 403', (await call('/v1/status', { origin: '' })).status === 403);
  check('other Origin → 403', (await call('/v1/status', { origin: 'https://example.com' })).status === 403);
  const pre = await call('/v1/portraits', { method: 'OPTIONS' });
  check('preflight → 204 with CORS', pre.status === 204 && pre.headers.get('access-control-allow-origin') === ORIGIN
    && pre.headers.get('access-control-allow-headers').includes('X-Request-Id'), pre.status);
  let s = await call('/v1/status');
  check('status open, 6 left today, 10 in 31 days, no session', s.json?.state === 'open' && s.json.dayLeft === 6
    && s.json.monthLeft === 10 && s.json.sessionLeft === null
    && s.headers.get('cache-control') === 'no-store', s.json);
  check('no token → 401 session', (await draw(null, 'req-0000-a')).json?.error === 'session');
  check('unknown token → 401 session', (await draw('x'.repeat(43), 'req-0000-b')).status === 401);

  const A = await session();
  check('session token issued', typeof A === 'string' && A.length >= 40, A);
  check('status with session: 3 left', (await call('/v1/status', { token: A })).json?.sessionLeft === 3);
  const bad = [
    ['unknown reference', { 'X-Portrait-Reference': 'nobody' }, PHOTO, 400],
    ['reference from the prototype', { 'X-Portrait-Reference': 'toString' }, PHOTO, 400],
    ['facial not in the list', { 'X-Portrait-Facial': 'stubble' }, PHOTO, 400],
    ['glasses not yes/no', { 'X-Portrait-Glasses': 'maybe' }, PHOTO, 400],
    ['request id too short', { 'X-Request-Id': 'abc' }, PHOTO, 400],
    ['JPEG content type', { 'Content-Type': 'image/jpeg' }, PHOTO, 415],
    ['not a PNG', {}, Buffer.alloc(5000, 7), 415],
    ['600 × 600 PNG', {}, png(600, 600), 415],
    ['480 × 300 PNG', {}, png(480, 300), 415],
    ['body over 1 MiB', {}, Buffer.concat([PHOTO, Buffer.alloc(1024 * 1024)]), 413],
  ];
  for (const [name, over, body, want] of bad) {
    const r = await draw(A, `req-bad-${name.replace(/\W/g, '')}`, over, body);
    check(`${name} → ${want}`, r.status === want, r.status);
  }
  check('rejected requests used nothing', (await call('/v1/status', { token: A })).json?.sessionLeft === 3);

  let r = await draw(A, 'req-0001');
  check('drawing → 200 with image, seed, 2 left', r.status === 200 && typeof r.json.image === 'string' && Number.isInteger(r.json.seed)
    && r.json.left === 2 && r.headers.get('cache-control') === 'no-store', r.json);
  const last = await (await fetch(`${BASE}/__mock/last`)).json();
  const refBytes = statSync(join(DIR, 'assets/references/13-shag-frames.png')).size;
  check('model call: klein 4B, 256 × 256, fixed prompt with glasses + beard', last.model === '@cf/black-forest-labs/flux-2-klein-4b'
    && last.width === '256' && last.height === '256' && last.prompt === prompt({ glasses: true, facial: 'beard' }), last);
  check('model call: the crop as image 0, the shag reference as image 1, nothing else', last.photo === PHOTO.length
    && last.style === refBytes && last.extra === -1, last);
  check('same request id → 409 duplicate', (await draw(A, 'req-0001')).json?.error === 'duplicate');

  await mode('slow');
  const both = await Promise.all([draw(A, 'req-0002'), draw(A, 'req-0003')]);
  await mode('ok');
  const codes = both.map(x => x.json?.error ?? x.status).sort();
  check('two clicks at once → one drawing, one 409 busy', codes.join() === '200,busy', codes);
  r = await draw(A, 'req-0004');
  check('third drawing → 0 left', r.status === 200 && r.json.left === 0, r.json);
  check('fourth → 429 session-limit with reset time', (r = await draw(A, 'req-0005')).json?.error === 'session-limit'
    && /T00:00:00\.000Z$/.test(r.json.resetAt), r.json);

  const B = await session();
  await mode('fail');
  check('model failure → 502 failed', (await draw(B, 'req-b001')).json?.error === 'failed');
  await mode('ok');
  check('failure gave the guest drawing back', (await call('/v1/status', { token: B })).json?.sessionLeft === 3);
  check('failure kept the day count (6 − 4 = 2 left)', (await call('/v1/status')).json?.dayLeft === 2);
  check('the failed click is not retried', (await draw(B, 'req-b001')).json?.error === 'duplicate');
  check('B draws (5 on this network)', (await draw(B, 'req-b002')).status === 200);
  check('B draws (6 today)', (await draw(B, 'req-b003')).status === 200);
  check('network cap → 429 network-limit', (await draw(B, 'req-b004')).json?.error === 'network-limit');
  s = await call('/v1/status');
  check('status: daily-limit, 0 left', s.json?.state === 'daily-limit' && s.json.dayLeft === 0, s.json);

  check('session C', !!(await session()));
  check('session D', !!(await session()));
  r = await call('/v1/session', { method: 'POST' });
  check('fifth session on one network → 429 network-sessions', r.json?.error === 'network-sessions', r.json);
  const Y = await session('10.0.0.2');
  if (Y) check('other network, day full → 429 daily-limit', (await draw(Y, 'req-y001', {}, PHOTO, '10.0.0.2')).json?.error === 'daily-limit');
  else console.log('SKIP  daily-limit from a second network (local dev does not pass CF-Connecting-IP)');
});

// ---------------------------------------------------------------- phase 2: Cloudflare's allowance used up
await withServer(async () => {
  const A = await session();
  await mode('exhausted');
  check('allowance used up → 503 paused', (await draw(A, 'req-0001')).json?.error === 'paused');
  await mode('ok');
  const s = await call('/v1/status', { token: A });
  const wait = Date.parse(s.json?.resetAt) - Date.now();
  check('status paused for 3 s (test setting), guest drawing given back', s.json?.state === 'paused' && s.json.sessionLeft === 3
    && wait > 0 && wait <= 3000, s.json);
  check('next click → 503 paused, no model call', (await draw(A, 'req-0002')).json?.error === 'paused');
  await new Promise(r => setTimeout(r, 3200));
  check('after the pause the next click draws', (await draw(A, 'req-0003')).status === 200);
});

// ---------------------------------------------------------------- phase 3: the 31-day cap
await withServer(async () => {
  await seed(31, 100);   // just outside the window
  await seed(29, 3);
  await seed(5, 3);
  let s = await call('/v1/status');
  check('31-day window counts days 0–30 only: 10 − 6 = 4 left', s.json?.state === 'open' && s.json.monthLeft === 4 && s.json.dayLeft === 6, s.json);
  const A = await session(), B = await session();
  for (const id of ['req-m001', 'req-m002', 'req-m003']) check(`A draws (${id})`, (await draw(A, id)).status === 200);
  check('B draws the 10th in 31 days', (await draw(B, 'req-m004')).status === 200);
  const r = await draw(B, 'req-m005');
  check('11th → 429 monthly-limit, reset when the day 29 days ago leaves the window', r.json?.error === 'monthly-limit'
    && r.json.resetAt === utcMidnight(2), r.json);
  s = await call('/v1/status', { token: B });
  check('status: monthly-limit, 0 left in 31 days, 2 left today, B keeps 2', s.json?.state === 'monthly-limit' && s.json.monthLeft === 0
    && s.json.dayLeft === 2 && s.json.sessionLeft === 2 && s.json.resetAt === utcMidnight(2), s.json);
});

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
