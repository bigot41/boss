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
const load = (f) => import(pathToFileURL(path.join(root, f)).href);

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, String(v)), removeItem: (k) => void store.delete(k) };
globalThis.window = Object.assign(new EventTarget(), { localStorage });
const { A_MINUTE, allowance, leftOf, nextReset, reserve, spend, spent, start, take } = await load("lib/allowance.ts");
const { keyHeaders, setOwnKey } = await load("lib/own-key.ts");
const { orError } = await load("lib/or-error.ts");
const { guestClip, readerKey } = await load("lib/reader-key.ts");
const { bestFreeModels, bestFreeVisionModels } = await load("lib/free-models.ts");
const { dailyCap } = await load("lib/speak-cap.ts");
const T = await load("lib/typo-check.ts");
const P = await load("lib/format-prompts.ts");

const DAY = 86_400_000;
const noon = Math.floor(Date.now() / DAY) * DAY + DAY / 2;
const today = new Date(noon).toISOString().slice(0, 10);
const book = (told, used = 0) => ({ key: "abcdef", ...(told ? { told: { day: today, at: noon, ...told } } : {}), used: { day: today, n: used }, starts: [] });

test("background work stops at the reserve, questions go on", () => {
  assert.equal(reserve(50), 10);
  const b = book({ limit: 50, remaining: 12 }, 2);
  assert.equal(leftOf(b, noon).remaining, 10);
  assert.equal(start(b, noon, true).ok, false);
  assert.equal(leftOf(start(b, noon, false).book, noon).remaining, 9);
});

test("an unknown allowance counts as a free one, and a new day starts full", () => {
  assert.equal(leftOf(book(), noon).limit, 50);
  const b = book({ limit: 50, remaining: 0 }, 5);
  assert.equal(leftOf(b, noon + DAY).remaining, 50);
  assert.equal(nextReset(noon), noon + DAY / 2);
});

test("requests are spread over the minutes, leaving room for questions", () => {
  let b = book({ limit: 50, remaining: 50 });
  for (let i = 0; i < A_MINUTE; i++) b = start(b, noon + i, true).book;
  const full = start(b, noon + 100, true);
  assert.ok(full.ok && full.wait > 0);
  assert.equal(start(b, noon + 100, false).wait, 0);
  assert.equal(start(b, noon + 60_001, true).wait, 0);
});

const KEY = "sk-or-v1-" + "a".repeat(40);
const answers = (fn) => (globalThis.fetch = async (url, init) => fn(String(url), init));

test("a whole day of fifty: never more than forty in the background", async () => {
  store.clear();
  assert.equal(await take(), true); // no key: not limited here
  assert.deepEqual(Object.keys(keyHeaders("/api/ask")), ["X-Time-Zone"]);
  setOwnKey(KEY);
  answers(() => Response.json({ data: { is_free_tier: true, free_model_daily_requests: { used: 0, limit: 50, remaining: 50 } } }));
  assert.equal((await allowance()).remaining, 50);
  const real = Date.now;
  let n = 0;
  let shift = 0;
  Date.now = () => real() + shift;
  // OpenRouter keeps the true count.
  answers(() => Response.json({ data: { free_model_daily_requests: { limit: 50, remaining: 50 - n } } }));
  while (n < 100 && new Date(real() + shift).toISOString().slice(0, 10) === new Date(real()).toISOString().slice(0, 10)) {
    if (!(await take())) break;
    n++;
    shift += 5000;
  }
  Date.now = real;
  assert.ok(n <= 41, String(n));
  spend(3);
  spent();
  assert.equal(await take(), false);
  setOwnKey(null);
});

test("the key goes to our AI routes and nowhere else", () => {
  setOwnKey(KEY);
  assert.equal(keyHeaders("/api/ask")["X-OpenRouter-Key"], KEY);
  for (const p of ["/api/covers", "/api/sync", "/api/drive/token", "https://example.com/api/ask"]) assert.deepEqual(keyHeaders(p), {}, p);
  setOwnKey(null);
});

test("made-up keys are turned away, real ones checked once", async () => {
  let calls = 0;
  answers((_, init) => (calls++, new Response("{}", { status: init.headers.Authorization.endsWith("b".repeat(10)) ? 401 : 200 })));
  const req = (key) => new Request("http://x/api/ask", { headers: { "X-OpenRouter-Key": key, "X-Time-Zone": "Europe/Berlin" } });
  assert.equal((await readerKey(req("hello"))).no.status, 401);
  assert.equal(calls, 0);
  assert.equal((await readerKey(req("sk-or-v1-" + "b".repeat(40)))).no.status, 401);
  const a = await readerKey(req(KEY));
  assert.deepEqual([a.key, a.tz, a.no], [KEY, "Europe/Berlin", undefined]);
  await readerKey(req(KEY));
  assert.equal(calls, 2);
  assert.deepEqual(await readerKey(new Request("http://x/api/ask")), { key: undefined, tz: undefined });
  const signedIn = new Request("http://x/api/ask", { headers: { Authorization: "Bearer aaa.bbb.ccc" } });
  assert.equal((await readerKey(signedIn)).key, undefined);
});

