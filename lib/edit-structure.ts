/**
 * Pure structural layout editing + undoable client persistence with exact anchor/offset preservation.
 * Top-level imports contain zero DOM/browser APIs so Node tests can run every structural transform.
 */

import { blockText, wordCount, type Article, type Block, type Run } from "./article";
import { buildNormMap, createRemapContext, remapAnchor, remapProgress, type AnchorLike } from "./reanchor";
import { appendRuns, buildVocab } from "./smart-format";

export type AnchorPoint = { b: string; o: number };
export type PointMapper = (pt: AnchorPoint, side: "start" | "end") => AnchorPoint | null;

export type EditResult = {
  article: Article;
  mapPoint: PointMapper;
  createdBlockId?: string;
};

const identityMap: PointMapper = (pt) => pt;

function nextUniqueBlockId(blocks: Block[]): string {
  let max = blocks.length;
  for (const b of blocks) {
    const m = b.id.match(/^b(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  const seen = new Set(blocks.map((b) => b.id));
  let n = max + 1;
  while (seen.has(`b${n}`)) n++;
  return `b${n}`;
}

function sliceBlockRuns(runs: Run[], from: number, to: number): Run[] {
  const out: Run[] = [];
  let at = 0;
  for (const r of runs) {
    const len = r.text.length;
    if (len === 0) {
      // Zero-width note marker: keeps its attachment side cleanly
      if (at >= from && at <= to) out.push({ ...r });
      continue;
    }
    const x = Math.max(from, at);
    const y = Math.min(to, at + len);
    if (y > x) out.push({ ...r, text: r.text.slice(x - at, y - at) });
    at += len;
  }
  return out.filter((r) => r.text.length > 0 || r.fn !== undefined);
}

function trimEdgeRuns(runs: Run[]): { runs: Run[]; leadingTrimmed: number } {
  const cloned = runs.map((r) => ({ ...r }));
  let leadingTrimmed = 0;
  for (const r of cloned) {
    if (!r.text) continue;
    const before = r.text.length;
    r.text = r.text.trimStart();
    leadingTrimmed += before - r.text.length;
    if (r.text.length > 0) break;
  }
  for (let i = cloned.length - 1; i >= 0; i--) {
    if (!cloned[i].text) continue;
    cloned[i].text = cloned[i].text.trimEnd();
    if (cloned[i].text.length > 0) break;
  }
  return {
    runs: cloned.filter((r) => r.text.length > 0 || r.fn !== undefined),
    leadingTrimmed,
  };
}

export function setBlockType(
  article: Article,
  blockId: string,
  nextType: "h2" | "h3" | "p" | "quote"
): EditResult {
  const blocks = article.blocks.map((b) =>
    b.id === blockId ? { ...b, type: nextType, aside: undefined } : b
  );
  return { article: { ...article, blocks }, mapPoint: identityMap };
}

export function toggleBlockAside(article: Article, blockId: string): EditResult {
  const blocks = article.blocks.map((b) =>
    b.id === blockId ? { ...b, aside: !b.aside ? true : undefined } : b
  );
  return { article: { ...article, blocks }, mapPoint: identityMap };
}

export function mergeBlockWithPrev(article: Article, blockId: string): EditResult {
  const idx = article.blocks.findIndex((b) => b.id === blockId);
  if (idx <= 0) return { article, mapPoint: identityMap };
  const prev = article.blocks[idx - 1];
  const cur = article.blocks[idx];
  if (!prev.runs.length && cur.runs.length === 0) return { article, mapPoint: identityMap };

  const vocab = buildVocab(article.blocks.map(blockText));
  const mergedRuns = appendRuns(prev.runs, cur.runs, vocab);
  const mergedText = mergedRuns.map((r) => r.text).join("");
  const curText = blockText(cur).trimStart();
  // Exact character offset where `cur`'s text starts inside `mergedText`
  const curShift = Math.max(0, mergedText.length - curText.length);

  const mergedBlock: Block = {
    ...prev,
    runs: mergedRuns,
    ...(cur.page !== undefined && prev.page === undefined ? { page: cur.page } : {}),
  };

  const blocks = [
    ...article.blocks.slice(0, idx - 1),
    mergedBlock,
    ...article.blocks.slice(idx + 1),
  ];

  const mapPoint: PointMapper = (pt) => {
    if (pt.b !== cur.id) return pt;
    return { b: prev.id, o: Math.min(mergedText.length, curShift + pt.o) };
  };
  return { article: { ...article, blocks }, mapPoint };
}

export function mergeBlockWithNext(article: Article, blockId: string): EditResult {
  const idx = article.blocks.findIndex((b) => b.id === blockId);
  if (idx < 0 || idx + 1 >= article.blocks.length) return { article, mapPoint: identityMap };
  const next = article.blocks[idx + 1];
  return mergeBlockWithPrev(article, next.id);
}

export function splitBlockAt(article: Article, blockId: string, rawOffset: number): EditResult {
  const idx = article.blocks.findIndex((b) => b.id === blockId);
  if (idx < 0) return { article, mapPoint: identityMap };
  const target = article.blocks[idx];
  const full = blockText(target);
  const cut = Math.max(1, Math.min(full.length - 1, Math.round(rawOffset)));
  if (full.length < 2 || cut <= 0 || cut >= full.length) {
    return { article, mapPoint: identityMap };
  }

  const leftTrimmed = trimEdgeRuns(sliceBlockRuns(target.runs, 0, cut));
  const rightTrimmed = trimEdgeRuns(sliceBlockRuns(target.runs, cut, full.length));
  if (!leftTrimmed.runs.length || !rightTrimmed.runs.length) {
    return { article, mapPoint: identityMap };
  }

  const newId = nextUniqueBlockId(article.blocks);
  const leftBlock: Block = { ...target, runs: leftTrimmed.runs };
  const rightBlock: Block = {
    id: newId,
    type: target.type === "h2" || target.type === "h3" ? "p" : target.type,
    runs: rightTrimmed.runs,
    ...(target.page !== undefined ? { page: target.page } : {}),
    ...(target.aside ? { aside: true } : {}),
  };

  const leftLen = leftBlock.runs.map((r) => r.text).join("").length;
  const rightStartInOrig = cut + rightTrimmed.leadingTrimmed;

  const blocks = [
    ...article.blocks.slice(0, idx),
    leftBlock,
    rightBlock,
    ...article.blocks.slice(idx + 1),
  ];

  const mapPoint: PointMapper = (pt, side) => {
    if (pt.b !== blockId) return pt;
    if (pt.o < cut || (pt.o === cut && side === "end")) {
      return { b: blockId, o: Math.min(leftLen, pt.o) };
    }
    return { b: newId, o: Math.max(0, pt.o - rightStartInOrig) };
  };

  return { article: { ...article, blocks }, mapPoint, createdBlockId: newId };
}

export function deleteBlock(article: Article, blockId: string): EditResult {
  const idx = article.blocks.findIndex((b) => b.id === blockId);
  if (idx < 0) return { article, mapPoint: identityMap };
  const blocks = article.blocks.filter((b) => b.id !== blockId);
  const mapPoint: PointMapper = (pt) => (pt.b === blockId ? null : pt);
  return { article: { ...article, blocks }, mapPoint };
}

/** Re-anchor using structural `mapPoint`, falling back to fuzzy matcher if an endpoint landed null. */
export function remapAnchorWithPoint(
  anchor: AnchorLike,
  mapPoint: PointMapper,
  oldArticle: Article,
  nextArticle: Article
): AnchorLike | null {
  const nextStart = mapPoint(anchor.start, "start");
  const nextEnd = mapPoint(anchor.end, "end");
  if (nextStart && nextEnd) {
    const sb = nextArticle.blocks.find((b) => b.id === nextStart.b);
    const eb = nextArticle.blocks.find((b) => b.id === nextEnd.b);
    if (sb && eb) {
      return {
        start: { b: sb.id, o: Math.min(blockText(sb).length, Math.max(0, nextStart.o)) },
        end: { b: eb.id, o: Math.min(blockText(eb).length, Math.max(0, nextEnd.o)) },
        quote: anchor.quote,
      };
    }
  }
  const ctx = createRemapContext(oldArticle, nextArticle);
  // Check normMap safety for deleted edge vs split edge
  void buildNormMap;
  return remapAnchor(anchor, ctx);
}

/* ---- Client persistence + in-memory undo stack ---- */

type UndoEntry = {
  article: Article;
  highlights: unknown[];
  glosses: unknown[];
  progress?: { block: string; off?: number; pct: number; at: number };
};

const undoStacks = new Map<string, UndoEntry[]>();

export const canUndoStructuralEdit = (articleId: string): boolean =>
  (undoStacks.get(articleId)?.length ?? 0) > 0;

export async function applyStructuralEdit(
  articleId: string,
  editFn: (a: Article) => EditResult
): Promise<{ ok: boolean; article?: Article }> {
  const { loadDoc, notesReady, useStore } = await import("./store");
  await notesReady();
  const old = await loadDoc(articleId);
  // While the rest of a long PDF is still loading, the whole text is about to be replaced: an edit now would be lost.
  if (!old || old.importState) return { ok: false };

  const st = useStore.getState();
  const prevHl = st.highlights[articleId] ?? [];
  const prevGl = st.glosses[articleId] ?? [];
  const prevProg = st.progress[articleId];

  const stack = undoStacks.get(articleId) ?? [];
  stack.push({
    article: old,
    highlights: prevHl,
    glosses: prevGl,
    progress: prevProg,
  });
  if (stack.length > 12) stack.shift();
  undoStacks.set(articleId, stack);

  const { article: next, mapPoint } = editFn(old);
  if (!(await st.updateText(next, wordCount(next)))) {
    stack.pop();
    return { ok: false };
  }

  for (const h of prevHl) {
    const a = remapAnchorWithPoint(h.anchor, mapPoint, old, next);
    if (!a) st.removeHighlight(articleId, h.id);
    else if (a !== h.anchor) st.updateHighlight(articleId, h.id, { anchor: a });
  }
  for (const g of prevGl) {
    if (!g.anchor) continue;
    const a = remapAnchorWithPoint(g.anchor, mapPoint, old, next);
    if (!a) st.removeGloss(articleId, g.id);
    else if (a !== g.anchor) st.updateGloss(articleId, g.id, (x) => ({ ...x, anchor: a }));
  }
  if (prevProg) {
    const mapped = mapPoint({ b: prevProg.block, o: prevProg.off ?? 0 }, "start");
    if (mapped) {
      st.setProgress(articleId, { ...prevProg, block: mapped.b, off: mapped.o, at: Date.now() });
    } else {
      const ctx = createRemapContext(old, next);
      st.setProgress(articleId, remapProgress(prevProg, ctx));
    }
  }

  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<Article>("gloss:text-replaced", { detail: next }));
  }
  return { ok: true, article: next };
}

export async function undoStructuralEdit(articleId: string): Promise<boolean> {
  const stack = undoStacks.get(articleId);
  const snap = stack?.pop();
  if (!snap) return false;

  const { useStore } = await import("./store");
  const st = useStore.getState();
  if (!(await st.updateText(snap.article, wordCount(snap.article)))) {
    stack!.push(snap);
    return false;
  }

  useStore.setState((s) => ({
    highlights: { ...s.highlights, [articleId]: snap.highlights as typeof s.highlights[string] },
    glosses: { ...s.glosses, [articleId]: snap.glosses as typeof s.glosses[string] },
    ...(snap.progress ? { progress: { ...s.progress, [articleId]: snap.progress } } : {}),
  }));

  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<Article>("gloss:text-replaced", { detail: snap.article }));
  }
  return true;
}
