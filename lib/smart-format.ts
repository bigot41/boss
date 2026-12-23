/**
 * Pure deterministic formatting heuristics, false-positive filters, hyphenation mending,
 * heading/chapter scoring, and hybrid LLM escalation types (no DOM / browser dependencies).
 */

import { blockText, tidyTitle, undash, type Block, type Run } from "./article";

export type AmbiguousKind = "heading" | "page_join" | "table_or_prose" | "junk_or_footnote" | "chapter_break";

export type AmbiguousDecisionValue = "h2" | "h3" | "p" | "quote" | "join" | "split" | "table" | "aside" | "drop";

export type AmbiguousCase = {
  id: string;
  kind: AmbiguousKind;
  /** Where the case is: its block's position (smartFormatBlocks), or its block's id (PDF import, where blocks move). */
  blockIndex?: number;
  blockId?: string;
  page?: number;
  candidateText: string;
  contextBefore?: string;
  contextAfter?: string;
  ruleDecision: AmbiguousDecisionValue;
  confidence: number;
  signals: string[];
  suggestedLevel?: "h2" | "h3";
  suggestedTitle?: string;
};

export type AdjudicationDecision = {
  id: string;
  decision: AmbiguousDecisionValue;
  title?: string;
  summary?: string;
  confidence?: number;
};

const SIGN_OFF_RE =
  /^(yours\s+(sincerely|faithfully|truly|very\s+truly)|sincerely(\s+yours)?|respectfully(\s+yours)?|warm(est)?\s+regards|kind(est)?\s+regards|best\s+regards|best\s+wishes|with\s+(warm\s+|kind\s+)?regards|with\s+thanks|as\s+always,?\s+we\s+thank\s+you|we\s+thank\s+you|we\s+wish\s+you\s+a\s+very\s+happy\s+new\s+year|many\s+thanks|thank\s+you\s+for\s+your\s+(patience|support|trust|confidence)|signed\s*[,:])/i;

/** The signer's role under a signature, alone on its line: "Managing Partner", "Investment Manager", "Chairman". */
const ROLE_LINE =
  /^(?:(?:managing|general|senior|founding)\s+)?(?:partners?|directors?|chairman|chair|president|investment\s+managers?|portfolio\s+managers?|chief\s+\w+\s+officer)[.,]?$/i;

const CAPTION_RE =
  /^(chart|figure|fig\.?|table|exhibit|diagram|graph|slide|map|plate|illustration|photo)\s*(\d+[\w.-]*|[A-Z](?=\s*[:.\-\u2014]))?\s*[:.\-\u2014]|^(source|sources|note|notes|footnote|footnotes)\s*[:]/i;

