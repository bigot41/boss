/**
 * From the pages LiteParse read to the book's blocks: which pages are unreadable or hard, the assembly, the title,
 * the final ids `b{n}` and the notes. No DOM and no store, so it runs on the main thread, in a worker
 * (lib/pdf-build-worker.ts) and in node scripts alike. A one-pass import and the background half of a progressive
 * one both go through `buildBook`, which is what makes the two books the same.
 */

import { tidyTitle, undash, type Block, type Note } from "./article";
import { assemble, type PageData } from "./pdf-assemble";
import { bindNotes } from "./pdf-notes";
import type { AmbiguousCase } from "./smart-format";

export const UPGRADE_MAX = 30;
const UNREADABLE = new Set(["scanned", "no-text", "garbled"]);
const MATHS = /[∑∏∫√≤≥≠≈∂∇∈∉⊂±×÷→⇒∞αβγδεζηθλμσφψωΓΔΘΛΣΦΨΩ]/g;
const BROKEN = /[\ufffd\ue000-\uf8ff]/g;

const text = (b: Block) => b.runs.map((r) => r.text).join("");

/** Pages with no usable text (scans), and pages whose layout looked hard, from the complexity read with each page. */
export function analyse(byPage: Map<number, PageData>): { unreadable: number[]; hard: number[] } {
  byPage = inOrder(byPage);
  const stats = [...byPage].flatMap(([p, pd]) => (pd.complexity ? [{ ...pd.complexity, pageNumber: p }] : []));
  const unreadable = stats.filter((p) => p.needsOcr && p.reasons.some((r) => UNREADABLE.has(r))).map((p) => p.pageNumber);
  const hard = stats.filter((p) => p.layout?.isComplex && !unreadable.includes(p.pageNumber)).map((p) => p.pageNumber);
  for (const [p, { blocks: lbs }] of byPage) {
    if (unreadable.includes(p) || hard.includes(p)) continue;
    const t = lbs.map((b) => b.text ?? "").join(" ");
    const words = t.split(/\s+/).filter(Boolean).length;
    if ((t.match(MATHS)?.length ?? 0) >= 4 || (t.match(BROKEN)?.length ?? 0) >= 3 || (words < 250 && lbs.length >= 6)) hard.push(p);
  }
  return { unreadable, hard };
}

export type BuildInput = {
  byPage: Map<number, PageData>;
  pages: number;
  /** `analyse(...).hard`, before it is trimmed here. */
  hard: number[];
  vision?: Map<number, Block[]>;
  /** The file's name, for a title when the pages have none. */
  fileName: string;
};

export type Built = {
  /** The title as shelved (tidied). */
  title: string;
  /** Numbered b1, b2, ...; figure blocks still carry their `cropBox` until the captures are made. */
  blocks: Block[];
  notes?: Record<string, Note>;
  /** The rules' uncertain calls, pointing at the final ids. */
  cases: AmbiguousCase[];
  overallConfidence: number;
  /** Hard pages left for the background vision pass (lib/upgrade.ts). */
  upgrade: number[];
};

/** The pages in book order. The assembly's cross-page passes read them in map order, and pages arrive from the workers in any order. */
const inOrder = (byPage: Map<number, PageData>) => new Map([...byPage].sort(([a], [b]) => a - b));

export function buildBook({ byPage, pages, hard, vision, fileName }: BuildInput): Built {
  const assembled = assemble({ byPage: inOrder(byPage), pages, hard: hard.filter((p) => p <= pages).slice(0, UPGRADE_MAX), vision });
  let title = assembled.title;
  const stitched = [...assembled.blocks];
  if (!title && stitched[0] && (stitched[0].type === "h2" || stitched[0].type === "h3") && text(stitched[0]).length < 200) {
    title = text(stitched.shift()!);
  }
  if (!title) title = fileName.replace(/\.pdf$/i, "").replace(/[_-]+/g, " ");
  const provisionalTitle = tidyTitle(undash(title));

  // Do not mark pages whose tables/charts/scans were geometrically cropped as needing background vision replacement.
  const croppedPages = new Set(stitched.filter((b) => b.type === "figure" && b.cropBox && b.page).map((b) => b.page!));
  const upgrade = hard
    .filter((p) => p <= pages && !croppedPages.has(p))
    .sort((a, b) => a - b)
    .slice(0, UPGRADE_MAX);

  // Final ids before the model pass, so its cached answers (kept by block id) fit the next import of this file.
  const ids = new Map<string, string>();
  const noteBlocks = new Map<string, string>();
  const numbered = stitched.map((b, i) => {
    const id = `b${i + 1}`;
    if (b.id.startsWith("fnb:")) noteBlocks.set(b.id.slice(4), id);
    if (b.id) ids.set(b.id, id);
    return { ...b, id };
  });
  const notes = bindNotes(assembled.notes, numbered, noteBlocks);
  const cases = assembled.cases.flatMap((c) => (ids.has(c.blockId!) ? [{ ...c, blockId: ids.get(c.blockId!) }] : []));
  return { title: provisionalTitle, blocks: numbered, ...(notes ? { notes } : {}), cases, overallConfidence: assembled.overallConfidence, upgrade };
}
