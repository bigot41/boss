/** Sync's decisions, tried on two pretend devices sharing one pretend account. */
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
const P = await import(pathToFileURL(path.join(root, "lib/sync-plan.ts")).href);
const none = new Set();

/** The account: last write wins, deletes stay as tombstones. */
const account = () => ({ rows: new Map(), tick: 0 });
function device(acc) {
  const d = { has: new Map(), removed: new Map(), base: P.emptyBaseline(), asked: 0, at: 0 };
  const entities = () => {
    const e = P.emptyEntities();
    for (const [id, data] of d.has) e.highlights.set(id, { articleId: "bk", data, print: P.printOf(data) });
    return e;
  };
  d.put = (id, note) => d.has.set(id, { id, note });
  d.del = (id) => (d.has.delete(id), d.removed.set(id, { c: "highlights", id, articleId: "bk", at: 1 }));
  d.sync = () => {
    const local = entities().highlights;
    for (const [id, r] of acc.rows) {
      if (r.tick <= d.at) continue;
      const what = P.takeRow("highlights", { id, articleId: "bk", data: r.data, deleted: !r.data }, local.get(id), d.base.seen.highlights[id], d.removed.has(id));
      if (what !== "take") continue;
      if (r.data) (d.has.set(id, r.data), (d.base.seen.highlights[id] = [P.printOf(r.data), "bk"]));
      else (d.has.delete(id), delete d.base.seen.highlights[id]);
    }
    d.at = acc.tick;
    const plan = P.planPush(entities(), none, d.removed.values(), d.base);
    for (const u of plan.upserts) (acc.rows.set(u.row.id, { data: u.row.data, tick: ++acc.tick }), (d.base.seen.highlights[u.row.id] = u.seen));
    for (const r of plan.deletes) (acc.rows.set(r.id, { data: null, tick: ++acc.tick }), delete d.base.seen.highlights[r.id], d.removed.delete(r.id));
    for (const l of plan.lost) (delete d.base.seen.highlights[l.id], (d.at = 0), d.asked++);
    if (plan.lost.length) d.sync();
  };
  return d;
}
const notes = (d) => Object.fromEntries([...d.has].map(([id, x]) => [id, x.note]).sort());

test("a note travels to the other device, and so does its delete", () => {
  const acc = account(), a = device(acc), b = device(acc);
  a.put("h1", "one"), a.sync(), b.sync();
  assert.deepEqual(notes(b), { h1: "one" });
  b.del("h1"), b.sync(), a.sync();
  assert.deepEqual(notes(a), {});
});

test("a device that lost its notes gets them back; the account keeps everything", () => {
  const acc = account(), a = device(acc), b = device(acc);
  a.put("h1", "one"), a.put("h2", "two"), a.sync(), b.sync(), a.sync();
  a.has.clear();
  a.sync();
  assert.deepEqual(notes(a), { h1: "one", h2: "two" });
  assert.equal(a.asked, 2);
  b.sync();
  assert.deepEqual(notes(b), { h1: "one", h2: "two" });
});

test("an edit made offline is not overwritten by an older copy, and gets sent", () => {
  const acc = account(), a = device(acc), b = device(acc);
  a.put("h1", "one"), a.sync(), b.sync();
  b.put("h1", "changed on b");
  a.put("h2", "x"), a.sync();
  b.sync(), a.sync();
  assert.deepEqual(notes(a), { h1: "changed on b", h2: "x" });
});

test("a delete waiting to be sent is not undone by a pull", () => {
  const acc = account(), a = device(acc), b = device(acc);
  a.put("h1", "one"), a.sync(), b.sync();
  b.del("h1");
  a.put("h1", "edited"), a.sync();
  b.sync(), a.sync();
  assert.deepEqual(notes(b), {});
  assert.deepEqual(notes(a), {});
});

test("deleted then added again: it stays, nothing is deleted", () => {
  const e = P.emptyEntities();
  const data = { id: "h1" };
  e.highlights.set("h1", { articleId: "bk", data, print: P.printOf(data) });
  const plan = P.planPush(e, none, [{ c: "highlights", id: "h1", articleId: "bk", at: 1 }], P.emptyBaseline());
  assert.deepEqual([plan.deletes.length, plan.stale.length, plan.upserts.length], [0, 1, 1]);
});

test("the newer reading place wins, whichever side it is on", () => {
  const here = { data: { block: "b", pct: 0.5, at: 10 }, articleId: "bk", print: "x" };
  const there = (at) => ({ id: "bk", articleId: "bk", deleted: false, data: { block: "c", pct: 0.6, at } });
  assert.equal(P.takeRow("progress", there(11), here, ["x", "bk"], false), "take");
  assert.equal(P.takeRow("progress", there(9), here, ["x", "bk"], false), "resend");
});

test("the old baseline carries over without marking anything as changed", () => {
  const book = { id: "bk", title: "T", rev: 3 };
  const base = P.upgradeBaseline({ seen: { articles: { bk: [P.stable(book), "bk"] } } });
  assert.deepEqual(base.seen.articles.bk, [P.printOf(book), "bk", 3]);
  assert.equal(base.since, null);
  const e = P.emptyEntities();
  e.articles.set("bk", { articleId: "bk", data: { rev: 3, title: "T", id: "bk" }, print: P.printOf({ rev: 3, title: "T", id: "bk" }) });
  assert.equal(P.planPush(e, none, [], base).upserts.length, 0);
});

test("a text goes up when it is new or replaced, not when its topic changes", () => {
  const plan = (item, seen) => {
    const e = P.emptyEntities();
    e.articles.set("bk", { articleId: "bk", data: item, print: P.printOf(item) });
    const base = P.emptyBaseline();
    if (seen) base.seen.articles.bk = seen;
    return P.planPush(e, none, [], base).upserts[0].withText;
  };
  assert.equal(plan({ id: "bk", origin: "file" }), true);
  assert.equal(plan({ id: "bk", origin: "file", topic: "t" }, ["old", "bk"]), false);
  assert.equal(plan({ id: "bk", origin: "file", rev: 2 }, ["old", "bk", 1]), true);
  assert.equal(plan({ id: "bk", origin: "sample" }), false);
});

test("a big first sync is split by size and by number of rows", () => {
  const rows = Array.from({ length: 3200 }, () => ({ size: 10 }));
  assert.deepEqual(P.batches(rows, 1e6).map((b) => b.length), [1500, 1500, 200]);
  assert.deepEqual(P.batches([{ size: 9 }, { size: 9 }, { size: 1 }], 10).map((b) => b.length), [1, 2]);
});

test("waits grow after each failure and stop at five minutes", () => {
  assert.deepEqual([1, 2, 3, 4, 9].map(P.retryDelay), [5000, 15000, 60000, 300000, 300000]);
});
