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
  classifyStandaloneCandidate,
  mendHyphenPair,
  applyAdjudicationDecisions,
  smartFormatBlocks,
} = await import(pathToFileURL(path.join(root, "lib/smart-format.ts")).href);
const { createRemapContext, remapAnchor, remapProgress } = await import(
  pathToFileURL(path.join(root, "lib/reanchor.ts")).href
);
const {
  deleteBlock,
  mergeBlockWithNext,
  mergeBlockWithPrev,
  remapAnchorWithPoint,
  setBlockType,
  splitBlockAt,
  toggleBlockAside,
} = await import(pathToFileURL(path.join(root, "lib/edit-structure.ts")).href);

test("mendHyphenPair preserves real compounds like Wal-Mart and rejoins broken words", () => {
  const vocab = new Set(["information", "compound", "partnership"]);
  assert.equal(mendHyphenPair("Wal-", "Mart", vocab), "Wal-Mart");
  assert.equal(mendHyphenPair("20-", "year", vocab), "20-year");
  assert.equal(mendHyphenPair("self-", "evident", vocab), "self-evident");
  assert.equal(mendHyphenPair("informa-", "tion", vocab), "information");
});

test("classifyStandaloneCandidate detects plain and Title-Case headings while rejecting false positives", () => {
  const isolated = { isolatedAbove: true, isolatedBelow: true, shortLine: true };
  assert.equal(classifyStandaloneCandidate("Housekeeping", isolated).kind, "h3");
  assert.equal(classifyStandaloneCandidate("A Different Take on Incentives.", isolated).kind, "h3");
  assert.equal(classifyStandaloneCandidate("What could go wrong?", isolated).kind, "h3");
  assert.equal(classifyStandaloneCandidate("Chapter IV: The Chateau d'If", isolated).kind, "h2");

  // False positives
  assert.equal(classifyStandaloneCandidate("Yours sincerely,", isolated).kind, "p");
  assert.equal(classifyStandaloneCandidate("As always, we thank you for your patience", isolated).kind, "p");
  assert.equal(classifyStandaloneCandidate('"Don\'t just do something, stand there!"', isolated).kind, "quote");
  assert.equal(classifyStandaloneCandidate("Other panelist: No!", isolated).kind, "p");
  assert.equal(classifyStandaloneCandidate("Chart 1: Portfolio Concentration", isolated).kind, "p");
  assert.equal(classifyStandaloneCandidate("Source: Marathon Asset Management", isolated).kind, "p");
  assert.equal(classifyStandaloneCandidate("1. First item in a longer explanation here.", isolated).kind, "p");
});

test("smartFormatBlocks rejoins broken wraps, strips boilerplate, and adds visual summaries", () => {
  const blocks = [
    { id: "b1", type: "p", runs: [{ text: "42" }] },
    { id: "b2", type: "p", runs: [{ text: "This sentence began on one page and ended up" }] },
    { id: "b3", type: "p", runs: [{ text: "continuing seamlessly on the next page." }] },
    { id: "b4", type: "p", runs: [{ text: "Capital Allocation" }] },
    { id: "b5", type: "p", runs: [{ text: "Investing requires patience over many years." }] },
    { id: "b6", type: "figure", figureKind: "table", rows: [["2013", "+45.2%"]], runs: [] },
  ];
  const res = smartFormatBlocks(blocks, { stripJunk: true });
  assert.equal(res.blocks[0].type, "p");
  assert.ok(res.blocks[0].runs.map((r) => r.text).join("").includes("continuing seamlessly"));
  assert.equal(res.blocks[1].type, "h3");
  assert.equal(res.blocks[1].runs[0].text, "Capital Allocation");
  assert.equal(res.blocks[3].spokenSummary, "Table: 1 rows including 2013, +45.2%");
});

