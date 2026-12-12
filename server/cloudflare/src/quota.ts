// One Durable Object (SQLite) holds every count, so the caps are exact: guest sessions, drawings per session, per
// network, per UTC day and per 31 UTC days, one drawing in flight per session, and request ids against double clicks.
// Stored: token digests (never tokens), counts, request ids, and network hashes salted with a random value that is
// replaced every UTC day (old salts and their counts are deleted, so yesterday's hashes can't be matched).
// No photos, drawings or IP addresses.
import { DurableObject } from 'cloudflare:workers';
import type { Env } from './env';

const SESSION_MS = 24 * 3600e3;   // a guest session lasts a day
const STALE_MS = 3 * 60e3;        // a drawing still "in flight" after this is treated as finished
const DAY_MS = 24 * 3600e3;
const WINDOW_DAYS = 31;           // the "monthly" cap counts today and the 30 days before: a 30-day billing period
                                  // touches at most 31 UTC dates, so no billing period can hold more than the cap

export type Refusal = 'session' | 'duplicate' | 'busy' | 'session-limit' | 'network-limit' | 'network-sessions' | 'daily-limit' | 'monthly-limit' | 'paused';
export type Outcome = 'ok' | 'failed' | 'exhausted';
export interface Status {
  state: 'open' | 'paused' | 'daily-limit' | 'monthly-limit'; resetAt: string; dayLeft: number; monthLeft: number; sessionLeft: number | null;
}

const utcDay = (t: number) => new Date(t).toISOString().slice(0, 10);
const nextReset = (t: number) => new Date(Date.parse(utcDay(t)) + DAY_MS).toISOString();

async function sha256(data: string | ArrayBuffer) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
}
const tokenDigest = (token: string) => sha256(token);

type SessionRow = { digest: string; expires: number; day: string; drawings: number; inflight: string | null; inflight_at: number };

