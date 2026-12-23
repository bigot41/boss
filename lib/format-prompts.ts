/**
 * Shared prompt builders and strict JSON parsers for hybrid book formatting
 * (used by both /api/format-adjudicate and Node evaluation scripts).
 */

import type { HeadAction, HeadDraft, HeadPatch } from "./contents-check";
import type { AdjudicationDecision, AmbiguousCase } from "./smart-format";
import type { Check, RawFix, RawMend } from "./typo-check";

export function buildAdjudicatePrompt(input: {
  bookTitle: string;
  author?: string;
  cases: AmbiguousCase[];
}): { system: string; user: string } {
  const system = `You adjudicate ambiguous layout decisions from deterministic book/PDF extraction.
Respond ONLY with valid JSON: {"decisions":[...]}. No prose or markdown outside JSON.

For each case, choose ONE "decision":
- "heading" kind -> "h2" (major chapter/letter break), "h3" (section subheading), "p" (normal prose / caption / sign-off), or "quote" (standalone quote/epigraph).
  False positives to reject as "p" or "quote": email/letter sign-offs ("Yours sincerely", signatory names), captions ("Chart 1:", "Source:"), dialogue ("CEO: ..."), standalone quoted aphorisms, mid-sentence fragments.
  Genuine section headings in letters/books may be plain body font or italic, standalone short titles with wide vertical spacing above and below.
- "chapter_break" kind -> "h2" (chapter start) or "p" (not a chapter). Optional "title" if normalizing a repeated header block.
- "page_join" kind -> "join" (rejoin across page/line break into one paragraph) or "split" (keep as separate blocks: new paragraph, quote, signature, caption).
- "table_or_prose" kind -> "table" (tabular data, provide short spoken "summary" like "Table: annual returns by year") or "p" (prose aligned across spaces).
- "junk_or_footnote" kind -> "drop" (repeated letterhead, header, footer, boilerplate disclaimer, page number) or "aside" (real author footnote to keep silently in text).

Each output item: {"id":"...", "decision":"...", "title":"optional clean heading", "summary":"optional 1-line table/chart description"}.`;

  const compactCases = input.cases.map((c) => ({
    id: c.id,
    kind: c.kind,
    page: c.page,
    rule: c.ruleDecision,
    conf: c.confidence,
    signals: c.signals.slice(0, 4),
    text: c.candidateText.slice(0, 240),
    before: c.contextBefore?.slice(-120),
    after: c.contextAfter?.slice(0, 120),
  }));

  const user = JSON.stringify({
    book: input.bookTitle,
    ...(input.author ? { author: input.author } : {}),
    cases: compactCases,
  });

  return { system, user };
}

export function buildContentsPrompt(input: { bookTitle: string; author?: string; heads: HeadDraft[] }): { system: string; user: string } {
  const system = `You check the chapter list of a book whose headings were detected by a program. Each entry has:
"i" its number, "lvl" ("h2" = chapter, part, prologue, interlude; "h3" = section inside a chapter), "title" the heading, "before" the end of the text above it, "after" the start of the text below it, "len" how long that text is.
Return ONLY valid JSON: {"patches":[{"i":number,"action":"...","title":"..."}]}. List only entries that need a change; {"patches":[]} when all are right.

Actions:
- "take_title": the heading is only a label ("Interlude", "Part II", "Chapter Four") and its real title is stuck to the front of "after". Put that title in "title", copied exactly as it is written in "after", and stop before the text, quotation or epigraph begins. The text often begins with a quotation mark or with a few words in CAPITALS.
  Example: title "Interlude", after "The Long Way Home THE RAIN had not stopped" -> {"i":3,"action":"take_title","title":"The Long Way Home"}
  Example: title "Part II", after "Betrayal \"No man is an island\" John Donne" -> {"i":4,"action":"take_title","title":"Betrayal"}
- "not_heading": not a heading at all: a scene number, a name or sign on a page of the story, a caption, a signature, a running page header, a piece of a sentence, an entry of the printed contents page. Never use it for a real chapter, part, prologue, interlude, epilogue, introduction, note or numbered entry.
- "h2": marked h3 but is a chapter like the other h2 entries.
- "fix_title": same words with broken spacing or stray marks, e.g. "C HAPTER O NE" -> "CHAPTER ONE". Never change, add or drop words.
If unsure, leave the entry out.`;

  const user = JSON.stringify({
    book: input.bookTitle,
    ...(input.author ? { author: input.author } : {}),
    headings: input.heads.map(({ i, lvl, title, before, after, len }) => ({ i, lvl, title, before, after, len })),
  });
  return { system, user };
}

