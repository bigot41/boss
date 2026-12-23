"use client";

/**
 * Confidence-gated hybrid formatting, in two steps so an import never waits on a model:
 *
 * 1. `formatNow`, at import: the rules' reading is the book. If this book's model answers are already cached
 *    they are applied at once; otherwise the ambiguous cases are kept on the book (`formatMeta.cases`) and
 *    `formatMeta.ai` is "pending".
 * 2. `finishFormatting`, in the background after the import or once the book is open: every batch of cases goes
 *    to OpenRouter free models two at a time, and the answers are applied to the saved book in place.
 *    Block ids stay as they are, so the reading place, highlights and notes stay put; only a block the model
 *    drops or joins to the one before moves its marks (re-anchored, as on Re-format).
 *
 * 3. `checkTypos`: scan errors and typos (lib/typo-check.ts). The whole book is read in a few big requests sent together, and what was found is read again in its sentence before anything changes.
 *
 *    With an own key and few requests a day (lib/allowance.ts) the light reading is used instead: only the rare words, then the doubtful ones in their sentences.
 *
 * 4. `checkContents`, after that, on the corrected text: the headings are read as a contents list, twice (lib/contents-check.ts). It has its
 *    own state, `formatMeta.contents` (like `formatMeta.typos` for step 3), so books from before it existed are checked once when they are next opened.
 *
 * `formatMeta.ai` is the state of step 2: "skipped" (nothing worth asking), "pending" (cases kept, not answered
 * yet), "done". A failed run leaves it "pending" with the answers it did get (`partial`), `attempts` and a
 * `retryAfter` backoff; after 4 failed runs only the manual "Finish AI formatting" button asks again.
 */

import { onSmall, spend, spent, take } from "./allowance";
import { api } from "./auth";
import { blockText, wordCount, type Article, type Block, type FormatMeta } from "./article";
import {
  applyHeadPatches,
  BIG_CHUNK,
  bindPatches,
  CONTENTS_VERSION,
  draftHeads,
  firstReading,
  movePoint,
  secondReading,
  tidyContents,
  type BoundPatch,
  type HeadDraft,
  type HeadPatch,
  type Move,
} from "./contents-check";
import { useOwnKey } from "./own-key";
import { quoteFor } from "./anchor";
import { createRemapContext, remapAnchor, remapProgress } from "./reanchor";
import { applyAdjudicationDecisions, type AdjudicationDecision, type AmbiguousCase } from "./smart-format";
import { loadDoc, loadFormatCache, notesReady, saveDoc, saveFormatCache, useStore } from "./store";
import {
  applyFixes,
  bindFixes,
  bindMarks,
  draftChecks,
  doubtful,
  draftPages,
  numeralFixes,
  rareWords,
  shiftOffset,
  spread,
  strayNames,
  stuckWords,
  TYPOS_VERSION,
  unique,
  type Edits,
  type Fix,
  type RawFix,
  type RawMend,
} from "./typo-check";

const FORMAT_VERSION = 2;
const BATCH_SIZE = 40;
/** Requests in flight at once: OpenRouter's free tier allows about 20 a minute. */
const AT_ONCE = 2;

/** Model answers for one book, by case id. */
type CachedFormatEntry = {
  version: number;
  decisions: AdjudicationDecision[];
};

