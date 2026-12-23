/**
 * Scan errors and typos in a book's text: "Gains" for "Gaius", "ofthat", "B.c.". Pure, no network:
 * lib/format-hybrid.ts `checkTypos` asks the free models.
 *
 * A model reads the book a few pages at a time and only names swaps ("bad" -> "good"). `bindFixes` finds each one in
 * the text and lets through only what looks like a misread, a broken or joined word, or a slip of a letter or two;
 * the author's spelling, numbers, punctuation and choice of words stay. What is left is read a second time in its
 * sentence (`draftChecks`), and only what both readings agree on is changed.
 *
 * The light reading is for readers with few free requests a day: a model sees only the book's rare words (`rareWords`),
 * then the doubtful ones in their sentences (`doubtful`), about 5 requests a book instead of 30.
 *
 * `applyFixes` reports its `edits`, so the reading place and marks stay on their words (`shiftOffset`).
 */

import { blockText, isHeading, type Block, type BlockType, type Run } from "./article";

/** Books read by an older version are read once more. */
export const TYPOS_VERSION = 1;
/** Characters per request. Big, so a novel fits in one minute's free requests; smaller pages found no more in a real scan. */
export const PAGE = 45_000;
export const PIECES_PER_PAGE = 600;
const CHECKS_PER_REQ = 50;
const CONTEXT = 110;
const READ: ReadonlySet<BlockType> = new Set<BlockType>(["p", "h2", "h3", "quote", "li", "note"]);

/** A stretch of one block: long paragraphs are read in several. */
export type Piece = { id: string; at: number; text: string };
/** A model's answer: `p` is the piece's position in its request. */
export type RawFix = { p: number; bad: string; good: string };
/** One swap at an exact place in the block's text. */
export type Fix = { id: string; at: number; bad: string; good: string };
export type Check = { i: number; text: string; bad: string; good: string; seen: number; seenGood: number };
/** Edits of one block, in the offsets of its old text, first to last. */
export type Edits = Map<string, { at: number; del: number; ins: number }[]>;

const letters = (s: string) => s.replace(/[^\p{L}]+/gu, "");
const lower = (s: string) => letters(s).toLowerCase();
const words = (s: string) => s.split(/\s+/).filter(Boolean);

/** The book in requests of up to PAGE characters. The headings go first, together: one misread name stands out among the rest. */
export function draftPages(blocks: Block[]): Piece[][] {
  const pages: Piece[][] = [];
  let page: Piece[] = [];
  let size = 0;
  const flush = () => {
    if (page.length) pages.push(page);
    page = [];
    size = 0;
  };
  const add = (piece: Piece) => {
    if (page.length && (size + piece.text.length > PAGE || page.length >= PIECES_PER_PAGE)) flush();
    page.push(piece);
    size += piece.text.length;
  };
  const headings = blocks.filter((b) => isHeading(b) && !b.runs.some((r) => r.code) && blockText(b).length <= PAGE);
  if (headings.length >= 8) for (const b of headings) if (/\p{L}{2}/u.test(blockText(b))) add({ id: b.id, at: 0, text: blockText(b) });
  flush();
  for (const b of blocks) {
    if (!READ.has(b.type) || b.runs.some((r) => r.code)) continue;
    const text = blockText(b);
    if (!/\p{L}{2}/u.test(text)) continue;
    for (let at = 0; at < text.length; ) {
      let end = Math.min(text.length, at + PAGE);
      if (end < text.length) {
        const cut = text.lastIndexOf(" ", end - 1);
        if (cut > at) end = cut + 1;
      }
      add({ id: b.id, at, text: text.slice(at, end) });
      at = end;
    }
  }
  flush();
  return pages;
}

// ---- What may be changed ----

/** Letters a scanner takes for one another come out the same. */
const lookalike = (s: string) =>
  s
    .replace(/\s+/g, "")
    .replace(/[|!1Iil]/g, "l")
    .replace(/[0O]/g, "o")
    .replace(/5/g, "s")
    .toLowerCase()
    .replace(/rn|ra/g, "m")
    .replace(/vv/g, "w")
    .replace(/cl/g, "d")
    .replace(/u/g, "n")
    .replace(/[ce]/g, "e")
    .replace(/b/g, "h");

