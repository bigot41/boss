/** What a book is called, when all we were given is a file name. No imports: used on both sides, and tested on its own. */

type Named = { title: string; author?: string; source?: string; origin?: string };

const FILE = /\.(pdf|epub|docx?|txt|md|markdown|html?)$/i;
const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * The author, and the title without the author stuck on its end, from what the cover's art director
 * worked out ("X-Book"). A name the book already has is never replaced, and a title only ever loses its tail.
 */
export function nameFrom(x: Named, header: string | null): { title?: string; author?: string } {
  if (x.author || !header) return {};
  let d: { title?: unknown; author?: unknown };
  try {
    d = JSON.parse(decodeURIComponent(header));
  } catch {
    return {};
  }
  const author = typeof d.author === "string" ? d.author.trim() : "";
  if (!author) return {};
  const mine = x.title.trim().split(/\s+/);
  const last = words(author).at(-1);
  // "Augustus John Edward Williams" is Augustus; "The Foundation Trilogy Isaac Asimov" is all but the name.
  const proper = typeof d.title === "string" ? words(d.title) : [];
  const starts = proper.length > 0 && proper.length < mine.length && proper.every((w, i) => words(mine[i]).join("") === w);
  const named = words(author).length;
  const tail = words(mine.slice(-named).join(" ")).join(" ") === words(author).join(" ");
  const keep = words(mine.at(-1) ?? "").join("") !== last ? 0 : tail && mine.length > named ? mine.length - named : starts && mine.length - proper.length <= 4 ? proper.length : 0;
  return keep ? { author, title: mine.slice(0, keep).join(" ").replace(/[\s,;:\u2013\u2014-]+$/, "") } : { author };
}

/** Who wrote it, or failing that the site it came from. A file's name is neither, so then nothing. */
export function bylineOf(x: Named): string {
  if (x.author) return x.author;
  const src = x.source?.split(",")[0].trim();
  if (src && !FILE.test(src)) return src.replace(/^www\./, "").replace(/\.(com|org|net|io|ai|dev|co|edu|blog|app)(\.[a-z]{2})?$/i, "");
  return x.origin === "paste" ? "Pasted text" : "";
}
