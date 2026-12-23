import assert from "node:assert/strict";
import path from "node:path";
import { registerHooks } from "node:module";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (e) {
      if (/^\.\.?\//.test(spec) && !path.extname(spec)) return next(spec + ".ts", ctx);
      throw e;
    }
  },
});

const {
  BACKOFF_MS, MAX_ATTEMPTS, afterRun, batchKey, dueForAuto, gaveUp, missingBatches, nextBackoffMs, parseRetryAfter, planBatches,
} = await import(pathToFileURL(path.join(root, "lib/format-hybrid.ts")).href);

const mk = (n, confidence = 0.5) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, confidence: confidence + i / 1000 }));
const ok = (decisions = []) => ({ ok: true, decisions });
const NOW = 1_000_000;

test("batch key ignores order", () => {
  const b = mk(3);
  assert.equal(batchKey(b), batchKey([...b].reverse()));
});

test("partial success, then a retry sends only the missing batch", () => {
  const batches = planBatches(mk(100), 0.9); // 40 + 40 + 20
  assert.equal(batches.length, 3);
  // first run: batch 0 and 2 answered, batch 1 failed with a 429
  const first = afterRun(
    {},
    {
      answers: { batches: { [batchKey(batches[0])]: [{ id: "a" }], [batchKey(batches[2])]: [{ id: "c" }] } },
      results: [ok(), { ok: false, retryAfterMs: 0 }, ok()],
    },
    NOW
  );
  assert.equal(first.complete, false);
  assert.equal(first.attempts, 1);
  const missing = missingBatches(batches, first.partial);
  assert.equal(missing.length, 1);
  assert.equal(batchKey(missing[0]), batchKey(batches[1]));
  // retry: the missing batch answers, everything is complete and nothing is lost
  const second = afterRun({ ...first }, { answers: { batches: { [batchKey(batches[1])]: [{ id: "b" }] } }, results: [ok()] }, NOW);
  assert.equal(second.complete, true);
  assert.equal(missingBatches(batches, second.partial).length, 0);
  assert.deepEqual(batches.flatMap((b) => second.partial.batches[batchKey(b)]).map((d) => d.id), ["a", "b", "c"]);
});

test("backoff progression: 10 min, 1 h, 6 h, 24 h", () => {
  assert.deepEqual([1, 2, 3, 4].map(nextBackoffMs), BACKOFF_MS);
  assert.deepEqual(BACKOFF_MS, [600_000, 3_600_000, 21_600_000, 86_400_000]);
  let meta = {};
  const waits = [];
  for (let i = 0; i < 4; i++) {
    const r = afterRun(meta, { answers: { batches: {} }, results: [{ ok: false }] }, NOW);
    waits.push(r.retryAfter - NOW);
    meta = { attempts: r.attempts, retryAfter: r.retryAfter, partial: r.partial };
  }
  assert.deepEqual(waits, BACKOFF_MS);
});

test("Retry-After overrides a shorter backoff, never a longer one", () => {
  const long = afterRun({}, { answers: { batches: {} }, results: [{ ok: false, retryAfterMs: 2 * 3_600_000 }] }, NOW);
  assert.equal(long.retryAfter - NOW, 2 * 3_600_000);
  const short = afterRun({}, { answers: { batches: {} }, results: [{ ok: false, retryAfterMs: 5_000 }] }, NOW);
  assert.equal(short.retryAfter - NOW, 600_000);
  assert.equal(parseRetryAfter("120"), 120_000);
  assert.equal(parseRetryAfter("Thu, 01 Jan 1970 00:10:00 GMT", 0), 600_000);
  assert.equal(parseRetryAfter(null), undefined);
  assert.equal(parseRetryAfter("soon"), undefined);
});

test("401/403 is not a failure: no attempt, no backoff, answers kept", () => {
  const r = afterRun(
    { attempts: 1, retryAfter: 5 },
    { answers: { batches: { x: [] } }, results: [ok(), { ok: false, auth: true }, { ok: false, skipped: true }] },
    NOW
  );
  assert.equal(r.attempts, 1);
  assert.equal(r.retryAfter, 5);
  assert.equal(r.complete, false);
  assert.ok(r.partial.batches.x);
  const fresh = afterRun({}, { answers: { batches: {} }, results: [{ ok: false, auth: true }] }, NOW);
  assert.equal(fresh.attempts, 0);
  assert.equal(fresh.retryAfter, undefined);
  assert.ok(dueForAuto(fresh, NOW));
});

test("gives up automatically after 4 failed attempts; the manual path ignores it", () => {
  assert.equal(MAX_ATTEMPTS, 4);
  assert.equal(gaveUp({ attempts: 3 }), false);
  assert.equal(gaveUp({ attempts: 4 }), true);
  assert.equal(dueForAuto({ attempts: 4, retryAfter: 0 }, NOW), false);
  assert.equal(dueForAuto({ attempts: 2, retryAfter: NOW + 1 }, NOW), false);
  assert.equal(dueForAuto({ attempts: 2, retryAfter: NOW }, NOW), true);
  assert.equal(dueForAuto({}, NOW), true);
});