/** British and American spelling of a word come out the same. */
const spelling = (s: string) =>
  lower(s)
    .replace(/our/g, "or")
    .replace(/[iy]s(?=e|i|a)/g, "iz")
    .replace(/yz/g, "iz")
    .replace(/[ao]e/g, "e")
    .replace(/ll/g, "l")
    .replace(/re$/, "er")
    .replace(/ence$/, "ense")
    .replace(/ss(?=ed|ing)/g, "s")
    .replace(/grey/g, "gray")
    .replace(/wards$/, "ward");

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

const marks = (s: string) => s.replace(/[\p{L}\p{N}\s]+/gu, "");
const digits = (s: string) => s.replace(/\D+/g, "");

/** Whether `good` can be what was printed where the text has `bad`. */
export function plausible(bad: string, good: string): boolean {
  if (!bad || !good || bad === good || bad.length > 48 || good.length > 48) return false;
  if (words(bad).length > 4 || words(good).length > 4 || !/\p{L}/u.test(good) || /[$£€]/.test(bad)) return false;
  // A number stays as it is, unless it is an I, l, O or S that was read as one.
  if (digits(good) !== digits(bad) && !(digits(good) === "" && !/[2-46-9]|[015]{3}/.test(bad) && /\p{L}/u.test(bad + good))) return false;
  // Marks stay too, except a line-end hyphen, a dash read as a hyphen and specks inside a word.
  const mb = marks(bad);
  const mg = marks(good);
  if (mb !== mg && mb.replace(/[-\u00ad¬¦|~^•\\]/g, "") !== mg.replace(/[-—]/g, "")) return false;
  // A line-end hyphen goes and the word closes up; "half-a-dozen" is the author's.
  if (mb !== mg && !mg.includes("—") && words(good).length > words(bad).length) return false;
  // "Rustwater" is a name, "twentythree" is not.
  if (mg.length > mb.length && !mb && /\p{Lu}/u.test(bad)) return false;
  const a = lower(bad);
  const b = lower(good);
  if (a === b) {
    if (letters(bad) === letters(good)) return true;
    // Capitals only where they are wrong for certain: inside a word, or half an abbreviation.
    return /\p{Ll}\p{Lu}/u.test(bad) || /\p{Lu}\.\p{Ll}\./u.test(bad);
  }
  if (spelling(bad) === spelling(good)) return false;
  // "kind" for "kinds" and "a" for "an" are grammar, not misread letters.
  if (a + "s" === b || b + "s" === a || (/^an?$/.test(a) && /^an?$/.test(b))) return false;
  if (lookalike(bad.replace(/[^\p{L}\p{N}|!]+/gu, "")) === lookalike(good.replace(/[^\p{L}\p{N}|!]+/gu, ""))) return true;
  // A word lost or added is rewriting, a letter or two is not.
  return Math.abs(a.length - b.length) < 2 && distance(a, b) <= Math.min(2, Math.ceil(b.length / 4));
}

/** The words that differ, and where they start in `bad`. */
function core(bad: string, good: string): { from: number; bad: string; good: string } | null {
  const b = [...bad.matchAll(/\S+/g)];
  const g = [...good.matchAll(/\S+/g)];
  let head = 0;
  while (head < b.length && head < g.length && b[head][0] === g[head][0]) head++;
  let tail = 0;
  while (tail < b.length - head && tail < g.length - head && b[b.length - 1 - tail][0] === g[g.length - 1 - tail][0]) tail++;
  const cut = (all: RegExpMatchArray[], s: string) => {
    const last = all[all.length - 1 - tail];
    return all.length - tail > head ? s.slice(all[head].index!, last.index! + last[0].length) : "";
  };
  const cb = cut(b, bad);
  const cg = cut(g, good);
  return cb && cg ? { from: b[head].index!, bad: cb, good: cg } : null;
}