function fnv1a(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/** The same book read the same way gets the same key, whatever its id. */
export function formatCacheKey(article: Pick<Article, "title" | "blocks">, cases: AmbiguousCase[]): string {
  const step = Math.max(1, Math.floor(article.blocks.length / 20));
  const sample = article.blocks
    .filter((_, i) => i < 12 || i % step === 0)
    .map((b) => `${b.type}:${blockText(b).slice(0, 60)}`)
    .join("|");
  const caseSig = cases.slice(0, 60).map((c) => `${c.id}:${c.candidateText.slice(0, 40)}`).join("|");
  return `v${FORMAT_VERSION}-${fnv1a(`${article.title}\n${article.blocks.length}\n${sample}\n${caseSig}`)}`;
}

/** Cases that point at blocks by position (smartFormatBlocks) are moved onto block ids, which survive edits. */
function byId(blocks: Block[], cases: AmbiguousCase[]): AmbiguousCase[] {
  return cases.flatMap((c) => {
    const id = c.blockId ?? (c.blockIndex !== undefined ? blocks[c.blockIndex]?.id : undefined);
    return id ? [{ ...c, blockId: id, blockIndex: undefined }] : [];
  });
}

/** Step 1, at import: never waits on the network. */
export async function formatNow(
  article: Article,
  opts: { cases: AmbiguousCase[]; overallConfidence: number; bypassCache?: boolean }
): Promise<Article> {
  const all = byId(article.blocks, opts.cases);
  const key = formatCacheKey(article, all);
  // The contents rules cost nothing, so the list is right before any model answers. What they settled is not asked.
  const tidy = tidyContents(article.blocks);
  const cases = all.filter((c) => !tidy.touched.has(c.blockId!));
  article = { ...article, blocks: tidy.blocks };
  const meta = (ai: FormatMeta["ai"], extra: Partial<FormatMeta> = {}): FormatMeta => ({
    version: FORMAT_VERSION,
    ai,
    requestsUsed: 0,
    overallConfidence: opts.overallConfidence,
    at: Date.now(),
    ...extra,
  });
  if (!cases.length) return { ...article, formatMeta: meta("skipped") };

  if (!opts.bypassCache) {
    const hit = await loadFormatCache<CachedFormatEntry>(key).catch(() => null);
    if (hit?.version === FORMAT_VERSION) {
      return { ...article, blocks: applyAdjudicationDecisions(article.blocks, cases, hit.decisions), formatMeta: meta("done", { key }) };
    }
  }
  return { ...article, formatMeta: meta("pending", { key, cases }) };
}

type Answer = {
  ok: boolean;
  /** 401/403: signed out or not the owner. Not a failure of the models, so it never schedules a backoff. */
  auth?: boolean;
  /** Upstream wait in ms (Retry-After), when the route passed one through. */
  retryAfterMs?: number;
  /** Not sent: an earlier call in this run already failed, so the rest were held back. */
  skipped?: boolean;
  decisions?: AdjudicationDecision[];
  patches?: HeadPatch[];
  fixes?: RawFix[];
  /** Which of the proposed fixes the second reading agrees with, by number. */
  accepted?: number[];
  /** The light reading: doubtful words, and what was printed at each marked one. */
  words?: string[];
  mends?: RawMend[];
};

// ---- Retry state (pure, tested in scripts/format-retry.test.mjs) ----

/** Failed runs after which the book stops trying by itself; the "Finish AI formatting" button still works. */
export const MAX_ATTEMPTS = 4;
/** Wait after the 1st, 2nd, 3rd, 4th failed run: 10 min, 1 h, 6 h, 24 h. */
export const BACKOFF_MS = [10 * 60_000, 60 * 60_000, 6 * 60 * 60_000, 24 * 60 * 60_000];

/** The wait after the `attempts`-th failed run (1-based). */
export const nextBackoffMs = (attempts: number) => BACKOFF_MS[Math.min(Math.max(attempts, 1), BACKOFF_MS.length) - 1];

/** A Retry-After header (seconds, or an HTTP date) as ms from `now`; undefined when absent or unusable. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  const v = value?.trim();
  if (!v) return undefined;
  if (/^\d+(\.\d+)?$/.test(v)) return Math.round(Number(v) * 1000);
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : Math.max(0, t - now);
}

type RetryState = Pick<FormatMeta, "attempts" | "retryAfter">;

/** Whether the automatic pass has used up its tries. */
export const gaveUp = (m: RetryState) => (m.attempts ?? 0) >= MAX_ATTEMPTS;

/** Whether opening the book should start the pass by itself: not given up, and not inside the backoff. */
export const dueForAuto = (m: RetryState, now = Date.now()) => !gaveUp(m) && now >= (m.retryAfter ?? 0);

/** Sorted case ids: the same batch has the same key whatever the order of the cases. */
export const batchKey = (batch: AmbiguousCase[]) =>
  batch.map((c) => c.id).sort().join("|");

/** The batches asked about, least sure cases first; messy books get a bigger budget. */
export function planBatches(cases: AmbiguousCase[], overallConfidence: number): AmbiguousCase[][] {
  const maxBatches = overallConfidence < 0.7 ? 7 : 4;
  const sorted = [...cases].sort((a, b) => a.confidence - b.confidence).slice(0, maxBatches * BATCH_SIZE);
  const out: AmbiguousCase[][] = [];
  for (let i = 0; i < sorted.length; i += BATCH_SIZE) out.push(sorted.slice(i, i + BATCH_SIZE));
  return out;
}

type PartialAnswers = NonNullable<FormatMeta["partial"]>;

/** The batches with no saved answer yet. */
export const missingBatches = (batches: AmbiguousCase[][], partial?: PartialAnswers) =>
  batches.filter((b) => !partial?.batches?.[batchKey(b)]);

/**
 * What a run leaves on the pending book. Answers are kept; only a real failure counts as an attempt and sets
 * `retryAfter` (the upstream Retry-After if longer than our own step). Auth answers (401/403) and held-back calls
 * change neither, so the book simply tries again when it is next opened.
 */
export function afterRun(
  meta: RetryState & { partial?: PartialAnswers },
  run: { answers: PartialAnswers; results: Pick<Answer, "ok" | "auth" | "skipped" | "retryAfterMs">[] },
  now = Date.now()
): { attempts: number; retryAfter?: number; partial: PartialAnswers; complete: boolean } {
  const partial: PartialAnswers = {
    batches: { ...meta.partial?.batches, ...run.answers.batches },
  };
  const failed = run.results.filter((r) => !r.ok && !r.auth && !r.skipped);
  const complete = run.results.every((r) => r.ok);
  if (!failed.length) return { attempts: meta.attempts ?? 0, retryAfter: meta.retryAfter, partial, complete };
  const attempts = (meta.attempts ?? 0) + 1;
  const upstream = Math.max(0, ...failed.map((r) => r.retryAfterMs ?? 0));
  return { attempts, retryAfter: now + Math.max(upstream, nextBackoffMs(attempts)), partial, complete: false };
}

async function ask(payload: Record<string, unknown>): Promise<Answer> {
  // Today's share of the reader's own key is used up: the book goes on when it is next opened, and no try is lost.
  if (!(await take())) return { ok: false, skipped: true };
  try {
    const res = await api("/api/format-adjudicate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const j = (await res.json().catch(() => ({}))) as Answer & { unavailable?: boolean; code?: string; upstreamCalls?: number };
    spend(Math.max(0, (j.upstreamCalls ?? 1) - 1));
    if (j.code === "daily" && useOwnKey.getState().key) {
      spent();
      return { ok: false, skipped: true };
    }
    if (res.status === 401 || res.status === 403) return { ok: false, auth: true };
    if (!res.ok || j.unavailable) return { ok: false, retryAfterMs: parseRetryAfter(res.headers.get("Retry-After")) };
    return { ok: true, decisions: j.decisions ?? [], patches: j.patches ?? [], fixes: j.fixes ?? [], accepted: j.accepted ?? [], words: j.words ?? [], mends: j.mends ?? [] };
  } catch {
    return { ok: false };
  }
}

/** Runs `jobs` with at most `n` in flight. */
async function pool<T>(jobs: (() => Promise<T>)[], n: number): Promise<T[]> {
  const out: T[] = new Array(jobs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, jobs.length) }, async () => {
      while (next < jobs.length) {
        const i = next++;
        out[i] = await jobs[i]();
      }
    })
  );
  return out;
}