/** The first reading for scan errors. `texts` are paragraphs, named to the model by their number. */
export function buildTyposPrompt(input: { bookTitle: string; author?: string; texts: string[] }): { system: string; user: string } {
  const system = `You proofread a book that a scanner (OCR) or a PDF converter turned into text. Find the places where the text is not what was printed:
- letters misread as look-alikes: "tbe" for "the", "Ill" for "III", "1 am" for "I am", "arid" for "and", "In rimes" for "In times", a name spelled differently from the rest of the book
- two words run together ("ofthe", "kind ofthing") or one word broken by spaces ("Prop er tius")
- a hyphen left over from a line end ("some-thing"), stray marks in a word, a wrong capital inside a word or an abbreviation ("B.c." for "B.C.")
- a plain spelling slip that no author means ("recieve")
Leave all else alone: old, British or American spelling, dialect, slang, jokes, invented words and names, foreign words, grammar, punctuation, quotation marks, dashes, numbers, choice of words. Never rewrite, improve, add or drop words.
Read every paragraph to the end: a scanned book can have several errors a page, a clean one has none.
Paragraphs are numbered. Return ONLY valid JSON: {"fixes":[{"p":number,"bad":"...","good":"..."}]}. "bad" is copied exactly from that paragraph: the wrong word, with a neighbour only if the word alone occurs there twice; never a whole sentence. "good" must differ from "bad". {"fixes":[]} when there is nothing.`;
  const user = `Book: ${input.bookTitle}${input.author ? `, by ${input.author}` : ""}\n\n${input.texts.map((t, i) => `[${i}] ${t}`).join("\n")}`;
  return { system, user };
}

/** The second reading: each proposed swap in its sentence. */
export function buildTypoChecksPrompt(input: { bookTitle: string; author?: string; checks: Check[] }): { system: string; user: string } {
  const system = `Someone proofread a scanned book and proposes corrections. Check each one. "text" is the sentence with the doubtful words in [[ ]], "good" is what would replace them, "seen" is how often the book has the doubtful spelling and "seenGood" how often it has the new one.
Accept a correction only when the words in [[ ]] are clearly a scanning error or a plain typing slip AND "good" is clearly what was printed there.
Refuse it when the text already makes sense as it is, when it could be the author's own spelling, dialect, joke, invented word, name or foreign word, when it only changes style or grammar, or when you are not sure.
Return ONLY valid JSON: {"ok":[numbers of the accepted corrections]}.`;
  const user = JSON.stringify({ book: input.bookTitle, ...(input.author ? { author: input.author } : {}), corrections: input.checks });
  return { system, user };
}

/** The light reading, first half: which of the book's rare words look wrong. */
export function buildTypoWordsPrompt(input: { bookTitle: string; author?: string; words: string[] }): { system: string; user: string } {
  const system = `A scanner (OCR) or a PDF converter turned a printed book into text. You get the words that occur only a few times in it, in the order of the book, without their sentences. Most of them are fine. Name the ones that look like scanning errors or typing slips:
- letters misread as look-alikes: "tbe" (the), "litde" (little), "Homtius" (Horatius, a name spelled right elsewhere)
- two words run together: "ofthe", "wellwe" (well we); or half of a word broken in two: "rhom"
- a wrong or stray capital, mark or digit inside a word: "B.c.", "tHe", "c0me", a line-end hyphen "stark-ness"
- a plain spelling slip that no author means: "recieve"
Go through the whole list to its end, word by word. Leave out real words of any language however rare or old, British or American spelling, names, invented words, dialect, slang, and proper compounds.
Return ONLY valid JSON: {"words":["copied exactly from the list"]}. {"words":[]} when there is nothing.`;
  return { system, user: `Book: ${input.bookTitle}${input.author ? `, by ${input.author}` : ""}\n\n${input.words.join(", ")}` };
}

/** The light reading, second half: what was printed at each doubtful word. */
export function buildTypoMarksPrompt(input: { bookTitle: string; author?: string; marks: string[] }): { system: string; user: string } {
  const system = `A scanner (OCR) or a PDF converter turned a printed book into text. Each entry has a doubtful word in [[ ]] in its sentence. Decide for every entry what was printed there.
- Clearly a scanning error or a typing slip (letters misread as look-alikes, two words run together, a stray hyphen, mark or capital inside a word, a missing letter): give the printed word or words in "good", for [[ ]] only.
- When half of a broken word is marked ("w [[rhom]]"), put the whole broken word in "bad" as it stands in the text ("w rhom") and the mended word in "good" ("whom").
- Leave the entry out when the word may be right as it is: a real word that fits, a name, an invented, foreign or dialect word, the author's spelling, or when you are not sure.
Return ONLY valid JSON: {"fixes":[{"i":number,"good":"..."}]}, with "bad" only where needed. {"fixes":[]} when all are right.`;
  const user = JSON.stringify({ book: input.bookTitle, ...(input.author ? { author: input.author } : {}), entries: input.marks.map((text, i) => ({ i, text })) });
  return { system, user };
}