/** Every place `what` stands in `text` as whole words. */
function places(text: string, what: string): number[] {
  const out: number[] = [];
  for (let at = text.indexOf(what); at !== -1; at = text.indexOf(what, at + what.length)) {
    const open = /^[\p{L}\p{N}]/u.test(what) && /[\p{L}\p{N}]$/u.test(text.slice(0, at));
    const close = /[\p{L}\p{N}]$/u.test(what) && /^[\p{L}\p{N}]/u.test(text.slice(at + what.length));
    if (!open && !close) out.push(at);
  }
  return out;
}

/** One request's answers, tied to their place in the text. */
export function bindFixes(page: Piece[], raw: RawFix[]): Fix[] {
  const out: Fix[] = [];
  for (const r of raw) {
    const c = core(r.bad, r.good);
    if (!c || !plausible(c.bad, c.good)) continue;
    const find = (pieces: Piece[]) => pieces.flatMap((piece) => places(piece.text, r.bad).map((o) => ({ id: piece.id, at: piece.at + o + c.from, bad: c.bad, good: c.good })));
    // Models miscount paragraphs, so a word that is not in the one named is looked for in the rest of the request.
    let at = page[r.p] ? find([page[r.p]]) : [];
    if (!at.length) at = find(page);
    // More than one place is only clear when no letter changes ("B.c.", "ofthat").
    if (at.length > 1 && lower(c.bad) !== lower(c.good)) continue;
    out.push(...at);
  }
  return unique(out);
}

/** In the order of the text, without two at one place. */
export const unique = (fixes: Fix[]) => {
  const end = new Map<string, number>();
  return [...fixes]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.at - b.at))
    .filter((f) => {
      if (f.at < (end.get(f.id) ?? 0)) return false;
      end.set(f.id, f.at + f.bad.length);
      return true;
    });
};

// ---- The second reading ----

const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "XIII", "XIV", "XV", "XVI", "XVII", "XVIII", "XIX", "XX"];

/**
 * "Ill Report" between "II." and "IV." is "III. Report", and "II The Memoirs" among "I." and "III." lost its point.
 * The neighbours prove it, so no model is asked.
 */
export function numeralFixes(blocks: Block[]): Fix[] {
  const heads = blocks.filter(isHeading).map((b) => {
    const m = /^([IVXl1|]{1,6})(\.?)(?=\s+\p{Lu})/u.exec(blockText(b));
    const num = m ? ROMAN.indexOf(m[1].replace(/[l1|]/g, "I")) : -1;
    return { id: b.id, num: num > 0 ? num : 0, token: m?.[0] ?? "", dot: m?.[2] === "." };
  });
  const numbered = heads.filter((h) => h.num);
  const dotted = numbered.length >= 6 && numbered.filter((h) => h.dot).length >= numbered.length * 0.6;
  return heads.flatMap((h, i) => {
    if (!h.num || (heads[i - 1]?.num !== h.num - 1 && heads[i + 1]?.num !== h.num + 1)) return [];
    const misread = /[l1|]/.test(h.token);
    // "I" alone is a word too; its point is only added when "II" follows, which the line above has not made sure of.
    if (h.num === 1 && heads[i + 1]?.num !== 2) return [];
    const good = ROMAN[h.num] + (h.dot || dotted ? "." : "");
    return good !== h.token && (misread || dotted) ? [{ id: h.id, at: 0, bad: h.token, good }] : [];
  });
}

/** What follows a lost dash. No "with", "or", "in": those end too many real words ("herewith", "creditor"). */
const STUCK = /^(\p{Ll}{3,})(and|but|either|for|from|had|has|her|here|him|his|not|she|that|the|then|there|they|this|though|was|were|what|when|which|who|you)$/u;

/**
 * Words that may be two run together where a dash or space was lost ("healththough"): in the book once or twice, while
 * both halves are common in it. Some are real words, so they are only candidates for the second reading.
 */
