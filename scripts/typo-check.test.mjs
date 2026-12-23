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
const T = await load("lib/typo-check.ts");
const { normalizeTyposPayload, normalizeTypoChecksPayload } = await load("lib/format-prompts.ts");
const { contentsDue, typosDue } = await load("lib/format-hybrid.ts");

const mk = (...rows) => rows.map(([type, text], i) => ({ id: `b${i}`, type, runs: [{ text }] }));
const text = (b) => b.runs.map((r) => r.text).join("");
const page = (...texts) => texts.map((t, i) => ({ id: `b${i}`, at: 0, text: t }));

test("misreads, joined and broken words may be changed", () => {
  for (const [bad, good] of [
    ["ofthat", "of that"], ["Prop er tius", "Propertius"], ["B.c.", "B.C."], ["27B.c.", "27 B.C."], ["Gains", "Gaius"], ["Homtius", "Horatius"],
    ["tbe", "the"], ["1 am", "I am"], ["I'11", "I'll"], ["comer", "corner"], ["inde-fatigably", "indefatigably"], ["ajournai", "a journal"], ["recieve", "receive"], ["Ill", "III"],
  ]) assert.ok(T.plausible(bad, good), `${bad} -> ${good}`);
});

test("spelling, numbers, marks, money, grammar and wording stay", () => {
  for (const [bad, good] of [
    ["colour", "color"], ["realise", "realize"], ["focussed", "focused"], ["travelling", "traveling"], ["1984", "1948"], ["43 B.C.", "44 B.C."], ["U$20", "US$20"],
    ["half-a-dozen", "half a dozen"], ["truth", "truth,"], ["THIS CAPA", "This Capa"], ["kind", "kinds"], ["a", "an"], ["caught fire", "city caught fire"], ["Eire", "Ireland"], ["die", "the man"], ["same", "same"], ["Rustwater", "Rust-water"], ["legitimatized", "legitimized"],
  ]) assert.ok(!T.plausible(bad, good), `${bad} -> ${good}`);
});

test("answers are tied to one exact place", () => {
  const p = page("He told Gains Cilnius the news.", "the end of the hut and the hut", "much ofthat and ofthat again");
  const fixes = T.bindFixes(p, [
    { p: 0, bad: "told Gains Cilnius", good: "told Gaius Cilnius" },
    { p: 1, bad: "hut", good: "but" }, // twice: unclear which
    { p: 2, bad: "ofthat", good: "of that" }, // twice, but wrong both times
    { p: 1, bad: "news", good: "newts" }, // miscounted paragraph: found in the other one
    { p: 0, bad: "ain", good: "aiu" }, // inside a word
    { p: 9, bad: "nowhere", good: "no where" },
  ]);
  assert.deepEqual(fixes.map((f) => [f.id, f.at, f.bad, f.good]), [
    ["b0", 8, "Gains", "Gaius"], ["b0", 26, "news.", "newts."].slice(0, 4), ["b2", 5, "ofthat", "of that"], ["b2", 16, "ofthat", "of that"],
  ].map((x) => (x[2] === "news." ? ["b0", 26, "news", "newts"] : x)));
});

test("a spelling the book keeps using is not asked about", () => {
  const blocks = mk(["p", "The Guilded Lilies."], ["p", "Guilded Lilies again, never gilded."], ["p", "Gaius, Gaius, and Gains."], ["p", "It was an odd consititute."]);
  const f = (id, bad, good) => ({ id, at: text(blocks[+id[1]]).indexOf(bad), bad, good });
  const checks = T.draftChecks(blocks, [f("b0", "Guilded", "Gilded"), f("b2", "Gains", "Gaius"), f("b3", "consititute", "constitute")]);
  assert.deepEqual(checks[0].checks.map((c) => [c.i, c.bad, c.seen, c.seenGood]), [[0, "Gains", 1, 2], [1, "consititute", 1, 0]]);
  assert.match(checks[0].checks[0].text, /and \[\[Gains\]\]\./);
});