/** Sends the requests two at a time. The first failure holds back those not yet sent: they would only waste free quota. */
function askAll(jobs: (() => Promise<Answer>)[]): Promise<Answer[]> {
  let halt = false;
  return pool(
    jobs.map((run) => async (): Promise<Answer> => {
      if (halt) return { ok: false, skipped: true };
      const a = await run();
      if (!a.ok) halt = true;
      return a;
    }),
    AT_ONCE
  );
}

const running = new Set<string>();

/** Writes the retry state onto the saved book, starting from its latest copy (no rev bump: it is not text). */
async function saveRetryState(id: string, patch: Partial<FormatMeta>) {
  const latest = await loadDoc(id);
  if (!latest?.formatMeta || latest.formatMeta.ai !== "pending") return;
  await saveDoc({ ...latest, formatMeta: { ...latest.formatMeta, ...patch } });
}

/**
 * Step 2, in the background: asks the models about a pending book and patches the saved copy.
 * Answers are kept per batch, so a retry sends only what is missing; the decisions are applied once all are in.
 * Before `retryAfter`, or after MAX_ATTEMPTS failed runs, nothing is sent unless `opts.manual` (the button).
 * Resolves to the patched book, or null when there was nothing to do or the models could not (fully) answer.
 */
export async function finishFormatting(id: string, opts: { manual?: boolean } = {}): Promise<Article | null> {
  if (running.has(id)) return null;
  running.add(id);
  try {
    const doc = await loadDoc(id);
    const meta = doc?.formatMeta;
    if (!doc || meta?.ai !== "pending" || !meta.cases) return null;
    if (!opts.manual && !dueForAuto(meta)) return null;
    const cases = meta.cases;

    const batches = planBatches(cases, (await onSmall()) ? 1 : meta.overallConfidence);
    const todo = missingBatches(batches, meta.partial);

    const results = await askAll(todo.map((batch) => () => ask({ mode: "adjudicate", bookTitle: doc.title, author: doc.author, cases: batch })));

    const answers: PartialAnswers = { batches: {} };
    todo.forEach((batch, i) => {
      if (results[i].ok) answers.batches[batchKey(batch)] = results[i].decisions ?? [];
    });
    const out = afterRun(meta, { answers, results });
    if (!out.complete) {
      await saveRetryState(id, { attempts: out.attempts, retryAfter: out.retryAfter, partial: out.partial }).catch(() => {});
      console.info(`[gloss:format] "${doc.title}" ai=pending attempts=${out.attempts} kept=${Object.keys(out.partial.batches).length}/${batches.length} batches (tries again ${out.retryAfter && out.retryAfter > Date.now() ? "later" : "next opening"})`);
      return null;
    }

    const entry: CachedFormatEntry = {
      version: FORMAT_VERSION,
      decisions: batches.flatMap((b) => out.partial.batches[batchKey(b)] ?? []),
    };
    if (meta.key) void saveFormatCache(meta.key, entry).catch(() => {});
    const requestsUsed = (meta.requestsUsed ?? 0) + todo.length;

    // The book may have changed while the models answered (a structure edit, a re-import): start from the latest.
    const latest = (await loadDoc(id)) ?? doc;
    if (latest.formatMeta?.ai !== "pending") return null;
    const next: Article = {
      ...latest,
      blocks: applyAdjudicationDecisions(latest.blocks, cases, entry.decisions),
      formatMeta: { ...latest.formatMeta, ai: "done", cases: undefined, partial: undefined, attempts: undefined, retryAfter: undefined, requestsUsed, at: Date.now() },
    };
    await notesReady();
    const st = useStore.getState();
    if (!(await st.updateText(next, wordCount(next)))) return null;
    reanchorMarks(latest, next);
    console.info(`[gloss:format] "${doc.title}" ai=done requests=${requestsUsed} decisions=${entry.decisions.length}`);
    window.dispatchEvent(new CustomEvent<Article>("gloss:text-replaced", { detail: next }));
    return next;
  } finally {
    running.delete(id);
  }
}

