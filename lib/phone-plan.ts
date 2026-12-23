/** Decisions about space on the phone. No browser calls here, so they can be tested. */

export type Tally = Record<string, { clips: number; bytes: number }>;

export const MB = 1_048_576;
export const LIMITS = [500, 1000, 2000, 5000] as const;

export const audioBytes = (t: Tally) => Object.values(t).reduce((n, x) => n + x.bytes, 0);

/** Which books' audio to clear, first to last, until `need` bytes are free. Audio only: texts and notes are never on this list. */
export function clearOrder(tally: Tally, need: number, opts: { readAt: (book: string) => number; backed: (book: string) => boolean; keep?: string | null }): string[] {
  const books = Object.keys(tally)
    .filter((b) => b !== opts.keep && tally[b].bytes > 0)
    // Safe in Drive first, then the one left alone the longest.
    .sort((a, b) => Number(opts.backed(b)) - Number(opts.backed(a)) || opts.readAt(a) - opts.readAt(b));
  if (opts.keep && tally[opts.keep]?.bytes) books.push(opts.keep);
  const out: string[] = [];
  let freed = 0;
  for (const b of books) {
    if (freed >= need) break;
    out.push(b);
    freed += tally[b].bytes;
  }
  return out;
}

/** May big files (covers, audio) come down on this connection? Phones that don't say what they are on count as Wi-Fi. */
export function bigFilesOk(net: { online: boolean; type?: string; saveData?: boolean }, wifiOnly: boolean): boolean {
  if (!net.online || net.saveData) return false;
  return !wifiOnly || net.type !== "cellular";
}

/** The voice to fetch for a book: the one picked for it, else the one with the most clips in Drive. */
export function voiceIn(keys: Iterable<string>, picked: string | null): string | null {
  const n = new Map<string, number>();
  for (const k of keys) {
    const v = k.split("|")[1];
    if (v) n.set(v, (n.get(v) ?? 0) + 1);
  }
  if (picked && n.has(picked)) return picked;
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

export function sizeText(bytes: number): string {
  const mb = bytes / MB;
  if (mb >= 1000) return `${(mb / 1000).toFixed(1)} GB`;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}
