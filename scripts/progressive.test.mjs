// Run: node --test "scripts/*.test.mjs"   (Node 22.18+ reads the .ts module directly.)
import test from "node:test";
import assert from "node:assert/strict";
import {
  CHUNK, PHASE1_PAGES, PROGRESSIVE_MIN_PAGES, advance, chunksOf, failed, idsKept, isLoadingMore, isPartial, matchInOrder, partial, partialPct,
  phase1Pages, reconcile, retry, schedule, sharedPrefix, useProgressive,
} from "../lib/progressive.ts";

const pagesIn = (windows) => windows.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i));
const upTo = (n) => Array.from({ length: n }, (_, i) => i + 1);

test("every page is read exactly once, in the 25-page windows, whatever the length", () => {
  for (const pages of [1, 25, 26, 70, 71, 245, 1197, 2000]) {
    const { order } = schedule(pages);
    assert.deepEqual(pagesIn(order), upTo(pages), `${pages} pages`);
    assert.deepEqual(order, chunksOf(pages));
    assert.ok(order.every(([a, b]) => b - a + 1 <= CHUNK));
  }
});

test("the windows holding pages 1-35 come first, so a pool taking them in order finishes them first", () => {
  const { first, rest, order } = schedule(1197);
  assert.deepEqual(first, [[1, 25], [26, 50]]);
  assert.deepEqual(order.slice(0, first.length), first);
  assert.ok(pagesIn(first).includes(PHASE1_PAGES) && pagesIn(first).length >= PHASE1_PAGES);
  assert.ok(rest.every(([a]) => a > PHASE1_PAGES));
  assert.deepEqual([...pagesIn(first), ...pagesIn(rest)], upTo(1197));
  // a pool of 3 workers takes the first three windows at once: both phase-1 windows start before any other
  assert.deepEqual(order.slice(0, 3).slice(0, 2), first);
});

test("a short book has fewer phase-1 pages and no rest", () => {
  assert.equal(phase1Pages(20), 20);
  assert.equal(phase1Pages(1197), PHASE1_PAGES);
  assert.deepEqual(schedule(30).rest, []);
});

test("only PDFs over 70 pages, and only when asked, are imported in two phases", () => {
  assert.equal(useProgressive(PROGRESSIVE_MIN_PAGES, true), false);
  assert.equal(useProgressive(PROGRESSIVE_MIN_PAGES + 1, true), true);
  assert.equal(useProgressive(500, false), false);
  assert.equal(useProgressive(500, undefined), false);
});

test("importState: partial -> advance -> failed -> retry -> complete (absent)", () => {
  let s = partial(35, 245);
  assert.deepEqual(s, { kind: "partial", pagesRead: 35, totalPages: 245 });
  assert.equal(isPartial({ importState: s }), true);
  assert.equal(isLoadingMore({ importState: s }), true);
  s = advance(s, 100);
  assert.equal(s.pagesRead, 100);
  assert.equal(advance(s, 50).pagesRead, 100, "never goes back");
  assert.equal(advance(s, 999).pagesRead, 245, "never past the total");
  const bad = failed(s, "x");
  assert.equal(bad.error, "x");
  assert.equal(isPartial({ importState: bad }), true);
  assert.equal(isLoadingMore({ importState: bad }), false, "read-aloud stops waiting once it has failed");
  assert.deepEqual(retry(bad), { kind: "partial", pagesRead: 100, totalPages: 245 });
  // complete: no importState
  assert.equal(isPartial({}), false);
  assert.equal(isPartial(undefined), false);
  assert.equal(isLoadingMore({}), false);
});

test("a partial book is never read to 100%", () => {
  const s = partial(35, 245);
  assert.ok(partialPct(1, s) < 0.97);
  assert.ok(Math.abs(partialPct(0.5, s) - 0.5 * (35 / 245)) < 1e-9);
  assert.equal(partialPct(1, undefined), 1, "a complete book is unchanged");
  assert.ok(partialPct(1, partial(244, 245)) <= 0.97);
});

// ---- block ids ----
const blk = (id, type, text) => ({ id, type, text });
const number = (rows) => rows.map(([t, x], i) => blk(`b${i + 1}`, t, x));