/** Marks in a block the model dropped or joined to the one before move to where that text is now. */
function reanchorMarks(old: Article, next: Article) {
  const ids = new Set(next.blocks.map((b) => b.id));
  if (old.blocks.every((b) => ids.has(b.id))) return;
  const ctx = createRemapContext(old, next);
  const st = useStore.getState();
  const p = st.progress[old.id];
  if (p && !ids.has(p.block)) st.setProgress(old.id, remapProgress(p, ctx));
  for (const h of st.highlights[old.id] ?? []) {
    if (ids.has(h.anchor.start.b) && ids.has(h.anchor.end.b)) continue;
    const a = remapAnchor(h.anchor, ctx);
    if (a) st.updateHighlight(old.id, h.id, { anchor: a });
  }
  for (const g of st.glosses[old.id] ?? []) {
    if (!g.anchor || (ids.has(g.anchor.start.b) && ids.has(g.anchor.end.b))) continue;
    const a = remapAnchor(g.anchor, ctx);
    if (a) st.updateGloss(old.id, g.id, (x) => ({ ...x, anchor: a }));
  }
}

// ---- Scan errors and typos ----

/** Whether this book's text still has to be read for errors: uploaded books only, once their uncertain calls are settled. */
export function typosDue(a: Pick<Article, "origin" | "importState" | "formatMeta">): boolean {
  const m = a.formatMeta;
  if (a.origin !== "file" || a.importState) return false;
  if (m?.ai === "pending" && !gaveUp(m)) return false;
  return m?.typos?.v !== TYPOS_VERSION || !m.typos.done;
}

