/**
 * Pure geometric PDF layout analyzer (zero DOM/browser imports).
 * Reconstructs visual lines, strips repeating headers/footers/letterheads/disclaimers,
 * detects scanned pages, tables, charts, and vector diagrams as crop boxes,
 * preserves italics/bold/block quotes/footnotes, merges multi-line title blocks into one heading,
 * and scores standalone headings while emitting low-confidence cases for hybrid review.
 */

import type {
  LayoutBlock,
  PageComplexityStats,
  VectorGraphics,
} from "@llamaindex/liteparse-wasm";
import {
  blockText,
  isShouting,
  tidyTitle,
  undash,
  type Block,
  type CropBox,
  type FigureKind,
  type Run,
} from "./article";
import {
  classifyStandaloneCandidate,
  defaultVisualSummary,
  looksLikeCaption,
  looksLikeChapterHeading,
  looksLikeQuoteLine,
  looksLikeSignatoryAfterSignOff,
  looksLikeSignOff,
  normalizeCandidate,
  type AmbiguousCase,
} from "./smart-format";

export type PageItem = {
  text: string;
  x: number;
  y: number;
  width: number;
  /** Font size and box height, when the text layer reports them. */
  size?: number;
  height?: number;
  fontName?: string;
  fontWeight?: number;
};

export type PageData = {
  blocks: LayoutBlock[];
  items: PageItem[];
  width?: number;
  height?: number;
  vectors?: VectorGraphics;
  complexity?: PageComplexityStats;
};

export type Piece = Block & {
  fresh?: boolean;
  lastLineFill?: number;
  noJoinBefore?: boolean;
  noJoinAfter?: boolean;
  headingConfidence?: number;
  caseTag?: string;
  /** A merged title block: "section" has body text after it on the page, "lone" (a cover, a part page) does not. */
  titleBlock?: "section" | "lone";
};

export const JOIN_SENTINEL = "\u0001";

/** Many Word/Quartz PDFs put CTM scale in height while fontSize stays 1.0. */
export const effSize = (i: Pick<PageItem, "size" | "height">): number =>
  i.size !== undefined && i.size > 2 ? i.size : i.height && i.height > 1 ? i.height : 12;

export function bodySizeFromPages(byPage: Map<number, PageData>): number {
  const hist = new Map<number, number>();
  for (const pd of byPage.values()) {
    for (const it of pd.items) {
      const sz = effSize(it);
      if (sz < 5) continue;
      const bucket = Math.round(sz * 10) / 10;
      hist.set(bucket, (hist.get(bucket) ?? 0) + Math.max(1, it.text.trim().length));
    }
  }
  return [...hist].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 12;
}

const isItalicFont = (fontName?: string): boolean =>
  Boolean(fontName && /italic|oblique|ital\b|slant|[A-Z][a-z]+-(?:It|Ita|Obl)\b/i.test(fontName));

const isBoldFont = (fontName?: string, weight?: number): boolean =>
  (weight !== undefined && weight >= 600) ||
  Boolean(fontName && /bold|black|heavy|demi|semi|(?:Bd|Blk)\b/i.test(fontName));

const MARKER = /^(\d{1,3}|[*†‡§])(?![\p{L}\d])/u;

/** Note markers: raised/small number or symbol glued to the end of a word. */
export function pageMarkers(items: PageItem[], body: number): Map<PageItem, string> {
  const found = new Map<PageItem, string>();
  if (!body) return found;
  for (const it of items) {
    const sz = effSize(it);
    if (sz > body * 0.85) continue;
    const label = it.text.trim().match(MARKER)?.[1];
    if (!label) continue;
    const lead = items.find(
      (o) => o !== it && Math.abs(o.y - it.y) <= 7 && Math.abs(o.x + o.width - it.x) <= 4 && o.x < it.x
    );
    if (lead && (effSize(lead) > body * 0.85 || it.text.trim() === label || it.y <= lead.y - 2)) {
      found.set(it, label);
    }
  }
  return found;
}

type VLine = {
  y: number;
  x1: number;
  x2: number;
  size: number;
  bold: boolean;
  italic: boolean;
  items: PageItem[];
  runs: Run[];
  text: string;
  gapXCount: number;
};

const SENTINEL_RE = /\u0002(\d+)\u0003/;

function itemsToLines(
  items: PageItem[],
  markers: Map<PageItem, string>,
  labels: string[],
  body: number
): VLine[] {
  if (!items.length) return [];
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const groups: PageItem[][] = [];
  for (const it of sorted) {
    if (!it.text.trim() && !markers.has(it)) continue;
    const last = groups[groups.length - 1];
    if (last) {
      const ref = last.find((o) => !markers.has(o)) ?? last[0];
      const refY = ref.y;
      const refSz = effSize(ref);
      const tol = Math.max(3.2, Math.min(refSz, effSize(it)) * 0.42);
      if (Math.abs(it.y - refY) <= tol) {
        last.push(it);
        continue;
      }
    }
    groups.push([it]);
  }

  return groups.map((g) => {
    g.sort((a, b) => a.x - b.x);
    const runs: Run[] = [];
    let prevEnd = -Infinity;
    let gapXCount = 1;
    let boldChars = 0;
    let italicChars = 0;
    let totalChars = 0;
    const sizeWeights = new Map<number, number>();

    for (let k = 0; k < g.length; k++) {
      const it = g[k];
      const sz = effSize(it);
      const mark = markers.get(it);
      const t = undash(it.text);

      if (mark !== undefined) {
        const idx = labels.push(mark) - 1;
        runs.push({ text: `\u0002${idx}\u0003` });
        const after = t.trim().slice(mark.length);
        if (!after) {
          prevEnd = Math.max(prevEnd, it.x + it.width);
          continue;
        }
        prevEnd = Math.max(prevEnd, it.x + it.width);
        const em = isItalicFont(it.fontName);
        const strong = isBoldFont(it.fontName, it.fontWeight);
        runs.push({
          text: ` ${after.trimStart()}`,
          ...(em ? { em: true } : {}),
          ...(strong ? { strong: true } : {}),
        });
        continue;
      }

      const gap = prevEnd > -Infinity ? it.x - prevEnd : 0;
      if (prevEnd > -Infinity && gap >= Math.max(12, body * 0.92)) gapXCount++;

      const em = isItalicFont(it.fontName);
      const strong = isBoldFont(it.fontName, it.fontWeight);
      const trimmed = t.replace(/\s+/g, " ");
      const len = trimmed.trim().length;
      if (len > 0) {
        totalChars += len;
        if (strong) boldChars += len;
        if (em) italicChars += len;
        const sb = Math.round(sz * 10) / 10;
        sizeWeights.set(sb, (sizeWeights.get(sb) ?? 0) + len);
      }

      const prevRun = runs[runs.length - 1];
      const needSpace =
        prevEnd > -Infinity &&
        gap >= Math.max(1.3, sz * 0.13) &&
        !(prevRun && (/\s$/.test(prevRun.text) || SENTINEL_RE.test(prevRun.text))) &&
        !/^\s/.test(trimmed);

      const textPart = needSpace ? ` ${trimmed.trimStart()}` : trimmed;
      if (textPart) {
        runs.push({
          text: textPart,
          ...(em ? { em: true } : {}),
          ...(strong ? { strong: true } : {}),
        });
      }
      prevEnd = Math.max(prevEnd, it.x + it.width);
    }

    const merged: Run[] = [];
    for (const r of runs) {
      if (!r.text) continue;
      if (r.text.includes("\u0002")) {
        merged.push(r);
        continue;
      }
      const prev = merged[merged.length - 1];
      if (prev && !prev.text.includes("\u0002") && prev.em === r.em && prev.strong === r.strong) {
        prev.text += r.text;
      } else {
        merged.push({ ...r });
      }
    }

    const domSize = [...sizeWeights].sort((a, b) => b[1] - a[1])[0]?.[0] ?? body;
    const x1 = Math.min(...g.map((i) => i.x));
    const x2 = Math.max(...g.map((i) => i.x + i.width));
    const nonMark = g.filter((i) => !markers.has(i));
    const y = nonMark.length ? Math.min(...nonMark.map((i) => i.y)) : g[0].y;
    const plainText = merged
      .map((r) => (r.text.includes("\u0002") ? "" : r.text))
      .join("")
      .replace(/\s+/g, " ")
      .trim();

    return {
      y,
      x1,
      x2,
      size: domSize,
      bold: totalChars > 0 && boldChars / totalChars >= 0.82,
      italic: totalChars > 0 && italicChars / totalChars >= 0.82,
      items: g,
      runs: merged,
      text: plainText,
      gapXCount,
    };
  });
}

