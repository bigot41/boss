/** lib/sync.ts itself, against a pretend account: a device that upgrades from the old release, then lives on. */
import assert from "node:assert/strict";
import path from "node:path";
import { registerHooks } from "node:module";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import "fake-indexeddb/auto";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith("@/")) spec = pathToFileURL(path.join(root, spec.slice(2))).href;
    try {
      return next(spec, ctx);
    } catch (e) {
      if (/^(\.\.?\/|file:)/.test(spec) && !path.extname(spec)) return next(spec + ".ts", ctx);
      throw e;
    }
  },
});
const load = (f) => import(pathToFileURL(path.join(root, f)).href);

const ls = new Map();
globalThis.localStorage = { getItem: (k) => ls.get(k) ?? null, setItem: (k, v) => void ls.set(k, String(v)), removeItem: (k) => void ls.delete(k) };
globalThis.window = new EventTarget();
globalThis.document = Object.assign(new EventTarget(), { visibilityState: "visible" });
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });

/* The account: like lib/db.ts, the last write wins and a delete stays as a row. */
const rows = new Map();
const pushed = [];
let down = false;
const put = (c, id, articleId, data, deleted = false) => rows.set(`${c}:${id}`, { c, id, articleId, data, deleted, at: Date.now() });
globalThis.fetch = async (url, init) => {
  if (down) return new Response("{}", { status: 500 });
  if (init?.method === "POST") {
    for (const [c, list] of Object.entries(JSON.parse(init.body).changes))
      for (const r of list) {
        pushed.push({ c, ...r });
        put(c, r.id, r.articleId, r.data, Boolean(r.deleted));
      }
    return Response.json({ ok: true });
  }
  const since = Date.parse(new URL(url, "http://x").searchParams.get("since") ?? "1970-01-01");
  const changes = {};
  for (const { c, at, ...r } of rows.values()) if (at > since) (changes[c] ??= []).push(r);
  return Response.json({ now: new Date().toISOString(), changes });
};

const mark = (id, more = {}) => ({ id, articleId: "bk", anchor: { start: { b: "b1", o: 0 }, end: { b: "b1", o: 1 }, quote: "x" }, createdAt: Number(id.slice(1)), ...more });
const book = { id: "bk", title: "A book", words: 10, origin: "file", addedAt: 1, rev: 2 };
const place = { block: "b1", pct: 0.2, at: 100 };
const sorted = (o) => JSON.stringify(o, (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));

// The phone as the old release left it. h3 was written with no signal and never sent.
ls.set("gloss:v1", JSON.stringify({ library: [book], highlights: { bk: [mark("h1"), mark("h2"), mark("h3")] }, glosses: {}, briefs: {} }));
ls.set("gloss:progress", JSON.stringify({ bk: place }));
ls.set(
  "gloss:sync:me",
  JSON.stringify({
    since: new Date().toISOString(),
    seen: { articles: { bk: [sorted(book), "bk"] }, highlights: { h1: [sorted(mark("h1")), "bk"], h2: [sorted(mark("h2")), "bk"] }, glosses: {}, briefs: {}, progress: { bk: [sorted(place), "bk"] } },
  })
);
// Since then another device added h4, wrote on h1 and read further.
put("articles", "bk", "bk", book);
put("highlights", "h1", "bk", mark("h1", { note: "from the laptop" }));
put("highlights", "h2", "bk", mark("h2"));
put("highlights", "h4", "bk", mark("h4"));
put("progress", "bk", "bk", { block: "b7", pct: 0.7, at: 200 });

const { settleAuth } = await load("lib/auth.ts");
const { useStore } = await load("lib/store.ts");
const { startSync, pullNow, useSync } = await load("lib/sync.ts");
const until = async (what, ok, ms = 9000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) assert.fail(`never happened: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};
const marks = () => (useStore.getState().highlights.bk ?? []).map((h) => h.id);
const server = (id) => rows.get(`highlights:${id}`);

settleAuth({ userId: "me", first: null, full: null });
const sync = startSync("me");
after(() => sync.stop());

test("an upgrade joins both sides and deletes nothing", async () => {
  await until("first sync", () => useSync.getState().phase === "done");
  assert.deepEqual(marks(), ["h1", "h2", "h3", "h4"]);
  assert.equal(useStore.getState().highlights.bk[0].note, "from the laptop");
  assert.equal(useStore.getState().progress.bk.block, "b7");
  assert.deepEqual(pushed.map((r) => `${r.c}:${r.id}`), ["highlights:h3"], "only what the account did not have goes up");
});

test("a delete here reaches the account, once", async () => {
  useStore.getState().removeHighlight("bk", "h2");
  await until("the delete", () => server("h2").deleted);
  assert.equal(pushed.filter((r) => r.id === "h2").length, 1);
});

test("a delete on another device arrives here and is not sent back", async () => {
  const sent = pushed.length;
  put("highlights", "h4", "bk", {}, true);
  await until("time for another look", () => (pullNow(), !marks().includes("h4")));
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(pushed.length, sent);
});

test("a note written while the server is down stays here and goes up when it is back", async () => {
  down = true;
  useStore.getState().addHighlight(mark("h8"));
  await until("the failure", () => useSync.getState().phase === "failed");
  assert.ok(marks().includes("h8"));
  down = false;
  await until("the note", () => server("h8"));
  assert.deepEqual(marks(), ["h1", "h3", "h8"]);
  assert.ok(!server("h1").deleted && !server("h3").deleted);
});
