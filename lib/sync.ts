"use client";

/**
 * Account sync for signed-in readers. This device stays the source of truth while you read;
 * sync mirrors it to the account and back. The decisions are in lib/sync-plan.ts.
 *
 * - Pull: rows changed since the last pull, merged in with applyRemote.
 * - Push: what differs from the baseline (what the account already has), plus the deletes the
 *   reader made. Both survive a restart, so nothing is forgotten when a push fails: it is
 *   simply still different, and is tried again.
 * - Something the account has and this device lacks, with no delete written down, was lost here.
 *   It is fetched again, never deleted there.
 * - Texts travel separately: up once with the shelf entry, down when opened or saved for offline.
 *
 * It runs when the app opens, comes back to the front or gets its connection back, two seconds
 * after a change, and now and then while the library is on screen.
 */

import { create } from "zustand";
import { api } from "./auth";
import { forgetCover } from "./covers";
import type { Article } from "./article";
import { readState, writeState, type Collection, type Removal } from "./notes-db";
import { forgetDoc, loadDoc, notesReady, pendingRemovals, saveDoc, settleRemovals, useStore, type RemoteChanges } from "./store";
import {
  batches,
  COLLECTIONS,
  emptyBaseline,
  emptyEntities,
  planPush,
  printOf,
  retryDelay,
  revOf,
  seenOf,
  takeRow,
  upgradeBaseline,
  type Baseline,
  type Entities,
  type OutRow,
  type Seen,
} from "./sync-plan";

/** What the reader may want to know about it. */
export type SyncPhase = "off" | "working" | "done" | "waiting" | "failed";
export const useSync = create<{ phase: SyncPhase; at: number | null }>(() => ({ phase: "off", at: null }));

