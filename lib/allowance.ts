"use client";

/**
 * How much of today is left on the reader's own OpenRouter key. A free account gets 50 requests a day and 20 a minute,
 * so the work done in the background (sorting, layout, typos, contents, page reading, free voices) asks here first:
 * it is spread over the minutes and stops while there is still enough left for questions.
 *
 * Without an own key nothing is limited here: the server's key has its own rules (lib/quota.ts).
 */

import { useOwnKey } from "./own-key";

/** An allowance this small gets the short way of doing everything. What we can't find out counts as small. */
const SMALL = 200;
const UNKNOWN = 50;
/** Background requests started in any one minute, of the 20: a question must still get through. */
export const A_MINUTE = 14;
const FRESH = 60_000;

export type Left = { limit: number; remaining: number; /** ms: the next 00:00 UTC. */ resetAt: number };
type Told = { day: string; limit: number; remaining: number; at: number };
/** Shared by every open tab: what OpenRouter last said, what was asked since, and the last minute's starts. */
type Book = { key: string; told?: Told; used: { day: string; n: number }; starts: number[] };

const STORE = "gloss:or-use";
const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10);
export const nextReset = (now = Date.now()) => (Math.floor(now / 86_400_000) + 1) * 86_400_000;
/** Kept back for the reader's own questions. */
export const reserve = (limit: number) => (limit < SMALL ? Math.min(10, Math.ceil(limit / 5)) : Math.ceil(limit / 20));

// ---- Pure, tested in scripts/allowance.test.mjs ----

export function leftOf(b: Book, now: number): Left {
  const day = dayOf(now);
  const told = b.told?.day === day ? b.told : undefined;
  const limit = told?.limit ?? b.told?.limit ?? UNKNOWN;
  const used = b.used.day === day ? b.used.n : 0;
  return { limit, remaining: Math.max(0, (told?.remaining ?? limit) - used), resetAt: nextReset(now) };
}

/** One more request. `wait` is how long until the minute has room; 0 means it was counted. */
export function start(b: Book, now: number, background: boolean): { book: Book; ok: boolean; wait: number } {
  const { limit, remaining } = leftOf(b, now);
  if (background && remaining <= reserve(limit)) return { book: b, ok: false, wait: 0 };
  const starts = b.starts.filter((t) => t > now - 60_000 && t <= now);
  if (background && starts.length >= A_MINUTE) return { book: b, ok: true, wait: starts[0] + 60_000 - now + 50 };
  const day = dayOf(now);
  return { book: { ...b, starts: [...starts, now], used: { day, n: (b.used.day === day ? b.used.n : 0) + 1 } }, ok: true, wait: 0 };
}

// ---- This device ----

/** Not the key itself: only enough to notice that it was changed. */
const mark = (key: string) => key.slice(-6);
const empty = (key: string): Book => ({ key: mark(key), used: { day: "", n: 0 }, starts: [] });

function open(key: string): Book {
  try {
    const b = JSON.parse(localStorage.getItem(STORE) ?? "null") as Book | null;
    if (b?.key === mark(key) && Array.isArray(b.starts) && b.used) return b;
  } catch {}
  return empty(key);
}
const put = (b: Book) => {
  try {
    localStorage.setItem(STORE, JSON.stringify(b));
  } catch {}
  window.dispatchEvent(new CustomEvent("gloss:allowance"));
};

type KeyInfo = { data?: { free_model_daily_requests?: { limit?: number; remaining?: number }; is_free_tier?: boolean } };

/** Asks OpenRouter about a key. null: it isn't valid. Throws when OpenRouter can't be reached. */
export async function lookUp(key: string): Promise<{ limit?: number; remaining?: number } | null> {
  const res = await fetch("https://openrouter.ai/api/v1/key", { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000), cache: "no-store" });
  if (res.status === 401 || res.status === 403) return null;
  if (!res.ok) throw new Error(`OpenRouter answered ${res.status}.`);
  const d = ((await res.json()) as KeyInfo).data;
  const f = d?.free_model_daily_requests;
  return { limit: f?.limit ?? (d?.is_free_tier === false ? 1000 : UNKNOWN), remaining: f?.remaining };
}

let asking: Promise<void> | null = null;

/** What is left today, or null when there is no own key (no limit of ours applies). */
export async function allowance(fresh = false): Promise<Left | null> {
  const { key } = useOwnKey.getState();
  if (!key) return null;
  const told = open(key).told;
  if (fresh || !told || told.day !== dayOf(Date.now()) || Date.now() - told.at > FRESH) {
    asking ??= (async () => {
      // Requests started while the answer is on its way may or may not be in it: they stay counted.
      const before = open(key).used;
      try {
        const got = await lookUp(key);
        const day = dayOf(Date.now());
        if (got?.limit !== undefined && got.remaining === undefined) {
          // Only the size of the allowance is known: our own count says how much is left.
          const b = open(key);
          put({ ...b, told: { day, limit: got.limit, remaining: b.told?.day === day ? b.told.remaining : got.limit, at: Date.now() } });
        } else if (got?.limit !== undefined && got.remaining !== undefined) {
          const b = open(key);
          const since = b.used.day === before.day ? b.used.n - before.n : b.used.n;
          put({ ...b, told: { day, limit: got.limit, remaining: got.remaining, at: Date.now() }, used: { day, n: Math.max(0, since) } });
        }
      } catch {
        // Unreachable: go on counting from what we knew.
      } finally {
        asking = null;
      }
    })();
    await asking;
  }
  return leftOf(open(key), Date.now());
}

/** What background work may still use today. */
export const usable = (l: Left) => Math.max(0, l.remaining - reserve(l.limit));
/** Whether this reader gets the short way of doing things. */
export async function onSmall(): Promise<boolean> {
  const l = await allowance();
  return l !== null && l.limit < SMALL;
}

/** Before a background request: waits for room in the minute. false: today's share is used up, leave it for tomorrow. */
export async function take(): Promise<boolean> {
  if (!(await allowance())) return true;
  for (;;) {
    const { key } = useOwnKey.getState();
    if (!key) return true;
    const r = start(open(key), Date.now(), true);
    if (!r.ok) return false;
    if (!r.wait) {
      put(r.book);
      return true;
    }
    await new Promise((done) => setTimeout(done, r.wait));
  }
}

/** Something the reader asked for themselves: counted, never held back. `extra`: tries the server needed on top. */
export function spend(n = 1) {
  const { key } = useOwnKey.getState();
  if (!key) return;
  let b = open(key);
  for (let i = 0; i < n; i++) b = start(b, Date.now(), false).book;
  if (n) put(b);
}

/** OpenRouter said today is over. */
export function spent() {
  const { key } = useOwnKey.getState();
  if (!key) return;
  const b = open(key);
  const day = dayOf(Date.now());
  put({ ...b, told: { day, limit: leftOf(b, Date.now()).limit, remaining: 0, at: Date.now() }, used: { day, n: 0 } });
}

/** "4 am" where the reader is. */
export const resetTime = (at = nextReset()) => new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(at);