function pageDimensions(pd: PageData): { width: number; height: number } {
  if (pd.width && pd.height) return { width: pd.width, height: pd.height };
  const maxX = Math.max(612, ...pd.items.map((i) => i.x + i.width + 36));
  const maxY = Math.max(792, ...pd.items.map((i) => i.y + (i.height ?? 14) + 36));
  return { width: maxX, height: maxY };
}

/** Heading-styled: bolder or larger than body text, short, with letters in it. */
const headingStyled = (l: VLine, body: number): boolean =>
  (l.bold || l.size >= body * 1.12) && l.text.length <= 90 && /[\p{L}\p{N}]/u.test(l.text);

const isBarePageNumLine = (t: string): boolean =>
  /^(?:page\s*)?\d{1,4}\.?(?:\s*(?:of|\/)\s*\d{1,4})?$/i.test(t) ||
  /^[-–—\[(\s]*\d{1,4}[\])\s\-–—]*$/.test(t);

/** Lowercase, digits (page numbers) stripped, whitespace collapsed. */
const normBoilerplateSig = (t: string): string =>
  normalizeCandidate(t).toLowerCase().replace(/\d+/g, "").replace(/\s+/g, " ").trim();

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};

/** Gap from one page to the next page a line appears on, median over the pages it appears on. */
const medianPageGap = (pages: Iterable<number>): number => {
  const p = [...pages].sort((a, b) => a - b);
  return median(p.slice(1).map((n, i) => n - p[i]));
};

/** Runs of lines whose vertical gaps stay within `maxGap`. */
function lineClusters(lines: VLine[], maxGap: number): VLine[][] {
  const out: VLine[][] = [];
  for (const l of lines) {
    const cur = out[out.length - 1];
    if (cur && l.y - cur[cur.length - 1].y <= maxGap) cur.push(l);
    else out.push([l]);
  }
  return out;
}

/** True when this line starts a paragraph of running text (not a heading, not a short fragment). */
const isBodyLine = (l: VLine, body: number): boolean => !headingStyled(l, body) && l.text.length >= 40;

/**
 * The clusters at the top of a page, above its first body paragraph, with the one that is the page's title block
 * singled out: the heading-styled cluster closest to the body (or the first one when the page has no body).
 */
function topClusters(lines: VLine[], body: number): { clusters: VLine[][]; title: VLine[] | undefined; hasBody: boolean } {
  const bodyAt = lines.findIndex((l) => isBodyLine(l, body));
  const top = bodyAt < 0 ? lines : lines.slice(0, bodyAt);
  const clusters = lineClusters(top, body * 3);
  const pure = clusters.filter((c) => c.every((l) => headingStyled(l, body)));
  return { clusters, title: bodyAt < 0 ? pure[0] : pure[pure.length - 1], hasBody: bodyAt >= 0 };
}

/**
 * Identify items belonging to running headers/footers, bare page numbers in top/bottom bands,
 * letterheads and sign-off names that repeat across the book, and repeated tiny print.
 * Everything is decided from repetition and position, never from the words themselves. Band lines that recur but
 * not close together (section titles) are kept, and reported in `sectionLabels`.
 */
export function detectGlobalJunk(byPage: Map<number, PageData>, body: number, sectionLabels?: Set<PageItem>): Set<PageItem> {
  const junk = new Set<PageItem>();
  const bandPages = new Map<string, Set<number>>();
  const smallPages = new Map<string, Set<number>>();
  const shortPages = new Map<string, Set<number>>();
  const tinyPrint = new Set<PageItem>();
  const pageLines = new Map<number, { lines: VLine[]; height: number }>();

  type TaggedLine = { line: VLine; inTopBottom: boolean; small: boolean; sig: string };
  const candidates: TaggedLine[] = [];
  const addTo = (m: Map<string, Set<number>>, k: string, page: number) => {
    let s = m.get(k);
    if (!s) m.set(k, (s = new Set()));
    s.add(page);
  };

  for (const [pageNum, pd] of byPage) {
    const { height } = pageDimensions(pd);
    const rough = itemsToLines(pd.items, new Map(), [], body);
    pageLines.set(pageNum, { lines: rough, height });
    for (const ln of rough) {
      const t = ln.text;
      if (!t) continue;
      const inTopBottom = ln.y < height * 0.2 || ln.y > height * 0.87;
      const inBottom = ln.y > height * 0.87;
      const small = (ln.size < body * 0.86 || /^legal\s+footnotes?$/i.test(t)) && !/^(chapter|book|part|letter|appendix)\b/i.test(t);

      if (inTopBottom && (isBarePageNumLine(t) || (inBottom && /^[ivxlc]{1,5}$/i.test(t) && ln.size < body * 0.95))) {
        for (const it of ln.items) junk.add(it);
        continue;
      }

      const sig = normBoilerplateSig(t);
      if (!sig) continue;
      candidates.push({ line: ln, inTopBottom, small, sig });
      if (inTopBottom && t.length <= 120) addTo(bandPages, sig, pageNum);
      if (small && t.length >= 10) addTo(smallPages, sig, pageNum);
      if (t.length <= 70) addTo(shortPages, sig, pageNum);
    }
  }

  // Running header/footer: in the top or bottom band on many pages, and on pages close together. A line that repeats
  // only sparsely (once per section, say) is a section title, not a running head.
  for (const c of candidates) {
    const band = bandPages.get(c.sig);
    const smallSet = smallPages.get(c.sig);
    // Running heads are short and are not sentences: a long line in the band is the start or end of a paragraph.
    const prose = c.line.text.length > 60 || /[.:;!?]$/.test(c.line.text);
    if (c.inTopBottom && !prose && band && band.size >= 3 && medianPageGap(band) <= 2) {
      for (const it of c.line.items) junk.add(it);
    } else if (c.small && smallSet && smallSet.size >= 3) {
      for (const it of c.line.items) tinyPrint.add(it);
    } else if (c.inTopBottom && band && band.size >= 3) {
      for (const it of c.line.items) sectionLabels?.add(it);
    }
  }

  const pagesOf = (l: VLine): Set<number> => shortPages.get(normBoilerplateSig(l.text)) ?? new Set();

  for (const { lines: all } of pageLines.values()) {
    const lines = all.filter((l) => l.text && !l.items.every((it) => junk.has(it))).sort((a, b) => a.y - b.y);

    // Letterhead: a block at the top of the page, above the title and the first paragraph, set apart from what follows,
    // whose lines come back together on other pages (the same line pair on 3 or more of them).
    const { clusters, title } = topClusters(lines, body);
    for (const c of clusters) {
      if (c === title || c.length < 2 || c.some((l) => l.text.length > 70)) continue;
      const next = lines[lines.indexOf(c[c.length - 1]) + 1];
      if (next && next.y - c[c.length - 1].y < body * 2.2) continue;
      const again = c.map(pagesOf).filter((s) => s.size >= 3);
      if (again.length * 2 < c.length || !again.some((s, i) => again.slice(i + 1).some((o) => [...s].filter((n) => o.has(n)).length >= 3))) continue;
      for (const l of c) for (const it of l.items) junk.add(it);
    }

    // Sign-off name: a short name-like line on its own right under a closing ("Yours sincerely"), repeated in other letters.
    lines.forEach((l, i) => {
      const prev = lines[i - 1];
      if (!prev || !looksLikeSignOff(prev.text) || looksLikeSignOff(l.text) || headingStyled(l, body) || pagesOf(l).size < 3) return;
      const words = l.text.split(/\s+/);
      if (words.length < 2 || words.length > 4 || /[.!?:;,]$/.test(l.text)) return;
      for (const it of l.items) junk.add(it);
    });
  }

  for (const it of tinyPrint) junk.add(it);
  return junk;
}

