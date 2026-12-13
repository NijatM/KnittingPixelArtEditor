// Builds assets/examples/<nick>.png, the team avatars the drawing model copies the style from (src/examples.ts), from
// public/avatars/library-50.json: 512 × 512 grey PNGs, 10 px a stitch, the 50 × 50 art at (6, 6) on white. Only the
// head outline and hair, brows, eyes, nose and mouth are drawn ("bare"): glasses and facial hair are left out, because
// the model copies them onto guests who have none. Run from server/cloudflare: `node tools/make-examples.mjs`.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';

const NICKS = ['sidepart', 'pompadour', 'quiff', 'bluntbob', 'asymbob', 'pixie', 'fringe', 'sidefringe', 'roundwaves',
  'tightcurls', 'curlybob', 'afro', 'tiedback', 'braid', 'topknot', 'baldstache', 'shaved', 'buzzbeard'];
const INK = new Set('bcdfg');   // labels: b head, c brows, d eyes, f nose, g mouth (manifest.json)
const N = 50, PX = 10, SIZE = 512, OFF = 6;

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function png(grey) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr[8] = 8;   // bit depth; colour type 0 (grey), no interlace
  const raw = Buffer.alloc(SIZE * (SIZE + 1));
  for (let y = 0; y < SIZE; y++) grey.copy(raw, y * (SIZE + 1) + 1, y * SIZE, (y + 1) * SIZE);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const lib = JSON.parse(readFileSync(new URL('../../../public/avatars/library-50.json', import.meta.url), 'utf8'));
mkdirSync(new URL('../assets/examples/', import.meta.url), { recursive: true });
for (const nick of NICKS) {
  const ch = lib.chars.find(c => c.nick === nick);
  if (!ch) throw new Error(`no ${nick} in library-50.json`);
  const labels = [];
  for (const [, letter, n] of ch.labels.matchAll(/([a-k])(\d*)/g)) for (let i = 0; i < Number(n || 1); i++) labels.push(letter);
  const grey = Buffer.alloc(SIZE * SIZE, 255);
  for (let r = 0; r < N; r++)
    for (let c = 0; c < N; c++)
      if (INK.has(labels[r * N + c]))
        for (let y = 0; y < PX; y++) grey.fill(0, (OFF + r * PX + y) * SIZE + OFF + c * PX, (OFF + r * PX + y) * SIZE + OFF + (c + 1) * PX);
  writeFileSync(new URL(`../assets/examples/${nick}.png`, import.meta.url), png(grey));
}
console.log(`${NICKS.length} examples written to assets/examples/`);