test("a rare word that looks like a common one is a candidate", () => {
  const blocks = mk(["p", "Marcus went home. ".repeat(10)], ["p", "Letter to Marens Tullius"], ["p", "Homtius, Homtius, Homtius, Horatius, Horatius"]);
  assert.deepEqual(T.strayNames(blocks).map((f) => [f.id, f.at, f.bad, f.good]), [["b1", 10, "Marens", "Marcus"]]);
  assert.equal(T.draftChecks(blocks, [{ id: "b2", at: 0, bad: "Homtius", good: "Horatius" }])[0].checks.length, 1);
});

test("words of the book are not joined, broken ones are", () => {
  const blocks = mk(["p", "none the less ".repeat(6)], ["p", "He was none the less glad of Prop er tius."]);
  const t = text(blocks[1]);
  const f = (bad, good) => ({ id: "b1", at: t.indexOf(bad), bad, good });
  assert.deepEqual(T.draftChecks(blocks, [f("none the less", "nonetheless"), f("Prop er tius", "Propertius")])[0].checks.map((c) => c.good), ["Propertius"]);
});

test("an accent the author wrote is left alone, scan errors beside it are not", () => {
  const f = (id, bad, good) => ({ id, at: 0, bad, good });
  const accent = [f("b1", "pwobably", "probably"), f("b2", "gweat", "great"), f("b3", "twip", "trip"), f("b3", "Doctah", "Doctor"), f("b3", "wuhth", "worth")];
  const scan = [f("b3", "tbe", "the"), f("b3", "ofthat", "of that"), f("b4", "consititute", "constitute"), f("b5", "comer", "corner")];
  assert.deepEqual(T.keepAccents([...accent, ...scan]), scan);
});

test("words run together are found, and what is agreed on twice is fixed everywhere", () => {
  const blocks = mk(["p", "health though people here ".repeat(6)], ["p", "He lost his healththough he smiled."], ["p", "ofthat one"], ["p", "ofthat two"], ["p", "ofthat three"]);
  assert.deepEqual(T.stuckWords(blocks).map((f) => [f.id, f.bad, f.good]), [["b1", "healththough", "health though"]]);
  const agreed = ["b2", "b3"].map((id) => ({ id, at: 0, bad: "ofthat", good: "of that" }));
  assert.equal(T.spread(blocks, agreed).length, 3);
  assert.equal(T.spread(blocks, agreed.slice(1)).length, 1);
  const many = mk(...Array.from({ length: 9 }, () => ["p", "ofthat"]));
  assert.equal(T.draftChecks(many, many.map((b) => ({ id: b.id, at: 0, bad: "ofthat", good: "of that" })))[0].checks.length, 3);
});

test("misread numerals are set right by their neighbours", () => {
  const blocks = mk(
    ["h3", "I. Letter: A"], ["h3", "II The Memoirs"], ["h2", "Ill Report: B"], ["h3", "IV. Letter"], ["h3", "V. Letter"], ["h3", "VI. Letter"], ["h3", "VII. Letter"], ["h3", "VIII. Letter"], ["h3", "IX. Letter"],
    ["h2", "Ill Met by Moonlight"], ["h2", "I Remember"]
  );
  assert.deepEqual(T.numeralFixes(blocks).map((f) => [f.id, f.bad, f.good]), [["b1", "II", "II."], ["b2", "Ill", "III."]]);
  assert.deepEqual(T.numeralFixes(mk(["h2", "I Am Born"], ["h2", "I Observe"])), []);
});

