import type { LayoutBlock } from "@llamaindex/liteparse-wasm";
import { blockText, inlineMd, undash, type Block, type Note, type Run } from "./article";
import {
  bodySizeFromPages,
  buildGeometricPage,
  canUseGeometricBuilder,
  detectGlobalJunk,
  effSize,
  JOIN_SENTINEL,
  pageStats,
  pageMarkers as geomPageMarkers,
  type PageData,
  type PageItem,
  type Piece,
} from "./pdf-geometry";
import { linkNotes } from "./pdf-notes";
import {
  computeOverallConfidence,
  type AmbiguousCase,
} from "./smart-format";

export type { PageData, PageItem };

/**
 * The pure half of the PDF reader: LiteParse blocks and text lines of each
 * page in, Gloss blocks out. No browser APIs, so scripts/pdf-check.mjs can run
 * it in node against a real PDF.
 */

const plain = (md: string) =>
  inlineMd(md)
    .map((r) => r.text)
    .join("")
    .trim();

const text = (b: Block) => b.runs.map((r) => r.text).join("");

/**
 * "Saint- Laurent", "paving- stones": a line-end hyphen that the line join left a space after. The hyphen stays
 * (these are compounds; this reader does not know which breaks were hyphenation) and the space goes. "four- or
 * five-storey" and "G- came" keep theirs.
 */
export function mendHyphens(s: string): string {
  // The markers are Markdown emphasis: "*Jeune-* *Amélie*" is one italic name set across two lines.
  return s.replace(/(\p{L})-([*_]{0,2}) ([*_]{0,2})(\p{L}+)/gu, (m, a: string, m1: string, m2: string, w: string, at: number) => {
    if (/^(and|or|to|nor|et)$/i.test(w)) return m;
    if (/\p{Lu}/u.test(a) && !/\p{L}/u.test(s[at - 1] ?? "")) return m;
    return m1 && m1 === m2 ? `${a}-${w}` : `${a}-${m1}${m2}${w}`;
  });
}

const JOIN = JOIN_SENTINEL;