const NUMBERED_LINE = /^(?:[IVXLCDM]{2,}|\d{1,3})[.)]?\s+\S|\s(?:\d{1,4}|[ivxlc]{1,6})$/;

/**
 * What a page holds, for deciding whether its headings are real: how many lines of running text it has, and whether it
 * is a printed contents page (a "Contents" line first, or mostly short lines led or ended by a numeral).
 */
export function pageStats(pd: PageData, body: number, junk: Set<PageItem>): { bodyLines: number; contents: boolean } {
  const lines = itemsToLines(pd.items.filter((i) => !junk.has(i)), new Map(), [], body).filter((l) => l.text);
  const short = lines.filter((l) => l.text.length <= 70);
  const contents =
    (lines.length >= 3 && /^(?:table of )?contents$/i.test(lines[0].text)) ||
    (lines.length >= 6 && short.length >= lines.length * 0.8 && short.filter((l) => NUMBERED_LINE.test(l.text)).length >= lines.length * 0.6);
  return { bodyLines: lines.filter((l) => isBodyLine(l, body)).length, contents };
}

/**
 * The run of heading-styled lines at the very top of a page (a title block that wraps over several lines), or [] when the
 * page does not open with one.
 */
function findTitleRun(lines: VLine[], body: number, pageH: number, labels?: Set<PageItem>): VLine[] {
  const run: VLine[] = [];
  // A chapter marker ("Chapter 3", "IV") over its title keeps its own heading path: notes and the contents key on it.
  // The same goes for a bare number or a list entry.
  if (lines[0] && (looksLikeChapterHeading(lines[0].text).isChapter || /^(?:[ivxlcdm]+|\d{1,3})[.:)]?(?:\s|$)/i.test(lines[0].text))) return run;
  // A plain date line may sit above the title.
  const dated = lines[0] && !headingStyled(lines[0], body) && lines[0].text.length <= 40 && monthYear(lines[0].text) !== null && lines[1] && headingStyled(lines[1], body);
  let ref: VLine | undefined;
  for (const l of dated ? lines.slice(1) : lines) {
    const prev = run[run.length - 1] ?? (dated ? lines[0] : undefined);
    // A title block is set in one style: its lines share a size and weight.
    const odd = ref && (Math.abs(l.size - ref.size) > ref.size * 0.12 || l.bold !== ref.bold);
    // A line that recurs on other pages without being a running head (an author's name) is not part of the title.
    if (!headingStyled(l, body) || odd || l.items.some((it) => labels?.has(it)) || (prev ? l.y - prev.y > body * 8 : l.y > pageH * 0.6)) break;
    ref ??= l;
    run.push(l);
    // A long run of heading-styled lines is a list (a contents page), not a title.
    if (run.length > 4) return [];
  }
  return dated && run.length ? [lines[0], ...run] : run;
}

const MONTH =
  "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const MONTH_YEAR = new RegExp(`\\b${MONTH}\\b\\.?[^\\p{L}\\d]*(?:\\d{1,2}(?:st|nd|rd|th)?[^\\p{L}\\d]*)?((?:19|20)\\d{2})\\b`, "iu");

/** A date line ("For the period ended June 30th, 2006") reduced to "June 2006"; null when the line is more than a date. */
function monthYear(text: string): string | null {
  const m = text.match(MONTH_YEAR);
  if (!m) return null;
  const rest = text.replace(m[0], " ").split(/[^\p{L}]+/u).filter(Boolean);
  if (rest.slice(1).some((w) => /^\p{Lu}/u.test(w))) return null;
  return `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} ${m[2]}`;
}

/** One heading from a title block's lines: the title lines, then the date ("Interim Letter, June 2006"). */
function composeTitle(lines: string[], joiner: string): string {
  const dates: string[] = [];
  const parts: string[] = [];
  for (const t of lines) {
    const d = monthYear(t);
    if (d) dates.push(d);
    else parts.push(t);
  }
  const head = parts.join(joiner).replace(/[\s.,;:]+$/, "");
  const all = [head, ...dates].filter(Boolean).join(", ");
  return /\p{Ll}/u.test(all) ? all : tidyTitle(all);
}

type Rect = { x: number; y: number; x2: number; y2: number };

const rectFromBox = (b: CropBox): Rect => ({ x: b.x, y: b.y, x2: b.x + b.width, y2: b.y + b.height });
const expandRect = (a: Rect, b: Rect): Rect => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  x2: Math.max(a.x2, b.x2),
  y2: Math.max(a.y2, b.y2),
});
const rectsNear = (a: Rect, b: Rect, padX = 18, padY = 18): boolean =>
  !(a.x2 + padX < b.x || b.x2 + padX < a.x || a.y2 + padY < b.y || b.y2 + padY < a.y);

const NUMERIC_TOKEN_RE = /^[-+$£€¥(]?\d[\d.,/]*(?:%|\)|st|nd|rd|th)?$|^N\/?A$|^n\/?m$/i;