const CONTINUED_RE = /^[\[(]?\s*(continued|cont['’]?d\.?)\s*[\])]?$/i;

const LIST_ITEM_RE = /^(?:[-*+•●◦▪■▫‣⁃]|(?:\(?\d{1,3}[.)]|\(?[a-z][.)]))\s+/;

const ROMAN_RE = /^m{0,4}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/i;

const CHAPTER_PREFIX_RE =
  /^(?:chapter|chap\.?|book|part|volume|vol\.?|letter|section|sec\.?|prologue|epilogue|preface|foreword|introduction|afterword|appendix)\b/i;

const CHAPTER_STANDALONE_WORDS = new Set([
  "prologue",
  "epilogue",
  "preface",
  "foreword",
  "introduction",
  "afterword",
  "contents",
  "table of contents",
  "acknowledgments",
  "acknowledgements",
  "conclusion",
  "glossary",
  "bibliography",
  "index",
  "appendix",
  "notes",
]);

const HYPHEN_KEEP_PREFIXES = new Set([
  "self",
  "all",
  "ex",
  "well",
  "ill",
  "e",
  "x",
  "t",
  "u",
  "non",
  "anti",
  "quasi",
  "semi",
  "half",
  "full",
  "high",
  "low",
  "short",
  "long",
  "cross",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
]);

const HYPHEN_KEEP_SUFFIXES = new Set([
  "term",
  "old",
  "year",
  "years",
  "day",
  "days",
  "month",
  "months",
  "time",
  "based",
  "like",
  "free",
  "style",
  "made",
  "owned",
  "run",
  "led",
  "fold",
  "related",
  "oriented",
  "driven",
  "backed",
  "funded",
  "weighted",
  "specific",
]);

/** Clean terminal noise and normalize dashes without touching semantic punctuation. */
export const normalizeCandidate = (s: string): string => undash(s).replace(/\s+/g, " ").trim();

export function looksLikeSignOff(text: string): boolean {
  const t = normalizeCandidate(text);
  if (!t || t.length > 110) return false;
  if (SIGN_OFF_RE.test(t)) return true;
  return ROLE_LINE.test(t);
}

export function looksLikeSignatoryAfterSignOff(text: string, prevText?: string, nextText?: string): boolean {
  const t = normalizeCandidate(text);
  if (!t || t.length > 60) return false;
  const words = t.split(/\s+/);
  if (words.length < 1 || words.length > 4) return false;
  if (!words.every((w) => /^[A-Z][A-Za-z'’.-]*$/.test(w))) return false;
  // A name under a sign-off, or above the signer's role ("Managing Partner").
  if (prevText && looksLikeSignOff(prevText)) return true;
  return Boolean(nextText && ROLE_LINE.test(normalizeCandidate(nextText)));
}

export function looksLikeQuoteLine(text: string): boolean {
  const t = normalizeCandidate(text);
  if (!t) return false;
  if (/^["\u201C\u2018].+["\u201D\u2019][.,;!?]?$/.test(t)) return true;
  // Unclosed leading double quote (e.g. a quote block or epigraph fragment)
  if (/^["\u201C][A-Za-z0-9]/.test(t)) return true;
  // Epigraph attribution line ("- Warren Buffett", "-- Socrates")
  if (/^[-–—]{1,2}\s+[A-Z][\w\s.,'’-]{1,50}$/.test(t)) return true;
  return false;
}

export function looksLikeDialogueLine(text: string): boolean {
  const t = normalizeCandidate(text);
  const m = t.match(/^([A-Za-z][A-Za-z0-9\s.'’-]{0,28}):\s+(.+)$/);
  if (!m) return false;
  const speaker = m[1].trim();
  const rest = m[2].trim();
  if (/^(chapter|part|book|volume|section|letter|note|notes|chart|figure|fig\.?|table|exhibit|appendix|step|case\s+study)\b/i.test(speaker)) {
    return false;
  }
  // Q: / A: or Speaker: utterance (contains sentence punctuation or >6 words or casual interjection)
  if (/^[QA]$/i.test(speaker)) return true;
  if (/[!?]$/.test(rest) && speaker.split(/\s+/).length <= 3) return true;
  if (/[.!?]$/.test(rest) && rest.split(/\s+/).length >= 3) return true;
  if (/^(yes|no|well|oh|actually|sure|right|indeed|look)[,!.]?$/i.test(rest)) return true;
  if (rest.length > 55) return true;
  return false;
}

export function looksLikeCaption(text: string): boolean {
  const t = normalizeCandidate(text);
  if (!t) return false;
  if (CONTINUED_RE.test(t)) return true;
  if (CAPTION_RE.test(t)) return true;
  if (/^\*?past\s+performance\s+is\s+(not|no)\s+guarantee/i.test(t)) return true;
  return false;
}

export function looksLikeListItem(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (LIST_ITEM_RE.test(t)) {
    // Allow "1. Introduction" only when handled explicitly by chapter rules, reject bullets and long list items
    if (/^[-*+•●◦▪■▫‣⁃]/.test(t)) return true;
    // If numbered "1. Something long..." with sentence punctuation or lowercase second word -> list item
    if (/^\d+[.)]\s+/.test(t)) {
      const rest = t.replace(/^\d+[.)]\s+/, "");
      if (rest.length > 50 || /[.,;!?]$/.test(rest) || /^[a-z]/.test(rest)) return true;
    } else {
      return true;
    }
  }
  return false;
}

export function looksLikeChapterHeading(text: string): { isChapter: boolean; title: string; confidence: number } {
  const t = normalizeCandidate(text).replace(/[.:]+$/, "").trim();
  if (!t || t.length > 120) return { isChapter: false, title: t, confidence: 0 };

  if (CHAPTER_STANDALONE_WORDS.has(t.toLowerCase())) {
    return { isChapter: true, title: tidyTitle(t), confidence: 0.94 };
  }

  // "Chapter 1", "Chapter IV: The Château d'If", "Book II - Title", "Letter 3"
  const m = t.match(
    /^(chapter|book|part|volume|vol\.?|letter|section|appendix)\s+([IVXLCDM]+|\d{1,3}|[A-Z]|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty\w*)(?:\s*[:.\-\u2014]\s*(.+))?$/i
  );
  if (m) {
    // Guard against prose like "Part 1 of the portfolio..." or "Section 2 explains that..."
    const rest = m[3] ?? "";
    if (!rest && text.trim().split(/\s+/).length > 4) {
      return { isChapter: false, title: t, confidence: 0 };
    }
    if (rest && rest.length > 85) return { isChapter: false, title: t, confidence: 0 };
    if (rest && /\b(is|was|are|were|has|have|will|shows|explains|describes|indicates)\b/i.test(rest) && rest.split(/\s+/).length > 7) {
      return { isChapter: false, title: t, confidence: 0 };
    }
    const afterNum = text.slice(m[0].length).trim();
    if (!m[3] && afterNum.length > 0) return { isChapter: false, title: t, confidence: 0 };
    return { isChapter: true, title: tidyTitle(t), confidence: 0.95 };
  }

  // Pure standalone Roman numeral (at least 2 chars unless explicitly formatted like "I." alone on a line, never "I" pronoun)
  const cleanRoman = t.replace(/[.:\s]+$/, "");
  if (cleanRoman.length >= 2 && cleanRoman.length <= 8 && ROMAN_RE.test(cleanRoman) && /^[IVXLCDM]+$/i.test(cleanRoman)) {
    return { isChapter: true, title: cleanRoman.toUpperCase(), confidence: 0.91 };
  }

  // "I. Chapter Title" / "IV. Title"
  const romTitled = t.match(/^([IVXLCDM]{1,7})\.\s+([A-Z][^\n]{2,70})$/);
  if (romTitled && ROMAN_RE.test(romTitled[1]) && !/[.,;]$/.test(romTitled[2])) {
    // Avoid "I. Have..." English pronoun typo; "I." must only match if roman numeral > 1 or followed by Title Case
    if (romTitled[1] !== "I" || /^[A-Z][a-z]+(\s+[A-Z][a-z]+)*$/.test(romTitled[2])) {
      return { isChapter: true, title: `${romTitled[1].toUpperCase()}. ${tidyTitle(romTitled[2])}`, confidence: 0.88 };
    }
  }

  // "Prologue: ..." / "Epilogue - ..."
  if (CHAPTER_PREFIX_RE.test(t) && t.length <= 80 && !/[.,;]$/.test(t) && t.split(/\s+/).length <= 10) {
    const colon = t.match(/^(prologue|epilogue|preface|foreword|introduction|afterword)\s*[:\-]\s*(.+)$/i);
    if (colon) return { isChapter: true, title: tidyTitle(t), confidence: 0.9 };
  }

  return { isChapter: false, title: t, confidence: 0 };
}

export type HeadingCandidateContext = {
  italic?: boolean;
  bold?: boolean;
  larger?: boolean;
  veryLarge?: boolean;
  shortLine?: boolean;
  isolatedAbove?: boolean;
  isolatedBelow?: boolean;
  gapAboveRatio?: number;
  gapBelowRatio?: number;
  prevText?: string;
  nextText?: string;
  caps?: boolean;
  underlinedOrCentered?: boolean;
};

export type HeadingClassification = {
  kind: "h2" | "h3" | "quote" | "p";
  confidence: number;
  ambiguous: boolean;
  signals: string[];
  normalizedTitle?: string;
};

/**
 * Score a standalone short line or single-line paragraph candidate to distinguish genuine headings
 * (including plain 12pt/13pt or italic section titles) from quotes, sign-offs, dialogue, captions, or short prose.
 */
export function classifyStandaloneCandidate(text: string, ctx: HeadingCandidateContext = {}): HeadingClassification {
  const t = normalizeCandidate(text);
  const signals: string[] = [];

  if (!t || (t.length < 2 && !/^[IVXLC]$/.test(t))) return { kind: "p", confidence: 0.99, ambiguous: false, signals: ["empty"] };

  // Decorative separator lines ("---", "* * *", "___")
  if (/^[-*_=\u2014\u2013.~•\s]{2,40}$/.test(t) && !/[A-Za-z0-9]/.test(t)) {
    return { kind: "p", confidence: 0.99, ambiguous: false, signals: ["separator"] };
  }

  // Chapter-level headings (Chapter N, Roman, Book, Prologue...)
  const ch = looksLikeChapterHeading(t);
  if (ch.isChapter && (ctx.isolatedAbove !== false || ctx.bold || ctx.larger || ctx.caps || ctx.underlinedOrCentered)) {
    return { kind: "h2", confidence: ch.confidence, ambiguous: false, signals: ["chapter_pattern"], normalizedTitle: ch.title };
  }
  // Standalone single uppercase Roman numeral ("I", "V", "X", "L", "C") when isolated/styled as a chapter heading
  if (
    /^[IVXLC]$/.test(t) &&
    ctx.isolatedAbove &&
    (ctx.isolatedBelow || ctx.bold || ctx.larger || ctx.underlinedOrCentered)
  ) {
    return { kind: "h2", confidence: 0.91, ambiguous: false, signals: ["roman_single"], normalizedTitle: t };
  }

  // Definite false positives first
  if (looksLikeSignOff(t)) {
    return { kind: "p", confidence: 0.96, ambiguous: false, signals: ["sign_off"] };
  }
  if (looksLikeSignatoryAfterSignOff(t, ctx.prevText, ctx.nextText)) {
    return { kind: "p", confidence: 0.95, ambiguous: false, signals: ["signatory"] };
  }
  if (looksLikeCaption(t)) {
    return { kind: "p", confidence: 0.95, ambiguous: false, signals: ["caption"] };
  }
  if (looksLikeQuoteLine(t)) {
    return { kind: "quote", confidence: 0.92, ambiguous: false, signals: ["quote_line"] };
  }
  if (looksLikeDialogueLine(t)) {
    return { kind: "p", confidence: 0.91, ambiguous: false, signals: ["dialogue"] };
  }
  if (looksLikeListItem(t)) {
    return { kind: "p", confidence: 0.9, ambiguous: false, signals: ["list_item"] };
  }

  // Ends with comma or semicolon -> mid-sentence fragment or salutation ("To the Partners,")
  if (/[,;]$/.test(t)) {
    return { kind: "p", confidence: 0.95, ambiguous: false, signals: ["comma_or_semicolon_end"] };
  }

  // Too long for a heading
  const words = t.split(/\s+/).filter(Boolean);
  if (t.length > 92 || words.length > 13) {
    return { kind: "p", confidence: 0.93, ambiguous: false, signals: ["too_long"] };
  }

  // Starts with lowercase (unless e.g. "eBay")
  if (/^[a-z]/.test(t) && !/^(eBay|iPhone|iPad|iOS|macOS)\b/.test(t)) {
    return { kind: "p", confidence: 0.92, ambiguous: false, signals: ["lowercase_start"] };
  }

  // Pure numbers or currency/percent values
  if (/^[$£€+\-(]?\d[\d.,/%()-]*$/.test(t)) {
    return { kind: "p", confidence: 0.97, ambiguous: false, signals: ["numeric_only"] };
  }

  // Multiple internal sentences? Never a heading
  if (/[.!?]\s+[A-Z]/.test(t.replace(/^(Mr|Mrs|Ms|Dr|St|No|Fig|Inc|Ltd|Co)\.\s+/g, ""))) {
    return { kind: "p", confidence: 0.94, ambiguous: false, signals: ["multi_sentence"] };
  }

  // URL or email line
  if (/^(https?:\/\/|www\.|[\w.+-]+@[\w.-]+\.\w+)/i.test(t)) {
    return { kind: "p", confidence: 0.95, ambiguous: false, signals: ["url_or_email"] };
  }

  const endsPeriod = /\.$/.test(t) && !/\b(?:Inc|Ltd|Corp|Co|Jr|Sr|U\.S|U\.K|etc|al)\.$/.test(t);
  const endsQuestionOrExcl = /[?!]$/.test(t);

  // Salutations / letter closings phrasing
  if (/^(dear\s+|to\s+the\s+partners|p\.?s\.?:)/i.test(t)) {
    return { kind: "p", confidence: 0.93, ambiguous: false, signals: ["letter_salutation"] };
  }

  const capWordsEarly = words.filter((w) => /^[A-Z]/.test(w)).length;
  const nonSmallEarly =
    words.filter((w) => !/^(a|an|and|as|at|by|for|from|in|into|of|on|or|over|the|to|with|vs)$/i.test(w)).length || 1;
  const strongTitleCase = words.length >= 2 && capWordsEarly / nonSmallEarly >= 0.72;

  // Single short isolated line ending in period without styling -> usually short sentence ("We disagree.")
  // EXCEPT strongly Title-Cased isolated section headings ("A Different Take on Incentives.")
  if (endsPeriod && !ctx.bold && !ctx.larger && !ctx.veryLarge && !ctx.caps && !ctx.underlinedOrCentered) {
    if (ctx.italic && words.length <= 7 && (ctx.isolatedAbove || ctx.isolatedBelow)) {
      signals.push("italic_period_short");
      return { kind: "h3", confidence: 0.54, ambiguous: true, signals };
    }
    if (ctx.isolatedAbove && ctx.isolatedBelow && strongTitleCase && words.length >= 2 && words.length <= 12) {
      signals.push("title_case_period_heading");
    } else {
      return { kind: "p", confidence: 0.87, ambiguous: false, signals: ["period_terminated_prose"] };
    }
  }

  // Scoring positive heading cues
  let score = 0;
  if (ctx.veryLarge) {
    score += 0.5;
    signals.push("very_large");
  } else if (ctx.larger) {
    score += 0.35;
    signals.push("larger_font");
  }
  if (ctx.bold) {
    score += 0.32;
    signals.push("bold");
  }
  if (ctx.italic) {
    score += 0.24;
    signals.push("italic");
  }
  if (ctx.caps && words.length <= 10) {
    score += 0.28;
    signals.push("all_caps");
  }
  if (ctx.underlinedOrCentered) {
    score += 0.25;
    signals.push("centered_or_underlined");
  }

  const gapAbove = ctx.gapAboveRatio ?? (ctx.isolatedAbove ? 1.5 : 1.0);
  const gapBelow = ctx.gapBelowRatio ?? (ctx.isolatedBelow ? 1.5 : 1.0);

  if (ctx.isolatedAbove && ctx.isolatedBelow) {
    score += 0.34;
    signals.push("isolated_both");
  } else if (ctx.isolatedAbove && (gapAbove >= 1.55 || ctx.bold || ctx.italic || ctx.larger)) {
    score += 0.2;
    signals.push("isolated_above");
  } else if (ctx.isolatedBelow && gapBelow >= 1.55 && (ctx.bold || ctx.italic || ctx.larger)) {
    score += 0.16;
    signals.push("isolated_below");
  }

  if (words.length >= 1 && words.length <= 7 && (!endsPeriod || strongTitleCase) && !endsQuestionOrExcl) {
    score += 0.22;
    signals.push("short_noun_phrase");
  } else if (words.length <= 10 && endsQuestionOrExcl && (ctx.isolatedAbove || ctx.isolatedBelow || ctx.bold || ctx.italic)) {
    score += ctx.isolatedAbove && ctx.isolatedBelow ? 0.25 : 0.18;
    signals.push("short_question_heading");
  }

  // Title-case density bonus (many plain 12pt headings are Title Case or Sentence Case without period)
  const capWords = words.filter((w) => /^[A-Z]/.test(w)).length;
  const nonSmallWords = words.filter((w) => !/^(a|an|and|as|at|by|for|from|in|into|of|on|or|over|the|to|with|vs)$/i.test(w)).length || 1;
  if (words.length >= 2 && capWords / nonSmallWords >= 0.72) {
    score += 0.14;
    signals.push("title_case");
  }

  // Verb/clause penalty for plain unstyled text ending without punctuation (e.g. "For example:", "In this context")
  if (/:$/.test(t) && !ctx.bold && !ctx.larger && !ctx.italic && words.length <= 5) {
    // e.g. "Step 1:" or "For example:" or "As follows:"
    if (/^(for\s+example|as\s+follows|namely|that\s+is|see\s+below|below)\b/i.test(t)) {
      return { kind: "p", confidence: 0.9, ambiguous: false, signals: ["lead_in_phrase"] };
    }
    score += 0.08;
    signals.push("colon_heading_candidate");
  }

  // Sentence-like pronoun/filler starts on unstyled lines are rarely headings unless question or styled
  if (
    !ctx.bold &&
    !ctx.larger &&
    !ctx.italic &&
    !ctx.caps &&
    !endsQuestionOrExcl &&
    /^(I|We|They|He|She|It|This|That|These|Those|However|Meanwhile|Moreover|Furthermore|Nevertheless|Therefore|In\s+addition)\s+/.test(t) &&
    words.length >= 4
  ) {
    score -= 0.25;
    signals.push("prose_starter_penalty");
  }

  // Preceded directly by incomplete sentence ending without terminal punct -> continuation or stray fragment, NOT heading!
  if (ctx.prevText && !/[.!?:”"')\]]$/.test(ctx.prevText.trim()) && !ctx.larger && !ctx.bold) {
    score -= 0.35;
    signals.push("mid_sentence_prev_penalty");
  }

  // Decide final class + confidence
  const isChapterLevel = Boolean(ctx.veryLarge || (ctx.larger && ctx.bold && gapAbove >= 1.6) || (ctx.caps && ctx.larger));
  const headingType: "h2" | "h3" = isChapterLevel ? "h2" : "h3";

  if (score >= 0.72) {
    return {
      kind: headingType,
      confidence: Math.min(0.97, 0.52 + score * 0.45),
      ambiguous: false,
      signals,
      normalizedTitle: ctx.caps ? tidyTitle(t) : t.replace(/:$/, ""),
    };
  }
  if (score >= 0.42) {
    const defaultKind: "h2" | "h3" | "p" = score >= 0.54 ? headingType : "p";
    const conf = 0.45 + Math.abs(score - 0.54) * 0.6;
    return {
      kind: defaultKind,
      confidence: Number(Math.min(0.69, Math.max(0.38, conf)).toFixed(2)),
      ambiguous: true,
      signals,
      normalizedTitle: defaultKind === "p" ? undefined : ctx.caps ? tidyTitle(t) : t.replace(/:$/, ""),
    };
  }

  return {
    kind: "p",
    confidence: Math.min(0.95, 0.68 + (0.42 - score)),
    ambiguous: false,
    signals,
  };
}

/** Build a lowercase unhyphenated vocabulary from all tokenizable text to inform de-hyphenation. */
export function buildVocab(texts: string[]): Set<string> {
  const vocab = new Set<string>();
  for (const text of texts) {
    const matches = text.match(/[A-Za-z\u00C0-\u024F]{4,}/g);
    if (!matches) continue;
    for (const w of matches) vocab.add(w.toLowerCase());
  }
  return vocab;
}

/**
 * Rejoin a trailing-hyphen word split across lines or page breaks:
 * "Wal-\nMart" -> "Wal-Mart", "20-\nyear" -> "20-year", "informa-\ntion" -> "information".
 */
export function mendHyphenPair(left: string, right: string, vocab?: Set<string>): string {
  const l = left.trimEnd();
  const r = right.trimStart();
  if (!l || !r) return l + r;
  // Double/em/spaced hyphen is punctuation, not word-break hyphen
  if (/[\s\u2013\u2014]-$/.test(l) || /--$/.test(l)) return `${l} ${r}`;

  const lm = l.match(/^(.*?)([A-Za-z0-9\u00C0-\u024F]+)-$/);
  const rm = r.match(/^([A-Za-z0-9\u00C0-\u024F]+)(.*)$/);
  if (!lm || !rm) return `${l} ${r}`;

  const prefix = lm[1];
  const w1 = lm[2];
  const w2 = rm[1];
  const suffix = rm[2];

  // Keep hyphen on numbers ("F-16", "20-year") or Capitalized second halves ("Wal-Mart", "Mid-Cap")
  if (/\d/.test(w1) || /\d/.test(w2) || /^[A-Z\u00C0-\u00DE]/.test(w2)) {
    return `${prefix}${w1}-${w2}${suffix}`;
  }

  const w1Low = w1.toLowerCase();
  const w2Low = w2.toLowerCase();
  const joinedLow = w1Low + w2Low;

  if (HYPHEN_KEEP_PREFIXES.has(w1Low) || HYPHEN_KEEP_SUFFIXES.has(w2Low)) {
    return `${prefix}${w1}-${w2}${suffix}`;
  }

  if (vocab) {
    if (vocab.has(joinedLow)) return `${prefix}${w1}${w2}${suffix}`;
    // Short prefix like "co-own", "re-read" when merged word isn't seen in doc
    if (w1Low.length <= 2 && w2Low.length >= 3) return `${prefix}${w1}-${w2}${suffix}`;
  }

  // Common syllabic line-break hyphen -> rejoin cleanly
  return `${prefix}${w1}${w2}${suffix}`;
}

/** Merge two adjacent Runs arrays cleanly, applying hyphen-mending at the boundary. */
export function appendRuns(left: Run[], right: Run[], vocab?: Set<string>): Run[] {
  const a = left.map((r) => ({ ...r }));
  const b = right.map((r) => ({ ...r }));
  if (!a.length) return b;
  if (!b.length) return a;

  const last = a[a.length - 1];
  const first = b[0];
  const lText = last.text.trimEnd();
  const rText = first.text.trimStart();

  if (lText.endsWith("-") && !/[\s\u2013\u2014-]-$/.test(lText) && /^[A-Za-z0-9]/.test(rText)) {
    const lw = lText.match(/([A-Za-z0-9\u00C0-\u024F]+)-$/)?.[1];
    const rw = rText.match(/^([A-Za-z0-9\u00C0-\u024F]+)/)?.[1];
    if (lw && rw) {
      const mended = mendHyphenPair(`${lw}-`, rw, vocab);
      last.text = lText.slice(0, lText.length - lw.length - 1) + mended;
      first.text = rText.slice(rw.length);
    } else {
      last.text = `${lText} `;
      first.text = rText;
    }
  } else {
    last.text = `${lText} `;
    first.text = rText;
  }

  const out: Run[] = [];
  for (const r of [...a, ...b]) {
    if (!r.text && !r.fn) continue;
    const prev = out[out.length - 1];
    if (
      prev &&
      !prev.fn &&
      !r.fn &&
      prev.em === r.em &&
      prev.strong === r.strong &&
      prev.code === r.code &&
      prev.href === r.href
    ) {
      prev.text += r.text;
    } else {
      out.push(r);
    }
  }
  return out;
}

export function defaultVisualSummary(b: Pick<Block, "type" | "figureKind" | "rows" | "alt" | "runs">): string | undefined {
  const cap = normalizeCandidate(blockText(b as Block) || b.alt || "");
  if (b.type === "table" || b.figureKind === "table") {
    const rows = b.rows?.length ?? 0;
    const cols = rows ? Math.max(...b.rows!.map((r) => r.length)) : 0;
    if (cap && cap.length <= 90) return /^(table|exhibit)/i.test(cap) ? cap : `Table: ${cap}`;
    const firstHeader = b.rows?.[0]?.filter(Boolean).slice(0, 3).join(", ");
    if (rows && cols && firstHeader) return `Table: ${rows} rows including ${firstHeader}`;
    return rows ? `Table with ${rows} rows` : "Table";
  }
  if (b.type === "figure") {
    if (b.figureKind === "scan") return cap ? `Scanned page: ${cap}` : "Scanned page image (not read aloud)";
    if (b.figureKind === "chart") return cap ? `Chart: ${cap}` : "Chart image (not read aloud)";
    if (b.figureKind === "diagram") return cap ? `Diagram: ${cap}` : "Diagram image (not read aloud)";
    if (cap && cap.length <= 90) return cap;
  }
  return undefined;
}

export function computeOverallConfidence(totalDecisions: number, cases: AmbiguousCase[]): number {
  if (totalDecisions <= 0) return 0.95;
  if (!cases.length) return 0.97;
  const unresolvedPenalty = cases.reduce((acc, c) => acc + Math.max(0, 0.85 - c.confidence), 0);
  const ratio = Math.min(1, unresolvedPenalty / Math.max(8, totalDecisions * 0.35));
  return Number(Math.max(0.2, Math.min(0.98, 0.97 - ratio * 0.7)).toFixed(2));
}

/**
 * Deterministic smart formatting pass for EPUB, DOCX, TXT/MD, and existing Article re-formats.
 * Rejoins broken lines/paragraphs, promotes hidden plain headings while skipping false positives,
 * preserves quotes/italics/footnotes, and emits low-confidence cases for optional hybrid adjudication.
 */
export function smartFormatBlocks(
  rawBlocks: Block[],
  opts: { stripJunk?: boolean } = {}
): {
  blocks: Block[];
  cases: AmbiguousCase[];
  overallConfidence: number;
} {
  const vocab = buildVocab(rawBlocks.map(blockText));
  const cases: AmbiguousCase[] = [];

  // 1. Optional repeated short line boilerplate count (useful when re-formatting or TXT dumps)
  const lineFreq = new Map<string, number>();
  if (opts.stripJunk) {
    for (const b of rawBlocks) {
      if (b.type !== "p") continue;
      const t = normalizeCandidate(blockText(b)).replace(/\b\d{1,4}\b/g, "#");
      if (t.length >= 4 && t.length <= 80) lineFreq.set(t, (lineFreq.get(t) ?? 0) + 1);
    }
  }

  // 2. First filter obvious repeating boilerplate & bare page numbers in TXT/unstructured pastes
  const filtered: Block[] = [];
  for (let i = 0; i < rawBlocks.length; i++) {
    const b = rawBlocks[i];
    const t = normalizeCandidate(blockText(b));
    if (opts.stripJunk && b.type === "p") {
      if (/^(page\s*)?\d{1,4}(\s+of\s+\d{1,4})?$/i.test(t)) continue;
      const sig = t.replace(/\b\d{1,4}\b/g, "#");
      if ((lineFreq.get(sig) ?? 0) >= 6 && t.length <= 80 && !looksLikeChapterHeading(t).isChapter) continue;
    }
    filtered.push({
      ...b,
      runs: b.runs.map((r) => ({ ...r, text: undash(r.text) })),
    });
  }

  // 3. Rejoin paragraphs accidentally split across lines/breaks when neither is a heading/quote/caption/list
  const stitched: Block[] = [];
  for (let i = 0; i < filtered.length; i++) {
    const cur = filtered[i];
    const curText = normalizeCandidate(blockText(cur));
    const prev = stitched[stitched.length - 1];

    if (prev && prev.type === "p" && cur.type === "p" && !prev.aside && !cur.aside) {
      const prevText = normalizeCandidate(blockText(prev));
      const nextText = filtered[i + 1] ? normalizeCandidate(blockText(filtered[i + 1])) : "";

      const prevEndsSentence = /[.!?:”"')\]…]$/.test(prevText);
      const prevLooksStandalone =
        prevText.length < 90 &&
        classifyStandaloneCandidate(prevText, {
          italic: prev.runs.every((r) => r.em || !r.text.trim()),
          bold: prev.runs.every((r) => r.strong || !r.text.trim()),
          nextText: curText,
        }).kind !== "p";

      const curStartsLower = /^[a-z,;)\]]/.test(curText);
      const curLooksCaptionOrSignoff =
        looksLikeCaption(curText) || looksLikeSignOff(curText) || looksLikeQuoteLine(curText) || looksLikeDialogueLine(curText) || looksLikeListItem(curText);

      const shouldJoin =
        !prevLooksStandalone &&
        !curLooksCaptionOrSignoff &&
        !looksLikeChapterHeading(curText).isChapter &&
        ((prevText.endsWith("-") && !/[\s\u2013\u2014-]-$/.test(prevText) && /^[a-zA-Z]/.test(curText)) ||
          (!prevEndsSentence && (curStartsLower || (!/^(Mr|Mrs|Ms|Dr|St|U\.S|No)\./.test(curText) && prevText.length > 50))));

      if (shouldJoin) {
        prev.runs = appendRuns(prev.runs, cur.runs, vocab);
        continue;
      }

      // Uncertain split boundary if previous block is short/mid-page or lacks terminal punct but next starts capital
      if (!prevEndsSentence && !prevLooksStandalone && !curStartsLower && !curLooksCaptionOrSignoff && prevText.length > 70 && curText.length > 40) {
        cases.push({
          id: `c_join_${stitched.length}`,
          kind: "page_join",
          blockIndex: stitched.length,
          page: cur.page ?? prev.page,
          candidateText: `${prevText.slice(-90)}  [BREAK]  ${curText.slice(0, 90)}`,
          contextBefore: prevText.slice(-140),
          contextAfter: nextText.slice(0, 120),
          ruleDecision: "split",
          confidence: 0.56,
          signals: ["no_terminal_punct_cap_next"],
        });
      }
    }

    stitched.push(cur);
  }

  // 4. Promote plain headings, normalize shouting headings, and ensure visual spoken summaries
  let caseSeq = 0;
  for (let i = 0; i < stitched.length; i++) {
    const b = stitched[i];
    const text = normalizeCandidate(blockText(b));
    if ((b.type === "figure" || b.type === "table") && !b.spokenSummary) {
      const sum = defaultVisualSummary(b);
      if (sum) b.spokenSummary = sum;
      continue;
    }
    if (b.type === "h2" || b.type === "h3") {
      continue;
    }
    if (b.type !== "p" || b.aside || !text) continue;

    const prevText = i > 0 ? normalizeCandidate(blockText(stitched[i - 1])) : undefined;
    const nextText = i + 1 < stitched.length ? normalizeCandidate(blockText(stitched[i + 1])) : undefined;
    const nonSpaceRuns = b.runs.filter((r) => r.text.trim());
    const italic = nonSpaceRuns.length > 0 && nonSpaceRuns.every((r) => r.em);
    const bold = nonSpaceRuns.length > 0 && nonSpaceRuns.every((r) => r.strong);

    const cls = classifyStandaloneCandidate(text, {
      italic,
      bold,
      shortLine: text.length < 75,
      isolatedAbove: true,
      isolatedBelow: true,
      prevText,
      nextText,
    });

    if (cls.kind === "h2" || cls.kind === "h3") {
      b.type = cls.kind;
      if (cls.normalizedTitle && b.runs.length === 1) {
        b.runs = [{ ...b.runs[0], text: cls.normalizedTitle }];
      }
    } else if (cls.kind === "quote") {
      b.type = "quote";
    }

    if (cls.ambiguous) {
      cases.push({
        id: `c_hd_${++caseSeq}`,
        kind: "heading",
        blockIndex: i,
        page: b.page,
        candidateText: text,
        contextBefore: prevText?.slice(-120),
        contextAfter: nextText?.slice(0, 120),
        ruleDecision: cls.kind,
        confidence: cls.confidence,
        signals: cls.signals,
        suggestedLevel: cls.kind === "h2" ? "h2" : "h3",
      });
    }
  }

  // 5. Re-assign sequential IDs
  const out = stitched.map((b, i) => ({ ...b, id: `b${i + 1}` }));
  const overallConfidence = computeOverallConfidence(Math.max(12, out.length), cases);

  return { blocks: out, cases, overallConfidence };
}

/** Apply adjudicated decisions returned from OpenRouter free models cleanly. */
export function applyAdjudicationDecisions(
  blocks: Block[],
  cases: AmbiguousCase[],
  decisions: AdjudicationDecision[]
): Block[] {
  if (!decisions.length) return blocks;
  const byId = new Map<string, AmbiguousCase>(cases.map((c) => [c.id, c]));
  const decMap = new Map<string, AdjudicationDecision>(decisions.map((d) => [d.id, d]));
  const droppedIndices = new Set<number>();
  const joinedIndices = new Set<number>();

  const cloned = blocks.map((b) => ({ ...b, runs: b.runs.map((r) => ({ ...r })) }));
  const vocab = buildVocab(cloned.map(blockText));
  const idAt = new Map(cloned.map((b, i) => [b.id, i] as const));

  // First apply non-destructive class changes & drops
  for (const [id, dec] of decMap) {
    const c = byId.get(id);
    const at = c?.blockId !== undefined ? idAt.get(c.blockId) : c?.blockIndex;
    if (!c || at === undefined) continue;
    const b = cloned[at];
    if (!b) continue;

    if (dec.decision === "h2" || dec.decision === "h3") {
      if (b.type === "p" || b.type === "h2" || b.type === "h3" || b.type === "quote") {
        b.type = dec.decision;
        if (dec.title && dec.title.trim()) b.runs = [{ text: dec.title.trim() }];
      }
    } else if (dec.decision === "p" || dec.decision === "quote") {
      if (b.type === "h2" || b.type === "h3" || b.type === "p" || b.type === "quote") {
        b.type = dec.decision;
      }
    } else if (dec.decision === "aside") {
      b.aside = true;
      if (dec.summary && !b.spokenSummary) b.spokenSummary = dec.summary;
    } else if (dec.decision === "table") {
      if (b.type === "figure") b.figureKind = "table";
      if (dec.summary) b.spokenSummary = dec.summary;
    } else if (dec.decision === "drop") {
      droppedIndices.add(at);
    } else if (dec.decision === "join" && c.kind === "page_join" && at > 0) {
      joinedIndices.add(at);
    }
  }

  const result: Block[] = [];
  for (let i = 0; i < cloned.length; i++) {
    if (droppedIndices.has(i)) continue;
    const cur = cloned[i];
    if (joinedIndices.has(i) && result.length > 0 && result[result.length - 1].type === "p" && cur.type === "p") {
      result[result.length - 1].runs = appendRuns(result[result.length - 1].runs, cur.runs, vocab);
      continue;
    }
    result.push(cur);
  }

  // Ids stay: the reading place and marks of an open book point at them.
  return result;
}
