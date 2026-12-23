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
const { applyHeadPatches, bindPatches, draftHeads, firstReading, secondReading, isPartTitle, movePoint, tidyContents } = await load("lib/contents-check.ts");
const { normalizeContentsPayload } = await load("lib/format-prompts.ts");
const { contentsDue } = await load("lib/format-hybrid.ts");

const LONG = "He walked down to the water and looked at the boats for a long while. ".repeat(5).trim();
const mk = (...rows) => rows.map(([type, text], i) => ({ id: `b${i}`, type, runs: [{ text }] }));
const text = (b) => b.runs.map((r) => r.text).join("");
const heads = (blocks) => blocks.filter((b) => b.type === "h2" || b.type === "h3").map((b) => `${b.type} ${text(b)}`);
const all = (blocks) => blocks.map(text).join(" ").replace(/[\s:]+/g, "");

// The shapes found in a real import: labels with the title under them, or glued to the first sentence.
const book = () =>
  mk(
    ["h2", "Contents"], ["p", "Prologue 1 2 Part I Chapter One 1 2 Interlude"],
    ["h2", "Prologue"], ["p", "The Boy at the Gate"], ["p", "1"], ["p", LONG], ["p", "2"], ["p", LONG],
    ["h2", "Part I"], ["p", 'Ambition "Why, I can smile," said the king.'],
    ["h2", "Chapter One"], ["p", "The Long Game"], ["p", "1"], ["p", LONG],
    ["h2", "4"], ["p", LONG],
    ["h2", "Interlude"], ["p", 'Sam Explains "It was an accident," Sam said at last.'], ["p", LONG],
    ["h2", "JANE DOE"], ["p", LONG]
  );

test("rules: titles join their labels, scene numbers and the contents page stop being headings", () => {
  const before = book();
  const out = tidyContents(before);
  assert.deepEqual(heads(out.blocks), ["h2 Prologue: The Boy at the Gate", "h2 Part I", "h2 Chapter One: The Long Game", "h2 Interlude", "h2 JANE DOE"]);
  assert.equal(all(out.blocks), all(before));
  assert.equal(tidyContents(out.blocks).touched.size, 0);
});

test("rules: one label with a short line under it is left alone (it may be a date)", () => {
  const b = mk(["h2", "Prologue"], ["p", "London, 1888"], ["p", LONG], ["h2", "Chapter One"], ["p", LONG]);
  assert.equal(tidyContents(b).blocks, b);
});

test("rules: entries of a printed contents page are not headings, the real ones are", () => {
  const b = mk(
    ["h2", "Contents"], ["p", "PROLOGUE"], ["h2", "PART I THE GENERAL"], ["li", "SEARCH FOR MAGICIANS"], ["h2", "XXVIII THE PRISON REGISTER"], ["p", "XXIX"],
    ["h2", "PROLOGUE"], ["p", LONG], ["h2", "THE PRISON REGISTER"], ["p", LONG]
  );
  assert.deepEqual(heads(tidyContents(b).blocks), ["h2 PROLOGUE", "h2 THE PRISON REGISTER"]);
});

test("rules: numbered letters nest under chapters, a site stamp goes", () => {
  const b = mk(...["ONE", "TWO", "THREE"].flatMap((n) => [["h2", `CHAPTER ${n}`], ["p", "OceanofPDF.com"], ["h2", "I. Letter: A to B"], ["p", LONG], ["h2", "II The Memoirs"], ["p", LONG]]));
  const out = tidyContents(b);
  assert.deepEqual(heads(out.blocks).slice(0, 3), ["h2 CHAPTER ONE", "h3 I. Letter: A to B", "h3 II The Memoirs"]);
  assert.ok(!out.blocks.some((x) => text(x) === "OceanofPDF.com"));
  assert.deepEqual(movePoint({ b: "b1", o: 0 }, out.moves), { b: "b2", o: 0 });
});

const patch = (blocks, title, action, t) => {
  const d = draftHeads(blocks).flat();
  return bindPatches(d, [{ i: d.findIndex((h) => h.title === title), action, ...(t ? { title: t } : {}) }]);
};