export function stuckWords(blocks: Block[]): Fix[] {
  const seen = new Map<string, number>();
  const at: { id: string; at: number; w: string }[] = [];
  for (const b of blocks) {
    if (!READ.has(b.type) || b.runs.some((r) => r.code)) continue;
    for (const m of blockText(b).matchAll(/(?<![\p{L}\p{N}'’-])\p{Ll}+(?![\p{L}\p{N}'’-])/gu)) {
      seen.set(m[0], (seen.get(m[0]) ?? 0) + 1);
      if (m[0].length >= 8) at.push({ id: b.id, at: m.index, w: m[0] });
    }
  }
  const n = (w: string) => seen.get(w) ?? 0;
  return at.flatMap(({ id, at, w }) => {
    if (n(w) > 2) return [];
    const m = STUCK.exec(w);
    return m && n(m[1]) >= 5 && n(m[2]) >= 5 ? [{ id, at, bad: w, good: `${m[1]} ${m[2]}` }] : [];
  });
}

/**
 * Rare names that a scanner would make of a name this book uses all the time ("Marens" beside 200 "Marcus"). Candidates
 * only, like the above, and only for bad scans. Names alone: among other words, "roiled" would be taken for "rolled".
 */
export function strayNames(blocks: Block[]): Fix[] {
  const seen = new Map<string, { id: string; at: number }[]>();
  for (const b of blocks) {
    if (!READ.has(b.type) || b.runs.some((r) => r.code)) continue;
    for (const m of blockText(b).matchAll(/(?<![\p{L}\p{N}'’-])\p{Lu}\p{Ll}{3,}(?![\p{L}\p{N}'’-])/gu)) {
      const at = seen.get(m[0]);
      if (at) at.push({ id: b.id, at: m.index });
      else seen.set(m[0], [{ id: b.id, at: m.index }]);
    }
  }
  const usual = new Map<string, string>();
  for (const [w, at] of seen) {
    const k = lookalike(w);
    if (at.length > (seen.get(usual.get(k) ?? "")?.length ?? 0)) usual.set(k, w);
  }
  return [...seen].flatMap(([w, at]) => {
    const good = usual.get(lookalike(w))!;
    const often = seen.get(good)!.length;
    return good !== w && at.length <= 3 && often >= 8 && often >= at.length * 5 && plausible(w, good) ? at.map((p) => ({ ...p, bad: w, good })) : [];
  });
}

/** The letters that change: "gweat" to "great" is "w>r". */
function change({ bad, good }: Fix): string {
  const a = lower(bad);
  const b = lower(good);
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < Math.min(a.length, b.length) - i && a.at(-1 - j) === b.at(-1 - j)) j++;
  return `${a.slice(i, a.length - j)}>${b.slice(i, b.length - j)}`;
}

/**
 * Without the swaps that would mend an accent the author wrote ("Pwobably gweat, howevah"): letters no scanner mixes
 * up, changed the same way in three different words, or three such words in one paragraph.
 */
export function keepAccents(fixes: Fix[]): Fix[] {
  const spoken = fixes.filter((f) => lower(f.bad) !== lower(f.good) && lookalike(f.bad) !== lookalike(f.good));
  const group = (key: (f: Fix) => string) => {
    const words = new Map<string, Set<string>>();
    for (const f of spoken) words.set(key(f), (words.get(key(f)) ?? new Set()).add(lower(f.bad)));
    return (f: Fix) => words.get(key(f))!.size >= 3;
  };
  const sameWay = group(change);
  const together = group((f) => f.id);
  const accent = new Set(spoken.filter((f) => sameWay(f) || together(f)).map((f) => lower(f.bad)));
  const rest = new Set(spoken);
  return fixes.filter((f) => !rest.has(f) || !accent.has(lower(f.bad)));
}

/**
 * The proposed swaps in their sentences, with how often the book spells it either way. A spelling the book keeps
 * using is the author's, above all in a name, so those are not even asked about (unless a scanner would make it of a
 * name the book has: "Homtius" for "Horatius").
 */