function splitLineIntoCells(ln: VLine, body: number): { text: string; x1: number; x2: number }[] {
  const cells: { text: string; x1: number; x2: number }[] = [];
  const colGap = Math.max(12, body * 0.92);
  let curText = "";
  let cx1 = 0;
  let cx2 = -Infinity;

  for (const it of ln.items) {
    const t = it.text.replace(/\s+/g, " ").trim();
    if (!t) continue;
    if (cx2 === -Infinity) {
      curText = t;
      cx1 = it.x;
      cx2 = it.x + it.width;
    } else if (it.x - cx2 >= colGap) {
      cells.push({ text: curText.trim(), x1: cx1, x2: cx2 });
      curText = t;
      cx1 = it.x;
      cx2 = it.x + it.width;
    } else {
      const sp = it.x - cx2 >= Math.max(1.3, effSize(it) * 0.13) ? " " : "";
      curText += sp + t;
      cx2 = Math.max(cx2, it.x + it.width);
    }
  }
  if (curText.trim()) cells.push({ text: curText.trim(), x1: cx1, x2: cx2 });
  return cells;
}

type VisualRegion = {
  kind: FigureKind;
  cropBox: CropBox;
  rows?: string[][];
  captionRuns: Run[];
  spokenSummary: string;
  aside?: boolean;
};

/**
 * Detect scans, data tables (LiteParse + geometric multi-column numeric blocks), charts,
 * and dense vector diagrams on a single page, returning exact crop rectangles + extracted table rows.
 */
