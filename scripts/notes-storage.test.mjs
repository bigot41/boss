/** Notes on this device: moving them out of the old single save, saving one at a time, and never losing one. */
import assert from "node:assert/strict";
import path from "node:path";
import { registerHooks } from "node:module";
import test from "node:test";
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

const ls = new Map();
globalThis.localStorage = {
  getItem: (k) => ls.get(k) ?? null,
  setItem: (k, v) => void ls.set(k, String(v)),
  removeItem: (k) => void ls.delete(k),
  key: (i) => [...ls.keys()][i] ?? null,
  get length() {
    return ls.size;
  },
};
globalThis.window = new EventTarget();
globalThis.document = Object.assign(new EventTarget(), { visibilityState: "visible" });

const point = (b) => ({ b, o: 0 });
const mark = (id, articleId = "bk", more = {}) => ({ id, articleId, anchor: { start: point("b1"), end: point("b1"), quote: "x" }, createdAt: Number(id.slice(1)), ...more });
const answer = (id, streaming = false, content = "yes") => ({ id, articleId: "bk", action: "ask", createdAt: 1, turns: [{ role: "assistant", content, streaming }] });
const oldSave = {
  library: [{ id: "bk", title: "A book", words: 10, origin: "file", addedAt: 1 }],
  highlights: { bk: [mark("h1", "bk", { note: "keep me" }), mark("h2")] },
  glosses: { bk: [answer("g1"), answer("g2", true, "")] },
  briefs: { bk: { status: "ready", data: { gist: "g" }, at: 1 }, other: { status: "loading" } },
};
ls.set("gloss:v1", JSON.stringify(oldSave));
ls.set("gloss:progress", JSON.stringify({ bk: { block: "b1", pct: 0.5, at: 5 } }));

const db = await import(pathToFileURL(path.join(root, "lib/notes-db.ts")).href);
const { useStore, notesReady, pendingRemovals, settleRemovals } = await import(pathToFileURL(path.join(root, "lib/store.ts")).href);
const settle = () => new Promise((r) => setTimeout(r, 30));

test("the old single save moves over, whole, and stays as a spare copy", async () => {
  useStore.getState().hydrate();
  assert.equal(useStore.getState().library.length, 1, "the shelf is there at once");
  assert.equal(useStore.getState().progress.bk.pct, 0.5);
  await notesReady();
  const st = useStore.getState();
  assert.deepEqual(st.highlights.bk.map((h) => [h.id, h.note]), [["h1", "keep me"], ["h2", undefined]]);
  assert.equal(st.glosses.bk.length, 2);
  assert.equal(st.briefs.bk.status, "ready");
  assert.equal(st.briefs.other, undefined);
  assert.equal(ls.get("gloss:v1"), JSON.stringify(oldSave), "the old save is untouched");
  const saved = await db.loadNotes();
  assert.equal(saved.highlights.bk.length, 2);
  assert.equal(saved.glosses.bk.length, 2);
});

test("an answer cut off by a reload is marked, not left spinning", () => {
  const g2 = useStore.getState().glosses.bk.find((g) => g.id === "g2");
  assert.equal(g2.turns[0].streaming, false);
  assert.match(g2.turns[0].error, /Interrupted/);
});

test("a new note is written at once, on its own", async () => {
  useStore.getState().addHighlight(mark("h3"));
  await settle();
  assert.deepEqual((await db.loadNotes()).highlights.bk.map((h) => h.id), ["h1", "h2", "h3"]);
  assert.equal(pendingRemovals().size, 0);
});

test("deleting a note writes the delete down; undoing takes it back", async () => {
  const before = useStore.getState().highlights;
  useStore.getState().removeHighlight("bk", "h2");
  await settle();
  assert.deepEqual((await db.loadRemovals()).map((r) => r.id), ["h2"]);
  useStore.setState({ highlights: before });
  await settle();
  assert.equal((await db.loadRemovals()).length, 0);
  assert.equal((await db.loadNotes()).highlights.bk.length, 3);
});

test("a delete that came from the account is not sent back to it", async () => {
  useStore.getState().applyRemote({ highlights: [{ id: "h3", articleId: "bk", data: null, deleted: true }] });
  await settle();
  assert.equal(pendingRemovals().size, 0);
  assert.equal((await db.loadNotes()).highlights.bk.length, 2);
});

test("a confirmed delete is forgotten, a newer one for the same note is not", async () => {
  useStore.getState().removeHighlight("bk", "h1");
  await settle();
  const sent = [...pendingRemovals().values()];
  await settleRemovals([{ ...sent[0], at: sent[0].at - 1 }]);
  assert.equal(pendingRemovals().size, 1);
  await settleRemovals(sent);
  assert.equal(pendingRemovals().size, 0);
  assert.equal((await db.loadRemovals()).length, 0);
});

test("a brief being written again keeps its saved copy", async () => {
  useStore.getState().setBrief("bk", { status: "loading" });
  await settle();
  assert.equal((await db.loadNotes()).briefs.bk.status, "ready");
  assert.equal(pendingRemovals().size, 0);
});

test("moving twice adds only what is new, and never brings back a deleted note", async () => {
  useStore.getState().removeHighlight("bk", "h2");
  await settle();
  const n = await db.moveNotes({ highlights: { bk: [mark("h2"), mark("h9")] } });
  assert.equal(n, 1);
  assert.deepEqual((await db.loadNotes()).highlights.bk.map((h) => h.id), ["h9"]);
});

/** A fresh copy of the store on the same saved data, as after closing and opening the app. */
let opened = 0;
const reopen = () => import(pathToFileURL(path.join(root, "lib/store.ts")).href + `?open=${++opened}`);

test("a phone that can't open its notes for a moment waits, and never falls back to the old copy", async () => {
  const stale = JSON.stringify({ ...oldSave, highlights: { bk: [mark("h77")] } });
  ls.set("gloss:v1", stale);
  const { transaction } = IDBDatabase.prototype;
  IDBDatabase.prototype.transaction = () => {
    throw new Error("busy");
  };
  const s = await reopen();
  s.useStore.getState().hydrate();
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(s.useStore.getState().notesReady, false);
  assert.equal(s.useStore.getState().highlights.bk, undefined);
  assert.equal(ls.get("gloss:v1"), stale);
  IDBDatabase.prototype.transaction = transaction;
  await s.notesReady();
  assert.ok(s.useStore.getState().highlights.bk.some((h) => h.id === "h9"));
});

test("a page of the old release writing its copy again adds its new notes, not the deleted ones", async () => {
  const known = new Set(["highlights:h1"]);
  assert.equal(await db.moveNotes({ highlights: { bk: [mark("h1"), mark("h10")] } }, known), 1);
  assert.ok(!(await db.loadNotes()).highlights.bk.some((h) => h.id === "h1"));
});

test("reading places inside the old save are written out at the first launch", async () => {
  const places = ls.get("gloss:progress");
  ls.delete("gloss:progress");
  ls.set("gloss:v1", JSON.stringify({ ...oldSave, progress: { bk: { block: "b9", pct: 0.9, at: 9 } } }));
  (await reopen()).useStore.getState().hydrate();
  assert.equal(JSON.parse(ls.get("gloss:progress") ?? "{}").bk?.block, "b9");
  if (places) ls.set("gloss:progress", places);
});