export function draftChecks(blocks: Block[], proposed: Fix[]): { fixes: Fix[]; checks: Check[] }[] {
  const text = new Map(blocks.map((b) => [b.id, blockText(b)]));
  const whole = [...text.values()].join("\n");
  const seen = new Map<string, number>();
  const count = (s: string) => {
    if (!seen.has(s)) seen.set(s, places(whole, s).length);
    return seen.get(s)!;
  };
  const asked = new Map<string, number>();
  const fixes = keepAccents(unique(proposed)).filter((f) => {
    // "B.c." seventy times over: a few are asked about, and `spread` takes the answer to the rest.
    if (lower(f.bad) === lower(f.good) && !/\s/.test(f.bad)) {
      const k = `${f.bad}\n${f.good}`;
      asked.set(k, (asked.get(k) ?? 0) + 1);
      if (asked.get(k)! > 3) return false;
    }
    // "none the less" is three words of the book; "Prop er tius" is not.
    if (words(f.bad).length > words(f.good).length && words(f.bad).every((w) => count(w) >= 5)) return false;
    return (
      lower(f.bad) === lower(f.good) ||
      count(f.good) > count(f.bad) ||
      (count(f.good) > 1 && lookalike(f.bad) === lookalike(f.good)) ||
      (count(f.bad) === 1 && !/\p{Lu}/u.test(f.bad))
    );
  });
  const out: { fixes: Fix[]; checks: Check[] }[] = [];
  for (let k = 0; k < fixes.length; k += CHECKS_PER_REQ) {
    const some = fixes.slice(k, k + CHECKS_PER_REQ);
    out.push({
      fixes: some,
      checks: some.map((f, i) => {
        const t = text.get(f.id) ?? "";
        const end = f.at + f.bad.length;
        return {
          i,
          text: `${t.slice(Math.max(0, f.at - CONTEXT), f.at)}[[${f.bad}]]${t.slice(end, end + CONTEXT)}`,
          bad: f.bad,
          good: f.good,
          seen: count(f.bad),
          seenGood: count(f.good),
        };
      }),
    });
  }
  return out;
}

/** A joined or half-capital word agreed on in two places is wrong everywhere in the book. */
export function spread(blocks: Block[], fixes: Fix[]): Fix[] {
  const agreed = new Map<string, { fix: Fix; n: number }>();
  for (const f of fixes) {
    if (lower(f.bad) !== lower(f.good) || /\s/.test(f.bad)) continue;
    const k = `${f.bad}\n${f.good}`;
    agreed.set(k, { fix: f, n: (agreed.get(k)?.n ?? 0) + 1 });
  }
  const more = [...agreed.values()]
    .filter((a) => a.n >= 2)
    .flatMap(({ fix }) =>
      blocks.flatMap((b) => (READ.has(b.type) && !b.runs.some((r) => r.code) ? places(blockText(b), fix.bad).map((at) => ({ ...fix, id: b.id, at })) : []))
    );
  return unique([...fixes, ...more]);
}

// ---- The light reading ----