function detectVisualRegions(
  pd: PageData,
  pageNum: number,
  body: number,
  nonJunkLines: VLine[],
  pageW: number,
  pageH: number
): VisualRegion[] {
  const comp = pd.complexity;
  const figureBlocks = (pd.blocks ?? []).filter((b) => b.kind === "figure" && b.bbox);
  const totalTextChars = nonJunkLines.reduce((acc, l) => acc + l.text.length, 0);

  const hasFullScan =
    Boolean(comp?.fullPageImage && totalTextChars < 160) ||
    Boolean(comp && comp.largestImageCoverage >= 0.28 && totalTextChars < 160) ||
    Boolean(nonJunkLines.length === 0 && pageNum > 1 && (figureBlocks.length > 0 || (comp?.imageCoverage ?? 0) >= 0.2));

  if (hasFullScan) {
    return [
      {
        kind: "scan",
        cropBox: { x: 0, y: 0, width: pageW, height: pageH },
        captionRuns: [],
        spokenSummary: "Scanned page image (not read aloud)",
        aside: true,
      },
    ];
  }

  const regions: VisualRegion[] = [];
  const consumedLineIdx = new Set<number>();

  const lpTables = (pd.blocks ?? []).filter(
    (b) => (b.kind === "table" || b.kind === "grid_fallback") && b.bbox && b.bbox.width > 80 && b.bbox.height > 20
  );

  type LineCells = {
    idx: number;
    ln: VLine;
    cells: { text: string; x1: number; x2: number }[];
    numericCount: number;
    strong: boolean;
  };

  // A title block's lines (a bold "Report" over a bold date) are heading text, never table rows.
  const titleLines = new Set(findTitleRun(nonJunkLines, body, pageH));

  const rowMeta: LineCells[] = nonJunkLines.map((ln, idx) => {
    const cells = splitLineIntoCells(ln, body);
    let numericCount = 0;
    for (const c of cells) {
      const toks = c.text.split(/\s+/);
      if (toks.some((tk) => NUMERIC_TOKEN_RE.test(tk))) numericCount++;
    }
    const inTitleBlock = titleLines.has(ln);
    // A sentence of prose is not a table row, even inside a table's box.
    const insideLp =
      !inTitleBlock &&
      (numericCount > 0 || ln.text.length <= 60) &&
      lpTables.some(
        (tb) =>
          tb.bbox &&
          ln.y >= tb.bbox.y - 6 &&
          ln.y <= tb.bbox.y + tb.bbox.height + 6 &&
          ln.x2 >= tb.bbox.x - 10 &&
          ln.x1 <= tb.bbox.x + tb.bbox.width + 10
      );
    const looksTabular =
      insideLp ||
      (!inTitleBlock &&
        ((cells.length >= 2 && numericCount >= 2) ||
          (cells.length >= 3 && numericCount >= 1 && ln.text.length < 95)));
    return { idx, ln, cells, numericCount, strong: looksTabular };
  });

  const tableClusters: { indices: number[]; rect: Rect; rows: string[][] }[] = [];
  for (let i = 0; i < rowMeta.length; i++) {
    if (!rowMeta[i].strong) continue;
    const start = i;
    const indices: number[] = [i];
    let rect: Rect = {
      x: rowMeta[i].ln.x1,
      y: rowMeta[i].ln.y - 2,
      x2: rowMeta[i].ln.x2,
      y2: rowMeta[i].ln.y + rowMeta[i].ln.size + 2,
    };

    let j = i + 1;
    while (j < rowMeta.length) {
      const dy = rowMeta[j].ln.y - rect.y2;
      if (dy > 44) break;
      const cur = rowMeta[j];
      const nextStrong = rowMeta[j + 1]?.strong || rowMeta[j + 2]?.strong;
      const isSubheadBetweenTables =
        !cur.strong &&
        nextStrong &&
        cur.ln.text.length <= 75 &&
        (/[:]$/.test(cur.ln.text) ||
          cur.cells.length >= 2 ||
          /since\s+inception|benchmark|calendar\s+year|value\s+of\s+a\s+dollar/i.test(cur.ln.text));

      if (cur.strong || isSubheadBetweenTables) {
        indices.push(j);
        rect = expandRect(rect, {
          x: cur.ln.x1,
          y: cur.ln.y - 2,
          x2: cur.ln.x2,
          y2: cur.ln.y + cur.ln.size + 2,
        });
        j++;
        continue;
      }
      break;
    }

    i = j - 1;
    const strongRows = indices.filter((k) => rowMeta[k].strong).length;
    const totalNumeric = indices.reduce((acc, k) => acc + rowMeta[k].numericCount, 0);
    if (
      strongRows >= 2 &&
      (totalNumeric >= 2 || lpTables.some((tb) => tb.bbox && rectsNear(rect, rectFromBox(tb.bbox), 15, 15)))
    ) {
      let kTop = start - 1;
      while (kTop >= 0 && !consumedLineIdx.has(kTop)) {
        const cand = rowMeta[kTop];
        const dy = rect.y - (cand.ln.y + cand.ln.size);
        if (dy > 32) break;
        const t = cand.ln.text;
        if (titleLines.has(cand.ln)) break;
        const isHeaderRow =
          (cand.cells.length >= 2 && t.length <= 60 && !/[.!?]$/.test(t)) ||
          (/^(table|exhibit)\s*\d/i.test(t) && t.length <= 80) ||
          (/^(to\s+\w+|annualized|trailing|performance|returns?|value\s+of\s+a\s+dollar)/i.test(t) && t.length <= 80);
        if (!isHeaderRow) break;
        indices.unshift(kTop);
        rect = expandRect(rect, {
          x: cand.ln.x1,
          y: cand.ln.y - 2,
          x2: cand.ln.x2,
          y2: cand.ln.y + cand.ln.size + 2,
        });
        kTop--;
      }

      let kBot = indices[indices.length - 1] + 1;
      while (kBot < rowMeta.length) {
        const cand = rowMeta[kBot];
        const dy = cand.ln.y - rect.y2;
        if (dy > 24) break;
        if (!looksLikeCaption(cand.ln.text) && !/^(gross|net|\*\s*[A-Za-z]|all\s+figures)/i.test(cand.ln.text)) break;
        if (cand.ln.text.length > 130) break;
        indices.push(kBot);
        rect = expandRect(rect, {
          x: cand.ln.x1,
          y: cand.ln.y - 2,
          x2: cand.ln.x2,
          y2: cand.ln.y + cand.ln.size + 2,
        });
        kBot++;
      }

      const avgChars = indices.reduce((a, k) => a + rowMeta[k].ln.text.length, 0) / indices.length;
      if (rect.y2 - rect.y > pageH * 0.65 && avgChars > 85 && totalNumeric < 4) continue;

      const rows = indices.map((k) => rowMeta[k].cells.map((c) => c.text));
      const maxCols = Math.max(1, ...rows.map((r) => r.length));
      const normRows = rows.map((r) => [...r, ...Array(maxCols - r.length).fill("")]);
      for (const k of indices) consumedLineIdx.add(k);
      tableClusters.push({ indices, rect, rows: normRows });
    }
  }

  for (const tc of tableClusters) {
    let r = { ...tc.rect };
    if (pd.vectors) {
      for (const l of pd.vectors.lines) {
        const lr = {
          x: Math.min(l.x1, l.x2),
          y: Math.min(l.y1, l.y2),
          x2: Math.max(l.x1, l.x2),
          y2: Math.max(l.y1, l.y2),
        };
        if (rectsNear(r, lr, 10, 12) && lr.x2 - lr.x <= pageW * 0.92) r = expandRect(r, lr);
      }
    }
    const padX = 8;
    const padY = 6;
    const cropBox: CropBox = {
      x: Math.max(4, r.x - padX),
      y: Math.max(4, r.y - padY),
      width: Math.min(pageW - 8, r.x2 + padX) - Math.max(4, r.x - padX),
      height: Math.min(pageH - 8, r.y2 + padY) - Math.max(4, r.y - padY),
    };
    const sum = defaultVisualSummary({ type: "figure", figureKind: "table", rows: tc.rows, runs: [] }) ?? "Table";
    regions.push({
      kind: "table",
      cropBox,
      rows: tc.rows,
      captionRuns: [],
      spokenSummary: sum,
    });
  }

  // Vector diagrams & inline raster figures (Charts / Diagrams / Illustrations)
  const vPrims: Rect[] = [];
  if (pd.vectors) {
    for (const l of pd.vectors.lines) {
      const lx = Math.min(l.x1, l.x2);
      const ly = Math.min(l.y1, l.y2);
      const lx2 = Math.max(l.x1, l.x2);
      const ly2 = Math.max(l.y1, l.y2);
      if (lx2 - lx > pageW * 0.92 && ly2 - ly > pageH * 0.85) continue;
      vPrims.push({ x: lx, y: ly, x2: lx2, y2: ly2 });
    }
    for (const sh of pd.vectors.shapes) {
      const b = sh.bbox;
      if (b.width > pageW * 0.92 && b.height > pageH * 0.85) continue;
      vPrims.push(rectFromBox(b));
    }
  }

  type Component = { rect: Rect; count: number; hasImage: boolean };
  const comps: Component[] = [];
  for (const fb of figureBlocks) {
    if (!fb.bbox || (fb.bbox.width < 55 && fb.bbox.height < 45)) continue;
    comps.push({ rect: rectFromBox(fb.bbox), count: 10, hasImage: true });
  }
  for (const vp of vPrims) {
    if (regions.some((rg) => rg.kind === "table" && rectsNear(rectFromBox(rg.cropBox), vp, 6, 6))) continue;
    comps.push({ rect: vp, count: 1, hasImage: false });
  }

  let mergedAny = true;
  while (mergedAny) {
    mergedAny = false;
    for (let i = 0; i < comps.length; i++) {
      for (let j = i + 1; j < comps.length; j++) {
        if (rectsNear(comps[i].rect, comps[j].rect, 22, 22)) {
          comps[i].rect = expandRect(comps[i].rect, comps[j].rect);
          comps[i].count += comps[j].count;
          comps[i].hasImage ||= comps[j].hasImage;
          comps.splice(j, 1);
          mergedAny = true;
          j--;
        }
      }
    }
  }

  for (const c of comps) {
    const w = c.rect.x2 - c.rect.x;
    const h = c.rect.y2 - c.rect.y;
    if ((!c.hasImage && c.count < 8) || w < 80 || h < 45) continue;

    let box = { ...c.rect };
    const captionLines: string[] = [];

    for (let i = 0; i < nonJunkLines.length; i++) {
      if (consumedLineIdx.has(i)) continue;
      const ln = nonJunkLines[i];
      const lr: Rect = { x: ln.x1, y: ln.y, x2: ln.x2, y2: ln.y + ln.size };
      const inside = rectsNear(box, lr, 14, 14) && ln.x2 - ln.x1 < pageW * 0.75;
      const isAdjCap =
        rectsNear(box, lr, 16, 28) &&
        (looksLikeCaption(ln.text) || /^(slide|chart|figure|exhibit)\s*\d*/i.test(ln.text)) &&
        ln.text.length <= 130;

      if (inside || isAdjCap) {
        consumedLineIdx.add(i);
        box = expandRect(box, lr);
        if (isAdjCap || /^(chart|figure|slide|source|punch)/i.test(ln.text)) captionLines.push(ln.text);
      }
    }

    for (let i = 0; i < nonJunkLines.length; i++) {
      if (consumedLineIdx.has(i)) continue;
      const ln = nonJunkLines[i];
      const lr: Rect = { x: ln.x1, y: ln.y, x2: ln.x2, y2: ln.y + ln.size };
      const aboveClose =
        ln.y + ln.size <= box.y &&
        box.y - (ln.y + ln.size) <= 24 &&
        ln.text.length < 70 &&
        !/[.!?]$/.test(ln.text) &&
        ln.x2 - ln.x1 < pageW * 0.6;
      const belowClose = ln.y >= box.y2 && ln.y - box.y2 <= 24 && ln.text.length < 110 && looksLikeCaption(ln.text);
      if (aboveClose || belowClose) {
        consumedLineIdx.add(i);
        box = expandRect(box, lr);
        captionLines.push(ln.text);
      }
    }

    const joinedCap = normalizeCandidate(captionLines.join(" "));
    const kind: FigureKind = /chart|pie|graph|plot|slide\s*\d/i.test(joinedCap)
      ? "chart"
      : c.count >= 8 && !c.hasImage
        ? "diagram"
        : "image";
    const cropBox: CropBox = {
      x: Math.max(4, box.x - 10),
      y: Math.max(4, box.y - 8),
      width: Math.min(pageW - 8, box.x2 + 10) - Math.max(4, box.x - 10),
      height: Math.min(pageH - 8, box.y2 + 8) - Math.max(4, box.y - 8),
    };
    const spoken =
      defaultVisualSummary({
        type: "figure",
        figureKind: kind,
        alt: joinedCap,
        runs: joinedCap ? [{ text: joinedCap }] : [],
      }) ?? "Graphic";
    regions.push({
      kind,
      cropBox,
      captionRuns: joinedCap ? [{ text: joinedCap }] : [],
      spokenSummary: spoken,
    });
  }

  return regions;
}