test("models: a glued title moves up, and marks follow it", () => {
  const { blocks } = tidyContents(book());
  const glued = blocks.find((b) => text(b).startsWith("Sam Explains"));
  const head = blocks[blocks.indexOf(glued) - 1];
  const out = applyHeadPatches(blocks, patch(blocks, "Interlude", "take_title", "Sam Explains"));
  assert.ok(heads(out.blocks).includes("h2 Interlude: Sam Explains"));
  assert.equal(all(out.blocks), all(blocks));
  const at = (p) => text(out.blocks.find((b) => b.id === p.b)).slice(p.o, p.o + 8);
  assert.equal(at(movePoint({ b: glued.id, o: 4 }, out.moves)), "Explains");
  assert.equal(at(movePoint({ b: glued.id, o: 14 }, out.moves)), "It was a");
  assert.equal(movePoint({ b: glued.id, o: 12 }, out.moves, "end").b, head.id);
});

test("models: invented, partial-word or rewritten titles are ignored, and chapters stay", () => {
  const { blocks } = tidyContents(book());
  for (const [t, a, title] of [
    ["Interlude", "take_title", "Sam Confesses"], ["Interlude", "take_title", "Sam Expl"], ["Interlude", "take_title", undefined],
    ["JANE DOE", "take_title", "He walked"], ["JANE DOE", "fix_title", "John Doe"], ["Part I", "not_heading"],
  ]) assert.equal(applyHeadPatches(blocks, patch(blocks, t, a, title)).blocks, blocks, `${t} ${a} ${title}`);
  assert.ok(!heads(applyHeadPatches(blocks, patch(blocks, "JANE DOE", "not_heading")).blocks).includes("h2 JANE DOE"));
  assert.ok(heads(applyHeadPatches(blocks, patch(blocks, "JANE DOE", "fix_title", "Jane Doe")).blocks).includes("h2 Jane Doe"));
});

test("models: numbered entries, front matter and a part's own title line are kept", () => {
  const b = mk(["h2", "INTRODUCTION"], ["p", LONG], ["h2", "PART II"], ["h2", "THE LONG WAY"], ["p", LONG], ["h2", "VIII. Military Order"], ["p", LONG], ["h2", "12. The Ruins"], ["p", LONG]);
  assert.equal(draftHeads(b)[0].find((h) => h.title === "PART II").after, "");
  for (const t of ["INTRODUCTION", "THE LONG WAY", "VIII. Military Order", "12. The Ruins"]) assert.equal(applyHeadPatches(b, patch(b, t, "not_heading")).blocks, b, t);
});

test("models: an answer that drops most headings is not trusted, nor one for a heading that changed since", () => {
  const b = mk(...Array.from({ length: 10 }, (_, i) => [["h2", `Story ${"abcdefghij"[i]}`], ["p", LONG]]).flat());
  const d = draftHeads(b)[0];
  const many = bindPatches(d, d.slice(0, 6).map((h) => ({ i: h.i, action: "not_heading" })));
  assert.equal(applyHeadPatches(b, many).blocks, b);
  assert.equal(applyHeadPatches(b, [{ ...many[0], was: "Other" }]).blocks, b);
});

test("a heading is only dropped when both readings say so", () => {
  const p = (id, action) => ({ id, was: id, action });
  const first = [p("a", "not_heading"), p("b", "fix_title")];
  assert.deepEqual(firstReading(first), [first[1]]);
  assert.deepEqual(secondReading(first, [p("a", "not_heading"), p("c", "not_heading"), p("c", "take_title")]), [p("a", "not_heading"), p("c", "take_title")]);
});

test("a second pass keeps the first one's requests, so untouched ones are the same", () => {
  const b = mk(...Array.from({ length: 90 }, (_, i) => [["h2", `Story number ${i} here`], ["p", LONG]]).flat());
  const first = draftHeads(b);
  assert.deepEqual(first.map((g) => g.length), [40, 40, 10]);
  const out = applyHeadPatches(b, bindPatches(first[0], [{ i: 3, action: "not_heading" }]));
  const second = draftHeads(out.blocks, first.map((g) => g.map((h) => h.id)));
  assert.equal(second[0].length, 39);
  assert.deepEqual(second[1], first[1]);
  assert.deepEqual(draftHeads(b.slice(0, 6)), []);
});

test("an unusable answer is a failure, not 'nothing to fix'", () => {
  assert.equal(normalizeContentsPayload("Sorry, I cannot"), null);
  assert.deepEqual(normalizeContentsPayload('```json\n{"patches":[]}\n```'), []);
  assert.deepEqual(normalizeContentsPayload('{"patches":[{"i":2,"action":"h2"},{"i":1,"action":"delete"}]}'), [{ i: 2, action: "h2" }]);
});

