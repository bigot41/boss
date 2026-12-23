/**
 * The contents check: makes a book's headings read as a proper contents list. Pure (no DOM, no network);
 * lib/format-hybrid.ts `checkContents` runs it and asks the free models.
 *
 * 1. `tidyContents`, plain rules, at import and once for older books: a bare "Chapter One" takes the title in the line
 *    under it, stray scene numbers and the printed contents page stop being headings, letters inside chapters nest.
 * 2. `draftHeads` → model → `applyHeadPatches`, for what rules cannot tell, like a title glued to the first sentence.
 *    A model can only move or re-space words that are already in the book: anything else it sends is ignored.
 *
 * Every change reports `moves`, so the reading place and marks follow their text exactly (`movePoint`).
 */

import { blockText, isHeading, type Block, type Run } from "./article";

/** Books checked by an older version are checked once more. */
export const CONTENTS_VERSION = 1;
/** Fewer headings than this are not worth a request. */
export const MIN_HEADS = 4;
const CHUNK = 40;
/** For a small daily allowance: fewer, bigger requests. */
export const BIG_CHUNK = 100;
/** At most this many headings are sent per pass: the free quota is shared with the reading voice. */
const MAX_HEADS = 200;
const MAX_TITLE = 90;

export type HeadDraft = {
  id: string;
  /** Position in its request, which is how the model refers to it. */
  i: number;
  lvl: "h2" | "h3";
  title: string;
  /** The end of the text before it, the start of the text after it, and how long that next block is. */
  before: string;
  after: string;
  len: number;
};

/** There is no "make it a section": chapters are where the voice stops and starts, and models disagree with themselves on it. */
export type HeadAction = "not_heading" | "h2" | "take_title" | "fix_title";
export type HeadPatch = { i: number; action: HeadAction; title?: string };
/** A patch tied to its block, with the heading it was made for (skipped if the heading has changed since). */
export type BoundPatch = { id: string; was: string; action: HeadAction; title?: string };

/**
 * Characters [0, upTo) of block `from` now sit in block `to`, starting at `shift`; the rest of `from` starts at 0.
 * Only the first `max` of them were kept: a point past those lands on the last one.
 */
export type Move = { from: string; upTo: number; max: number; to: string; shift: number };
export type Point = { b: string; o: number };

export function movePoint(p: Point, moves: Move[], side: "start" | "end" = "start"): Point {
  for (const m of moves) {
    if (m.from !== p.b) continue;
    const moved = side === "end" ? p.o <= m.upTo : p.o < m.upTo;
    p = moved ? { b: m.to, o: m.shift + Math.min(p.o, m.max) } : { b: p.b, o: p.o - m.upTo };
  }
  return p;
}

type Changed = { blocks: Block[]; moves: Move[]; touched: Set<string> };

const NUM_WORD =
  "(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?|(?:the )?(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth))";