export class PortraitQuota extends DurableObject<Env> {
  protected sql: SqlStorage;
  private cleaned = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS salts (day TEXT PRIMARY KEY, salt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL, day TEXT NOT NULL,
        drawings INTEGER NOT NULL DEFAULT 0, inflight TEXT, inflight_at INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS requests (digest TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (digest, id));
      CREATE TABLE IF NOT EXISTS networks (day TEXT NOT NULL, hash TEXT NOT NULL, drawings INTEGER NOT NULL DEFAULT 0,
        sessions INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, hash));
      CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, drawings INTEGER NOT NULL DEFAULT 0, exhausted INTEGER NOT NULL DEFAULT 0);
    `);
    // days.exhausted: when (ms) Cloudflare last answered "allowance used up", 0 if never that day.
  }

  /** Delete what is past: earlier days' salts and network counts, expired sessions and their request ids. */
  private cleanup(now: number) {
    if (now - this.cleaned < 60e3) return;
    this.cleaned = now;
    const today = utcDay(now);
    this.sql.exec('DELETE FROM salts WHERE day < ?', today);
    this.sql.exec('DELETE FROM networks WHERE day < ?', today);
    this.sql.exec('DELETE FROM sessions WHERE expires < ?', now);
    this.sql.exec('DELETE FROM requests WHERE digest NOT IN (SELECT digest FROM sessions)');
    this.sql.exec('DELETE FROM days WHERE day < ?', utcDay(now - 40 * DAY_MS));
  }

  private async networkHash(ip: string, day: string) {
    let salt = this.sql.exec<{ salt: string }>('SELECT salt FROM salts WHERE day = ?', day).toArray()[0]?.salt;
    if (!salt) {
      salt = [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('');
      this.sql.exec('INSERT OR IGNORE INTO salts (day, salt) VALUES (?, ?)', day, salt);
      salt = this.sql.exec<{ salt: string }>('SELECT salt FROM salts WHERE day = ?', day).one().salt;
    }
    return sha256(`${salt}|${ip}`);
  }

  private day(day: string) {
    return this.sql.exec<{ drawings: number; exhausted: number }>('SELECT drawings, exhausted FROM days WHERE day = ?', day).toArray()[0]
      ?? { drawings: 0, exhausted: 0 };
  }

  /** Drawings left in the last 31 UTC days, and when the window next drops enough old drawings to allow one more. */
  private month(now: number) {
    const rows = this.sql.exec<{ day: string; drawings: number }>('SELECT day, drawings FROM days WHERE day >= ? ORDER BY day',
      utcDay(now - (WINDOW_DAYS - 1) * DAY_MS)).toArray();
    let total = rows.reduce((n, r) => n + r.drawings, 0);
    const left = Math.max(0, this.env.MONTHLY_DRAWINGS - total);
    let resetAt = nextReset(now);
    if (!left) for (const r of rows) {
      total -= r.drawings;
      if (total < this.env.MONTHLY_DRAWINGS) { resetAt = new Date(Date.parse(r.day) + WINDOW_DAYS * DAY_MS).toISOString(); break; }
    }
    return { left, resetAt };
  }

  /** After Cloudflare answers "allowance used up", drawing pauses for a few minutes, then the next click tries again. */
  private pausedUntil(d: { exhausted: number }, now: number) {
    const until = d.exhausted ? d.exhausted + this.env.EXHAUSTED_PAUSE_MINUTES * 60e3 : 0;
    return until > now ? until : 0;
  }

  private session(digest: string, now: number) {
    const s = this.sql.exec<SessionRow>('SELECT * FROM sessions WHERE digest = ?', digest).toArray()[0];
    return s && s.expires > now ? s : null;
  }

  private sessionLeft(s: SessionRow | null, today: string) {
    return s ? Math.max(0, this.env.SESSION_DRAWINGS - (s.day === today ? s.drawings : 0)) : null;
  }

  async status(token: string | null): Promise<Status> {
    const now = Date.now(), today = utcDay(now), d = this.day(today);
    const s = token ? this.session(await tokenDigest(token), now) : null;
    const dayLeft = Math.max(0, this.env.DAILY_DRAWINGS - d.drawings), m = this.month(now);
    const until = this.pausedUntil(d, now);
    const state = this.env.PAUSED || until ? 'paused' : !dayLeft ? 'daily-limit' : !m.left ? 'monthly-limit' : 'open';
    const resetAt = until ? new Date(until).toISOString() : state === 'monthly-limit' ? m.resetAt : nextReset(now);
    return { state, resetAt, dayLeft, monthLeft: m.left, sessionLeft: this.sessionLeft(s, today) };
  }

  /** A new guest session: a random token for the page (only its digest is kept). */
  async openSession(ip: string): Promise<{ token: string; expiresAt: string; left: number } | { refused: Refusal; resetAt: string }> {
    const now = Date.now(), today = utcDay(now);
    this.cleanup(now);
    const hash = await this.networkHash(ip, today);
    const token = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const digest = await tokenDigest(token);
    // no await below: the check and the writes happen together
    return this.ctx.storage.transactionSync(() => {
      const n = this.sql.exec<{ sessions: number }>('SELECT sessions FROM networks WHERE day = ? AND hash = ?', today, hash).toArray()[0];
      if ((n?.sessions ?? 0) >= this.env.NETWORK_SESSIONS) return { refused: 'network-sessions' as const, resetAt: nextReset(now) };
      this.sql.exec(`INSERT INTO networks (day, hash, sessions) VALUES (?, ?, 1)
        ON CONFLICT (day, hash) DO UPDATE SET sessions = sessions + 1`, today, hash);
      this.sql.exec('INSERT INTO sessions (digest, expires, day) VALUES (?, ?, ?)', digest, now + SESSION_MS, today);
      return { token, expiresAt: new Date(now + SESSION_MS).toISOString(), left: this.env.SESSION_DRAWINGS };
    });
  }

  /** Before a model call: check every cap and take one drawing from each, at once. */
  async reserve(token: string, id: string, ip: string): Promise<{ ok: true; left: number } | { refused: Refusal; resetAt: string }> {
    const now = Date.now(), today = utcDay(now), resetAt = nextReset(now);
    this.cleanup(now);
    const digest = await tokenDigest(token), hash = await this.networkHash(ip, today);
    return this.ctx.storage.transactionSync(() => {
      const s = this.session(digest, now);
      if (!s) return { refused: 'session' as const, resetAt };
      if (this.sql.exec('SELECT 1 FROM requests WHERE digest = ? AND id = ?', digest, id).toArray().length)
        return { refused: 'duplicate' as const, resetAt };
      const d = this.day(today);
      const until = this.pausedUntil(d, now);
      if (this.env.PAUSED || until) return { refused: 'paused' as const, resetAt: until ? new Date(until).toISOString() : resetAt };
      if (s.inflight && now - s.inflight_at < STALE_MS) return { refused: 'busy' as const, resetAt };
      const left = this.sessionLeft(s, today)!;
      if (left <= 0) return { refused: 'session-limit' as const, resetAt };
      const n = this.sql.exec<{ drawings: number }>('SELECT drawings FROM networks WHERE day = ? AND hash = ?', today, hash).toArray()[0];
      if ((n?.drawings ?? 0) >= this.env.NETWORK_DRAWINGS) return { refused: 'network-limit' as const, resetAt };
      if (d.drawings >= this.env.DAILY_DRAWINGS) return { refused: 'daily-limit' as const, resetAt };
      const m = this.month(now);
      if (!m.left) return { refused: 'monthly-limit' as const, resetAt: m.resetAt };
      this.sql.exec('INSERT INTO requests (digest, id) VALUES (?, ?)', digest, id);
      this.sql.exec('UPDATE sessions SET day = ?, drawings = ?, inflight = ?, inflight_at = ? WHERE digest = ?',
        today, this.env.SESSION_DRAWINGS - left + 1, id, now, digest);
      this.sql.exec(`INSERT INTO networks (day, hash, drawings) VALUES (?, ?, 1)
        ON CONFLICT (day, hash) DO UPDATE SET drawings = drawings + 1`, today, hash);
      this.sql.exec(`INSERT INTO days (day, drawings) VALUES (?, 1)
        ON CONFLICT (day) DO UPDATE SET drawings = drawings + 1`, today);
      return { ok: true as const, left: left - 1 };
    });
  }

  /**
   * After the model call. A failed call gives the guest's drawing back (session and network) but keeps the day's
   * count, as the model may have spent the allowance anyway. "exhausted" (Cloudflare's daily allowance is used up)
   * also pauses drawing for EXHAUSTED_PAUSE_MINUTES (on Workers Free that repeats until 00:00 UTC; on Paid it
   * shouldn't happen, and one stray answer doesn't stop the site for the rest of the day).
   */
  async settle(token: string, id: string, ip: string, outcome: Outcome): Promise<void> {
    const now = Date.now(), today = utcDay(now);
    const digest = await tokenDigest(token), hash = await this.networkHash(ip, today);
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('UPDATE sessions SET inflight = NULL WHERE digest = ? AND inflight = ?', digest, id);
      if (outcome === 'ok') return;
      this.sql.exec('UPDATE sessions SET drawings = MAX(0, drawings - 1) WHERE digest = ? AND day = ?', digest, today);
      this.sql.exec('UPDATE networks SET drawings = MAX(0, drawings - 1) WHERE day = ? AND hash = ?', today, hash);
      if (outcome === 'exhausted')
        this.sql.exec(`INSERT INTO days (day, exhausted) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET exhausted = excluded.exhausted`, today, now);
    });
  }
}
