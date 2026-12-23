/**
 * A reader's own OpenRouter key, server-side. It arrives in X-OpenRouter-Key (never Authorization: Clerk reads that
 * as a session), is used for that one request, and is neither stored nor logged. Free models only.
 *
 * A key is checked with OpenRouter once an hour per server, so made-up keys can't use this server for anything.
 */

import { createHash } from "node:crypto";
import { db } from "./db";
import { allow, clientId } from "./ratelimit";

const KEY = /^sk-or-[\w-]{20,200}$/;
export const isOpenRouterKey = (k?: string) => Boolean(k?.startsWith("sk-or-"));

const hash = (s: string) => createHash("sha256").update(`gloss:${s}`).digest("hex").slice(0, 32);

const known = new Map<string, { ok: boolean; until: number }>();
function remember(id: string, ok: boolean) {
  known.delete(id);
  known.set(id, { ok, until: Date.now() + (ok ? 3_600_000 : 60_000) });
  if (known.size > 2000) known.delete(known.keys().next().value!);
}

/** true or false from OpenRouter; null when OpenRouter can't say right now. */
async function real(key: string): Promise<boolean | null> {
  const id = hash(key);
  const had = known.get(id);
  if (had && had.until > Date.now()) return had.ok;
  try {
    const res = await fetch("https://openrouter.ai/api/v1/key", { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(6000) });
    if (res.ok || res.status === 401 || res.status === 403) {
      remember(id, res.ok);
      return res.ok;
    }
  } catch {}
  return had?.ok || null;
}

export type Reader = { key?: string; tz?: string; no?: Response };

const say = (error: string, status: number, code?: string) => Response.json({ error, code }, { status });

/** A key sent the older way. A sign-in token (three parts with dots) is not a key and must not be passed on as one. */
function bearer(req: Request): string | undefined {
  const t = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "").trim();
  return t && !t.includes(".") ? t : undefined;
}

/**
 * The key this request comes with, if any: the header, or the older ways a key was sent. `no` is the answer to give
 * when it can't be used. A Together key goes through as it always did.
 */
export async function readerKey(req: Request, bodyKey?: unknown, perMinute = 60): Promise<Reader> {
  const tz = req.headers.get("x-time-zone")?.slice(0, 60) || undefined;
  const key =
    req.headers.get("x-openrouter-key")?.trim() ||
    (typeof bodyKey === "string" && bodyKey.trim()) ||
    bearer(req) ||
    undefined;
  if (!key || !(isOpenRouterKey(key) || req.headers.has("x-openrouter-key"))) return { key, tz };
  if (!allow(`own:${perMinute}:${hash(clientId(req))}`, perMinute, 60_000)) return { tz, no: say("That's a lot at once. Wait a moment, then try again.", 429) };
  if (!KEY.test(key) || (await real(key)) === false) return { tz, no: say("OpenRouter doesn't accept this key. Connect it again in Settings.", 401, "bad_key") };
  return { key, tz };
}

/** Clips a day for one guest (about three long books), and a month for all guests: this server's traffic is not endless. */
const CLIPS_A_DAY = 3600;
const CLIPS_A_MONTH = Number(process.env.GLOSS_GUEST_CLIPS || 15_000);
const STEP = 10;
/** `room`: clips already counted and not yet used. `over`: a cap was reached, which holds until the day ends. */
type Use = { room: number; over: boolean; asking?: Promise<void> };
const uses = new Map<string, Use>();

/**
 * May this guest have one more Edge clip? Counted in the database, ten at a time, so it holds across servers.
 * `real` must be certain here: this voice costs OpenRouter nothing, so OpenRouter never says no to it later.
 */
export async function guestClip(req: Request, key: string): Promise<boolean> {
  if ((await real(key)) !== true) return false;
  const day = new Date().toISOString().slice(0, 10);
  const who = `clips:${hash(clientId(req))}`;
  const slot = `${day}:${who}`;
  const u: Use = uses.get(slot) ?? { room: 0, over: false };
  uses.set(slot, u);
  if (uses.size > 5000) for (const k of uses.keys()) if (!k.startsWith(day)) uses.delete(k);
  // Clips asked for together wait for the same count; whoever finds no room left asks for the next ten.
  while (!u.over && u.room < 1) {
    u.asking ??= more(who, "clips:all")
      .then((ok) => {
        if (ok) u.room += STEP;
        else u.over = true;
      })
      // No count, no guests, but only for now. The owner's own listening doesn't pass through here.
      .finally(() => (u.asking = undefined));
    try {
      await u.asking;
    } catch {
      return false;
    }
  }
  if (u.over) return false;
  u.room--;
  return true;
}

const tally = new Map<string, number>();

/** Counts ten more clips, unless a cap is reached: then nothing is added, so one guest at their cap can't use up everyone's. */
export async function more(who: string, all: string): Promise<boolean> {
  if (process.env.DATABASE_URL) {
    const rows = await db().query(
      `with now as (
         select coalesce(sum(count) filter (where subject = $1 and day = current_date), 0) as mine, coalesce(sum(count) filter (where subject = $2), 0) as everyone
         from free_usage where subject in ($1, $2) and day >= date_trunc('month', current_date)::date
       )
       insert into free_usage (subject, day, count, usd)
       select s, current_date, $3::int, 0 from now, unnest(array[$1::text, $2::text]) as s where now.mine < $4::int and now.everyone < $5::int
       on conflict (subject, day) do update set count = free_usage.count + excluded.count
       returning subject`,
      [who, all, STEP, CLIPS_A_DAY, CLIPS_A_MONTH]
    );
    return rows.length > 0;
  }
  // Local development, without a database: this server only.
  const n = tally.get(who) ?? 0;
  if (n >= CLIPS_A_DAY) return false;
  tally.set(who, n + STEP);
  return true;
}