export function stripModelJson<T = unknown>(raw: string): T | null {
  let s = raw.replace(/<think>[\s\S]*?<\/think>/gi, "");
  if (s.includes("</think>")) s = s.slice(s.lastIndexOf("</think>") + 8);
  s = s.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const startObj = s.indexOf("{");
  const startArr = s.indexOf("[");
  const start = startObj === -1 ? startArr : startArr === -1 ? startObj : Math.min(startObj, startArr);
  if (start > 0) s = s.slice(start);
  const endObj = s.lastIndexOf("}");
  const endArr = s.lastIndexOf("]");
  const end = Math.max(endObj, endArr);
  if (end > start) s = s.slice(0, end + 1);
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
}

const VALID_DECISIONS = new Set(["h2", "h3", "p", "quote", "join", "split", "table", "aside", "drop"]);
const HEAD_ACTIONS = new Set(["not_heading", "h2", "take_title", "fix_title"]);

export function normalizeAdjudicationPayload(raw: string): AdjudicationDecision[] {
  const parsed = stripModelJson<{ decisions?: unknown[] } | unknown[]>(raw);
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.decisions) ? parsed.decisions : [];
  const out: AdjudicationDecision[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === "string" ? obj.id : "";
    const decision = typeof obj.decision === "string" ? obj.decision : "";
    if (!id || !VALID_DECISIONS.has(decision)) continue;
    out.push({
      id,
      decision: decision as AdjudicationDecision["decision"],
      ...(typeof obj.title === "string" && obj.title.trim() ? { title: obj.title.trim() } : {}),
      ...(typeof obj.summary === "string" && obj.summary.trim() ? { summary: obj.summary.trim() } : {}),
    });
  }
  return out;
}

/** Null when the reply is not the JSON asked for (cut off, prose): that is a failed answer, not "nothing to fix". */
export function normalizeContentsPayload(raw: string): HeadPatch[] | null {
  const parsed = stripModelJson<{ patches?: unknown[] } | unknown[]>(raw);
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.patches) ? parsed.patches : null;
  if (!list) return null;
  const out: HeadPatch[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const action = typeof obj.action === "string" ? obj.action : "";
    if (typeof obj.i !== "number" || !HEAD_ACTIONS.has(action)) continue;
    out.push({ i: obj.i, action: action as HeadAction, ...(typeof obj.title === "string" && obj.title.trim() ? { title: obj.title.trim() } : {}) });
  }
  return out;
}

/** A reply cut off or with one broken entry still counts for its good entries; null when there are none and no list. */
export function normalizeTyposPayload(raw: string): RawFix[] | null {
  let list = stripModelJson<{ fixes?: unknown[] }>(raw)?.fixes;
  if (!Array.isArray(list)) {
    const parts = raw.match(/\{\s*"p"\s*:\s*\d+\s*,\s*"bad"\s*:\s*"(?:[^"\\]|\\.)*"\s*,\s*"good"\s*:\s*"(?:[^"\\]|\\.)*"\s*\}/g);
    list = parts?.flatMap((s) => stripModelJson(s) ?? []);
    if (!list) return null;
  }
  return list.flatMap((item) => {
    const f = item as Partial<RawFix> | null;
    return typeof f?.p === "number" && typeof f.bad === "string" && typeof f.good === "string" && f.bad !== f.good ? [{ p: f.p, bad: f.bad, good: f.good }] : [];
  });
}

export function normalizeTypoChecksPayload(raw: string): number[] | null {
  const parsed = stripModelJson<{ ok?: unknown[] }>(raw);
  return Array.isArray(parsed?.ok) ? parsed.ok.filter((n): n is number => typeof n === "number") : null;
}

/** A list cut off by the answer's length still counts as far as it goes. */
export function normalizeTypoWordsPayload(raw: string): string[] | null {
  const words = stripModelJson<{ words?: unknown[] }>(raw)?.words;
  if (Array.isArray(words)) return words.filter((w): w is string => typeof w === "string");
  const cut = /"words"\s*:\s*\[([\s\S]*)/.exec(raw)?.[1];
  return cut === undefined ? null : [...cut.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
}

export function normalizeTypoMarksPayload(raw: string): RawMend[] | null {
  let list = stripModelJson<{ fixes?: unknown[] }>(raw)?.fixes;
  if (!Array.isArray(list)) {
    list = raw.match(/\{\s*"i"\s*:\s*\d+\s*,[^{}]*\}/g)?.flatMap((s) => stripModelJson(s) ?? []);
    if (!list) return null;
  }
  return list.flatMap((item) => {
    const f = item as Partial<RawMend> | null;
    return typeof f?.i === "number" && typeof f.good === "string" ? [{ i: f.i, good: f.good, ...(typeof f.bad === "string" ? { bad: f.bad.replace(/\[\[|\]\]/g, "") } : {}) }] : [];
  });
}