/** Local add-on: a text too big for one request goes up gzipped (about a quarter the size), and comes back unpacked. */
type Packed = { gz: string };
async function pack(doc: Article): Promise<Packed> {
  const stream = new Blob([JSON.stringify(doc)]).stream().pipeThrough(new CompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { gz: btoa(bin) };
}
async function unpack(doc: Article | Packed): Promise<Article> {
  if (!("gz" in doc)) return doc;
  const bytes = Uint8Array.from(atob(doc.gz), (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return JSON.parse(await new Response(stream).text()) as Article;
}

/** Pushes are split to stay well under the 4.5MB request cap. */
const BATCH_BYTES = 1_500_000;
const MAX_BODY = 4_300_000;
/** Pulls overlap a little, so a write that landed while the last pull ran is not missed. Applying a row twice is harmless. */
const OVERLAP_MS = 30_000;
/** While the library is on screen, look this often for what another device or an agent added. */
const WATCH_MS = 60_000;

function snapshot(): { entities: Entities; busy: Set<string> } {
  const st = useStore.getState();
  const entities = emptyEntities();
  const busy = new Set<string>();
  const put = (c: Collection, id: string, articleId: string, data: object) => entities[c].set(id, { articleId, data, print: printOf(data) });

  for (const item of st.library) put("articles", item.id, item.id, item);
  for (const [aid, list] of Object.entries(st.highlights)) for (const h of list) put("highlights", h.id, aid, h);
  for (const [aid, list] of Object.entries(st.glosses))
    for (const g of list) {
      // An answer still being written is left alone until it settles.
      if (g.turns.some((t) => t.streaming)) busy.add(`glosses:${g.id}`);
      else put("glosses", g.id, aid, g);
    }
  for (const [aid, b] of Object.entries(st.briefs)) {
    if (b.status === "ready") put("briefs", aid, aid, b);
    else busy.add(`briefs:${aid}`);
  }
  for (const [aid, p] of Object.entries(st.progress)) put("progress", aid, aid, p);
  return { entities, busy };
}

let watchers = 0;
let look: ((staleMs: number) => void) | null = null;

/** Keep an eye out for new arrivals until the returned stop is called. */
export function watchShelf(): () => void {
  watchers++;
  look?.(3000);
  return () => void watchers--;
}
/** Look for changes now, unless that just happened. */
export const pullNow = () => look?.(3000);

export function startSync(userId: string) {
  // Same prefix as before, but its own name: an older release must start from nothing rather than read this one's.
  const stateKey = `sync:${userId}`;
  const oldKey = `gloss:sync:${userId}`;
  let base: Baseline = emptyBaseline();
  const save = () => writeState(stateKey, base).catch(() => {});

  let stopped = false;
  let failures = 0;
  let healed = false;
  let lastPull = 0;
  let retry: ReturnType<typeof setTimeout> | null = null;

  const begin = (async () => {
    await notesReady();
    const kept = await readState<Baseline>(stateKey).catch(() => undefined);
    if (kept) {
      base = kept;
      return;
    }
    try {
      const raw = localStorage.getItem(oldKey);
      if (raw) base = upgradeBaseline(JSON.parse(raw));
      await writeState(stateKey, base);
      localStorage.removeItem(oldKey);
    } catch {}
  })();

  // One round at a time: a pull never lands in the middle of a push. A change during a round asks for one more.
  let running = false;
  let again: "pull" | "push" | null = null;
  async function round(kind: "pull" | "push") {
    if (stopped) return;
    if (running) {
      again = again === "pull" ? "pull" : kind;
      return;
    }
    running = true;
    if (retry) clearTimeout(retry);
    retry = null;
    try {
      await begin;
      if (!navigator.onLine) {
        useSync.setState({ phase: "waiting" });
        return;
      }
      if (kind === "pull" || !lastPull) {
        useSync.setState({ phase: "working" });
        lastPull = Date.now();
        await pull();
      }
      await push();
      failures = 0;
      useSync.setState({ phase: "done", at: Date.now() });
    } catch (err) {
      failures++;
      lastPull = 0;
      console.warn("sync will try again", err);
      useSync.setState({ phase: navigator.onLine ? "failed" : "waiting" });
      if (!stopped) retry = setTimeout(() => round("pull"), retryDelay(failures));
    } finally {
      running = false;
      const next = again;
      again = null;
      if (next && !failures) void round(next);
    }
  }

  async function push() {
    const { entities, busy } = snapshot();
    const plan = planPush(entities, busy, pendingRemovals().values(), base);
    if (plan.stale.length) await settleRemovals(plan.stale);

    type Row = { c: Collection; row: OutRow; seen: Seen | null; removal?: Removal; size: number };
    const rows: Row[] = [];
    for (const { c, row, seen, withText } of plan.upserts) {
      if (withText) {
        const doc = await loadDoc(row.id);
        // A long PDF still loading its rest stays on this device until it is whole (then its rev has changed and it goes up).
        if (doc?.importState) continue;
        if (doc) row.doc = doc;
      }
      let size = JSON.stringify(row).length;
      // A whole book is about 4MB of JSON: gzipped it is a third of that. If it still does not fit, the shelf entry goes alone.
      if (size > BATCH_BYTES && row.doc) {
        row.doc = await pack(row.doc as Article);
        size = JSON.stringify(row).length;
      }
      if (size > MAX_BODY && row.doc) {
        delete row.doc;
        size = JSON.stringify(row).length;
      }
      rows.push({ c, row, seen, size });
    }
    for (const r of plan.deletes)
      rows.push({ c: r.c, row: { id: r.id, articleId: r.articleId, data: {}, deleted: true }, seen: null, removal: r, size: r.id.length + r.articleId.length + 64 });

    for (const batch of batches(rows, BATCH_BYTES)) {
      const changes: Partial<Record<Collection, OutRow[]>> = {};
      for (const r of batch) (changes[r.c] ??= []).push(r.row);
      const body = JSON.stringify({ changes });
      const res = await api("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        ...(body.length < 60_000 ? { keepalive: true } : {}),
      });
      if (!res.ok) throw new Error(`push ${res.status}`);
      for (const r of batch) {
        if (r.seen) base.seen[r.c][r.row.id] = r.seen;
        else delete base.seen[r.c][r.row.id];
      }
      await save();
      await settleRemovals(batch.flatMap((r) => (r.removal ? [r.removal] : [])));
    }

    if (plan.lost.length && !healed) {
      healed = true;
      console.warn(`${plan.lost.length} saved items are missing here; fetching them again`);
      for (const { c, id } of plan.lost) delete base.seen[c][id];
      base.since = null;
      await save();
      again = "pull";
    }
  }

  async function pull() {
    const q = base.since ? `?since=${encodeURIComponent(new Date(Date.parse(base.since) - OVERLAP_MS).toISOString())}` : "";
    const res = await api(`/api/sync${q}`);
    if (!res.ok) throw new Error(`pull ${res.status}`);
    const { now, changes } = (await res.json()) as { now: string; changes: RemoteChanges };

    const local = snapshot().entities;
    const removed = pendingRemovals();
    for (const c of COLLECTIONS) {
      const list = changes[c];
      if (!list) continue;
      (changes as Record<string, unknown>)[c] = list.filter((r) => {
        const e = local[c].get(r.id);
        const what = takeRow(c, r, e, base.seen[c][r.id], removed.has(`${c}:${r.id}`));
        if (what === "resend") delete base.seen[c][r.id];
        if (what === "same" && e) base.seen[c][r.id] = seenOf(e);
        return what === "take";
      });
    }
    for (const r of changes.articles ?? []) {
      const before = base.seen.articles[r.id];
      const rev = revOf(r.data);
      // Replaced on another device: drop this copy so it is fetched fresh on open.
      if (!r.deleted && r.data && before && rev !== undefined && rev !== before[2]) void forgetDoc(r.id);
      if (r.deleted) void forgetCover(r.id);
    }
    if (COLLECTIONS.some((c) => (changes[c]?.length ?? 0) > 0)) useStore.getState().applyRemote(changes);

    // Record what was pulled as what the account has, read back through the same snapshot as a push.
    const { entities } = snapshot();
    for (const c of COLLECTIONS)
      for (const r of changes[c] ?? []) {
        const e = entities[c].get(r.id);
        if (r.deleted) delete base.seen[c][r.id];
        else if (e) base.seen[c][r.id] = seenOf(e);
      }
    base.since = now;
    await save();
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;
  const pushSoon = () => {
    if (timer) clearTimeout(timer);
    if (maxTimer) clearTimeout(maxTimer);
    timer = maxTimer = null;
    // Already waiting to try again: that round sends this too.
    if (!retry) void round("push");
  };
  const unsubscribe = useStore.subscribe((st, prev) => {
    if (!st.notesReady || !prev.notesReady) return;
    if (st.library === prev.library && st.highlights === prev.highlights && st.glosses === prev.glosses && st.briefs === prev.briefs && st.progress === prev.progress) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(pushSoon, 2000);
    // Reading aloud moves the place all the time: send it regularly rather than wait for a pause.
    maxTimer ??= setTimeout(pushSoon, 10_000);
  });

  look = (staleMs) => {
    if (document.visibilityState !== "hidden" && Date.now() - lastPull >= staleMs) void round("pull");
  };
  const onVisible = () => {
    if (document.visibilityState !== "hidden") return look?.(15_000);
    if (timer || maxTimer) pushSoon();
  };
  const onPageHide = () => void ((timer || maxTimer) && pushSoon());
  const onOnline = () => void round("pull");
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("online", onOnline);
  const ticker = setInterval(() => watchers && look?.(WATCH_MS - 1000), WATCH_MS);

  void round("pull");

  return {
    stop() {
      stopped = true;
      unsubscribe();
      for (const t of [timer, maxTimer, retry]) if (t) clearTimeout(t);
      clearInterval(ticker);
      look = null;
      useSync.setState({ phase: "off", at: null });
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("online", onOnline);
    },
  };
}

/** Fetch one text from the account and keep it on this device. Null when signed out or not there. */
export async function fetchText(id: string): Promise<Article | null> {
  try {
    const res = await api(`/api/articles/${encodeURIComponent(id)}`);
    if (!res.ok) return null;
    const doc = await unpack(((await res.json()) as { doc: Article | Packed }).doc);
    await saveDoc(doc);
    return doc;
  } catch {
    return null;
  }
}
