/**
 * Progressive PDF import, the pure parts (no DOM, no store, no imports but types), so `node --test` can load them.
 *
 * A long PDF opens after its first pages are read; the rest is read in the background and swapped in
 * (lib/finish-import.ts). The saved book says so with `importState`; no `importState` means complete.
 */

/** Pages read per worker job. The cross-page passes inside LiteParse (heading levels, duplicate images) depend on the window, so the final book is only identical to a one-pass import when it is read in these exact windows. */
export const CHUNK = 25;
/** Pages the book must have before it opens. */
export const PHASE1_PAGES = 35;
/** PDFs up to this many pages are read in one go, as before. */
export const PROGRESSIVE_MIN_PAGES = 70;

export type ImportState = { kind: "partial"; pagesRead: number; totalPages: number; error?: string };

export const NOT_ON_DEVICE = "The rest of this book isn't on this device. Import the file again.";

/**
 * Whether a one-pass import would send these unreadable (scanned) pages to the vision model: a short book with a few
 * scans, or a book that is mostly scans. In a long book a few image-only pages (cover, plates) are not read that way:
 * they are cropped as figures. A progressive import falls back to one pass only when this holds, so the same pages
 * are treated the same way either way. (`unreadable` is a count over the whole book, or an estimate of it.)
 */
export const wouldOcr = (pages: number, unreadable: number) => unreadable > 0 && ((pages <= 30 && unreadable <= 8) || unreadable > pages * 0.5);

/** The 25-page windows of pages 1..pages. */
export function chunksOf(pages: number): [number, number][] {
  const out: [number, number][] = [];
  for (let a = 1; a <= pages; a += CHUNK) out.push([a, Math.min(pages, a + CHUNK - 1)]);
  return out;
}

/** Whether a PDF of this many pages is imported in two phases (when the caller asked for it). */
export const useProgressive = (pages: number, asked: boolean | undefined) => Boolean(asked) && pages > PROGRESSIVE_MIN_PAGES;

/**
 * The read order: every window that holds a page of the first PHASE1_PAGES first (they are also first in the book,
 * so a pool taking windows in order finishes them first), then the rest. Together they cover each page exactly once.
 */
export function schedule(pages: number): { first: [number, number][]; rest: [number, number][]; order: [number, number][] } {
  const all = chunksOf(pages);
  const first = all.filter(([a]) => a <= PHASE1_PAGES);
  const rest = all.filter(([a]) => a > PHASE1_PAGES);
  return { first, rest, order: [...first, ...rest] };
}

/** Pages 1..min(pages, PHASE1_PAGES): what phase 1 assembles. */
export const phase1Pages = (pages: number) => Math.min(pages, PHASE1_PAGES);

/** The window starting at `a` of a book of `pages` pages, if there is one. */
export const windowAt = (pages: number, a: number) => chunksOf(pages).find((c) => c[0] === a);

// ---- importState transitions ----

export const partial = (pagesRead: number, totalPages: number): ImportState => ({ kind: "partial", pagesRead, totalPages });

/** More pages arrived (never goes backwards, never past the total). */
export const advance = (s: ImportState, pagesRead: number): ImportState => ({ ...s, pagesRead: Math.min(s.totalPages, Math.max(s.pagesRead, pagesRead)) });

/** The rest could not be loaded. */
export const failed = (s: ImportState, error: string): ImportState => ({ ...s, error });

/** A new try clears the error. */
export const retry = (s: ImportState): ImportState => ({ kind: "partial", pagesRead: s.pagesRead, totalPages: s.totalPages });

export const isPartial = (a?: { importState?: ImportState } | null): boolean => a?.importState?.kind === "partial";

/** Still waiting for text: partial and no error. (Read-aloud holds back its last clip only then.) */
export const isLoadingMore = (a?: { importState?: ImportState } | null): boolean => isPartial(a) && !a?.importState?.error;

/** The reading position as a fraction of the whole book while only part of it is loaded: never reaches 1. */
export function partialPct(fraction: number, s?: ImportState): number {
  if (!s) return fraction;
  return Math.min(0.97, fraction * (s.pagesRead / Math.max(1, s.totalPages)));
}

// ---- block ids across the swap ----

type Sig = { id: string; type: string; text: string };
const same = (a: Sig, b: Sig) => a.type === b.type && a.text === b.text;

/** How many leading blocks are equal in type and text. */
export function sharedPrefix(prev: Sig[], next: Sig[]): number {
  let i = 0;
  while (i < prev.length && i < next.length && same(prev[i], next[i])) i++;
  return i;
}

/** Blocks of `prev` that have an equal block in `next`, matched in order (a longest-common-subsequence on type and text; sizes are bounded by the phase-1 pages). */
export function matchInOrder(prev: Sig[], next: Sig[]): number {
  const n = prev.length;
  const m = next.length;
  if (!n || !m) return 0;
  let row = new Uint32Array(m + 1);
  for (let i = 1; i <= n; i++) {
    const cur = new Uint32Array(m + 1);
    for (let j = 1; j <= m; j++) cur[j] = same(prev[i - 1], next[j - 1]) ? row[j - 1] + 1 : Math.max(row[j], cur[j - 1]);
    row = cur;
  }
  return row[m];
}

/**
 * Ids for the final blocks. Both passes number their blocks b1, b2, ... in order, so over an equal prefix the ids
 * are already the same and nothing is renamed; past the first change the final book keeps its own numbering, exactly
 * as a one-pass import would, and the swap (lib/reread.ts) moves marks over by text. Returns the count that kept an id.
 */
export function idsKept(prev: Sig[], next: Sig[]): { prefix: number; keptIds: number } {
  const prefix = sharedPrefix(prev, next);
  let keptIds = 0;
  for (let i = 0; i < prefix; i++) if (prev[i].id === next[i].id) keptIds++;
  return { prefix, keptIds };
}

// ---- read-aloud across the swap ----

export type ClipLike = { key: string; block: string; off: number; text: string; voice: { id: string } };

/** Same clip: same words in the same place. */
export const sameClip = (a: ClipLike, b: ClipLike) => a.key === b.key && a.block === b.block && a.off === b.off;
/** `a` was started part-way in (a recording cut from a sentence), so it is the tail of `b`. */
export const tailOf = (a: ClipLike, b: ClipLike) => a.voice.id === b.voice.id && a.text.length >= 20 && a.text.length < b.text.length && b.text.trimEnd().endsWith(a.text);

/**
 * Where the clips queued for the voice (`items`, the one playing at `base`) and a plan of the new text part ways.
 * `j`: the playing clip's place in the new plan (-1: it is gone). `diverge`: the first old index whose words changed.
 * `ok`: the clips before `locked` (already in the track, or playing) are all unchanged, so the rest can be swapped in place.
 */
export function reconcile(items: ClipLike[], base: number, next: ClipLike[], locked: number): { j: number; diverge: number; ok: boolean } {
  const cur = items[base];
  let j = next.findIndex((n) => sameClip(cur, n));
  if (j < 0) j = next.findIndex((n) => tailOf(cur, n));
  if (j < 0) return { j, diverge: base, ok: false };
  let common = 1;
  while (base + common < items.length && j + common < next.length && sameClip(items[base + common], next[j + common])) common++;
  const diverge = base + common;
  return { j, diverge, ok: diverge >= locked };
}