test("fixes keep the formatting and report how offsets move", () => {
  const blocks = [{ id: "a", type: "p", runs: [{ text: "All of" }, { text: "that is Gai", em: true }, { text: "ns, " }, { text: "", fn: "n1", label: "1" }, { text: "ofthat kind." }] }, { id: "b", type: "p", runs: [{ text: "Same." }] }];
  const t = text(blocks[0]);
  const at = (w) => t.indexOf(w);
  const { blocks: out, edits } = T.applyFixes(blocks, [
    { id: "a", at: at("Gains"), bad: "Gains", good: "Gaius" },
    { id: "a", at: at("ofthat kind"), bad: "ofthat", good: "of that" },
    { id: "b", at: 0, bad: "Gone", good: "Went" },
  ]);
  assert.equal(text(out[0]), "All ofthat is Gaius, of that kind.");
  assert.ok(out[0].runs.some((r) => r.fn === "n1") && out[0].runs[1].em);
  assert.equal(out[1], blocks[1]);
  const e = edits.get("a");
  const kind = t.indexOf("kind");
  assert.equal(text(out[0]).slice(T.shiftOffset(kind, e), T.shiftOffset(kind + 4, e, "end")), "kind");
  assert.equal(text(out[0]).slice(T.shiftOffset(at("ofthat kind") + 2, e), T.shiftOffset(kind - 1, e, "end")), "of that");
  assert.equal(T.shiftOffset(3, e), 3);
});

test("pages cover the whole text once, headings first", () => {
  const blocks = mk(...Array.from({ length: 9 }, (_, i) => ["h2", `Chapter ${i}`]), ["p", "word ".repeat(20000)], ["pre", "x = code"], ["p", "The end."]);
  const pages = T.draftPages(blocks);
  assert.equal(pages[0].length, 9);
  assert.ok(pages.every((p) => p.reduce((n, x) => n + x.text.length, 0) <= T.PAGE));
  const long = pages.flat().filter((x) => x.id === "b9");
  assert.equal(long.map((x) => x.text).join(""), text(blocks[9]));
  assert.ok(long.every((x) => text(blocks[9]).slice(x.at, x.at + x.text.length) === x.text));
  assert.ok(!pages.flat().some((x) => x.id === "b10"));
});

test("a broken or cut-off answer keeps its good entries", () => {
  assert.deepEqual(normalizeTyposPayload('{"fixes":[{"p":0,"bad":"tbe","good":"the"},{"p":1,"bad":"a "quote"","good":"x"},{"p":2,"bad":"ofthe","good":"of the"},{"p":3,"ba'), [
    { p: 0, bad: "tbe", good: "the" }, { p: 2, bad: "ofthe", good: "of the" },
  ]);
  assert.deepEqual(normalizeTyposPayload('{"fixes":[]}'), []);
  assert.equal(normalizeTyposPayload("Sorry, I cannot."), null);
  assert.deepEqual(normalizeTypoChecksPayload('```json\n{"ok":[0,2,"3"]}\n```'), [0, 2]);
});

test("the contents list waits for the corrected text, but not for ever", () => {
  const a = (formatMeta) => ({ origin: "file", formatMeta });
  assert.ok(typosDue(a(undefined)) && !contentsDue(a(undefined)));
  assert.ok(!typosDue(a({ ai: "pending" })));
  assert.ok(contentsDue(a({ typos: { v: T.TYPOS_VERSION, done: true } })));
  assert.ok(contentsDue(a({ typos: { v: T.TYPOS_VERSION, attempts: 1, retryAfter: 1 } })));
  assert.ok(!typosDue({ origin: "web" }));
});

test("a very long paragraph never makes a request bigger than the server takes", () => {
  const long = "a".repeat(T.PAGE) + " " + "b".repeat(100);
  const pages = T.draftPages(mk(["p", long]));
  assert.ok(pages.every((p) => p.reduce((n, x) => n + x.text.length, 0) <= T.PAGE));
  assert.equal(pages.flat().map((x) => x.text).join(""), long);
});

test("a long number is judged at once", () => {
  const t0 = Date.now();
  assert.equal(T.plausible("0".repeat(47) + "9", "a"), false);
  assert.ok(Date.now() - t0 < 100);
});