function lineOverlapsRegion(ln: VLine, r: VisualRegion): boolean {
  const b = r.cropBox;
  const cy = ln.y + ln.size * 0.45;
  const cx = (ln.x1 + ln.x2) / 2;
  return cy >= b.y - 2 && cy <= b.y + b.height + 2 && cx >= b.x - 4 && cx <= b.x + b.width + 4;
}

const TERMINAL = /[.!?…:;"'”’»)\]*]\s*$/;
const COMMA_QUOTE = /[,\-]['"”’]\s*$/;
const isClosedText = (s: string) => {
  const stripped = s.replace(/\s+\d{1,3}\s*$/, "");
  return (TERMINAL.test(s) && !COMMA_QUOTE.test(s)) || (TERMINAL.test(stripped) && !COMMA_QUOTE.test(stripped));
};

function mergePageRuns(a: Run[], b: Run[], insertJoinMarker: boolean): Run[] {
  const left = a.map((r) => ({ ...r }));
  const right = b.map((r) => ({ ...r }));
  if (!left.length) return right;
  if (!right.length) return left;

  const li = left.map((r) => (r.text.includes("\u0002") ? "" : r.text)).findLastIndex(Boolean);
  if (insertJoinMarker && li >= 0) {
    left[li].text = left[li].text.trimEnd().replace(/-$/, JOIN_SENTINEL);
  } else if (li >= 0) {
    const lt = left[li].text.trimEnd();
    const firstTextIdx = right.findIndex((r) => r.text && !r.text.includes("\u0002"));
    if (firstTextIdx >= 0) right[firstTextIdx].text = right[firstTextIdx].text.trimStart();
    if (/\p{L}-$/u.test(lt)) {
      left[li].text = lt;
    } else {
      left[li].text = `${lt} `;
    }
  }

  const out: Run[] = [];
  for (const r of [...left, ...right]) {
    if (!r.text) continue;
    if (r.text.includes("\u0002")) {
      out.push(r);
      continue;
    }
    const prev = out[out.length - 1];
    if (
      prev &&
      !prev.text.includes("\u0002") &&
      !prev.fn &&
      !r.fn &&
      prev.em === r.em &&
      prev.strong === r.strong
    ) {
      prev.text += r.text;
    } else {
      out.push(r);
    }
  }
  return out;
}

function finalizeMarkers(runs: Run[], labels: string[]): Run[] {
  const out: Run[] = [];
  for (const r of runs) {
    if (!r.text.includes("\u0002")) {
      if (r.text) out.push(r);
      continue;
    }
    r.text.split(/\u0002(\d+)\u0003/).forEach((part, idx) => {
      if (idx % 2) out.push({ text: "", fn: "", label: labels[+part] });
      else if (part) out.push({ ...r, text: part });
    });
  }
  if (out[0] && out[0].fn === undefined) out[0].text = out[0].text.trimStart();
  const last = out[out.length - 1];
  if (last && last.fn === undefined) last.text = last.text.trimEnd();
  return out.filter((r) => r.text.length > 0 || r.fn !== undefined);
}

/** Build geometric blocks, cropped visual regions, and ambiguous heading cases for ONE page. */
export function buildGeometricPage(opts: {
  pd: PageData;
  pageNum: number;
  body: number;
  junk: Set<PageItem>;
  /** Lines that recur on some pages without being running heads (see detectGlobalJunk). */
  sectionLabels?: Set<PageItem>;
  casesOut: AmbiguousCase[];
  caseCounter: { n: number };
}): Piece[] {
  const { pd, pageNum, body, junk, sectionLabels, casesOut, caseCounter } = opts;
  const { width: pageW, height: pageH } = pageDimensions(pd);

  const keptItems = pd.items.filter((i) => !junk.has(i));
  const rawLines = itemsToLines(keptItems, new Map(), [], body);
  const visuals = detectVisualRegions(pd, pageNum, body, rawLines, pageW, pageH);

  // If scanned full page, return single scan figure directly
  if (visuals.length === 1 && visuals[0].kind === "scan") {
    return [
      {
        id: "",
        type: "figure",
        figureKind: "scan",
        runs: [],
        cropBox: visuals[0].cropBox,
        spokenSummary: visuals[0].spokenSummary,
        aside: true,
        page: pageNum,
        noJoinBefore: true,
        noJoinAfter: true,
      },
    ];
  }

  // Filter out items sitting inside cropped tables / charts / diagrams so prose stays pure
  const proseRawItems = keptItems.filter((it) => {
    const cy = it.y + effSize(it) * 0.45;
    const cx = it.x + it.width * 0.5;
    return !visuals.some((rg) => {
      const b = rg.cropBox;
      return cy >= b.y - 2 && cy <= b.y + b.height + 2 && cx >= b.x - 4 && cx <= b.x + b.width + 4;
    });
  });

  const markers = pageMarkers(proseRawItems, body);
  const labels: string[] = [];
  const lines = itemsToLines(proseRawItems, markers, labels, body);

  // Interleave figure regions in reading order with prose line y coordinates
  const figuresUsed = new Set<number>();
  const pieces: Piece[] = [];

  const emitFiguresBefore = (yLimit: number) => {
    for (let f = 0; f < visuals.length; f++) {
      if (figuresUsed.has(f)) continue;
      if (visuals[f].cropBox.y <= yLimit) {
        figuresUsed.add(f);
        const v = visuals[f];
        pieces.push({
          id: "",
          type: "figure",
          figureKind: v.kind,
          runs: v.captionRuns,
          ...(v.rows ? { rows: v.rows, head: true } : {}),
          cropBox: v.cropBox,
          spokenSummary: v.spokenSummary,
          ...(v.aside ? { aside: true } : {}),
          page: pageNum,
          noJoinBefore: true,
          noJoinAfter: true,
        });
      }
    }
  };

  if (!lines.length) {
    emitFiguresBefore(Infinity);
    return pieces;
  }

  // Compute body margins and modal leading
  const longLines = lines.filter((l) => l.text.length >= 26);
  const marginSrc = longLines.length >= 3 ? longLines : lines.filter((l) => l.text.length >= 8);
  const leftHist = new Map<number, number>();
  for (const l of marginSrc) {
    const xb = Math.round(l.x1 * 2) / 2;
    leftHist.set(xb, (leftHist.get(xb) ?? 0) + 1);
  }
  const marginCands = [...leftHist].filter(([x, c]) => c >= 2 && x <= pageW * 0.35).map(([x]) => x);
  const bodyLeft = marginCands.length
    ? Math.min(...marginCands)
    : ([...leftHist].sort((a, b) => b[1] - a[1])[0]?.[0] ?? Math.min(...lines.map((l) => l.x1)));
  const sortedX2 = (longLines.length ? longLines : lines).map((l) => l.x2).sort((a, b) => a - b);
  const bodyRight = sortedX2[Math.floor(sortedX2.length * 0.9)] ?? Math.max(...lines.map((l) => l.x2));
  const bodyWidth = Math.max(180, bodyRight - bodyLeft);

  // Gaps next to a section label (a line that recurs now and then at the top of a page) say nothing about line spacing.
  const isLabel = (l: VLine) => l.items.some((it) => sectionLabels?.has(it));
  const dyHist = new Map<number, number>();
  for (let i = 1; i < lines.length; i++) {
    const dy = lines[i].y - lines[i - 1].y;
    if (dy >= body * 0.8 && dy <= body * 2.15 && !isLabel(lines[i]) && !isLabel(lines[i - 1])) {
      const b = Math.round(dy * 2) / 2;
      dyHist.set(b, (dyHist.get(b) ?? 0) + 1);
    }
  }
  const modalLeading = [...dyHist].sort((a, b) => b[1] - a[1])[0]?.[0] ?? body * 1.18;

  // A title block that wraps over several heading-styled lines at the top of the page becomes one heading.
  let lineIdx = 0;
  const titleRun = findTitleRun(lines, body, pageH, sectionLabels);
  if (titleRun.length >= 2) {
    const hasBody = visuals.length > 0 || lines.slice(titleRun.length).some((l) => isBodyLine(l, body));
    const text = composeTitle(titleRun.map((l) => l.text), hasBody ? " " : " \u2014 ");
    if (text) {
      emitFiguresBefore(titleRun[0].y);
      pieces.push({
        id: "",
        type: "h2",
        runs: [{ text }],
        page: pageNum,
        noJoinBefore: true,
        noJoinAfter: true,
        headingConfidence: 0.98,
        titleBlock: hasBody ? "section" : "lone",
      });
      lineIdx = titleRun.length;
    }
  }

  const startsWithBulletOrNum = (t: string) =>
    /^(?:[-*+•●◦▪■▫]|(?:\d{1,3}[.)]))\s+\S/.test(t) && !looksLikeChapterHeading(t).isChapter;

  let curGroup: VLine[] = [];

  const flushGroup = (
    group: VLine[],
    gapAbove: number,
    gapBelow: number
  ) => {
    if (!group.length) return;
    emitFiguresBefore(group[0].y);

    const joinedPlain = normalizeCandidate(group.map((g) => g.text).join(" "));
    if (!joinedPlain) return;

    const first = group[0];
    const last = group[group.length - 1];
    const lastLineFill = Math.min(1, Math.max(0, (last.x2 - bodyLeft) / bodyWidth));
    const prevBlock = pieces[pieces.length - 1];
    const prevPlain = prevBlock ? normalizeCandidate(blockText(prevBlock)) : undefined;

    // Combine runs within the paragraph group
    let runs: Run[] = group[0].runs;
    let fresh = first.x1 - bodyLeft >= 5 && first.x1 - bodyLeft <= 36;
    for (let k = 1; k < group.length; k++) {
      const prevLine = group[k - 1];
      const pt = prevLine.text;
      const nt = group[k].text;
      const hasHy = /\p{L}-$/u.test(pt) && /^\p{Ll}/u.test(nt) && !/^(and|or|to|nor|et)\b/i.test(nt);
      runs = mergePageRuns(runs, group[k].runs, hasHy);
    }
    const finalRuns = finalizeMarkers(runs, labels);
    if (!finalRuns.length) return;

    const allIndentedQuote =
      group.every((g) => g.x1 - bodyLeft >= 16) &&
      group.some((g) => g.x2 <= bodyRight - 10) &&
      !startsWithBulletOrNum(joinedPlain) &&
      !looksLikeCaption(joinedPlain) &&
      group.length >= 2;

    if (allIndentedQuote) {
      pieces.push({
        id: "",
        type: "quote",
        runs: finalRuns,
        page: pageNum,
        fresh,
        lastLineFill,
        noJoinBefore: true,
        noJoinAfter: true,
      });
      return;
    }

    if (startsWithBulletOrNum(joinedPlain)) {
      pieces.push({
        id: "",
        type: "li",
        runs: finalRuns,
        page: pageNum,
        fresh: false,
        lastLineFill,
        noJoinAfter: false,
      });
      return;
    }

    // Single short line (or 2-line styled heading block): evaluate for h2 / h3 / quote / false-positive prose
    const isShortGroup =
      group.length === 1 ||
      (group.length === 2 &&
        joinedPlain.length <= 92 &&
        ((first.bold && group[1].bold) || first.size >= body * 1.15));

    const isolatedAbove = gapAbove >= modalLeading * 1.34;
    const isolatedBelow = gapBelow >= modalLeading * 1.34;

    // A styled line right under a title that recurs on other pages without being a running head (a byline) is not a heading.
    const at = lines.indexOf(first);
    if (group.length === 1 && at > 0 && headingStyled(lines[at - 1], body) && headingStyled(first, body) && first.items.some((it) => sectionLabels?.has(it))) {
      pieces.push({ id: "", type: "p", runs: finalRuns, page: pageNum, noJoinBefore: true, noJoinAfter: true });
      return;
    }

    if (isShortGroup && joinedPlain.length <= 98) {
      const ch = looksLikeChapterHeading(joinedPlain);
      if (ch.isChapter && (isolatedAbove || first.bold || first.size >= body * 1.12 || isShouting(joinedPlain))) {
        pieces.push({
          id: "",
          type: "h2",
          runs: [{ text: ch.title }],
          page: pageNum,
          noJoinBefore: true,
          noJoinAfter: true,
          headingConfidence: ch.confidence,
        });
        return;
      }

      if (isolatedAbove || first.bold || first.size >= body * 1.12) {
        const cls = classifyStandaloneCandidate(joinedPlain, {
          italic: group.every((g) => g.italic),
          bold: group.every((g) => g.bold),
          larger: first.size >= body * 1.12,
          veryLarge: first.size >= body * 1.45,
          caps: isShouting(joinedPlain),
          underlinedOrCentered:
            first.x1 - bodyLeft > 28 &&
            Math.abs((first.x1 + first.x2) / 2 - (bodyLeft + bodyRight) / 2) < 42,
          shortLine: first.x2 - first.x1 < bodyWidth * 0.85,
          isolatedAbove,
          isolatedBelow,
          gapAboveRatio: gapAbove / modalLeading,
          gapBelowRatio: gapBelow / modalLeading,
          prevText: prevPlain,
        });

        const clsId = cls.ambiguous ? `c_hd_${++caseCounter.n}` : undefined;
        if (cls.kind === "h2" || cls.kind === "h3") {
          const block: Piece = {
            id: "",
            type: cls.kind,
            runs: cls.normalizedTitle ? [{ text: cls.normalizedTitle }] : finalRuns,
            page: pageNum,
            noJoinBefore: true,
            noJoinAfter: true,
            headingConfidence: cls.confidence,
            ...(clsId ? { caseTag: clsId } : {}),
          };
          pieces.push(block);
          if (clsId) {
            casesOut.push({
              id: clsId,
              kind: "heading",
              blockIndex: 0,
              page: pageNum,
              candidateText: joinedPlain,
              contextBefore: prevPlain?.slice(-120),
              ruleDecision: cls.kind,
              confidence: cls.confidence,
              signals: cls.signals,
              suggestedLevel: cls.kind,
            });
          }
          return;
        }

        if (cls.kind === "quote") {
          pieces.push({
            id: "",
            type: "quote",
            runs: finalRuns,
            page: pageNum,
            noJoinBefore: true,
            noJoinAfter: true,
          });
          return;
        }

        const pCaseId = cls.ambiguous ? `c_hd_${++caseCounter.n}` : undefined;
        if (pCaseId) {
          casesOut.push({
            id: pCaseId,
            kind: "heading",
            blockIndex: 0,
            page: pageNum,
            candidateText: joinedPlain,
            contextBefore: prevPlain?.slice(-120),
            ruleDecision: "p",
            confidence: cls.confidence,
            signals: cls.signals,
            suggestedLevel: "h3",
          });
        }
        pieces.push({
          id: "",
          type: "p",
          runs: finalRuns,
          page: pageNum,
          fresh,
          lastLineFill,
          ...(pCaseId ? { caseTag: pCaseId } : {}),
        });
        return;
      }
    }

    const noJoin =
      looksLikeSignOff(joinedPlain) ||
      looksLikeSignatoryAfterSignOff(joinedPlain, prevPlain) ||
      looksLikeCaption(joinedPlain) ||
      looksLikeQuoteLine(joinedPlain);

    pieces.push({
      id: "",
      type: "p",
      runs: finalRuns,
      page: pageNum,
      fresh,
      lastLineFill,
      ...(noJoin ? { noJoinBefore: true, noJoinAfter: true } : {}),
    });
  };

  let curGapAbove = Infinity;
  for (let i = lineIdx; i < lines.length; i++) {
    const ln = lines[i];
    if (!curGroup.length) {
      const prevVis = pieces.filter((p) => p.type === "figure").slice(-1)[0];
      const gapFromLine = i > lineIdx ? ln.y - lines[i - 1].y : Infinity;
      const gapFromFig = prevVis?.cropBox ? ln.y - (prevVis.cropBox.y + prevVis.cropBox.height) : Infinity;
      curGapAbove = Math.min(gapFromLine, gapFromFig >= 0 ? gapFromFig : Infinity);
      curGroup.push(ln);
      continue;
    }

    const prev = curGroup[curGroup.length - 1];
    const dy = ln.y - prev.y;
    const figureBetween = visuals.some(
      (v, idx) => !figuresUsed.has(idx) && v.cropBox.y > prev.y && v.cropBox.y < ln.y
    );

    const prevIndented = prev.x1 - bodyLeft >= 5 && prev.x1 - bodyLeft <= 36;
    const curIndented = ln.x1 - bodyLeft >= 5 && ln.x1 - bodyLeft <= 36;
    const prevBlockQuote = prev.x1 - bodyLeft >= 16 && prev.x2 <= bodyRight - 10;
    const curBlockQuote = ln.x1 - bodyLeft >= 16 && ln.x2 <= bodyRight - 10;

    const splitForIndent = curIndented && !curBlockQuote && isClosedText(prev.text);

    const splitForStyle =
      Math.abs(ln.size - prev.size) >= 2.2 ||
      (prev.bold && !ln.bold && prev.text.length < 85 && dy >= modalLeading * 1.1) ||
      (!prev.bold && ln.bold && ln.text.length < 85 && dy >= modalLeading * 1.15);

    const splitForQuoteShift = prevBlockQuote !== curBlockQuote && (curGroup.length > 1 || prevBlockQuote);
    const splitForGap = dy >= modalLeading * 1.38;
    const splitForList = startsWithBulletOrNum(ln.text);
    const splitForSigOrCaption =
      looksLikeSignOff(prev.text) ||
      looksLikeSignOff(ln.text) ||
      looksLikeCaption(ln.text) ||
      looksLikeSignatoryAfterSignOff(ln.text, prev.text) ||
      (curGroup.length === 1 && looksLikeSignatoryAfterSignOff(prev.text, pieces.at(-1) ? blockText(pieces.at(-1)!) : undefined)) ||
      (curIndented && !prevIndented && isClosedText(prev.text));

    if (
      figureBetween ||
      splitForGap ||
      splitForIndent ||
      splitForStyle ||
      splitForQuoteShift ||
      splitForList ||
      splitForSigOrCaption
    ) {
      flushGroup(curGroup, curGapAbove, figureBetween ? Infinity : dy);
      curGapAbove = figureBetween ? Infinity : dy;
      curGroup = [ln];
      continue;
    }

    curGroup.push(ln);
  }

  flushGroup(curGroup, curGapAbove, Infinity);
  emitFiguresBefore(Infinity);

  // Backfill blockIndex accurately on any AmbiguousCases emitted during this page?
  // Note cases pushed inside flushGroup used pieces.length BEFORE pushing, which is exact local page index;
  // pdf-assemble will rebase blockIndex to final stitched array before returning.
  return pieces;
}

export function canUseGeometricBuilder(pd: PageData): boolean {
  if (!pd.items.length) {
    return Boolean(pd.complexity?.fullPageImage || (pd.complexity?.imageCoverage ?? 0) >= 0.2 || pd.blocks.some((b) => b.kind === "figure"));
  }
  if (!pd.items.some((i) => i.fontName !== undefined || i.fontWeight !== undefined)) return false;
  const cols = pd.complexity?.layout?.columnCount ?? 1;
  if (cols <= 1) return true;
  // A table or equation on a single-column page can trip LiteParse's column detector;
  // keep true multi-column prose on LiteParse only when wide lines across page center are absent.
  const pageW = pd.width || 612;
  // Measure assembled visual line spans (inline formatting splits a full-width line across multiple TextItems).
  const byY = [...pd.items].sort((a, b) => a.y - b.y || a.x - b.x);
  let wideLines = 0;
  let curY = -Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  for (const it of byY) {
    if (!it.text.trim()) continue;
    if (Math.abs(it.y - curY) > 4.5) {
      if (maxX - minX > pageW * 0.56) wideLines++;
      curY = it.y;
      minX = it.x;
      maxX = it.x + it.width;
    } else {
      minX = Math.min(minX, it.x);
      maxX = Math.max(maxX, it.x + it.width);
    }
  }
  if (maxX - minX > pageW * 0.56) wideLines++;
  return wideLines >= 2;
}

/** Check if any line in a region matches visual crop suppression (for debugging/tests). */
export { lineOverlapsRegion };