test("an equal prefix keeps its ids; past the first change the final book numbers on its own", () => {
  const prev = number([["h2", "One"], ["p", "A"], ["p", "B long paragraph start"], ["p", "C"], ["p", "D"]]);
  // the final book splits block 3 in two (another paragraph break decision), then goes on
  const next = number([["h2", "One"], ["p", "A"], ["p", "B long"], ["p", "paragraph start"], ["p", "C"], ["p", "D"], ["p", "E"]]);
  assert.equal(sharedPrefix(prev, next), 2);
  assert.deepEqual(idsKept(prev, next), { prefix: 2, keptIds: 2 });
  assert.equal(new Set(next.map((b) => b.id)).size, next.length, "no id collisions");
  // matched in order: One, A, C, D survive; B was split
  assert.equal(matchInOrder(prev, next), 4);
  // the changed block's id now names different text: nothing keeps b3 for the old words
  assert.notEqual(next[2].text, prev[2].text);
});

test("identical books keep every id; an empty side keeps none", () => {
  const prev = number([["p", "A"], ["p", "B"]]);
  assert.deepEqual(idsKept(prev, number([["p", "A"], ["p", "B"], ["p", "C"]])), { prefix: 2, keptIds: 2 });
  assert.deepEqual(idsKept([], prev), { prefix: 0, keptIds: 0 });
  assert.equal(matchInOrder(prev, []), 0);
});

// ---- read-aloud across the swap ----
const clip = (key, block, off = 0, text = key) => ({ key, block, off, text, voice: { id: "v" } });

test("replan: clips after the playing one are replaced from the first whose words changed", () => {
  const items = [clip("a", "b1"), clip("b", "b2"), clip("c", "b3"), clip("d-short", "b4")];
  const next = [clip("a", "b1"), clip("b", "b2"), clip("c", "b3"), clip("d-long", "b4"), clip("e", "b5")];
  const r = reconcile(items, 1, next, 2);
  assert.deepEqual(r, { j: 1, diverge: 3, ok: true });
  assert.equal(next.slice(r.j + r.diverge - 1).map((c) => c.key).join(), "d-long,e");
});

test("replan: a change inside what the track already holds is not swapped in place", () => {
  const items = [clip("a", "b1"), clip("b", "b2"), clip("c", "b3")];
  const next = [clip("a", "b1"), clip("b2", "b2"), clip("c", "b3")];
  assert.equal(reconcile(items, 0, next, 2).ok, false);
  assert.equal(reconcile(items, 0, next, 1).ok, true);
});

test("replan: the playing clip gone means start again from its sentence; a clip started part-way in still lines up", () => {
  const items = [clip("x", "b9"), clip("y", "b10")];
  assert.equal(reconcile(items, 0, [clip("a", "b1")], 1).ok, false);
  const full = "First sentence of the clip. Second sentence of the clip is long enough.";
  const cut = { ...clip("cut", "b2", 28, "Second sentence of the clip is long enough.") };
  const r = reconcile([cut, clip("n", "b3")], 0, [clip("whole", "b2", 0, full), clip("n", "b3")], 1);
  assert.deepEqual(r, { j: 0, diverge: 2, ok: true });
});

test("replan: unchanged text swaps nothing", () => {
  const items = [clip("a", "b1"), clip("b", "b2")];
  assert.deepEqual(reconcile(items, 0, [clip("a", "b1"), clip("b", "b2")], 1), { j: 0, diverge: 2, ok: true });
});

// ---- when a progressive import must fall back to one pass ----
import { wouldOcr } from "../lib/progressive.ts";

test("an image-only cover or plate in a long book does not stop a progressive import; scans that one pass would send to vision do", () => {
  // the four test books: one or two image-only pages in the first 35
  assert.equal(wouldOcr(245, 2), false, "Nomad p2-3");
  assert.equal(wouldOcr(1197, 1), false, "Monte Cristo p1");
  assert.equal(wouldOcr(600, 1), false, "Foundation p8");
  assert.equal(wouldOcr(1929, 1), false, "Big p1");
  assert.equal(wouldOcr(100, 0), false, "nothing unreadable");
  // a mostly-scanned book is read by vision in one pass, so it is not opened early
  assert.equal(wouldOcr(245, 130), true);
  assert.equal(wouldOcr(245, 122), false, "exactly half or less is not mostly scanned");
  // short books: up to 8 scans out of at most 30 pages
  assert.equal(wouldOcr(30, 8), true);
  assert.equal(wouldOcr(30, 9), false);
  assert.equal(wouldOcr(31, 5), false);
});