/** Requests started in any one minute: the free tier takes 20, and a question about the book must still get through. */
const PER_MINUTE = 18;
/** Tries for one request before the run stops and leaves the rest for later. */
const TYPO_TRIES = 5;
/** A bad scan, from the places found in it: more than one in about 40,000 characters. Those hide more, so they are read twice. */
const messy = (places: number, a: Article) => places > Math.max(5, a.blocks.reduce((n, b) => n + blockText(b).length, 0) / 40_000);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Tells the open book what is being done to it. An empty label means it is over. */
const say = (id: string, label: string) => window.dispatchEvent(new CustomEvent("gloss:polishing", { detail: { id, label } }));

/** A book deleted while it was being read must not be saved again. */
const onShelf = (id: string) => useStore.getState().library.some((x) => x.id === id);

const started: number[] = [];
/** Waits for a free place in the last minute's requests. */
async function turn() {
  for (;;) {
    const now = Date.now();
    while (started.length && started[0] <= now - 60_000) started.shift();
    if (started.length < PER_MINUTE) return void started.push(now);
    await sleep(started[0] + 60_000 - now + 50);
  }
}

/** Asks everything at once, as far as the free tier allows. Answers are kept on this device, so a later run goes on from here. */
async function askMany(id: string, payloads: Record<string, unknown>[], onDone: (n: number) => void): Promise<{ answers: Answer[]; failed?: Answer; sent: number }> {
  let sent = 0;
  let done = 0;
  let failed: Answer | undefined;
  const over = () => {
    if (!onShelf(id)) failed ??= { ok: false, skipped: true };
    return Boolean(failed);
  };
  const answers = await pool(
    payloads.map((payload) => async (): Promise<Answer> => {
      const key = `t${TYPOS_VERSION}-${fnv1a(JSON.stringify(payload))}`;
      let a = await loadFormatCache<Answer>(key).catch(() => null);
      for (let tries = 1; !a; tries++) {
        // Looked at before the wait too: a run that is over must not use up the minute's places.
        if (over()) return failed!;
        await turn();
        if (over()) return failed!;
        sent++;
        const got = await ask(payload);
        if (got.ok) {
          a = { ok: true, fixes: got.fixes, accepted: got.accepted, words: got.words, mends: got.mends };
          void saveFormatCache(key, a).catch(() => {});
        } else if (got.auth || got.skipped || tries >= (useOwnKey.getState().key ? 2 : TYPO_TRIES) || (got.retryAfterMs ?? 0) > 120_000) return (failed ??= got);
        else await sleep(Math.max(got.retryAfterMs ?? 0, 5000 * tries));
      }
      onDone(++done);
      return a;
    }),
    PER_MINUTE
  );
  return { answers, failed, sent };
}

/** Saves the corrected text, and keeps the reading place and marks on their words. */
async function saveTypos(latest: Article, next: Article, edits: Edits): Promise<boolean> {
  await notesReady();
  if (!(await useStore.getState().updateText(next, wordCount(next)))) return false;
  const st = useStore.getState();
  const p = st.progress[latest.id];
  if (p?.off && edits.has(p.block)) st.setProgress(latest.id, { ...p, off: shiftOffset(p.off, edits.get(p.block)) });
  const texts = new Map(next.blocks.map((b) => [b.id, blockText(b)]));
  const order = new Map(next.blocks.map((b, i) => [b.id, i]));
  type Mark = { start: { b: string; o: number }; end: { b: string; o: number }; quote: string };
  const hit = (a: Mark) => {
    const from = order.get(a.start.b);
    const to = order.get(a.end.b);
    if (from === undefined || to === undefined) return false;
    return next.blocks.slice(from, to + 1).some((b) => edits.has(b.id));
  };
  const move = <A extends Mark>(a: A): A => {
    const start = { b: a.start.b, o: shiftOffset(a.start.o, edits.get(a.start.b)) };
    const end = { b: a.end.b, o: shiftOffset(a.end.o, edits.get(a.end.b), "end") };
    return { ...a, start, end, quote: quoteFor({ start, end }, texts, order).trim() || a.quote };
  };
  for (const h of st.highlights[latest.id] ?? []) if (hit(h.anchor)) st.updateHighlight(latest.id, h.id, { anchor: move(h.anchor) });
  for (const g of st.glosses[latest.id] ?? []) if (g.anchor && hit(g.anchor)) st.updateGloss(latest.id, g.id, (x) => ({ ...x, anchor: x.anchor && move(x.anchor) }));
  window.dispatchEvent(new CustomEvent<Article>("gloss:text-replaced", { detail: next }));
  return true;
}