test("a reader's key only ever asks for free models", async () => {
  answers(() => Response.json({ data: [
    { id: "good/one-70b:free", architecture: { input_modalities: ["text", "image"] } },
    { id: "sneaky/zero-900b", pricing: { prompt: "0", completion: "0" }, architecture: { input_modalities: ["text", "image"] } },
  ] }));
  for (const list of [await bestFreeModels(0, true), await bestFreeModels(1, true), await bestFreeVisionModels(true)]) assert.ok(list.every((id) => id.endsWith(":free") || id === "openrouter/free"), list.join());
  assert.ok((await bestFreeModels(0)).includes("sneaky/zero-900b"));
});

test("OpenRouter's errors in the reader's words", () => {
  const e = (message) => JSON.stringify({ error: { message } });
  const d = orError(429, e("Rate limit exceeded: free-models-per-day"), undefined, "Europe/Berlin");
  assert.ok(d.daily && !d.retry && /free AI requests are used up/.test(d.text) && !/UTC/.test(d.text), d.text);
  assert.ok(/12 am UTC/.test(dailyCap(e("free-models-per-day")).message));
  assert.ok(/12 am UTC/.test(dailyCap(e("free-models-per-day"), undefined, Date.now(), "No/Such").message));
  assert.ok(!orError(429, e("Rate limit exceeded: free-models-per-min")).retry);
  assert.ok(orError(429, e("Provider returned error")).retry);
  assert.ok(/switched off/.test(orError(404, e("No endpoints found matching your data policy")).text));
});

test("an allowance whose rest isn't told is counted here", async () => {
  store.clear();
  setOwnKey(KEY);
  answers(() => Response.json({ data: { is_free_tier: false } }));
  assert.equal((await allowance()).limit, 1000);
  await take();
  assert.equal((await allowance(true)).remaining, 999);
  setOwnKey(null);
});

test("a guest's clips stop at the cap, also when asked for together", async () => {
  delete process.env.DATABASE_URL;
  answers(() => new Response("{}"));
  const req = new Request("http://x/api/speak");
  const got = [];
  for (let i = 0; i < 37; i++) got.push(...(await Promise.all(Array.from({ length: 100 }, () => guestClip(req, KEY)))));
  assert.equal(got.filter(Boolean).length, 3600);
  assert.equal(await guestClip(req, KEY), false);
});

const mk = (...rows) => rows.map(([type, text], i) => ({ id: `b${i}`, type, runs: [{ text }] }));
const filler = Array.from({ length: 20 }, () => ["p", "He said the little things were walking to the corner of the empire and they walked on."]);

test("the light reading: rare words only, then the doubtful ones in place", () => {
  const blocks = mk(...filler, ["p", "The thlngs were litde and Agrippa was ofthe house in 43 B.c. walked"]);
  const words = T.rareWords(blocks).flat();
  assert.ok(["thlngs", "litde", "Agrippa", "ofthe"].every((w) => words.includes(w)), words.join());
  assert.ok(!words.includes("walked") && !words.includes("little"));
  const [marks] = T.doubtful(blocks, ["litde", "Agrippa", "little"]);
  assert.ok(marks.some((m) => m.text.includes("[[thlngs]]")) && marks.some((m) => m.text.includes("[[litde]]")));
  assert.ok(!marks.some((m) => m.bad === "little"));
  assert.equal(marks.at(-1).bad, "Agrippa");
  const i = marks.findIndex((m) => m.bad === "litde");
  const fixes = T.bindMarks(blocks, marks, [{ i, good: "little" }, { i: marks.length - 1, good: "something else" }, { i: 999, good: "x" }]);
  assert.deepEqual(fixes.map((f) => [f.bad, f.good]), [["litde", "little"]]);
  const at = blocks.at(-1).runs[0].text.indexOf("litde");
  assert.equal(fixes[0].at, at);
});

test("the light reading doesn't swap one real word for another", () => {
  const blocks = mk(["p", "He zigged, ca va, tbe swop"]);
  const at = (bad) => ({ id: "b0", at: blocks[0].runs[0].text.indexOf(bad), bad, text: "" });
  const marks = ["zigged", "ca", "tbe", "swop"].map(at);
  const fixes = T.bindMarks(blocks, marks, ["zagged", "ça", "the", "swap"].map((good, i) => ({ i, good })));
  assert.deepEqual(fixes.map((f) => f.good), ["the"]);
});

test("a cut-off light answer keeps what it has", () => {
  assert.deepEqual(P.normalizeTypoWordsPayload('{"words":["tbe","ofthe","lit'), ["tbe", "ofthe"]);
  assert.equal(P.normalizeTypoWordsPayload("no"), null);
  assert.deepEqual(P.normalizeTypoMarksPayload('{"fixes":[{"i":0,"good":"the"},{"i":1,"bad":"w [[rhom]]","good":"whom"},{"i":2,"go'), [{ i: 0, good: "the" }, { i: 1, good: "whom", bad: "w rhom" }]);
});
