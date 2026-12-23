/**
 * The reader's window: on long texts only about a hundred paragraphs are in the page at once,
 * with spacers above and below standing in for the rest. These are the sums behind it, kept
 * free of React and the DOM so they can be tested on their own (scripts/reader-window.test.mjs).
 */

export const OVERSCAN_BEFORE = 40;
export const OVERSCAN_AFTER = 60;

export type Win = { start: number; end: number };

/** The block at document height y (offsets[i] is where block i starts; count blocks). */
export function indexAtY(offsets: ArrayLike<number>, count: number, y: number): number {
  if (count <= 0 || y <= 0) return 0;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The window that puts block idx in view: a little before it, more after, kept inside the text. */
export function windowAround(idx: number, total: number, before = OVERSCAN_BEFORE, after = OVERSCAN_AFTER): Win {
  if (total <= 0) return { start: 0, end: 0 };
  const span = Math.min(total, before + after);
  const at = Math.max(0, Math.min(total - 1, Math.floor(idx)));
  const start = Math.max(0, Math.min(total - span, at - before));
  return { start, end: start + span };
}

/**
 * The window to keep when the same text comes back with a different number of blocks (a page read
 * again, a careful re-read). The reader stays where they are: only a window that now runs past the
 * end moves, re-centred on the block they were at, instead of starting the book again.
 */
export function windowForNewLength(w: Win, curIdx: number, total: number, virtual: boolean): Win {
  if (!virtual) return { start: 0, end: total };
  if (w.end <= total && w.start < w.end) return w;
  return windowAround(curIdx, total);
}

/**
 * Is the reader looking at nothing? True when the screen is over the text (between its top and
 * bottom) but every paragraph in the page lies wholly above or below the screen: the spacer is
 * all that shows. Edges are screen coordinates; margin ignores slivers at the top and bottom bars.
 */
export function isBlank(
  view: { top: number; bottom: number },
  text: { top: number; bottom: number },
  mounted: { top: number; bottom: number } | null,
  margin = 48
): boolean {
  const top = view.top + margin;
  const bottom = view.bottom - margin;
  if (bottom <= top) return false;
  // The screen is not over the text at all (the title above, the notes below): nothing is missing.
  if (text.bottom <= top || text.top >= bottom) return false;
  // Over the text, and no paragraph at all is in the page.
  if (!mounted) return true;
  return mounted.bottom <= top || mounted.top >= bottom;
}

/**
 * How tall the page may get. Android's WebView stops drawing (and hit-testing) anything more than
 * 2^23 device pixels down the page: 2,796,202 CSS px on a 3x phone, where the last fifth of The Count
 * of Monte Cristo sat (measured on a Galaxy, 2026-12-16). So the spacer above the paragraphs in the
 * page stands in for at most TOP_MAX of the text before them, and the one below for at most
 * BOTTOM_MAX: the page stays under a million px however long the book. "Lift" is the height left out
 * at the top: a paragraph's place in the page is its offset in the text minus the lift.
 */
export const TOP_MAX = 400_000;
export const TOP_MID = 200_000;
export const TOP_MIN = 50_000;
export const BOTTOM_MAX = 400_000;

/** Lift and the height left out below, for whoever turns the page position into a place in the text (hairline, rail). */
export const page = { lift: 0, below: 0 };

/**
 * The lift for a window starting at text offset offStart. It changes only when the spacer above would
 * grow past TOP_MAX or shrink under TOP_MIN (a fling up must not hit the top of the page), and then it
 * re-centres on TOP_MID, so it moves once every few hundred thousand px of reading, not every shift.
 */
export function liftFor(lift: number, offStart: number): number {
  const top = offStart - lift;
  if (top <= TOP_MAX && (top >= TOP_MIN || lift === 0)) return lift;
  return Math.max(0, offStart - TOP_MID);
}