/** The light reading's findings go to the last check in this many requests at most. */
const LIGHT_CHECKS = 2;

/** The light reading's findings, in at most 6 requests. */
async function lightReading(doc: Article, onDone: (part: number) => void): Promise<{ found: Fix[]; failed?: Answer; sent: number }> {
  const about = { bookTitle: doc.title, author: doc.author };
  const lists = rareWords(doc.blocks);
  const first = await askMany(doc.id, lists.map((words) => ({ mode: "typo-words", ...about, words })), (n) => onDone(n / lists.length / 2));
  if (first.failed) return { found: [], failed: first.failed, sent: first.sent };
  const groups = doubtful(doc.blocks, first.answers.flatMap((a) => a.words ?? []));
  const second = await askMany(doc.id, groups.map((g) => ({ mode: "typo-marks", ...about, marks: g.map((m) => m.text) })), (n) => onDone(0.5 + n / groups.length / 2));
  return { found: groups.flatMap((g, i) => bindMarks(doc.blocks, g, second.answers[i]?.mends ?? [])), failed: second.failed, sent: first.sent + second.sent };
}

/** Step 3: reads the whole book for errors, a second time if it turned out to be a bad scan. */
export async function checkTypos(id: string, opts: { manual?: boolean } = {}): Promise<void> {
  if (running.has(id)) return;
  running.add(id);
  try {
    for (;;) {
      const doc = await loadDoc(id);
      if (!doc || !typosDue(doc)) return;
      const state: NonNullable<FormatMeta["typos"]> = doc.formatMeta?.typos?.v === TYPOS_VERSION ? doc.formatMeta.typos : { v: TYPOS_VERSION };
      if (!opts.manual && !dueForAuto(state)) return;
      const read = state.read ?? 0;

      const about = { bookTitle: doc.title, author: doc.author };
      const light = await onSmall();
      const pages = light ? [] : draftPages(doc.blocks);
      const label = (n: number) => `${read ? "Second look for" : "Fixing"} scan errors and typos, ${Math.round((n / (light ? 1 : Math.max(1, pages.length))) * 100)}%…`;
      say(id, label(0));
      const quick = light ? await lightReading(doc, (n) => say(id, label(n))) : null;
      const first = quick ?? (await askMany(id, pages.map((p) => ({ mode: "typos", ...about, texts: p.map((x) => x.text) })), (n) => say(id, label(n))));
      let failed = first.failed;
      let requests = first.sent;
      let fixes: Fix[] = [];
      if (!failed) {
        // Our own guesses are asked about once: refused in the first round, they would only get a second chance to be wrong.
        const found = "found" in first ? first.found : pages.flatMap((p, i) => bindFixes(p, first.answers[i].fixes ?? []));
        const guesses = read || light ? [] : [...stuckWords(doc.blocks), ...(messy(found.length, doc) ? strayNames(doc.blocks) : [])];
        const proposed = [...found, ...guesses];
        const all = draftChecks(doc.blocks, proposed);
        const checks = light ? all.slice(0, LIGHT_CHECKS) : all;
        const second = await askMany(id, checks.map((c) => ({ mode: "typo-checks", ...about, checks: c.checks })), () => {});
        failed = second.failed;
        requests += second.sent;
        const agreed = checks.flatMap((c, i) => c.fixes.filter((_, k) => second.answers[i]?.accepted?.includes(k)));
        if (!failed) fixes = unique([...numeralFixes(doc.blocks), ...spread(doc.blocks, agreed)]);
      }

      // The book may have changed while the models read: a fix goes in only where its word still stands.
      const latest = await loadDoc(id);
      if (!latest || latest.importState || !onShelf(id)) return;
      const out = applyFixes(latest.blocks, fixes);
      const changed = [...out.edits.values()].reduce((n, e) => n + e.length, 0);
      const { complete: _, partial: __, ...retry } = failed ? afterRun(state, { answers: { batches: {} }, results: [failed] }) : { complete: true, partial: undefined };
      const again = !failed && !read && !light && messy(changed, latest);
      const base = latest.formatMeta ?? { version: 0, requestsUsed: 0, overallConfidence: 1, at: 0 };
      const headingFixed = out.blocks.some((b) => (b.type === "h2" || b.type === "h3") && out.edits.has(b.id));
      const next: Article = {
        ...latest,
        blocks: out.blocks,
        formatMeta: {
          ...base,
          typos: failed ? { ...state, ...retry } : { v: TYPOS_VERSION, read: read + 1, fixed: (state.fixed ?? 0) + changed, ...(again ? {} : { done: true }) },
          // A list already checked is checked again when its titles changed.
          ...(headingFixed ? { contents: undefined } : {}),
          requestsUsed: (base.requestsUsed ?? 0) + requests,
          at: Date.now(),
        },
      };
      if (changed) {
        if (!(await saveTypos(latest, next, out.edits))) return;
      } else if (failed || again) await saveDoc(next);
      // Nothing to correct, but saved as a change all the same: the account's other devices need not read it again.
      else await useStore.getState().updateText(next, wordCount(next));
      console.info(`[gloss:typos] "${latest.title}" reading=${read + 1} pages=${pages.length} fixed=${changed} requests=${requests}${failed ? " (goes on later)" : ""}`);
      if (!again) return;
    }
  } finally {
    say(id, "");
    running.delete(id);
  }
}

