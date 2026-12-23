/**
 * W3C-inspired multi-tier fuzzy TextQuoteSelector & reading-offset remapping.
 * Pure TS (no DOM/browser APIs) so re-formats and structural edits never lose
 * highlights, notes, or reading position (e.g., mid-way through Monte Cristo).
 */

import { blockText, type Article, type Block } from "./article";

export type BlockPoint = { b: string; o: number };
export type AnchorLike = { start: BlockPoint; end: BlockPoint; quote: string };
export type ProgressLike = { block: string; off?: number; pct: number; at: number };

type NormMap = {
  norm: string;
  /** Original raw string index at normalized char `k`. */
  rawStart: number[];
  /** Exclusive original raw end index after normalized char `k`. */
  rawEnd: number[];
};

const DASH_RE = /[\u2013\u2014]/;
const SQUOTE_RE = /[\u2018\u2019]/;
const DQUOTE_RE = /[\u201C\u201D]/;

export function buildNormMap(raw: string): NormMap {
  let norm = "";
  const rawStart: number[] = [];
  const rawEnd: number[] = [];
  let inSpace = true;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (/\s/.test(ch)) {
      if (!inSpace && norm.length > 0) {
        norm += " ";
        rawStart.push(i);
        rawEnd.push(i + 1);
        inSpace = true;
      } else if (norm.length > 0 && rawEnd.length > 0 && norm[norm.length - 1] === " ") {
        rawEnd[rawEnd.length - 1] = i + 1;
      }
      continue;
    }
    inSpace = false;
    let out = ch;
    if (SQUOTE_RE.test(ch)) out = "'";
    else if (DQUOTE_RE.test(ch)) out = '"';
    else if (DASH_RE.test(ch)) out = "-";
    norm += out;
    rawStart.push(i);
    rawEnd.push(i + 1);
  }
  if (norm.endsWith(" ")) {
    norm = norm.slice(0, -1);
    rawStart.pop();
    rawEnd.pop();
  }
  return { norm, rawStart, rawEnd };
}

export const normalizeText = (s: string): string => buildNormMap(s).norm;

const tokensOf = (s: string): string[] =>
  s.toLowerCase().match(/\p{L}+|\p{N}+/gu) ?? [];

function tokenF1(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const countsB = new Map<string, number>();
  for (const w of b) countsB.set(w, (countsB.get(w) ?? 0) + 1);
  let overlap = 0;
  for (const w of a) {
    const c = countsB.get(w) ?? 0;
    if (c > 0) {
      overlap++;
      countsB.set(w, c - 1);
    }
  }
  return (2 * overlap) / (a.length + b.length);
}

function nearestIndex(hits: number[], guess: number): number {
  return hits.reduce((best, i) => (Math.abs(i - guess) < Math.abs(best - guess) ? i : best));
}

function guessNewBlockIndex(
  oldBlockId: string | undefined,
  oldBlocks: Block[],
  nextBlocks: Block[],
  fallbackPct = 0
): number {
  if (!nextBlocks.length) return 0;
  const oi = oldBlockId ? oldBlocks.findIndex((b) => b.id === oldBlockId) : -1;
  if (oi >= 0) {
    const page = oldBlocks[oi].page;
    if (page !== undefined) {
      const byPage = nextBlocks.findIndex((b) => (b.page ?? 0) >= page);
      if (byPage >= 0) return byPage;
    }
    return Math.min(
      nextBlocks.length - 1,
      Math.round((oi / Math.max(1, oldBlocks.length)) * nextBlocks.length)
    );
  }
  return Math.min(nextBlocks.length - 1, Math.max(0, Math.round(fallbackPct * nextBlocks.length)));
}

