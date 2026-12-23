// Run: node --test "scripts/*.test.mjs"   (Node 22.18+ reads the .ts module directly.)
import test from "node:test";
import assert from "node:assert/strict";
import { indexAtY, isBlank, windowAround, windowForNewLength } from "../components/reader/window.ts";

test("indexAtY finds the block under a height, deep in a long book", () => {
  const n = 16450;
  const offsets = new Float64Array(n + 1);
  for (let i = 0; i <= n; i++) offsets[i] = i * 190;
  assert.equal(indexAtY(offsets, n, 0), 0);
  assert.equal(indexAtY(offsets, n, 13606 * 190 + 5), 13606);
  assert.equal(indexAtY(offsets, n, 1e12), n - 1);
});

test("windowAround keeps the block in the window and the window inside the text", () => {
  assert.deepEqual(windowAround(13606, 16450), { start: 13566, end: 13666 });
  assert.deepEqual(windowAround(3, 16450), { start: 0, end: 100 });
  assert.deepEqual(windowAround(16449, 16450), { start: 16350, end: 16450 });
  assert.deepEqual(windowAround(5, 60), { start: 0, end: 60 });
  assert.deepEqual(windowAround(0, 0), { start: 0, end: 0 });
});

// The bug: a page of the same book read again (one block more or less) sent the window back to
// paragraph 1 while the page stayed scrolled to paragraph 13,000: nothing but spacer on screen.
test("a new block count for the same text keeps the reader's place", () => {
  const w = { start: 13566, end: 13666 };
  assert.deepEqual(windowForNewLength(w, 13606, 16451, true), w);
  assert.deepEqual(windowForNewLength(w, 13606, 16449, true), w);
  // Shorter text that the window now runs past: re-centred on the reader, not reset to the top.
  assert.deepEqual(windowForNewLength({ start: 16400, end: 16500 }, 16420, 16410, true), { start: 16310, end: 16410 });
  assert.deepEqual(windowForNewLength(w, 13606, 200, false), { start: 0, end: 200 });
});

test("isBlank: screen over the text with no paragraph on it", () => {
  const view = { top: 0, bottom: 915 };
  const text = { top: -2_500_000, bottom: 600_000 };
  // Paragraphs mounted far below (the voice moved the window on while the screen was locked).
  assert.equal(isBlank(view, text, { top: 75_000, bottom: 89_000 }), true);
  // Mounted far above.
  assert.equal(isBlank(view, text, { top: -30_000, bottom: -16_000 }), true);
  // Nothing mounted at all.
  assert.equal(isBlank(view, text, null), true);
  // Text on screen.
  assert.equal(isBlank(view, text, { top: -6_000, bottom: 7_000 }), false);
  // Only a sliver under the top bar does not count as text on screen.
  assert.equal(isBlank(view, text, { top: -9_000, bottom: 20 }), true);
  // Looking at the title, or the notes after the text: not blank.
  assert.equal(isBlank(view, { top: 900, bottom: 3_000_000 }, null), false);
  assert.equal(isBlank(view, { top: -3_000_000, bottom: 10 }, null), false);
});

test("liftFor keeps the page short deep in a book and moves rarely", async () => {
  const { liftFor, TOP_MAX, TOP_MID, TOP_MIN } = await import("../components/reader/window.ts");
  // Near the start nothing is left out.
  assert.equal(liftFor(0, 120_000), 0);
  assert.equal(liftFor(0, TOP_MAX), 0);
  // Deep in (2.9M px, where the Galaxy drew nothing): the spacer above re-centres on TOP_MID.
  const deep = liftFor(0, 2_900_000);
  assert.equal(2_900_000 - deep, TOP_MID);
  // Reading on a little: the lift stays put (no scroll correction on every window shift).
  assert.equal(liftFor(deep, 2_900_000 + 150_000), deep);
  // Far enough on, or back up near the top of the spacer: it re-bases again.
  assert.equal(2_900_000 + 250_000 - liftFor(deep, 2_900_000 + 250_000), TOP_MID);
  assert.equal(liftFor(deep, deep + TOP_MIN - 1), Math.max(0, deep + TOP_MIN - 1 - TOP_MID));
  // Back at the start of the text: nothing left out.
  assert.equal(liftFor(deep, 10_000), 0);
});