// ---- The contents check ----

/** Whether this book's contents still have to be checked: uploaded books only, once their uncertain calls are settled. */
export function contentsDue(a: Pick<Article, "origin" | "importState" | "formatMeta">): boolean {
  const m = a.formatMeta;
  if (a.origin !== "file" || a.importState) return false;
  if (m?.ai === "pending" && !gaveUp(m)) return false;
  // The list is made from the corrected text, but does not wait for days when the models are out.
  if (typosDue(a) && !(m?.typos?.v === TYPOS_VERSION && m.typos.attempts)) return false;
  return m?.contents?.v !== CONTENTS_VERSION || !m.contents.done;
}

/**
 * One request of headings. Answers are kept on this device by what was asked, so a retry or a re-import repeats none.
 * The two readings are kept apart: a second one that replayed the first would agree with every mistake in it.
 */
async function askHeads(doc: Article, heads: HeadDraft[], reading: 1 | 2): Promise<Answer> {
  const payload = { mode: "contents", bookTitle: doc.title, author: doc.author, heads: heads.map(({ id: _, ...h }) => h) };
  const key = `c${CONTENTS_VERSION}.${reading}-${fnv1a(JSON.stringify(payload))}`;
  const hit = await loadFormatCache<HeadPatch[]>(key).catch(() => null);
  if (hit) return { ok: true, patches: hit };
  const a = await ask(payload);
  if (a.ok) void saveFormatCache(key, a.patches ?? []).catch(() => {});
  return a;
}

/** Saves the book with changed headings, and moves the reading place and marks with their text. */
async function saveContents(latest: Article, next: Article, moves: Move[]): Promise<boolean> {
  await notesReady();
  if (!(await useStore.getState().updateText(next, wordCount(next)))) return false;
  if (moves.length) {
    // Read after the save: a page turned or a line marked meanwhile must be moved too, not put back.
    const st = useStore.getState();
    const from = new Set(moves.map((m) => m.from));
    const p = st.progress[latest.id];
    if (p && from.has(p.block)) {
      const to = movePoint({ b: p.block, o: p.off ?? 0 }, moves);
      st.setProgress(latest.id, { ...p, block: to.b, ...(p.off !== undefined ? { off: to.o } : {}) });
    }
    const move = <A extends { start: { b: string; o: number }; end: { b: string; o: number } }>(a: A): A => ({
      ...a,
      start: movePoint(a.start, moves),
      end: movePoint(a.end, moves, "end"),
    });
    for (const h of st.highlights[latest.id] ?? []) {
      if (from.has(h.anchor.start.b) || from.has(h.anchor.end.b)) st.updateHighlight(latest.id, h.id, { anchor: move(h.anchor) });
    }
    for (const g of st.glosses[latest.id] ?? []) {
      const a = g.anchor;
      if (a && (from.has(a.start.b) || from.has(a.end.b))) st.updateGloss(latest.id, g.id, (x) => ({ ...x, anchor: x.anchor && move(x.anchor) }));
    }
  }
  window.dispatchEvent(new CustomEvent<Article>("gloss:text-replaced", { detail: next }));
  return true;
}