const NUMBER = `(?:\\d{1,3}|[ivxlcdm]+|${NUM_WORD})`;
/** A heading that only says which part of the book this is, with no title of its own. */
const LABEL = new RegExp(`^(?:(?:chapter|part|book|volume)\\s+${NUMBER}|prologue|epilogue|interlude|interlude\\s+${NUMBER})\\s*[.:]?$`, "i");
const PART = new RegExp(`^(?:part|book|volume)\\s+${NUMBER}\\b`, "i");
const STARTS_LIKE_LABEL = new RegExp(`^(?:(?:chapter|part|book|volume)\\s+${NUMBER}|prologue|epilogue|interlude)\\b`, "i");
const CHAPTER = new RegExp(`^chapter\\s+${NUMBER}\\b`, "i");
const BARE_NUMBER = /^\d{1,3}\.?$/;
const ROMAN_ITEM = /^(?:I\.|[IVXL]+\.|[IVXL]{2,})\s+\S/;
/** "I. Letter: …", "12. The Ruins": numbered by the book itself, so it is one of its entries. */
const NUMBERED = /^(?:\d{1,3}\.?|I\.|[IVXL]+\.|[IVXL]{2,})\s+\p{L}/u;
const COUNT_ONLY = /^(?:\d{1,3}|[IVXLCDM]+)\.?$/;
const MATTER = /^(?:introduction|preface|foreword|afterword|author['’]?s? note|a note on|acknowledge?ments?|appendix|notes|bibliography|conclusion|chronology|further reading|index|about the)\b/i;
const CONTENTS_PAGE = /^(?:table of )?contents$/i;
const NOTES_PAGE = /^(?:end\s?)?notes$/i;
const WATERMARK = /^oceanofpdf\.com$/i;

export const isPartTitle = (text: string) => PART.test(text.trim());
/** "Chapter Four …", "Part II …", "Epilogue …": an entry of its own, whatever comes before it. */
export const startsLikeLabel = (text: string) => STARTS_LIKE_LABEL.test(text.trim());

const textOf = (b: Block | undefined) => (b ? blockText(b).replace(/\s+/g, " ").trim() : "");
const letters = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** A short line that can be a chapter's title: not a sentence, a quote, a greeting or a number. */
const titleLine = (t: string) =>
  t.length >= 2 && t.length <= 80 && !/["“”]|[.!?]\s/.test(t) && /^[\p{Lu}\d]/u.test(t) && !/[.!?,;:…"”'’]$/.test(t) && !/^[\d\s.]+$/.test(t) && !/^dear\b/i.test(t);

/** Real text, in one long paragraph or many short ones (dialogue, verse). */
const prose = (under: Block[]) =>
  under.reduce((n, b) => n + (b.type === "p" && /[.!?]["”'’)]?(?:\s|$)/.test(blockText(b)) ? blockText(b).length : 0), 0) > 200;

function cutRuns(runs: Run[], at: number): [Run[], Run[]] {
  const a: Run[] = [];
  const b: Run[] = [];
  let pos = 0;
  for (const r of runs) {
    const cut = Math.max(0, Math.min(r.text.length, at - pos));
    if (cut > 0 || (!r.text && pos < at)) a.push({ ...r, text: r.text.slice(0, cut) });
    if (cut < r.text.length || (!r.text && pos >= at)) b.push({ ...r, text: r.text.slice(cut) });
    pos += r.text.length;
  }
  return [a, b];
}

/** Moves the first `upTo` characters of the block after `heads[at]` onto the end of that heading, as "Label: Title". */
function takeTitle(blocks: Block[], at: number, upTo: number, out: Changed) {
  const head = blocks[at];
  const next = blocks[at + 1];
  const raw = blockText(next);
  // Spaces after the title go with it, so what stays starts at its first letter.
  while (upTo < raw.length && /\s/.test(raw[upTo])) upTo++;
  const [title, rest] = cutRuns(next.runs, upTo);
  const label = head.runs.map((r) => ({ ...r }));
  const last = label[label.length - 1];
  last.text = last.text.replace(/[\s.:]+$/, "");
  const runs = [...label, { text: ": " }, ...title];
  // The copy's trailing spaces are dropped only from its last run.
  const end = runs[runs.length - 1];
  end.text = end.text.trimEnd();
  out.moves.push({ from: next.id, upTo: rest.length ? upTo : Infinity, max: title.reduce((n, r) => n + r.text.length, 0), to: head.id, shift: label.reduce((n, r) => n + r.text.length, 2) });
  out.touched.add(head.id).add(next.id);
  blocks[at] = { ...head, runs };
  if (rest.length) blocks[at + 1] = { ...next, runs: rest };
  else blocks.splice(at + 1, 1);
}

/** The rules. Safe to run again on its own result. */
export function tidyContents(input: Block[]): Changed {
  const out: Changed = { blocks: [...input], moves: [], touched: new Set() };
  const blocks = out.blocks;
  const setType = (i: number, type: "p" | "h3") => {
    blocks[i] = { ...blocks[i], type };
    out.touched.add(blocks[i].id);
  };

  // A download site's stamp on its own line is not part of the book.
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].type !== "p" || !WATERMARK.test(textOf(blocks[i])) || blocks.length < 2) continue;
    const to = blocks[i + 1] ?? blocks[i - 1];
    out.moves.push({ from: blocks[i].id, upTo: Infinity, max: 0, to: to.id, shift: 0 });
    out.touched.add(blocks[i].id);
    blocks.splice(i, 1);
  }

  // The printed contents page: its title, and entries that were taken for headings.
  const later = blocks.map((b) => (isHeading(b) ? letters(textOf(b).replace(/^[IVXLC]+\.?\s+/, "")) : ""));
  for (let i = 0; i < blocks.length; i++) {
    if (!isHeading(blocks[i]) || !CONTENTS_PAGE.test(textOf(blocks[i]))) continue;
    setType(i, "p");
    for (let h = i + 1; h < blocks.length; h++) {
      if (!isHeading(blocks[h])) continue;
      if (CONTENTS_PAGE.test(textOf(blocks[h]))) break;
      let end = h + 1;
      while (end < blocks.length && !isHeading(blocks[end])) end++;
      const under = blocks.slice(h + 1, end);
      if (prose(under)) break;
      const me = later[h];
      const again = me.length >= 8 && later.some((t, k) => k > h && t.length >= 8 && (t.startsWith(me) || me.startsWith(t)));
      if (again || under.some((b) => b.type === "li")) setType(h, "p");
    }
  }

  // The endnotes at the back list every chapter again, with the odd note taken for a heading: only "Notes" itself stays.
  const back = blocks.findLastIndex((b) => isHeading(b) && NOTES_PAGE.test(textOf(b)));
  if (back > 0) {
    const chapters = new Set(blocks.slice(0, back).filter(isHeading).map((b) => letters(textOf(b))));
    const under = blocks.flatMap((b, i) => (i > back && isHeading(b) ? [i] : []));
    const again = under.filter((i) => {
      const t = textOf(blocks[i]);
      return COUNT_ONLY.test(t) || /^\d{1,3}\.\s/.test(t) || chapters.has(letters(t));
    });
    if (under.length >= 6 && again.length >= under.length * 0.8) for (const i of again) setType(i, "p");
  }

  // Scene numbers: when most are plain lines, the few that became headings are mistakes.
  const plain = blocks.filter((b) => b.type === "p" && BARE_NUMBER.test(textOf(b))).length;
  const strays = blocks.flatMap((b, i) => (isHeading(b) && BARE_NUMBER.test(textOf(b)) ? [i] : []));
  if (plain >= 3 && strays.length < plain) for (const i of strays) setType(i, "p");

  // "Chapter One" with its title in the line below. One such line could be a date or a place; a pattern is a title.
  const joins = blocks.flatMap((b, i) =>
    isHeading(b) && LABEL.test(textOf(b)) && blocks[i + 1]?.type === "p" && blocks[i + 2] && titleLine(textOf(blocks[i + 1])) ? [i] : []
  );
  if (joins.length >= 2) for (const i of joins.reverse()) takeTitle(blocks, i, blockText(blocks[i + 1]).length, out);

  // Letters or sections numbered I., II., III. inside numbered chapters belong under them.
  const chapters = blocks.filter((b) => b.type === "h2" && CHAPTER.test(textOf(b))).length;
  const items = blocks.flatMap((b, i) => (b.type === "h2" && ROMAN_ITEM.test(textOf(b)) ? [i] : []));
  if (chapters >= 3 && items.length > chapters) for (const i of items) setType(i, "h3");

  return out.touched.size ? out : { ...out, blocks: input };
}

/** The headings to ask about, in requests of up to `chunk`. `groups` (ids) keeps a second pass in the first one's requests. */
export function draftHeads(blocks: Block[], groups?: string[][], chunk = CHUNK): HeadDraft[][] {
  const at = new Map<string, number>();
  blocks.forEach((b, i) => {
    // A number with its title in the next heading is shown as one entry already (Contents.tsx).
    if (isHeading(b) && textOf(b) && !(COUNT_ONLY.test(textOf(b)) && blocks[i + 1] && isHeading(blocks[i + 1]))) at.set(b.id, i);
  });
  if (!groups) {
    let ids = [...at.keys()];
    if (ids.length < MIN_HEADS) return [];
    if (ids.length > MAX_HEADS) ids = ids.filter((id) => blocks[at.get(id)!].type === "h2");
    ids = ids.slice(0, MAX_HEADS);
    groups = [];
    for (let i = 0; i < ids.length; i += chunk) groups.push(ids.slice(i, i + chunk));
  }
  return groups
    .map((ids) =>
      ids
        .filter((id) => at.has(id))
        .map((id, i) => {
          const k = at.get(id)!;
          // Another heading right under this one is an entry of its own, not text a title could be taken from.
          const after = blocks[k + 1] && !isHeading(blocks[k + 1]) ? textOf(blocks[k + 1]) : "";
          return { id, i, lvl: blocks[k].type as "h2" | "h3", title: textOf(blocks[k]).slice(0, 120), before: textOf(blocks[k - 1]).slice(-50), after: after.slice(0, 140), len: after.length };
        })
    )
    .filter((g) => g.length);
}

/** An answer that wants to change most of its list one way has misread it. */
const tooMany = (action: HeadAction, patches: { action: HeadAction }[], of: number) =>
  patches.filter((p) => p.action === action).length > Math.max(3, of * 0.4);

/** One request's answers, tied to their headings. */
export function bindPatches(heads: HeadDraft[], patches: HeadPatch[]): BoundPatch[] {
  const wild = (["not_heading", "h2"] as const).filter((a) => tooMany(a, patches, heads.length));
  return patches.flatMap((p) =>
    heads[p.i] && !wild.some((a) => a === p.action) ? [{ id: heads[p.i].id, was: heads[p.i].title, action: p.action, ...(p.title ? { title: p.title } : {}) }] : []
  );
}

const drops = (p: BoundPatch) => p.action === "not_heading";
/** Taking a heading out of the list needs both readings to say so: models drop real chapters now and then. */
export const firstReading = (patches: BoundPatch[]) => patches.filter((p) => !drops(p));
export const secondReading = (first: BoundPatch[], second: BoundPatch[]) =>
  second.filter((p) => !drops(p) || first.some((q) => drops(q) && q.id === p.id));

/** Applies a model's answers, one pass at a time. Whatever would lose, invent or flatten too much is left out. */
export function applyHeadPatches(input: Block[], patches: BoundPatch[]): Changed {
  const out: Changed = { blocks: [...input], moves: [], touched: new Set() };
  const blocks = out.blocks;
  const trustDrops = !tooMany("not_heading", patches, blocks.filter(isHeading).length);
  const trustRaises = !tooMany("h2", patches, blocks.filter((b) => b.type === "h3").length);

  for (const p of patches) {
    const i = blocks.findIndex((b) => b.id === p.id);
    const b = blocks[i];
    if (!b || !isHeading(b) || textOf(b).slice(0, 120) !== p.was) continue;
    if (p.action === "not_heading") {
      // Right under a bare "Part II" or "XII" it is that chapter's title.
      const above = i > 0 && isHeading(blocks[i - 1]) ? textOf(blocks[i - 1]) : "";
      const titled = LABEL.test(above) || COUNT_ONLY.test(above);
      if (trustDrops && !titled && ![STARTS_LIKE_LABEL, NUMBERED, COUNT_ONLY, MATTER].some((re) => re.test(p.was))) {
        blocks[i] = { ...b, type: "p" };
        out.touched.add(b.id);
      }
    } else if (p.action === "h2") {
      if (b.type === "h3" && trustRaises) {
        blocks[i] = { ...b, type: "h2" };
        out.touched.add(b.id);
      }
    } else if (p.action === "take_title") {
      const next = blocks[i + 1];
      const title = p.title?.trim() ?? "";
      if (!LABEL.test(p.was) || next?.type !== "p" || !title || title.length > MAX_TITLE) continue;
      const raw = blockText(next);
      const start = raw.length - raw.trimStart().length;
      const end = start + title.length;
      // It must end where a word does, with nothing left hanging: not "It" from "It's", nor "The Storm" from "The Storm."
      if (raw.slice(start, end) !== title || /\S/.test(raw[end] ?? "") || !/[\p{L}]/u.test(title)) continue;
      takeTitle(blocks, i, end, out);
    } else if (p.action === "fix_title") {
      const title = p.title?.trim() ?? "";
      if (!title || title === p.was || letters(title) !== letters(textOf(b)) || b.runs.some((r) => r.fn !== undefined)) continue;
      blocks[i] = { ...b, runs: [{ text: title }] };
      out.touched.add(b.id);
    }
  }
  return out.touched.size ? out : { ...out, blocks: input };
}