/** Match `quote` inside `texts[i]` or across small multi-block spans around `guess`. */
function findSpanInBlocks(
  quote: string,
  blocks: Block[],
  texts: string[],
  normMaps: NormMap[],
  guess: number,
  minF1 = 0.72
): { startBlockIdx: number; startOff: number; endBlockIdx: number; endOff: number } | null {
  const nq = normalizeText(quote);
  const dehypNq = nq.replace(/([a-z])-([a-z])/gi, "$1$2");

  // Tier 1: Exact substring match in a single block (nearest to guess)
  const exactHits = texts.flatMap((t, i) => (t.includes(quote) ? [i] : []));
  if (exactHits.length) {
    const bi = nearestIndex(exactHits, guess);
    const o = texts[bi].indexOf(quote);
    return { startBlockIdx: bi, startOff: o, endBlockIdx: bi, endOff: o + quote.length };
  }

  // Tier 2: Normalized whitespace / curly quote / de-hyphenated match in a single block
  if (nq.length >= 6) {
    for (const qCandidate of nq === dehypNq ? [nq] : [nq, dehypNq]) {
      const hits = normMaps.flatMap((m, i) => (m.norm.includes(qCandidate) ? [i] : []));
      if (hits.length) {
        const bi = nearestIndex(hits, guess);
        const m = normMaps[bi];
        const idx = m.norm.indexOf(qCandidate);
        const sOff = m.rawStart[idx] ?? 0;
        const eOff = m.rawEnd[idx + qCandidate.length - 1] ?? texts[bi].length;
        return { startBlockIdx: bi, startOff: sOff, endBlockIdx: bi, endOff: eOff };
      }
    }
  }

  // Tier 3: Cross-block span match (when a highlighted paragraph split across 2-3 blocks)
  if (nq.length >= 10) {
    const windowRadius = Math.max(40, Math.ceil(blocks.length * 0.2));
    const minI = Math.max(0, guess - windowRadius);
    const maxI = Math.min(blocks.length - 2, guess + windowRadius);

    // A span match starts inside block i: the quote's first 12 characters are in it, or the quote starts in its last few
    // characters. Anything else cannot match there (and joining and normalising three blocks for every i is what
    // made a mark that could not be found take seconds in a long book).
    const head = nq.slice(0, 12);
    const startsIn = (ni: string) => {
      if (ni.includes(head)) return true;
      for (let k = Math.min(11, ni.length, nq.length); k >= 1; k--) if (ni.endsWith(nq.slice(0, k))) return true;
      return false;
    };
    const checkSpanRange = (from: number, to: number) => {
      for (let i = from; i <= to; i++) {
        if (!startsIn(normMaps[i].norm)) continue;
        for (const spanLen of [2, 3]) {
          if (i + spanLen > blocks.length) continue;
          const parts = texts.slice(i, i + spanLen);
          const joinedRaw = parts.join(" ");
          const jm = buildNormMap(joinedRaw);
          const at = jm.norm.indexOf(nq);
          if (at >= 0) {
            const rawStartAll = jm.rawStart[at] ?? 0;
            const rawEndAll = jm.rawEnd[at + nq.length - 1] ?? joinedRaw.length;
            let cursor = 0;
            let startBlockIdx = i;
            let startOff = 0;
            let endBlockIdx = i;
            let endOff = 0;
            for (let k = 0; k < spanLen; k++) {
              const pLen = parts[k].length;
              const pEnd = cursor + pLen;
              if (rawStartAll >= cursor && rawStartAll <= pEnd) {
                startBlockIdx = i + k;
                startOff = rawStartAll - cursor;
              }
              if (rawEndAll >= cursor && rawEndAll <= pEnd) {
                endBlockIdx = i + k;
                endOff = rawEndAll - cursor;
              }
              cursor = pEnd + 1;
            }
            return { startBlockIdx, startOff, endBlockIdx, endOff };
          }
        }
      }
      return null;
    };

    const near = checkSpanRange(minI, maxI);
    if (near) return near;
    if (minI > 0 || maxI < blocks.length - 2) {
      const full = checkSpanRange(0, blocks.length - 2);
      if (full) return full;
    }
  }

  // Tier 4: Bounded token-F1 fuzzy search around expected location (handles typo/hyphen diffs)
  const qToks = tokensOf(quote);
  if (qToks.length >= 3) {
    const radius = Math.max(45, Math.ceil(blocks.length * 0.14));
    const from = Math.max(0, guess - radius);
    const to = Math.min(blocks.length - 1, guess + radius);
    let bestScore = 0;
    let bestBlock = -1;

    for (let i = from; i <= to; i++) {
      const bt = tokensOf(texts[i]);
      if (bt.length < 2) continue;
      // Exact prefix/subsequence F1 check: compare qToks against full block if <= qToks * 1.5, else sliding window
      let score = 0;
      if (bt.length <= qToks.length * 1.4) {
        score = tokenF1(qToks, bt);
      } else {
        const wLen = Math.min(bt.length, qToks.length + 3);
        const step = Math.max(1, Math.floor(qToks.length / 4));
        for (let s = 0; s <= bt.length - Math.min(bt.length, qToks.length - 1); s += step) {
          const f1 = tokenF1(qToks, bt.slice(s, s + wLen));
          if (f1 > score) score = f1;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestBlock = i;
      }
    }

    if (bestBlock >= 0 && bestScore >= minF1) {
      const firstWord = qToks[0];
      const lastWord = qToks[qToks.length - 1];
      const bLower = texts[bestBlock].toLowerCase();
      const sAt = bLower.indexOf(firstWord);
      const eAt = bLower.indexOf(lastWord, sAt >= 0 ? sAt : 0);
      const startOff = sAt >= 0 ? sAt : 0;
      const endOff =
        eAt >= startOff ? Math.min(texts[bestBlock].length, eAt + lastWord.length) : texts[bestBlock].length;
      return { startBlockIdx: bestBlock, startOff, endBlockIdx: bestBlock, endOff };
    }
  }

  return null;
}

export type RemapContext = {
  oldBlocks: Block[];
  nextBlocks: Block[];
  nextTexts: string[];
  nextNormMaps: NormMap[];
  nextOffsets: number[];
  totalChars: number;
};

/**
 * Normalised copies of the new blocks, made when first looked at. Most marks are found by an exact match and never
 * need them, and making all of them for a 1200-page book is half a second of one task.
 */
function lazyNormMaps(texts: string[]): NormMap[] {
  const memo = new Map<number, NormMap>();
  const isIndex = (k: string | symbol): k is string => typeof k === "string" && /^\d+$/.test(k);
  return new Proxy(new Array<NormMap>(texts.length), {
    get(t, k, r) {
      if (!isIndex(k)) return Reflect.get(t, k, r);
      const i = Number(k);
      if (i >= texts.length) return undefined;
      let m = memo.get(i);
      if (!m) memo.set(i, (m = buildNormMap(texts[i])));
      return m;
    },
    has: (t, k) => (isIndex(k) ? Number(k) < texts.length : Reflect.has(t, k)),
  });
}

/** Makes the normalised blocks in slices, letting the page run between them, for a swap that has marks to move over a long book. */
export async function warmRemapContext(ctx: RemapContext, sliceMs = 12): Promise<void> {
  let t = performance.now();
  for (let i = 0; i < ctx.nextTexts.length; i++) {
    void ctx.nextNormMaps[i];
    if (performance.now() - t > sliceMs) {
      await new Promise((r) => setTimeout(r));
      t = performance.now();
    }
  }
}

export function createRemapContext(oldArticle: Article | null, nextArticle: Article): RemapContext {
  const nextBlocks = nextArticle.blocks;
  const nextTexts = nextBlocks.map(blockText);
  const nextNormMaps = lazyNormMaps(nextTexts);
  const nextOffsets: number[] = [];
  let sum = 0;
  for (let i = 0; i < nextTexts.length; i++) {
    nextOffsets[i] = sum;
    sum += nextTexts[i].length;
  }
  return {
    oldBlocks: oldArticle?.blocks ?? [],
    nextBlocks,
    nextTexts,
    nextNormMaps,
    nextOffsets,
    totalChars: Math.max(1, sum),
  };
}

export function remapAnchor(a: AnchorLike, ctx: RemapContext): AnchorLike | null {
  const { oldBlocks, nextBlocks, nextTexts, nextNormMaps } = ctx;
  if (!nextBlocks.length) return null;

  // Fast exact check when block IDs & offsets haven't moved
  const directIdx = nextBlocks.findIndex((b) => b.id === a.start.b);
  if (
    a.start.b === a.end.b &&
    directIdx >= 0 &&
    nextTexts[directIdx].slice(a.start.o, a.end.o) === a.quote
  ) {
    return a;
  }

  if (a.quote.trim().length < 4) return null;
  const guess = guessNewBlockIndex(a.start.b, oldBlocks, nextBlocks, 0);
  const hit = findSpanInBlocks(a.quote, nextBlocks, nextTexts, nextNormMaps, guess, 0.72);
  if (!hit) return null;

  const startBlock = nextBlocks[hit.startBlockIdx];
  const endBlock = nextBlocks[hit.endBlockIdx];
  const actualQuote =
    hit.startBlockIdx === hit.endBlockIdx
      ? nextTexts[hit.startBlockIdx].slice(hit.startOff, hit.endOff)
      : a.quote;

  return {
    start: { b: startBlock.id, o: hit.startOff },
    end: { b: endBlock.id, o: hit.endOff },
    quote: actualQuote || a.quote,
  };
}

export function remapProgress(p: ProgressLike, ctx: RemapContext): ProgressLike {
  const { oldBlocks, nextBlocks, nextTexts, nextNormMaps, nextOffsets, totalChars } = ctx;
  if (!nextBlocks.length) return p;

  const oi = oldBlocks.findIndex((b) => b.id === p.block);
  const oldText = oi >= 0 ? blockText(oldBlocks[oi]) : "";
  const guess = guessNewBlockIndex(p.block, oldBlocks, nextBlocks, p.pct);
  const off = Math.max(0, Math.min(oldText.length, p.off ?? 0));

  // First try locating exact text right at the saved offset
  if (oldText.length >= 8) {
    const forwardSnip = oldText.slice(off, off + 90).trim();
    const aroundSnip = oldText.slice(Math.max(0, off - 24), off + 72).trim();

    if (forwardSnip.length >= 12) {
      const fHit = findSpanInBlocks(forwardSnip, nextBlocks, nextTexts, nextNormMaps, guess, 0.62);
      if (fHit) {
        const b = nextBlocks[fHit.startBlockIdx];
        const pct = Math.min(1, (nextOffsets[fHit.startBlockIdx] + fHit.startOff) / totalChars);
        return { block: b.id, off: fHit.startOff, pct, at: Date.now() };
      }
    }
    if (aroundSnip.length >= 12) {
      const aHit = findSpanInBlocks(aroundSnip, nextBlocks, nextTexts, nextNormMaps, guess, 0.58);
      if (aHit) {
        const b = nextBlocks[aHit.startBlockIdx];
        const targetOff = Math.min(
          nextTexts[aHit.startBlockIdx].length,
          aHit.startOff + Math.min(24, off)
        );
        const pct = Math.min(1, (nextOffsets[aHit.startBlockIdx] + targetOff) / totalChars);
        return { block: b.id, off: targetOff, pct, at: Date.now() };
      }
    }
  }

  // Fallback to nearest block at same page/proportion
  const to = Math.max(0, Math.min(nextBlocks.length - 1, guess));
  return {
    block: nextBlocks[to].id,
    pct: Math.min(1, Math.max(0, nextOffsets[to] / totalChars)),
    at: Date.now(),
  };
}