/**
 * Step 3: the rules first (no network, so they apply even when the models are out), then the models read the list
 * and, if they found anything, read the corrected list once more. Retries and backoff work as in step 2.
 */
export async function checkContents(id: string, opts: { manual?: boolean } = {}): Promise<void> {
  if (running.has(id)) return;
  running.add(id);
  try {
    let doc = await loadDoc(id);
    if (!doc || !contentsDue(doc)) return;
    const tidy = tidyContents(doc.blocks);
    if (tidy.touched.size) {
      const next = { ...doc, blocks: tidy.blocks };
      if (!(await saveContents(doc, next, tidy.moves))) return;
      doc = next;
    }

    const state = doc.formatMeta?.contents?.v === CONTENTS_VERSION ? doc.formatMeta.contents : { v: CONTENTS_VERSION };
    if (!opts.manual && !dueForAuto(state)) return;

    // Each reading's fixes, in order. A failed second reading keeps the first one's, and both are asked again later.
    const readings: BoundPatch[][] = [];
    let requests = 0;
    let failed: ReturnType<typeof afterRun> | undefined;
    const chunk = (await onSmall()) ? BIG_CHUNK : undefined;
    const read = async (reading: 1 | 2, blocks: Block[], groups?: string[][]) => {
      const drafts = draftHeads(blocks, groups, chunk);
      const results = await askAll(drafts.map((heads) => () => askHeads(doc!, heads, reading)));
      requests += results.filter((r) => !r.skipped).length;
      if (results.some((r) => !r.ok)) failed = afterRun(state, { answers: { batches: {} }, results });
      return { groups: drafts.map((g) => g.map((h) => h.id)), patches: failed ? [] : drafts.flatMap((heads, k) => bindPatches(heads, results[k].patches ?? [])) };
    };
    const first = await read(1, doc.blocks);
    if (first.patches.length) {
      readings.push(firstReading(first.patches));
      const second = await read(2, applyHeadPatches(doc.blocks, readings[0]).blocks, first.groups);
      readings.push(secondReading(first.patches, second.patches));
    }

    // The book may have changed while the models answered: the answers go onto the latest copy.
    const latest = await loadDoc(id);
    if (!latest || latest.importState || !onShelf(id)) return;
    const meta: FormatMeta = {
      ...(latest.formatMeta ?? { version: 0, requestsUsed: 0, overallConfidence: 1, at: 0 }),
      contents: { v: CONTENTS_VERSION, ...(failed ? { attempts: failed.attempts, retryAfter: failed.retryAfter } : { done: true }) },
      at: Date.now(),
    };
    meta.requestsUsed = (meta.requestsUsed ?? 0) + requests;
    const moves: Move[] = [];
    let changed = 0;
    let to = latest.blocks;
    for (const patches of readings) {
      const out = applyHeadPatches(to, patches);
      moves.push(...out.moves);
      changed += out.touched.size;
      to = out.blocks;
    }
    const next: Article = { ...latest, blocks: to, formatMeta: meta };
    if (changed) await saveContents(latest, next, moves);
    else await saveDoc(next);
    console.info(`[gloss:contents] "${latest.title}" readings=${readings.length || 1} rules=${tidy.touched.size} models=${changed} requests=${requests}${failed ? " (tries again later)" : ""}`);
  } finally {
    running.delete(id);
  }
}

/** Everything a book still needs from the models, in order. */
export async function polishBook(id: string, opts: { manual?: boolean } = {}): Promise<void> {
  await finishFormatting(id, opts);
  await checkTypos(id, opts);
  await checkContents(id, opts);
}