/** One LiteParse block as a Gloss block, or nothing for rules, pictures and the shards of diagrams. */
export function toBlock(b: LayoutBlock, raw = b.text ?? ""): Block | null {
  const runs = (t: string) =>
    inlineMd(
      undash(mendHyphens(t.replace(/\s+/g, " ").trim()).replace(/([,.!?]['’”])(?=\p{L})/gu, "$1 "))
    );
  switch (b.kind) {
    case "heading": {
      const t = raw.trim();
      // Labels lifted out of a diagram ("##Coefficient") are not headings.
      if (!t || t.startsWith("#")) return null;
      if (t.length > 160) return { id: "", type: "p", runs: runs(t) };
      return { id: "", type: (b.level ?? 2) <= 2 ? "h2" : "h3", runs: runs(t) };
    }
    case "paragraph":
      return raw.trim() ? { id: "", type: "p", runs: runs(raw) } : null;
    case "list_item":
      return raw.trim() ? { id: "", type: "li", runs: runs(raw) } : null;
    case "code":
    case "grid_fallback": {
      const t = (b.lines ?? []).join("\n").replace(/\s+$/, "");
      return t.trim() ? { id: "", type: "pre", runs: [{ text: t, code: true }] } : null;
    }
    case "table": {
      const rows = [...(b.header ? [b.header] : []), ...(b.rows ?? [])].map((r) => r.map((c) => plain(c.text ?? "")));
      const cells = rows.flat();
      const cols = Math.max(0, ...rows.map((r) => r.length));
      // A diagram read as a grid is mostly empty cells; a real table is mostly full.
      if (rows.length < 2 || cols < 2 || cells.filter(Boolean).length / Math.max(1, cells.length) < 0.6) return null;
      return {
        id: "",
        type: "table",
        runs: [],
        rows: rows.map((r) => [...r, ...Array(cols - r.length).fill("")]),
        head: Boolean(b.header),
      };
    }
    default:
      return null;
  }
}

/** A paragraph ends here: a full stop, a closing quote (straight or curly), an ellipsis, a bracket. */
const TERMINAL = /[.!?…:;"'”’»)\]*]\s*$/;
/** ...except a closing quote right after a comma: the speaker goes on ("'I swear,' he said"). */
const COMMA_QUOTE = /[,\-]['"”’]\s*$/;
const closed = (s: string) => TERMINAL.test(s) && !COMMA_QUOTE.test(s);
/** A footnote number after the last full stop ("...a god. 1") does not make the paragraph unfinished. */
export const endsParagraph = (s: string) => closed(s) || closed(s.replace(/\s+\d{1,3}\s*$/, ""));

/** The left margin: the smallest x that several lines start at (a stray page number or mark sits elsewhere). */
const leftMargin = (items: PageItem[]) => {
  const n = new Map<number, number>();
  for (const i of items) n.set(Math.round(i.x * 2) / 2, (n.get(Math.round(i.x * 2) / 2) ?? 0) + 1);
  return Math.min(...[...n].filter(([, c]) => c >= 2).map(([x]) => x), Infinity);
};

export const pageMarkers = geomPageMarkers;

/** The body text size of a book: the one most of its characters are set in. */
export function bodySize(byPage: Map<number, PageData>): number {
  const hasAny = [...byPage.values()].some((pd) => pd.items.some((i) => effSize(i) > 0));
  return hasAny ? bodySizeFromPages(byPage) : 0;
}

const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function liftMarkers(flat: string, lines: PageItem[], marks: Map<PageItem, string>, labels: string[]): string {
  const probe = (t: string) => t.replace(/\s+/g, " ").trim().slice(0, 24);
  const edits: { from: number; to: number; label: string; tail?: boolean }[] = [];
  let cursor = 0;
  lines.forEach((ln, k) => {
    const label = marks.get(ln);
    let at: number;
    if (label === undefined) {
      const p = probe(ln.text);
      at = p ? flat.indexOf(p, cursor) : -1;
      if (at >= 0) cursor = at + p.length;
      return;
    }
    const rest = probe(ln.text.trim().slice(label.length));
    if (rest) {
      const re = new RegExp(`\\s*(?:\\\\)?${reEsc(label)}(\\s*)${reEsc(rest)}`, "g");
      re.lastIndex = Math.max(0, cursor - 1);
      const f = re.exec(flat);
      if (!f) return;
      edits.push({ from: f.index, to: f.index + f[0].length - rest.length, label });
      cursor = f.index + f[0].length;
      return;
    }
    const next =
      rest ||
      lines
        .slice(k + 1)
        .filter((l) => !marks.has(l))
        .map((l) => probe(l.text))
        .find(Boolean) ||
      "";
    at = next ? flat.indexOf(next, cursor) : flat.length;
    if (at < 0) return;
    const m = flat.slice(0, at).match(new RegExp(`\\s*(?:\\\\)?${reEsc(label)}(\\s*)$`));
    if (!m || m.index! < cursor - 1) {
      const head = k === lines.length - 1 && !rest ? flat.match(new RegExp(`^\\s*(?:\\\\)?${reEsc(label)}\\s+(?=\\S)`)) : null;
      if (head) edits.push({ from: 0, to: head[0].length, label, tail: true });
      return;
    }
    edits.push({ from: m.index!, to: m.index! + m[0].length, label });
    if (rest) cursor = at + rest.length;
  });
  let out = flat;
  for (const e of edits.sort((a, b) => b.from - a.from)) {
    const sentinel = `\u0002${labels.push(e.label) - 1}\u0003`;
    if (e.tail) out = out.slice(e.to).trimEnd() + sentinel;
    else out = out.slice(0, e.from) + sentinel + (/\s$/.test(out.slice(e.from, e.to)) ? " " : "") + out.slice(e.to);
  }
  return out;
}

function markerRuns(runs: Run[], labels: string[]): Run[] {
  const out: Run[] = [];
  for (const r of runs) {
    if (!r.text.includes("\u0002")) {
      out.push(r);
      continue;
    }
    r.text.split(/\u0002(\d+)\u0003/).forEach((p, i) => {
      if (i % 2) out.push({ text: "", fn: "", label: labels[+p] });
      else if (p) out.push({ ...r, text: p });
    });
  }
  return out;
}

/**
 * Fallback LiteParse block builder for multi-column pages or callers without font metadata.
 */
export function pageBlocks(lbs: LayoutBlock[], items: PageItem[], body = 0): Piece[] {
  const found = pageMarkers(items, body);
  const labels: string[] = [];
  const margin = leftMargin(items);
  const right = Math.max(0, ...items.map((i) => i.x + i.width));
  const indented = (i: PageItem) => i.x - margin > 4 && i.x - margin < 30;
  const out: Piece[] = [];
  for (const lb of lbs) {
    let raw = lb.text ?? "";
    const box = lb.bbox;
    let own: PageItem[] = [];
    if (found.size && box && (lb.kind === "paragraph" || lb.kind === "list_item")) {
      const inBox = items.filter((i) => i.y >= box.y - 2 && i.y <= box.y + box.height - 2 && i.x >= box.x - 2 && i.x <= box.x + box.width);
      if (inBox.some((i) => found.has(i))) {
        raw = liftMarkers(raw.replace(/\s+/g, " ").trim(), inBox, found, labels);
        own = inBox
          .filter((i) => !found.has(i) || i.text.trim().length > found.get(i)!.length)
          .map((i) => (found.has(i) ? { ...i, text: i.text.trim().slice(found.get(i)!.length).trim() } : i));
      }
    }
    const cuts: number[] = [];
    const marks: number[] = [];
    let firstFresh = false;
    const mark = (t: string, from: number, to: number) => {
      let o = t;
      for (const m of marks.filter((m) => m > from && m < to).sort((a, b) => b - a)) o = o.slice(0, m - from) + JOIN + o.slice(m - from);
      return o;
    };
    if (lb.kind === "paragraph" && box && items.length) {
      const flat = raw.replace(/\s+/g, " ").trim();
      const lines = own.length ? own : items.filter((i) => i.y >= box.y - 2 && i.y <= box.y + box.height - 2 && i.x >= box.x - 2 && i.x <= box.x + box.width);
      let cursor = 0;
      let prev: PageItem | null = null;
      lines.forEach((ln, k) => {
        const probe = ln.text.replace(/\s+/g, " ").trim().slice(0, 24);
        const at = probe ? flat.indexOf(probe, cursor) : -1;
        if (at < 0) return;
        if (k === 0) firstFresh = indented(ln);
        else if (prev && /\p{L}-\s*$/u.test(prev.text) && /\p{L}[*_]{0,2}$/u.test(flat.slice(Math.max(0, at - 3), at))) marks.push(at);
        if (k > 0 && prev && indented(ln) && prev.x + prev.width < right - 14 && endsParagraph(prev.text) && at > 0) cuts.push(at);
        cursor = at + probe.length;
        prev = ln;
      });
      if (cuts.length) {
        const bounds = [0, ...cuts, flat.length];
        const pieces = bounds.slice(1).map((e, i) => mark(flat.slice(bounds[i], e), bounds[i], e));
        pieces.forEach((t, i) => {
          const b = toBlock(lb, t);
          if (b) out.push({ ...b, runs: markerRuns(b.runs, labels), fresh: i > 0 || firstFresh });
        });
        continue;
      }
    }
    let src = raw;
    if (lb.kind === "list_item" && box && !/^\W{0,2}\d/.test(raw)) {
      const first = items.find((i) => Math.abs(i.y - box.y) < 3 && i.x >= box.x - 2);
      const n = first?.text.match(/^(\d{1,3}[.)])\s/);
      if (n) src = `${n[1]} ${raw}`;
    }
    if (marks.length) src = mark(raw.replace(/\s+/g, " ").trim(), 0, raw.length + 1);
    const b = toBlock(lb, src);
    if (b) out.push({ ...b, runs: markerRuns(b.runs, labels), ...(b.type === "p" ? { fresh: firstFresh } : {}) });
  }
  return out;
}

const FOOT = /^(\d{1,4}|[ivxlc]{1,6}|[*†‡§]+|(fig(ure)?|table|source)\b.*)$/i;
const interlude = (b: Piece) =>
  b.type === "h2" || b.type === "h3" || b.type === "li"
    ? false
    : b.type !== "p" || (text(b).trim().length < 60 && FOOT.test(text(b).trim()));

const CHAPTER_HEAD = /^([ivxlcdm]{1,8}|\d{1,3})\.?$|^(chapter|part|book|canto|act|stave|section|prologue|epilogue|letter)\b/i;

const shouting = (s: string) => {
  const letters = s.replace(/[^A-Za-zÀ-ɏ]/g, "");
  return letters.length >= 4 && letters === letters.toUpperCase();
};

function stitch(blocks: Piece[], casesOut?: AmbiguousCase[], caseCounter?: { n: number }): Piece[] {
  const out: Piece[] = [];
  const pagesOf = new Map<string, Set<number | undefined>>();
  for (const x of blocks) {
    if (x.type === "h2" || x.type === "h3") {
      const k = text(x).trim().toLowerCase();
      (pagesOf.get(k) ?? pagesOf.set(k, new Set()).get(k)!).add(x.page);
    }
  }
  const runningHead = (x: Piece) => !CHAPTER_HEAD.test(text(x).trim()) && (pagesOf.get(text(x).trim().toLowerCase())?.size ?? 0) >= 2;

  for (const b of blocks) {
    if (b.type === "p" && !b.noJoinBefore) {
      const t = text(b).trimStart();
      let at = out.length - 1;
      while (
        at >= 0 &&
        out.length - at <= 12 &&
        (interlude(out[at]) ||
          (out[at].page === b.page &&
            (out[at].type === "h2" || out[at].type === "h3") &&
            text(out[at]).length < 80 &&
            at > 0 &&
            out[at - 1].page !== b.page &&
            runningHead(out[at])))
      ) {
        at--;
      }
      const prev = at >= 0 ? out[at] : null;
      const pt = prev ? text(prev) : "";

      if (prev && !prev.noJoinAfter && (prev.type === "p" || prev.type === "li")) {
        const soft = /^[a-z]/.test(t) && /([)\]:;]\s*(\d{1,3}\s*)?|\p{L}[\u0027\u2019]\s*)$/u.test(pt);
        const closedPrev = endsParagraph(pt);
        const sameBreak = prev.page === b.page || b.page === undefined;

        if (soft || !closedPrev) {
          const fillOk = prev.lastLineFill === undefined || prev.lastLineFill >= 0.7 || /^[a-z(\[]/.test(t) || /\p{L}-$/u.test(pt.trim());
          const ok = sameBreak ? /^[a-z(\[]/.test(t) : soft || (!b.fresh && pt.trim().length >= 50 && !shouting(pt) && fillOk);
          if (ok) {
            const hy = /\p{L}-$/u.test(pt) && /^\p{L}/u.test(t) && !/^(and|or|to|nor|et)\b/i.test(t);
            const lower = hy && /^\p{Ll}/u.test(t);
            const li = prev.runs.map((r) => r.text).findLastIndex(Boolean);
            const head = lower && li >= 0 ? prev.runs.map((r, i) => (i === li ? { ...r, text: r.text.replace(/-$/, JOIN) } : r)) : prev.runs;
            out[at] = {
              ...prev,
              runs: [...head, ...(hy ? [] : [{ text: " " }]), ...b.runs],
              lastLineFill: b.lastLineFill,
              noJoinAfter: b.noJoinAfter,
            };
            continue;
          } else if (!sameBreak && casesOut && caseCounter && !b.fresh && pt.trim().length >= 50) {
            // Unclosed short last line before page break -> uncertain boundary
            const cid = `c_join_${++caseCounter.n}`;
            casesOut.push({
              id: cid,
              kind: "page_join",
              blockIndex: 0,
              page: b.page ?? prev.page,
              candidateText: `${pt.slice(-100)}  [PAGE BREAK]  ${t.slice(0, 100)}`,
              contextBefore: pt.slice(-140),
              contextAfter: t.slice(0, 120),
              ruleDecision: "split",
              confidence: 0.56,
              signals: ["short_last_line_no_punct"],
            });
            out.push({ ...b, caseTag: cid });
            continue;
          }
        } else if (
          !sameBreak &&
          casesOut &&
          caseCounter &&
          (prev.lastLineFill ?? 0) >= 0.94 &&
          !b.fresh &&
          /^[A-Z]/.test(t) &&
          /\.\s*$/.test(pt) &&
          pt.trim().length >= 80 &&
          t.length >= 60
        ) {
          // Edge case: sentence ended right at full right margin -> keep split, allow LLM sanity check
          const cid = `c_join_${++caseCounter.n}`;
          casesOut.push({
            id: cid,
            kind: "page_join",
            blockIndex: 0,
            page: b.page ?? prev.page,
            candidateText: `${pt.slice(-100)}  [PAGE BREAK]  ${t.slice(0, 100)}`,
            contextBefore: pt.slice(-140),
            contextAfter: t.slice(0, 120),
            ruleDecision: "split",
            confidence: 0.64,
            signals: ["full_width_period_page_end"],
          });
          out.push({ ...b, caseTag: cid });
          continue;
        }
      }
    }
    out.push(b);
  }
  return out;
}

const SMALL = new Set(["and", "or", "in", "of", "at", "to", "by", "on", "de", "du", "des", "la", "le", "en", "d", "l", "et", "the", "for"]);
const WORD = /[\p{L}\p{M}]+(?:-[\p{L}\p{M}]+)*/gu;

const stripPieceMeta = ({
  fresh: _f,
  lastLineFill: _l,
  noJoinBefore: _nb,
  noJoinAfter: _na,
  headingConfidence: _hc,
  caseTag: _ct,
  titleBlock: _tb,
  ...b
}: Piece): Block => b;

export function resolveJoins(blocks: Piece[]): Block[] {
  const has = blocks.some((b) => b.runs.some((r) => r.text.includes(JOIN)));
  if (!has) return blocks.map(stripPieceMeta);
  const vocab = new Set<string>();
  for (const b of blocks) for (const w of text(b).replace(/\u0001/g, " ").toLowerCase().match(WORD) ?? []) vocab.add(w);
  const settle = (l: string, r: string) => {
    const [a, b] = [l.toLowerCase(), r.toLowerCase()];
    if (vocab.has(`${a}-${b}`)) return "-";
    if (vocab.has(a + b)) return "";
    if (SMALL.has(a) || SMALL.has(b)) return "-";
    if (l.length === 1 && l === l.toUpperCase()) return "- ";
    return a.length >= 3 && b.length >= 4 && vocab.has(a) && vocab.has(b) ? "-" : "";
  };
  return blocks.map((b) => {
    const whole = text(b);
    if (!whole.includes(JOIN)) return stripPieceMeta(b);
    let at = 0;
    const fix = new Map<number, string>();
    for (const m of whole.matchAll(/([\p{L}\p{M}]+)\u0001([\p{L}\p{M}]+)/gu)) fix.set(m.index! + m[1].length, settle(m[1], m[2]));
    const runs = b.runs.map((r) => {
      const start = at;
      at += r.text.length;
      return { ...r, text: r.text.replace(/\u0001/g, (_m, off: number) => fix.get(start + off) ?? "") };
    });
    return { ...stripPieceMeta(b), runs };
  });
}

/** Joins paragraphs broken by a page or column end; see stitch. */
export function stitchBlocks(blocks: Piece[]): Block[] {
  return resolveJoins(stitch(blocks));
}

/** Regulatory small print (fund and investment notices), which is not part of what the author wrote. */
const LEGAL_NOTICE =
  /authori[sz]ed and regulated by|financial conduct authority|financial services and markets act|past performance is not (?:necessarily )?a guide|not a recogni[sz]ed scheme|financial services compensation scheme|portfolio returns are based on the increase in asset value per unit before a deduction/i;

function dropBoilerplate(blocks: Block[]): Block[] {
  return blocks.filter((b) => {
    if (b.type !== "p") return true;
    const t = blockText(b);
    // A notice is mostly notice: a short block, or one that says several such things. A long paragraph that happens to
    // mention a regulator (a letter discussing regulation) is prose.
    const hits = new Set(t.toLowerCase().match(new RegExp(LEGAL_NOTICE.source, "gi")) ?? []).size;
    return t.length >= 2500 || hits === 0 || (hits < 2 && t.length > 450);
  });
}

/** Text either side of each case's block, for the model to judge it by. */
function fillCaseContext(blocks: Block[], cases: AmbiguousCase[]) {
  const at = new Map(blocks.map((b, i) => [b.id, i] as const));
  for (const c of cases) {
    const i = at.get(c.blockId!);
    if (i === undefined) continue;
    c.contextBefore ??= i > 0 ? blockText(blocks[i - 1]).slice(-120) : undefined;
    c.contextAfter ??= i + 1 < blocks.length ? blockText(blocks[i + 1]).slice(0, 120) : undefined;
  }
}

const PREFIX_STOP = new Set(["a", "an", "the", "of", "and", "to", "in", "on", "chapter", "part", "book", "section", "letter", "appendix", "volume", "canto", "act"]);
const words = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);

/**
 * Titles of a series of installments share their leading words ("<Series> Annual Report 2004", "<Series> Interim
 * Report 2005"). Strips that shared prefix from the merged title blocks so each heading is the part that differs.
 * Returns whether such a series was found (at least 5 titles, 80% of them sharing the prefix).
 */
function stripSeriesPrefix(pieces: Piece[]): boolean {
  const heads = pieces.filter((p) => p.titleBlock === "section");
  if (heads.length < 5) return false;
  const toks = heads.map((h) => words(text(h)));
  let best = 0;
  for (let k = 1; k <= 8; k++) {
    const counts = new Map<string, number>();
    for (const t of toks) if (t.length > k) counts.set(t.slice(0, k).join(" "), (counts.get(t.slice(0, k).join(" ")) ?? 0) + 1);
    const top = [...counts].sort((a, b) => b[1] - a[1])[0];
    if (!top || top[1] < heads.length * 0.8) break;
    if (!PREFIX_STOP.has(top[0].split(" ")[0]) && !/^\d/.test(top[0])) best = k;
  }
  if (!best) return false;
  const prefix = toks.find((t) => t.length > best)!.slice(0, best);
  for (const h of heads) {
    const t = text(h);
    const w = words(t);
    if (w.length <= best || w.slice(0, best).join(" ") !== prefix.join(" ")) continue;
    let at = 0;
    for (let n = 0; n < best; n++) at = t.indexOf(t.slice(at).match(/[\p{L}\p{N}]+/u)![0], at) + t.slice(at).match(/[\p{L}\p{N}]+/u)![0].length;
    h.runs = [{ text: t.slice(at).replace(/^[\s.,;:\-\u2013\u2014]+/, "") }];
  }
  return true;
}

const normHead = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * Headings that are not section starts: anything on a printed contents page, anything on a title page (a front-matter
 * page with no running text), a heading repeating a title-page heading (a running title), and rule lines or
 * fragments with no real word in them. They stay in the text as paragraphs.
 */
function demoteFalseHeadings(pieces: Piece[], stats: Map<number, { bodyLines: number; contents: boolean }>) {
  const pages = [...stats.keys()].sort((a, b) => a - b);
  const firstDense = pages.find((n) => stats.get(n)!.bodyLines >= 25) ?? 0;
  const bare = (n: number | undefined) => n !== undefined && n > 1 && (stats.get(n)?.bodyLines ?? 99) < 3;
  const isHead = (p: Piece) => p.type === "h2" || p.type === "h3";
  const titles = new Set(
    pieces.filter((p) => isHead(p) && bare(p.page) && p.page! < firstDense).map((p) => normHead(text(p)))
  );
  for (const p of pieces) {
    if (!isHead(p)) continue;
    const n = p.page;
    const t = text(p);
    const front = n !== undefined && n < firstDense;
    const fake =
      stats.get(n ?? 0)?.contents ||
      (bare(n) && n! < firstDense) ||
      (titles.has(normHead(t)) && (bare(n) || front)) ||
      (!/\p{L}{3,}/u.test(t) && !/^(?:[IVXLCDM]+|\d{1,3})[.:]?$/i.test(t.trim()));
    if (fake) {
      p.type = "p";
      delete p.titleBlock;
      delete p.headingConfidence;
    }
  }
}

export function assemble(opts: {
  byPage: Map<number, PageData>;
  pages: number;
  hard: number[];
  vision?: Map<number, Block[]>;
}): {
  title: string;
  blocks: Block[];
  notes: Record<string, Note>;
  cases: AmbiguousCase[];
  overallConfidence: number;
} {
  const { byPage, pages, hard, vision } = opts;
  const body = bodySize(byPage);
  const hasRichGeom = [...byPage.values()].some((pd) => canUseGeometricBuilder(pd));
  const sectionLabels = new Set<PageItem>();
  const junk = hasRichGeom ? detectGlobalJunk(byPage, body, sectionLabels) : new Set<PageItem>();

  const stats = new Map<number, { bodyLines: number; contents: boolean }>();
  const rawCases: AmbiguousCase[] = [];
  const caseCounter = { n: 0 };
  const segments: Piece[][] = [[]];
  let title = "";
  const isHard = (p: number) => hard.includes(p);

  for (let p = 1; p <= pages; p++) {
    if (p > 1 && (isHard(p) || isHard(p - 1))) segments.push([]);
    const seg = segments[segments.length - 1];
    const fromVision = vision?.get(p);
    if (fromVision) {
      seg.push(...fromVision.map((b) => ({ ...b, page: p })));
      continue;
    }
    const pd = byPage.get(p);
    if (!pd) continue;

    if (canUseGeometricBuilder(pd)) {
      stats.set(p, pageStats(pd, body, junk));
      const geomPieces = buildGeometricPage({
        pd,
        pageNum: p,
        body,
        junk,
        sectionLabels,
        casesOut: rawCases,
        caseCounter,
      });
      seg.push(...geomPieces);
      continue;
    }

    let lbs = pd.blocks ?? [];
    if (!title && p <= 2) {
      const h = lbs.find((lb) => lb.kind === "heading" && lb.level === 1 && lb.text && lb.text.length < 200);
      if (h) {
        title = plain(h.text!);
        lbs = lbs.filter((lb) => lb !== h);
      }
    }
    const pageItems = pd.items.filter((i) => !junk.has(i));
    for (const b of pageBlocks(lbs, pageItems, body)) seg.push({ ...b, page: p });
  }

  demoteFalseHeadings(segments.flat(), stats);
  const series = stripSeriesPrefix(segments.flat());
  if (series) {
    // The cover's title block names the book; anything else set as a heading on the cover (an author line) is not one.
    const flat = segments.flat();
    const firstSection = flat.findIndex((p) => p.titleBlock === "section");
    const cover = flat.slice(0, Math.max(0, firstSection)).filter((p) => p.page === 1);
    const lone = cover.filter((p) => p.titleBlock === "lone");
    if (!title && lone.length) {
      title = lone.map((p) => text(p).trim()).join(" \u2014 ");
      for (const p of lone) segments.forEach((sg, i) => (segments[i] = sg.filter((q) => q !== p)));
    }
    for (const p of cover) if (p.titleBlock !== "lone" && (p.type === "h2" || p.type === "h3")) p.type = "p";
  }

  const stitchedPieces = segments.flatMap((s) => stitch(s, rawCases, caseCounter));
  // A case names its block by id ("cs:<case id>"), never by position: blocks are dropped, spliced and shifted after
  // this point (disclaimers, note blocks, the title), and a position taken here would point at the wrong block.
  const joinedAll = resolveJoins(stitchedPieces).map((b, idx) => {
    const sp = stitchedPieces[idx];
    if (!sp.caseTag && sp.headingConfidence === undefined) return b;
    const id = b.id || `cs:${sp.caseTag ?? `h${idx}`}`;
    return { ...b, id };
  });
  const filteredAll = dropBoilerplate(joinedAll);
  const { blocks: finalBlocks, notes } = linkNotes(filteredAll);

  const caseBlocks = new Map(finalBlocks.map((b) => [b.id, b] as const));
  const resolvedCases: AmbiguousCase[] = [];
  for (const c of rawCases) {
    const b = caseBlocks.get(`cs:${c.id}`);
    if (!b) continue;
    if (c.kind === "heading" && b.type !== "p" && b.type !== "h2" && b.type !== "h3" && b.type !== "quote") continue;
    resolvedCases.push({ ...c, blockId: b.id });
  }

  // In a series of titled installments, per-installment appendices nest as h3 subsections.
  if (series) {
    for (const b of finalBlocks) {
      if (b.type === "h2" && /^appendix\b/i.test(blockText(b).trim())) b.type = "h3";
    }
  }

  fillCaseContext(finalBlocks, resolvedCases);
  const overallConfidence = computeOverallConfidence(finalBlocks.length, resolvedCases);

  return {
    title,
    blocks: finalBlocks,
    notes,
    cases: resolvedCases,
    overallConfidence,
  };
}
