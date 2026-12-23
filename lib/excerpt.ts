/** The opening of a text, as plain paragraphs: what the classifier reads. Shared by browser and server. */
export const EXCERPT_CHARS = 2400;

type B = { type: string; runs: { text: string }[] };
const text = (b: B) => b.runs.map((r) => r.text).join("");
const isHeading = (b: B) => b.type === "h2" || b.type === "h3";

/** Headings of a book's front matter (and of its tail), which say little about what the book is. */
const FRONT =
  /^(table of )?contents$|^chronology|^foreword|^preface|^further reading|^(a |the )?notes? on the text|^acknowledg|^copyright|^dedication|^epigraph|^about the|^translator|^select(ed)? bibliography|^bibliography|^list of|^praise for|^also by|^title page|^half[- ]?title|^notes$/i;
/** "Introduction" is front matter only in a book that has chapters (in a paper it is the text itself). */
const INTRO = /^introduction$/i;
/** A chapter opening on its own line: "I", "XIV", "7.", "Chapter 3", "Part One", "Book II", "Prologue". */
const CHAPTER = /^([ivxlcdm]{1,8}|\d{1,3})\.?$|^(chapter|part|book|canto|act|stave|section)\s+\S+|^(prologue|epilogue|prelude)$/i;

/** Texts shorter than this are articles, not books: an "Introduction" heading there is part of the piece. */
const BOOK_CHARS = 60_000;

/**
 * Where the classifier should start reading: the first chapter of a book, after its contents, chronology,
 * introduction and note on the text; the start of anything shorter.
 */
export function openingAt(blocks: B[]): number {
  const total = blocks.reduce((n, b) => n + (b.type === "figure" || b.type === "table" ? 0 : text(b).length), 0);
  if (total < BOOK_CHARS) return 0;
  // Words that follow a heading, up to the next heading: a real chapter has paragraphs, a contents entry has none.
  const body = (i: number) => {
    let n = 0;
    let j = i + 1;
    while (j < blocks.length && isHeading(blocks[j])) j++; // a number, then the chapter's title
    for (; j < blocks.length && !isHeading(blocks[j]); j++) n += text(blocks[j]).length;
    return n;
  };
  // Front matter lives at the very start: only headings in the first fifth of the text count.
  const limit = Math.ceil(blocks.length * 0.2);
  const hasChapters = blocks.some((b) => isHeading(b) && CHAPTER.test(text(b).trim()));
  const isFront = (b: B) => isHeading(b) && (FRONT.test(text(b).trim()) || (hasChapters && INTRO.test(text(b).trim())));
  const front = blocks.slice(0, limit).some(isFront);
  if (!front && !hasChapters) return 0;
  for (let i = 0; i < blocks.length; i++) {
    if (!isHeading(blocks[i]) || !CHAPTER.test(text(blocks[i]).trim()) || body(i) < 600) continue;
    // A numbered heading just before the real title line ("I" then "MARSEILLE - ARRIVAL") starts at the number.
    // In the back half it is an appendix or notes section, not the book's opening.
    return i > blocks.length / 2 ? 0 : i;
  }
  // No chapter numbers: skip the leading front-matter sections, if any.
  let start = 0;
  for (let i = 0; i < limit; i++) {
    if (!isHeading(blocks[i])) continue;
    if (isFront(blocks[i])) start = i + 1;
    else if (start && body(i) >= 600) return i;
  }
  return start && start < limit ? start : 0;
}

export function excerptOf(blocks: B[]): string {
  let out = "";
  for (const b of blocks.slice(openingAt(blocks))) {
    if (b.type === "figure" || b.type === "table") continue;
    out += `${text(b)}\n`;
    if (out.length > EXCERPT_CHARS) break;
  }
  return out.slice(0, EXCERPT_CHARS);
}

/**
 * A cheap look at whether an opening reads as a story: many paragraphs that open on a quotation mark, and
 * "said", "asked", "replied" between them. Conservative, since the model's own answer comes first.
 */
export function readsAsStory(excerpt: string): boolean {
  const paras = excerpt.split(/\n+/).filter((p) => p.trim().length > 1);
  if (paras.length < 6) return false;
  const speech = paras.filter((p) => /^\s*['"\u2018\u201c\u00ab]/.test(p)).length;
  const verbs = excerpt.match(/\b(said|asked|replied|cried|exclaimed|answered|whispered|murmured|shouted)\b/gi)?.length ?? 0;
  return speech / paras.length >= 0.3 && verbs >= 3;
}