const WORD = /[\p{L}\p{N}]+(?:['’.\-][\p{L}\p{N}]+)*/gu;
/** A word used more often than this is no scan error. */
const RARE = 4;
export const LIST_CHARS = 28_000;
const MAX_LISTS = 3;
export const MARKS_PER_REQ = 140;
const MAX_MARKS = 3 * MARKS_PER_REQ;
const ENDINGS: [string, string][] = [["s", ""], ["es", ""], ["ed", ""], ["ed", "e"], ["d", ""], ["ing", ""], ["ing", "e"], ["ly", ""], ["er", ""], ["ers", ""], ["est", ""], ["ness", ""], ["ies", "y"], ["ied", "y"], ["ily", "y"]];

const readable = (blocks: Block[]) => blocks.filter((b) => READ.has(b.type) && !b.runs.some((r) => r.code));

/** Every word of the book as it stands, in the order it first comes, with how often. */
function tally(blocks: Block[]): Map<string, number> {
  const seen = new Map<string, number>();
  for (const b of blocks) for (const m of blockText(b).matchAll(WORD)) seen.set(m[0], (seen.get(m[0]) ?? 0) + 1);
  return seen;
}

/** The words a book uses a few times at most, without forms of its commoner words, in requests of up to LIST_CHARS. */
export function rareWords(blocks: Block[]): string[][] {
  const seen = tally(readable(blocks));
  const low = new Map<string, number>();
  for (const [w, c] of seen) for (const part of new Set([w, ...w.split("-")])) low.set(part.toLowerCase(), (low.get(part.toLowerCase()) ?? 0) + c);
  const n = (w: string) => low.get(w) ?? 0;
  const known = (word: string) => {
    const w = word.toLowerCase().replace(/['’]s?$/, "");
    if (n(w) > RARE) return true;
    if (ENDINGS.some(([end, stem]) => w.endsWith(end) && w.length - end.length >= 3 && n(w.slice(0, -end.length) + stem) > RARE)) return true;
    return ["un", "re", "in", "dis"].some((p) => w.startsWith(p) && w.length - p.length >= 4 && n(w.slice(p.length)) > RARE);
  };
  let rare = [...seen.keys()].filter(
    (w) =>
      /\p{L}/u.test(w) &&
      w.length <= 48 &&
      n(w.toLowerCase()) <= RARE &&
      !known(w) &&
      !/^[\p{Lu}\p{N}.'’-]+$/u.test(w) &&
      // "shore-I": two good words with a dash between them.
      !(w.includes("-") && w.split("-").every((x) => n(x.toLowerCase()) >= 2))
  );
  const size = (list: string[]) => list.reduce((s, w) => s + w.length + 2, 0);
  // A very long book: names go first, they are the likeliest to be right.
  if (size(rare) > LIST_CHARS * MAX_LISTS) rare = rare.filter((w) => !/^\p{Lu}/u.test(w));
  const lists: string[][] = [];
  let list: string[] = [];
  let used = 0;
  for (const w of rare) {
    if (used + w.length + 2 > LIST_CHARS) {
      lists.push(list);
      list = [];
      used = 0;
    }
    list.push(w);
    used += w.length + 2;
  }
  if (list.length) lists.push(list);
  return lists.slice(0, MAX_LISTS);
}

/** Rare words that a scanner would make of a word this book uses all the time ("tilings" beside "things"). */
function strayWords(seen: Map<string, number>): string[] {
  const usual = new Map<string, string>();
  const plain = [...seen].filter(([w]) => /^\p{L}{4,}$/u.test(w));
  for (const [w, c] of plain) if (c >= 15 && c > (seen.get(usual.get(lookalike(w)) ?? "") ?? 0)) usual.set(lookalike(w), w);
  return plain.flatMap(([w, c]) => {
    const good = c <= 3 ? usual.get(lookalike(w)) : undefined;
    return good && plausible(w, good) ? [w] : [];
  });
}

/** One doubtful word at its place, with [[ ]] around it in its sentence. */
export type Mark = { id: string; at: number; bad: string; text: string };

/**
 * Every place to look at: the words a model named from the lists, and our own guesses. The guesses come first, then
 * the rest, names last, so a book full of invented names loses those and not its typos.
 */
export function doubtful(blocks: Block[], named: Iterable<string>): Mark[][] {
  const read = readable(blocks);
  const seen = tally(read);
  const own = new Set(strayWords(seen));
  const all = new Set(named);
  const stuck = new Set(stuckWords(blocks).map((f) => f.bad));
  const ranks: Mark[][] = [[], [], []];
  const often = new Map<string, number>();
  for (const b of read) {
    const text = blockText(b);
    const mark = (at: number, bad: string, rank: number) => {
      const end = at + bad.length;
      ranks[rank].push({ id: b.id, at, bad, text: `${text.slice(Math.max(0, at - CONTEXT), at)}[[${bad}]]${text.slice(end, end + CONTEXT)}` });
    };
    for (const m of text.matchAll(WORD)) {
      const w = m[0];
      if (own.has(w) || stuck.has(w)) mark(m.index, w, 0);
      else if (all.has(w) && (seen.get(w) ?? 0) <= RARE) mark(m.index, w, /^\p{Lu}/u.test(w) ? 2 : 1);
    }
    // "B.c." is wrong everywhere or nowhere: three places settle it (`spread`).
    for (const m of text.matchAll(/(?<![\p{L}\p{N}.])(?:\p{Lu}\.)+\p{Ll}\.(?!\p{L})/gu)) {
      often.set(m[0], (often.get(m[0]) ?? 0) + 1);
      if (often.get(m[0])! <= 3) mark(m.index, m[0], 0);
    }
  }
  const marks = ranks.flat().slice(0, MAX_MARKS);
  const out: Mark[][] = [];
  for (let k = 0; k < marks.length; k += MARKS_PER_REQ) out.push(marks.slice(k, k + MARKS_PER_REQ));
  return out;
}

/** What a model says was printed at a mark; `bad` when the broken word is longer than what was marked ("w rhom"). */
export type RawMend = { i: number; good: string; bad?: string };

/**
 * One vowel for another ("zigged" to "zagged", "swop" to "swap") or an accent added ("ca" to "ça") is a different word or a spelling
 * far more often than a scan error. The light reading saw only one sentence, so it may not make these; look-alikes (c, e) it may.
 */
function otherWord(bad: string, good: string): boolean {
  const plain = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const a = plain(bad);
  const b = plain(good);
  if (a === b) return bad.toLowerCase() !== good.toLowerCase();
  if (a.length !== b.length) return false;
  const off = [...a].flatMap((c, i) => (c === b[i] ? [] : [c + b[i]]));
  return off.length === 1 && /^[aeiou]{2}$/.test(off[0]);
}

export function bindMarks(blocks: Block[], marks: Mark[], raw: RawMend[]): Fix[] {
  const text = new Map(blocks.map((b) => [b.id, blockText(b)]));
  return unique(
    raw.flatMap((r) => {
      const m = marks[r.i];
      if (!m) return [];
      const bad = r.bad?.includes(m.bad) ? r.bad : m.bad;
      const at = (text.get(m.id) ?? "").lastIndexOf(bad, m.at);
      if (at < 0 || at + bad.length < m.at + m.bad.length || !plausible(bad, r.good) || otherWord(bad, r.good)) return [];
      return [{ id: m.id, at, bad, good: r.good }];
    })
  );
}

// ---- Changing the text ----

/** Swaps the text in place, keeping italics, links and note markers. A place that no longer reads `bad` is left alone. */
export function applyFixes(blocks: Block[], fixes: Fix[]): { blocks: Block[]; edits: Edits } {
  const edits: Edits = new Map();
  const by = new Map<string, Fix[]>();
  for (const f of unique(fixes)) by.set(f.id, [...(by.get(f.id) ?? []), f]);
  if (!by.size) return { blocks, edits };
  const next = blocks.map((b) => {
    const text = blockText(b);
    const mine = (by.get(b.id) ?? []).filter((f) => text.slice(f.at, f.at + f.bad.length) === f.bad);
    if (!mine.length) return b;
    edits.set(b.id, mine.map((f) => ({ at: f.at, del: f.bad.length, ins: f.good.length })));
    let from = 0;
    const runs: Run[] = b.runs.map((r) => {
      const start = from;
      const end = (from += r.text.length);
      let s = r.text;
      // Last first, so the earlier places still count. The new word goes where the old one began.
      for (const f of [...mine].reverse()) {
        const lo = Math.max(f.at, start);
        const hi = Math.min(f.at + f.bad.length, end);
        if (lo < hi) s = s.slice(0, lo - start) + (f.at >= start ? f.good : "") + s.slice(hi - start);
      }
      return s === r.text ? r : { ...r, text: s };
    });
    return { ...b, runs: runs.filter((r) => r.text || r.fn !== undefined) };
  });
  return { blocks: next, edits };
}

/** Where an offset of the old text is in the new one. */
export function shiftOffset(o: number, edits: { at: number; del: number; ins: number }[] | undefined, side: "start" | "end" = "start"): number {
  let by = 0;
  for (const e of edits ?? []) {
    if (o <= e.at) break;
    // A mark that began or ended inside a changed word takes the whole word.
    if (o < e.at + e.del) return e.at + by + (side === "end" ? e.ins : 0);
    by += e.ins - e.del;
  }
  return o + by;
}