test("fuzzy reanchor and progress preserve highlights and offsets across splits, merges, and typos", () => {
  const oldArticle = {
    id: "book1",
    title: "Test Book",
    blocks: [
      { id: "b1", type: "p", page: 10, runs: [{ text: "First half of a sentence split across old blocks" }] },
      { id: "b2", type: "p", page: 10, runs: [{ text: "and finished in the second block with “curly quotes” and an exact phrase." }] },
      { id: "b3", type: "p", page: 11, runs: [{ text: "Later Edmond Dantes walked slowly through the corridor toward liberty." }] },
    ],
  };
  const nextArticle = {
    id: "book1",
    title: "Test Book",
    blocks: [
      {
        id: "b1",
        type: "p",
        page: 10,
        runs: [{ text: 'First half of a sentence split across old blocks and finished in the second block with "curly quotes" and an exact phrase.' }],
      },
      { id: "b2", type: "p", page: 11, runs: [{ text: "Later Edmond Dantes walked slowly along the corridor toward liberty." }] },
    ],
  };
  const ctx = createRemapContext(oldArticle, nextArticle);
  const hl1 = remapAnchor(
    { start: { b: "b2", o: 29 }, end: { b: "b2", o: 42 }, quote: "“curly quotes”" },
    ctx
  );
  assert.ok(hl1);
  assert.equal(hl1.start.b, "b1");
  assert.ok(hl1.quote.includes("curly quotes"));

  const cross = remapAnchor(
    { start: { b: "b1", o: 18 }, end: { b: "b2", o: 23 }, quote: "sentence split across old blocks and finished in the second" },
    ctx
  );
  assert.ok(cross);
  assert.equal(cross.start.b, "b1");

  const prog = remapProgress({ block: "b3", off: 6, pct: 0.9, at: 1 }, ctx);
  assert.equal(prog.block, "b2");
  assert.equal(prog.off, 6);
});

test("structural editing transforms remap anchors accurately across split, merge, promote, and aside", () => {
  const article = {
    id: "a1",
    title: "A",
    blocks: [
      { id: "b1", type: "p", runs: [{ text: "Alpha sentence here." }] },
      { id: "b2", type: "p", runs: [{ text: "Beta starts here and continues nicely." }] },
      { id: "b3", type: "p", runs: [{ text: "Gamma sentence." }] },
    ],
  };
  const hAfterSplit = { start: { b: "b2", o: 21 }, end: { b: "b2", o: 30 }, quote: "continues" };

  // Split b2 at offset 16 ("Beta starts here" | "and continues nicely.")
  const sp = splitBlockAt(article, "b2", 16);
  const remappedAfterSplit = remapAnchorWithPoint(hAfterSplit, sp.mapPoint, article, sp.article);
  assert.ok(remappedAfterSplit);
  assert.equal(remappedAfterSplit.start.b, sp.createdBlockId);
  const splitRightText = sp.article.blocks.find((b) => b.id === sp.createdBlockId).runs.map((r) => r.text).join("");
  assert.equal(splitRightText.slice(remappedAfterSplit.start.o, remappedAfterSplit.end.o), "continues");

  // Merge created right block back into b2
  const mg = mergeBlockWithPrev(sp.article, sp.createdBlockId);
  const remappedBack = remapAnchorWithPoint(remappedAfterSplit, mg.mapPoint, sp.article, mg.article);
  assert.ok(remappedBack);
  assert.equal(remappedBack.start.b, "b2");
  const mergedText = mg.article.blocks.find((b) => b.id === "b2").runs.map((r) => r.text).join("");
  assert.equal(mergedText.slice(remappedBack.start.o, remappedBack.end.o), "continues");

  // Promote b1 -> h2, toggle aside, merge with next, delete block
  const pr = setBlockType(article, "b1", "h2");
  assert.equal(pr.article.blocks[0].type, "h2");
  const as = toggleBlockAside(article, "b3");
  assert.equal(as.article.blocks[2].aside, true);
  const mn = mergeBlockWithNext(article, "b1");
  assert.equal(mn.article.blocks.length, 2);
  const del = deleteBlock(article, "b3");
  assert.equal(del.article.blocks.length, 2);
});

test("applyAdjudicationDecisions resolves cases by blockId, not by stale blockIndex", () => {
  const mk = (id, text) => ({ id, type: "p", runs: [{ text }] });
  // Extra blocks sit before the cases, so each case's blockIndex points at the wrong block.
  const blocks = [
    mk("x0", "Inserted one"),
    mk("x1", "Inserted two"),
    mk("x2", "Inserted three"),
    mk("a", "Chapter One"),
    mk("b", "Some prose that must stay prose."),
    mk("c", "Source: a caption"),
  ];
  const base = { kind: "heading", ruleDecision: "p", confidence: 0.5, signals: [] };
  const cases = [
    { ...base, id: "c1", blockId: "a", blockIndex: 0, candidateText: "Chapter One" },
    { ...base, id: "c2", blockId: "c", blockIndex: 1, candidateText: "Source: a caption" },
  ];
  const decisions = [
    { id: "c1", decision: "h2" },
    { id: "c2", decision: "drop" },
  ];
  const out = applyAdjudicationDecisions(blocks, cases, decisions);

  assert.equal(out.find((b) => b.id === "a").type, "h2");
  assert.equal(out.find((b) => b.id === "c"), undefined);
  for (const id of ["x0", "x1", "x2", "b"]) assert.equal(out.find((b) => b.id === id).type, "p");
  assert.deepEqual(out.map((b) => b.id), ["x0", "x1", "x2", "a", "b"]);
});
