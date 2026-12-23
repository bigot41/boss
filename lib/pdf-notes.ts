import type { Block, Note, Run } from "./article";

/**
 * Footnotes and endnotes of a PDF, once its blocks are in reading order (pure, node-importable).
 *
 * pdf-assemble leaves each note marker as a run with no text and `fn: ""`, its label ("1", "*") in `label`.
 * Here each one gets its note, or goes back to being the text it was:
 *  - Symbol footnotes (* † ‡ §): a block that starts with the symbol, on the page of the marker, leaves the flow and
 *    becomes the note. A footnote page that has no marker of its own (the book sets them apart) goes to the latest
 *    marker with that symbol that has no note yet.
 *  - Endnotes: the back "Notes" heading is followed by one group per chapter (a roman numeral, then the title), each
 *    group a numbered list. A marker belongs to the note with its number in its chapter's group. Those blocks stay
 *    in the book, flagged `aside`.
 *  - A chapter whose markers the text layer could not tell from the text (no font sizes, a page read by a vision
 *    model) gets them from the running numbers instead, but only if the whole sequence 1..N turns up, in order.
 */

const text = (rs: Run[]) => rs.map((r) => r.text).join("");
const isHead = (b: Block) => b.type === "h2" || b.type === "h3";
const ROMAN = /^[IVXLCDM]{1,8}$/;
const SYMBOLS = /^[*†‡§]$/;

function roman(s: string): number {
  const v: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let n = 0;
  for (let i = 0; i < s.length; i++) n += v[s[i]] < (v[s[i + 1]] ?? 0) ? -v[s[i]] : v[s[i]];
  return n;
}

/** The text runs between two offsets of their text. */
export function sliceRuns(runs: Run[], from: number, to = Infinity): Run[] {
  const out: Run[] = [];
  let at = 0;
  for (const r of runs) {
    const x = Math.max(from, at);
    const y = Math.min(to, at + r.text.length);
    if (y > x) out.push({ ...r, text: r.text.slice(x - at, y - at) });
    at += r.text.length;
  }
  return out;
}

/** Note text as plain runs: no markers, trimmed at both ends. */
const trimRuns = (runs: Run[]): Run[] => {
  const out = runs.filter((r) => r.text);
  if (out.length) {
    out[0] = { ...out[0], text: out[0].text.trimStart() };
    out[out.length - 1] = { ...out[out.length - 1], text: out[out.length - 1].text.trimEnd() };
  }
  return out.filter((r) => r.text);
};

/** A marker that found no note is the number or symbol it was, set apart by a space. */
const restore = (runs: Run[]): Run[] => runs.map((r) => (r.fn === "" ? { text: ` ${r.label ?? ""}` } : r));

const markersOf = (b: Block) => b.runs.filter((r) => r.fn === "");