test("which books are due", () => {
  const typos = { v: 1, done: true };
  assert.equal(contentsDue({ origin: "file", formatMeta: { typos } }), true);
  assert.equal(contentsDue({ origin: "url" }), false);
  assert.equal(contentsDue({ origin: "file", importState: { kind: "partial" } }), false);
  assert.equal(contentsDue({ origin: "file", formatMeta: { ai: "pending" } }), false);
  assert.equal(contentsDue({ origin: "file", formatMeta: { ai: "pending", attempts: 4, typos } }), true);
  assert.equal(contentsDue({ origin: "file", formatMeta: { ai: "done", typos, contents: { v: 1, attempts: 1 } } }), true);
  assert.equal(contentsDue({ origin: "file", formatMeta: { ai: "done", typos, contents: { v: 1, done: true } } }), false);
});

test("part titles", () => {
  assert.ok(isPartTitle("Part II: Complication") && isPartTitle("BOOK ONE"));
  assert.ok(!isPartTitle("Part of the Problem"));
});

test("rules: endnotes that list the chapters again leave only Notes", () => {
  const ch = ["The Plot", "The Cell", "The Island", "The Last Day"];
  const rows = ch.flatMap((t, i) => [["h2", ["I", "II", "III", "IV"][i]], ["h2", t], ["p", LONG]]);
  const notes = ch.flatMap((t, i) => [["h2", ["I", "II", "III", "IV"][i]], ["h2", t], ["p", "1. A boat."]]);
  const b = mk(...rows, ["h2", "Notes"], ...notes, ["h2", "2. a tartan: A small boat."]);
  assert.deepEqual(heads(tidyContents(b).blocks), [...heads(mk(...rows)), "h2 Notes"]);
  // Notes with entries of their own stay as they are.
  const own = mk(...rows, ["h2", "Notes"], ...["A", "B", "C", "D", "E", "F"].map((x) => ["h3", `On source ${x}`]));
  assert.equal(tidyContents(own).blocks, own);
});

test("models: a title under a bare number stays, and a request that drops most of its list is ignored", () => {
  const b = mk(["h2", "I"], ["h2", "THE PARDON"], ["p", LONG], ["h2", "II"], ["h2", "OCTOBER THE FIFTH"], ["p", LONG], ["h2", "Aside"], ["p", LONG], ["h2", "Other"], ["p", LONG]);
  assert.equal(applyHeadPatches(b, patch(b, "OCTOBER THE FIFTH", "not_heading")).blocks, b);
  const d = draftHeads(b)[0];
  assert.equal(d.length, 4);
  assert.deepEqual(bindPatches(d, d.map((h) => ({ i: h.i, action: "not_heading" }))), []);
});

test("models: a title is only cut where a word ends, and marks stay inside the joined heading", () => {
  const b = mk(["h2", "Chapter 1"], ["p", "It's a dark night."], ["h2", "Chapter 2"], ["p", "The Storm. Rain fell."], ["h2", "Chapter 3"], ["p", "The Storm   Rain fell."], ["h2", "I"], ["p", LONG]);
  assert.equal(applyHeadPatches(b, patch(b, "Chapter 1", "take_title", "It")).blocks, b);
  assert.equal(applyHeadPatches(b, patch(b, "Chapter 2", "take_title", "The Storm")).blocks, b);
  assert.equal(applyHeadPatches(b, patch(b, "I", "not_heading")).blocks, b);
  const out = applyHeadPatches(b, patch(b, "Chapter 3", "take_title", "The Storm"));
  assert.equal(text(out.blocks[4]), "Chapter 3: The Storm");
  assert.deepEqual(movePoint({ b: "b5", o: 12 }, out.moves, "end"), { b: "b4", o: 20 });
  assert.deepEqual(movePoint({ b: "b5", o: 12 }, out.moves), { b: "b5", o: 0 });
});

test("rules: marks on a removed stamp do not run into the next line, and short chapters after Contents stay", () => {
  const w = tidyContents(mk(["p", "OceanofPDF.com"], ["p", "Hi."]));
  assert.deepEqual(movePoint({ b: "b0", o: 14 }, w.moves, "end"), { b: "b1", o: 0 });
  const talk = Array.from({ length: 12 }, () => ["p", "He said no, and then he left."]);
  const b = mk(["h2", "Contents"], ["p", "Chapter One 1"], ["h2", "Chapter One"], ...talk, ["h2", "Chapter One"], ...talk);
  assert.deepEqual(heads(tidyContents(b).blocks), ["h2 Chapter One", "h2 Chapter One"]);
});
