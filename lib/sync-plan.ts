/**
 * What sync decides, without any network or storage: what to send, what to take, what to ask for again.
 * Kept apart so it can be tested with two pretend devices (scripts/sync-plan.test.mjs).
 */

import { fingerprint, type Collection, type Removal } from "./notes-db";

export const COLLECTIONS = ["articles", "highlights", "glosses", "briefs", "progress"] as const satisfies readonly Collection[];

export type Entity = { articleId: string; data: unknown; print: string };
export type Entities = Record<Collection, Map<string, Entity>>;
/** What the account has, as far as this device knows: a fingerprint per entity, and a text's `rev`. */
export type Seen = [print: string, articleId: string, rev?: number];
export type Baseline = { since: string | null; seen: Record<Collection, Record<string, Seen>> };
export type OutRow = { id: string; articleId: string; data: unknown; deleted?: boolean; doc?: unknown };
type InRow = { id: string; articleId: string; data: unknown; deleted: boolean };

export const emptyBaseline = (): Baseline => ({ since: null, seen: { articles: {}, highlights: {}, glosses: {}, briefs: {}, progress: {} } });
export const emptyEntities = (): Entities => ({ articles: new Map(), highlights: new Map(), glosses: new Map(), briefs: new Map(), progress: new Map() });

const jsonCache = new WeakMap<object, string>();
/** JSON with sorted keys, so the same thing always reads the same. Cached per object: the store never changes one in place. */
export function stable(v: unknown): string {
  if (!v || typeof v !== "object") return JSON.stringify(v) ?? "null";
  const hit = jsonCache.get(v);
  if (hit !== undefined) return hit;
  const o = v as Record<string, unknown>;
  const res = Array.isArray(v)
    ? `[${v.map(stable).join(",")}]`
    : `{${Object.keys(o)
        .filter((k) => o[k] !== undefined)
        .sort()
        .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
        .join(",")}}`;
  jsonCache.set(v, res);
  return res;
}

const printCache = new WeakMap<object, string>();
export function printOf(v: object): string {
  let p = printCache.get(v);
  if (p === undefined) printCache.set(v, (p = fingerprint(stable(v))));
  return p;
}

export const revOf = (data: unknown): number | undefined => {
  const r = (data as { rev?: unknown } | null)?.rev;
  return typeof r === "number" ? r : undefined;
};
export const seenOf = (e: Entity): Seen => {
  const rev = revOf(e.data);
  return rev === undefined ? [e.print, e.articleId] : [e.print, e.articleId, rev];
};

export type Upsert = { c: Collection; row: OutRow; seen: Seen; withText: boolean };
export type PushPlan = {
  upserts: Upsert[];
  /** Deletes the reader made, to send. */
  deletes: Removal[];
  /** Deletes overtaken by the same thing being added again: nothing to send, just forget them. */
  stale: Removal[];
  /** On the account, not here, and nobody deleted it: this device lost it, so it must be fetched again. */
  lost: { c: Collection; id: string }[];
};

export function planPush(entities: Entities, busy: ReadonlySet<string>, removals: Iterable<Removal>, base: Baseline): PushPlan {
  const plan: PushPlan = { upserts: [], deletes: [], stale: [], lost: [] };
  const removed = new Set<string>();
  for (const r of removals) {
    if (entities[r.c].has(r.id) || busy.has(`${r.c}:${r.id}`)) plan.stale.push(r);
    else {
      plan.deletes.push(r);
      removed.add(`${r.c}:${r.id}`);
    }
  }
  for (const c of COLLECTIONS) {
    const seen = base.seen[c];
    for (const [id, e] of entities[c]) {
      if (seen[id]?.[0] === e.print) continue;
      // A text goes up with its first shelf entry, and again when it is replaced (its rev changes). Samples ship with the app.
      const withText = c === "articles" && (e.data as { origin?: string }).origin !== "sample" && (!seen[id] || revOf(e.data) !== seen[id][2]);
      plan.upserts.push({ c, row: { id, articleId: e.articleId, data: e.data }, seen: seenOf(e), withText });
    }
    for (const id of Object.keys(seen)) {
      const key = `${c}:${id}`;
      if (!entities[c].has(id) && !busy.has(key) && !removed.has(key)) plan.lost.push({ c, id });
    }
  }
  return plan;
}

/** Whether a row from the account should be applied here, or this device's own unsent change stands. */
export function takeRow(c: Collection, r: InRow, local: Entity | undefined, seen: Seen | undefined, removed: boolean): "take" | "keep" | "same" | "resend" {
  // Deleted here and not sent yet: the delete stands.
  if (removed && !local) return "keep";
  if (!local) return "take";
  if (c === "progress" && !r.deleted && r.data) {
    const there = Number((r.data as { at?: number }).at ?? 0);
    const here = Number((local.data as { at?: number }).at ?? 0);
    if (there > here) return "take";
    if (there < here) return "resend";
    if (printOf(r.data as object) === local.print) return "same";
  }
  return !seen || seen[0] === local.print ? "take" : "keep";
}

/** The old baseline kept each entity's whole JSON; this keeps its fingerprint. `since` is dropped so the first pull checks everything. */
export function upgradeBaseline(old: { seen?: Partial<Record<Collection, Record<string, [key: string, articleId: string]>>> }): Baseline {
  const base = emptyBaseline();
  for (const c of COLLECTIONS)
    for (const [id, [json, articleId]] of Object.entries(old.seen?.[c] ?? {})) {
      let rev: number | undefined;
      if (c === "articles")
        try {
          rev = revOf(JSON.parse(json));
        } catch {}
      base.seen[c][id] = rev === undefined ? [fingerprint(json), articleId] : [fingerprint(json), articleId, rev];
    }
  return base;
}

/** Split rows so no request is too big, in bytes or in rows (the server takes 2,000). */
export function batches<T extends { size: number }>(rows: T[], maxBytes: number, maxRows = 1500): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let bytes = 0;
  for (const r of rows) {
    if (cur.length && (bytes + r.size > maxBytes || cur.length >= maxRows)) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(r);
    bytes += r.size;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** How long to wait before trying again, after `n` failures in a row. */
export const retryDelay = (n: number) => [5_000, 15_000, 60_000, 300_000][Math.min(n, 4) - 1] ?? 5_000;
