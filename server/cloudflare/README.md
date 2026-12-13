# Portrait Worker (Cloudflare)

The only server of the editor. It makes the Main portrait: the page sends a square crop of the photo, and the Worker
asks Gemma 4 26B (Workers AI, vision) for a short description of the person and their hair type, then FLUX.2 dev
for a 512 px portrait of 50 × 50 black and white blocks, drawn from the crop and that description in the style of
three team avatars with that hair type. The page turns the drawing into 50 × 50 cells. If the description fails, the
drawing goes ahead from the photo alone, with the short-hair examples.

It runs on Workers Paid: the first 10,000 neurons per UTC day are free, the rest cost $0.011 per 1,000. FLUX.2 dev is
priced per step; one drawing is 12 steps × (one 512 px output tile + four input tiles: the crop and three examples)
= 1,350 neurons at list price, plus ≈ 10 for the description: ≈ 1,360 neurons, about $0.015.
Measured on 2026-12-13: five drawings showed ≈ 7,000 flux-2-dev neurons on the dashboard, so list price holds.
Leaving `steps` out costs several times more (the model's default step count is not published).

## Files

| Path | What it does |
|---|---|
| `src/index.ts` | Routes, CORS, request checks, the model call |
| `src/quota.ts` | Durable Object (SQLite): guest sessions, daily caps, one drawing in flight per session, request ids |
| `src/prompt.ts` | The fixed description brief and drawing prompt; the only variable text is the vision model's description and the glasses / facial-hair / headwear sentences it switches on |
| `src/examples.ts`, `assets/examples/` | The style examples: three team avatars per hair type (head, hair, brows, eyes, nose and mouth only), 512 px |
| `tools/make-examples.mjs` | Rebuilds `assets/examples/` from `public/avatars/library-50.json` |
| `src/references.ts`, `assets/references/` | Not used since 2026-12-13 (the 40 team characters, the 2026-12-12 recipe); kept for a rollback |
| `wrangler.jsonc` | Bindings, caps, allowed pages |
| `test/` | Local tests with a fake model (`wrangler.test.jsonc`) |

## Requests

| Route | Purpose |
|---|---|
| `GET /v1/status` | `open`, `paused`, `daily-limit` or `monthly-limit`, the reset time, drawings left today, in the last 31 days and in the session |
| `POST /v1/session` | A new anonymous guest session token |
| `POST /v1/portraits` | Body: the crop as PNG (square, 128–511 px, ≤ 1 MiB). Headers: `Authorization: Bearer <token>`, `X-Request-Id` (one per click). The older `X-Portrait-Reference`, `-Glasses` and `-Facial` headers are accepted and ignored. Returns `{ image, seed, left }`. |

The page never sends prompt text. The drawing prompt is fixed apart from the description, which the vision model writes
from the crop (one paragraph starting "The person", at most 900 characters; anything else is dropped), and its last
line, `HAIR:` and one of short, bob, long, curly, bald, tied or covered, which picks the three examples (anything else
counts as short). When the description names glasses, facial hair or headwear, one fixed sentence about drawing it is
added.

## Caps (`wrangler.jsonc`)

| Variable | Meaning |
|---|---|
| `DAILY_DRAWINGS` | Drawings per UTC day for the whole site (hard). On Workers Free, Cloudflare also stops at 10,000 neurons a day; on Workers Paid, neurons past that are billed. |
| `MONTHLY_DRAWINGS` | Drawings in the last 31 UTC days for the whole site (hard). Covers any 30-day billing period, so it caps the Workers AI bill: Cloudflare's spend limits don't cover Workers AI. |
| `SESSION_DRAWINGS` | Per guest session per day (soft: a new browser starts a new session) |
| `NETWORK_DRAWINGS`, `NETWORK_SESSIONS` | Per network per day (IP address hashed with a salt that changes every day) |
| `PAUSED` | `true` stops new drawings |
| `EXHAUSTED_PAUSE_MINUTES` | After Cloudflare reports the allowance used up, minutes before the next click tries again |

A failed drawing gives the guest their drawing back, but still counts toward the day's total. If Cloudflare reports the
allowance used up (Workers Free after 10,000 neurons), drawing pauses for `EXHAUSTED_PAUSE_MINUTES`, then tries again.

## What is stored

Only counts, request ids, the SHA-256 digest of each session token, and network hashes with the day's salt. Old days
are deleted. No photos, drawings, tokens or IP addresses are stored, and Workers Logs are off. Cloudflare doesn't keep
Workers AI inputs or outputs, and doesn't train on them.

## Use

```sh
cd server/cloudflare
npm install
npm run check        # TypeScript
npm test             # local tests, fake model, no account needed
npx wrangler login   # once
npx wrangler deploy  # prints the Worker URL (https://knit-portrait.<account>.workers.dev)
npx wrangler tail    # watch live requests (nothing is kept)
```
