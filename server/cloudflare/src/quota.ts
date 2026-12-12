// One Durable Object (SQLite) holds every count, so the caps are exact: guest sessions, drawings per session, per
// network and per UTC day, one drawing in flight per session, and request ids against double clicks.
// Stored: token digests (never tokens), counts, request ids, and network hashes salted with a random value that is
// replaced every UTC day (old salts and their counts are deleted, so yesterday's hashes can't be matched).
// No photos, drawings or IP addresses.
import { DurableObject } from 'cloudflare:workers';
import type { Env } from './env';

const SESSION_MS = 24 * 3600e3;   // a guest session lasts a day
const STALE_MS = 3 * 60e3;        // a drawing still "in flight" after this is treated as finished

export type Refusal = 'session' | 'duplicate' | 'busy' | 'session-limit' | 'network-limit' | 'network-sessions' | 'daily-limit' | 'paused';
export type Outcome = 'ok' | 'failed' | 'exhausted';
export interface Status { state: 'open' | 'paused' | 'daily-limit'; resetAt: string; dayLeft: number; sessionLeft: number | null }

const utcDay = (t: number) => new Date(t).toISOString().slice(0, 10);
const nextReset = (t: number) => new Date(Date.parse(utcDay(t)) + 24 * 3600e3).toISOString();

async function sha256(data: string | ArrayBuffer) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
}
const tokenDigest = (token: string) => sha256(token);

type SessionRow = { digest: string; expires: number; day: string; drawings: number; inflight: string | null; inflight_at: number };

export class PortraitQuota extends DurableObject<Env> {
  private sql: SqlStorage;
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
    this.sql.exec('DELETE FROM days WHERE day < ?', utcDay(now - 30 * 24 * 3600e3));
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
    const dayLeft = Math.max(0, this.env.DAILY_DRAWINGS - d.drawings);
    const state = this.env.PAUSED || d.exhausted ? 'paused' : dayLeft ? 'open' : 'daily-limit';
    return { state, resetAt: nextReset(now), dayLeft, sessionLeft: this.sessionLeft(s, today) };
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
      if (this.env.PAUSED || d.exhausted) return { refused: 'paused' as const, resetAt };
      if (s.inflight && now - s.inflight_at < STALE_MS) return { refused: 'busy' as const, resetAt };
      const left = this.sessionLeft(s, today)!;
      if (left <= 0) return { refused: 'session-limit' as const, resetAt };
      const n = this.sql.exec<{ drawings: number }>('SELECT drawings FROM networks WHERE day = ? AND hash = ?', today, hash).toArray()[0];
      if ((n?.drawings ?? 0) >= this.env.NETWORK_DRAWINGS) return { refused: 'network-limit' as const, resetAt };
      if (d.drawings >= this.env.DAILY_DRAWINGS) return { refused: 'daily-limit' as const, resetAt };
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
   * also pauses drawing until the reset.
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
        this.sql.exec(`INSERT INTO days (day, exhausted) VALUES (?, 1) ON CONFLICT (day) DO UPDATE SET exhausted = 1`, today);
    });
  }
}
