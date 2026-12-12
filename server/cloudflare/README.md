# Portrait Worker (Cloudflare)

The only server of the editor. It makes the Main portrait: the page sends a square crop of the photo, and the Worker
asks FLUX.2 klein 4B (Workers AI) for a 256 px black-and-white drawing in the style of one team character. The page
turns the drawing into 50 × 50 cells.

It runs on Workers Free, which can't be billed: when the free allowance (10,000 neurons per UTC day) is used up,
drawing stops until 00:00 UTC.

## Files

| Path | What it does |
|---|---|
| `src/index.ts` | Routes, CORS, request checks, the model call |
| `src/quota.ts` | Durable Object (SQLite): guest sessions, daily caps, one drawing in flight per session, request ids |
| `src/prompt.ts` | The fixed prompt, plus one fixed sentence for each face attribute the page sends |
| `src/references.ts`, `assets/references/` | The 40 team characters (384 × 384) as style references, by nickname |
| `wrangler.jsonc` | Bindings, caps, allowed pages |
| `test/` | Local tests with a fake model (`wrangler.test.jsonc`) |

## Requests

| Route | Purpose |
|---|---|
| `GET /v1/status` | `open`, `paused`, `daily-limit` or `monthly-limit`, the reset time, drawings left today, in the last 31 days and in the session |
| `POST /v1/session` | A new anonymous guest session token |
| `POST /v1/portraits` | Body: the crop as PNG (square, 128–511 px, ≤ 1 MiB). Headers: `Authorization: Bearer <token>`, `X-Request-Id` (one per click), `X-Portrait-Reference` (a character nickname), `X-Portrait-Glasses` (`yes` / `no`), `X-Portrait-Facial` (`none` / `moustache` / `goatee` / `beard`). Returns `{ image, seed, left }`. |

The page never sends prompt text. The only possible output is a portrait drawn with the fixed prompt and one of the 40 references.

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