export function linkNotes(input: Block[]): { blocks: Block[]; notes: Record<string, Note> } {
  const notes: Record<string, Note> = {};
  let blocks = input.map((b) => (b.runs.some((r) => r.fn === "") ? { ...b, runs: b.runs.map((r) => ({ ...r })) } : b));
  if (!blocks.some((b) => b.runs.some((r) => r.fn !== undefined)) && !blocks.some((b) => /^notes$/i.test(text(b.runs).trim()))) return { blocks, notes };

  /* ---- symbol footnotes ---- */
  const symbolMarks: { run: Run; page: number; taken: boolean }[] = [];
  for (const b of blocks) for (const r of markersOf(b)) if (r.label && SYMBOLS.test(r.label)) symbolMarks.push({ run: r, page: b.page ?? 0, taken: false });
  if (symbolMarks.length) {
    const drop = new Set<Block>();
    let k = 0;
    // First the footnotes that sit on the page of their marker, then the pages of footnotes alone.
    for (const pass of [0, 1]) {
      for (const b of blocks) {
        if (b.type !== "p" || drop.has(b)) continue;
        const t = text(b.runs);
        const heads = [...t.matchAll(/(?:^|\s)([*†‡§])\s+(?=\S)/g)];
        if (!heads.length || heads[0].index !== 0 || new Set(heads.map((h) => h[1])).size !== heads.length) continue;
        const marks = heads.map((h) => {
          const same = symbolMarks.find((m) => !m.taken && m.run.label === h[1] && m.page === (b.page ?? 0));
          if (same || pass === 0) return same;
          const last = [...symbolMarks].reverse().find((m) => !m.taken && m.run.label === h[1] && m.page < (b.page ?? 0));
          return last;
        });
        if (marks.some((m) => !m)) continue;
        heads.forEach((h, i) => {
          const key = `f${++k}`;
          const from = h.index! + h[0].length;
          notes[key] = { label: h[1], runs: trimRuns(sliceRuns(b.runs, from, heads[i + 1]?.index ?? Infinity)) };
          marks[i]!.taken = true;
          marks[i]!.run.fn = key;
        });
        drop.add(b);
      }
    }
    blocks = blocks.filter((b) => !drop.has(b));
  }

  /* ---- endnotes ---- */
  let ns = -1;
  for (let i = blocks.length - 1; i >= 0 && ns < 0; i--)
    if (isHead(blocks[i]) && /^notes$/i.test(text(blocks[i].runs).trim()) && blocks.slice(i + 1, i + 4).some((x) => isHead(x) && ROMAN.test(text(x.runs).trim()))) ns = i;
  const bodyEnd = ns < 0 ? blocks.length : ns;
  if (ns >= 0) {
    let chap = 0;
    let expect = 1;
    let open: string | null = null;
    for (let i = ns; i < blocks.length; i++) {
      const b = blocks[i];
      blocks[i] = { ...b, aside: true };
      if (i === ns) continue;
      const t = text(b.runs).trim();
      if (isHead(b) && ROMAN.test(t)) {
        chap = roman(t);
        expect = 1;
        open = null;
        continue;
      }
      const m = t.match(/^(\d{1,3})\.\s+\S/);
      if (chap && m && +m[1] === expect) {
        const key = `c${chap}-${expect++}`;
        const first = b.runs.find((r) => r.text);
        const runs = b.runs.map((r) => (r === first ? { ...r, text: r.text.replace(/^\s*\d{1,3}\.\s+/, "") } : r));
        notes[key] = { label: m[1], runs: trimRuns(runs) };
        blocks[i] = { ...blocks[i], id: `fnb:${key}` };
        open = key;
      } else if (open) {
        // More of the note before: its next paragraph.
        notes[open] = { ...notes[open], runs: [...notes[open].runs, { text: "\n" }, ...trimRuns(b.runs)] };
      }
    }
  }

  /* ---- digit markers of the body, by chapter ---- */
  const chapters: { v: number; from: number; to: number }[] = [];
  for (let i = 0; i < bodyEnd; i++) {
    const t = isHead(blocks[i]) ? text(blocks[i].runs).trim() : "";
    if (ROMAN.test(t)) chapters.push({ v: roman(t), from: i, to: bodyEnd });
  }
  chapters.forEach((c, i) => (c.to = chapters[i + 1]?.from ?? bodyEnd));
  const linked = new Map<number, number>();
  for (const c of chapters)
    for (let i = c.from; i < c.to; i++)
      for (const r of markersOf(blocks[i])) {
        const key = `c${c.v}-${r.label}`;
        if (r.label && /^\d+$/.test(r.label) && notes[key]) {
          r.fn = key;
          linked.set(c.v, (linked.get(c.v) ?? 0) + 1);
        }
      }

  /* ---- the running numbers, for chapters that had no markers of their own ---- */
  for (const c of chapters) {
    const n = Object.keys(notes).filter((k) => k.startsWith(`c${c.v}-`)).length;
    if (!n || linked.get(c.v)) continue;
    const plan: { bi: number; ri: number; at: number; len: number; n: number }[] = [];
    let want = 1;
    for (let i = c.from; i < c.to && want <= n; i++) {
      if (blocks[i].type !== "p" && blocks[i].type !== "li") continue;
      blocks[i].runs.forEach((r, ri) => {
        let pos = 0;
        while (want <= n) {
          const re = new RegExp(`(?<=[\\p{L}\\p{M}.,;:!?'’”"»)])\\s?${want}(?=\\s+[\\p{L}'‘“"(]|\\s*$)(?!\\d)`, "gu");
          re.lastIndex = pos;
          const m = re.exec(r.text);
          if (!m) break;
          pos = m.index + m[0].length;
          // After "No.", "Number", "page" and the like it is a number, not a note.
          if (/\b(?:no|number|chapter|page|pp?|vol|book|act|scene|article|year|room|cell)\.?\s?$/i.test(r.text.slice(0, m.index + (m[0].startsWith(" ") ? 1 : 0)))) continue;
          plan.push({ bi: i, ri, at: m.index, len: m[0].length, n: want++ });
        }
      });
    }
    if (plan.length !== n) continue;
    for (const p of plan.reverse()) {
      const b = blocks[p.bi];
      const r = b.runs[p.ri];
      const key = `c${c.v}-${p.n}`;
      const before = r.text.slice(0, p.at);
      const after = r.text.slice(p.at + p.len);
      blocks[p.bi] = { ...b, runs: [...b.runs.slice(0, p.ri), ...(before ? [{ ...r, text: before }] : []), { text: "", fn: key, label: String(p.n) }, ...(after ? [{ ...r, text: after }] : []), ...b.runs.slice(p.ri + 1)] };
    }
    linked.set(c.v, n);
  }

  /* ---- what is left over is text again ---- */
  blocks = blocks.map((b) => (b.runs.some((r) => r.fn === "") ? { ...b, runs: restore(b.runs) } : b));
  return { blocks, notes };
}

/** Gives each note the final id of its block (pdf.ts numbers blocks after assembly), and drops notes nothing points at. */
export function bindNotes(notes: Record<string, Note>, blocks: Block[], ids: Map<string, string>): Record<string, Note> | undefined {
  const used = new Set<string>();
  for (const b of blocks) for (const r of b.runs) if (r.fn) used.add(r.fn);
  const out: Record<string, Note> = {};
  for (const [k, n] of Object.entries(notes)) {
    if (!used.has(k)) continue;
    out[k] = ids.has(k) ? { ...n, block: ids.get(k) } : n;
  }
  return used.size ? out : undefined;
}
