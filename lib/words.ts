/**
 * Word timing for read-along. Pure functions (no DOM), shared by the speech route
 * (aligns the voice's own word times to a clip's text) and the player (estimates
 * when a voice gave none, and finds the word at a time).
 *
 * A clip's words are its whitespace-separated pieces that hold a letter or digit.
 * `starts[i]` is when word i begins, in seconds from the start of the clip's audio.
 */

export type Tok = { s: number; e: number };

/** The words of a passage, as character ranges. */
export function tokens(text: string): Tok[] {
  const out: Tok[] = [];
  for (const m of text.matchAll(/\S+/g)) {
    if (/[\p{L}\p{N}]/u.test(m[0])) out.push({ s: m.index ?? 0, e: (m.index ?? 0) + m[0].length });
  }
  return out;
}

const core = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * Match a voice's word list (which may drop punctuation, split numbers or skip symbols)
 * to the passage's words. Words it can't match are placed between their neighbours.
 * Null when too little lines up to trust it.
 */
export function alignStarts(text: string, api: { text: string; start: number }[]): number[] | null {
  const toks = tokens(text);
  if (!toks.length || !api.length) return null;
  const cores = api.map((w) => core(String(w.text ?? "")));
  const got: (number | null)[] = [];
  let ptr = 0;
  let hits = 0;
  // Three misses in a row: a number or symbol was read as many words, so look much further to find the way back.
  let miss = 0;
  for (const t of toks) {
    const c = core(text.slice(t.s, t.e));
    let found = -1;
    for (let j = ptr; j < Math.min(api.length, ptr + (miss >= 3 ? 20 : 6)); j++) {
      const a = cores[j];
      if (a && c && (a === c || (Math.min(a.length, c.length) >= 3 && (a.startsWith(c) || c.startsWith(a))))) {
        found = j;
        break;
      }
    }
    if (found >= 0 && Number.isFinite(api[found].start)) {
      got.push(api[found].start);
      ptr = found + 1;
      hits++;
      miss = 0;
    } else {
      got.push(null);
      miss++;
    }
  }
  if (hits < toks.length * 0.6) return null;
  // Fill the gaps: leading ones sit at the first known time, others split the space between neighbours.
  const out: number[] = [];
  let prev = -1;
  for (let i = 0; i < got.length; i++) {
    const g = got[i];
    if (g !== null) {
      out.push(g);
      prev = i;
      continue;
    }
    let next = i + 1;
    while (next < got.length && got[next] === null) next++;
    const a = prev >= 0 ? (got[prev] as number) : null;
    const b = next < got.length ? (got[next] as number) : null;
    if (a !== null && b !== null) out.push(a + ((b - a) * (i - prev)) / (next - prev));
    else if (a !== null) out.push(a + 0.25 * (i - prev));
    else out.push(Math.max(0, (b ?? 0) - 0.25 * (next - i)));
  }
  for (let i = 1; i < out.length; i++) if (out[i] < out[i - 1]) out[i] = out[i - 1];
  return out;
}

/** Times travel as whole hundredths of a second, comma-separated (about 4 characters a word). */
export const encodeStarts = (starts: number[]): string => starts.map((s) => Math.max(0, Math.round(s * 100))).join(",");
export function decodeStarts(h: string | null | undefined): number[] | null {
  if (!h) return null;
  const a = h.split(",").map(Number);
  return a.length && a.every((n) => Number.isFinite(n) && n >= 0) ? a : null;
}

/** Pauses after a word, in the same unit as a letter: a comma is short, a full stop long (fitted to a real minute of Fish narration). */
function pause(word: string): number {
  const w = word.replace(/["'”’)\]]+$/, "");
  const last = w.slice(-1);
  // "Dr." / "Mr." / "St.": an abbreviation, not the end of a sentence.
  if (last === "." && w.length <= 4 && /^[A-Z]/.test(w) && /[a-z]/.test(w)) return 1;
  if (last === "." || last === "!" || last === "?" || last === "…") return 16;
  if (last === ";" || last === ":" || last === "—" || last === "–") return 8;
  if (last === ",") return 5;
  return 0;
}

/** How much speaking time a word takes, in letters: its own length plus the pause after it. */
function weights(text: string, toks: Tok[]): number[] {
  return toks.map((t) => {
    const w = text.slice(t.s, t.e);
    return 0.5 + (w.match(/[\p{L}\p{N}]/gu)?.length ?? 0) + pause(w);
  });
}

/** Total speaking weight of a passage (a measure of how long it takes to say). */
export function speechUnits(text: string): number {
  return weights(text, tokens(text)).reduce((a, b) => a + b, 0);
}

/**
 * Word start times when the voice gave none: the clip's span is shared out by word length
 * and the pauses punctuation brings, with a short lead-in so the first word isn't instant.
 */
export function estimateStarts(text: string, span: number): number[] {
  const toks = tokens(text);
  if (!toks.length) return [];
  const w = weights(text, toks);
  const total = w.reduce((a, b) => a + b, 0);
  const lead = Math.min(0.12, span * 0.02);
  const out: number[] = [];
  let acc = 0;
  for (let i = 0; i < toks.length; i++) {
    out.push(lead + (acc / total) * Math.max(0, span - lead));
    acc += w[i];
  }
  return out;
}

/** The word being said at a time: the last one that has begun (zero-length words are skipped over naturally). */
export function wordAt(starts: number[], t: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}
