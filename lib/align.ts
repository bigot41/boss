/**
 * Word times from the sound itself, for voices that give none (long Fish clips).
 *
 * The voice pauses at full stops, paragraph breaks and most commas. We find the quiet stretches in the
 * audio, then line the text's punctuation up with them (a small dynamic-programming match that prefers a
 * steady speaking pace). Each sentence then starts where its pause really ends, so the lit sentence can't
 * drift a sentence ahead or behind; words inside a stretch are shared out by length.
 *
 * Pure (no DOM): the player hands in a loudness track, one value per 10 ms frame, in dB.
 */
import { tokens } from "./words.ts";

export const FRAME = 0.01;

/** Loudness per 10 ms frame (dB) from raw samples. */
export function loudness(samples: Float32Array, rate: number): Float32Array {
  const f = Math.max(1, Math.round(rate * FRAME));
  const out = new Float32Array(Math.floor(samples.length / f));
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    for (let j = i * f, e = j + f; j < e; j++) s += samples[j] * samples[j];
    out[i] = 10 * Math.log10(s / f + 1e-10);
  }
  return out;
}

type Pause = { a: number; b: number }; // seconds: quiet from a to b

/** Quiet stretches of at least `min` seconds, below a level set from the clip's own loudness. */
export function pauses(env: Float32Array, min = 0.1): Pause[] {
  if (!env.length) return [];
  const sorted = Float32Array.from(env).sort();
  const mid = sorted[sorted.length >> 1];
  const thr = Math.min(-35, mid - 18);
  const out: Pause[] = [];
  let st = -1;
  for (let i = 0; i <= env.length; i++) {
    const q = i < env.length && env[i] < thr;
    if (q && st < 0) st = i;
    if (!q && st >= 0) {
      if ((i - st) * FRAME >= min) out.push({ a: st * FRAME, b: i * FRAME });
      st = -1;
    }
  }
  return out;
}

/** Word starts inside one stretch of speech (a to b seconds, no long pause in it), shared out by length. */
function wordsIn(a: number, b: number, ww: number[]): number[] {
  const tot = ww.reduce((x, y) => x + y, 0) || 1;
  const o: number[] = [];
  let acc = 0;
  for (const x of ww) {
    o.push(a + ((b - a) * acc) / tot);
    acc += x;
  }
  return o;
}

const letters = (w: string) => w.match(/[\p{L}\p{N}]/gu)?.length ?? 0;

/** How sure we are the voice stops after this word: a paragraph or sentence end almost always, a comma often. */
function stopAfter(text: string, w: string, gap: string): number {
  if (gap.includes("\n")) return 6;
  const c = w.replace(/["'”’)\]]+$/, "");
  const last = c.slice(-1);
  if (last === "." && c.length <= 4 && /^[A-Z]/.test(c) && /[a-z]/.test(c)) return 0;
  if (".!?…".includes(last) && last) return 4;
  if (";:—–".includes(last) && last) return 1.5;
  if (last === ",") return 0.6;
  return 0;
}

/**
 * Word start times for `text` read in the audio whose loudness is `env`. Null when the audio doesn't
 * look like this text read aloud (too few pauses to trust), so the caller keeps its estimate.
 *
 * `partial`: the audio is only the start of the reading (a clip still arriving). Its end is free, and
 * `partial.rate` (seconds per character, from earlier clips) gives the first guess at the pace. Words past
 * the last pause heard are placed at that pace.
 */
export function alignByPauses(text: string, env: Float32Array, partial?: { rate: number }): number[] | null {
  const toks = tokens(text);
  if (toks.length < 4) return null;
  const all = pauses(env);
  const span = env.length * FRAME;
  // Speech runs from the first loud frame to the last; quiet at either end isn't a pause between words.
  const lead = all.length && all[0].a < 0.05 ? all[0].b : 0;
  const tail = all.length && all[all.length - 1].b > span - 0.05 ? all[all.length - 1].a : span;
  const ps = all.filter((p) => p.a > lead + 0.05 && p.b < tail - 0.05);
  // Word weights (letters) and the places the voice may stop.
  const w = toks.map((t) => 0.5 + letters(text.slice(t.s, t.e)));
  const cum = [0];
  for (const x of w) cum.push(cum[cum.length - 1] + x);
  const bs: { i: number; s: number }[] = []; // stop after token i
  for (let i = 0; i < toks.length - 1; i++) {
    const s = stopAfter(text, text.slice(toks[i].s, toks[i].e), text.slice(toks[i].e, toks[i + 1].s));
    if (s > 0) bs.push({ i, s });
  }
  const m = bs.length;
  const n = ps.length;
  if (m < 2 || n < (partial ? 3 : Math.min(3, m))) return null;
  const quiet = ps.reduce((a, p) => a + p.b - p.a, 0);

  // Nodes: 0 = start, 1..m = stops, m+1 = end. Pauses: 0 = start (lead), 1..n, n+1 = end (tail).
  const bw = (k: number) => (k === 0 ? 0 : k === m + 1 ? cum[toks.length] : cum[bs[k - 1].i + 1]);
  const pEnd = (j: number) => (j === 0 ? lead : ps[j - 1].b);
  const pStart = (j: number) => (j === n + 1 ? tail : ps[j - 1].a);
  const sk = [0];
  for (let k = 1; k <= m; k++) sk.push(sk[k - 1] + bs[k - 1].s);
  const sp = [0];
  for (let j = 1; j <= n; j++) sp.push(sp[j - 1] + Math.min(6, (ps[j - 1].b - ps[j - 1].a) * 8));
  const WIN = 10;
  const INF = 1e18;

  /** The cheapest run of (stop, pause) matches at a pace of r0 seconds per unit of weight. */
  const match = (r0: number): [number, number][] | null => {
    const best: Float64Array[] = [];
    const from: Int32Array[] = [];
    for (let k = 0; k <= m + 1; k++) {
      best.push(new Float64Array(n + 2).fill(INF));
      from.push(new Int32Array(n + 2).fill(-1));
    }
    best[0][0] = 0;
    for (let k = 0; k <= m; k++) {
      for (let j = 0; j <= n; j++) {
        const c0 = best[k][j];
        if (c0 >= INF) continue;
        const t0 = pEnd(j);
        const w0 = bw(k);
        for (let k2 = k + 1; k2 <= Math.min(partial ? m : m + 1, k + WIN); k2++) {
          const dw = bw(k2) - w0;
          const skS = (k2 <= m ? sk[k2 - 1] : sk[m]) - sk[k];
          for (let j2 = j + 1; j2 <= Math.min(partial ? n : n + 1, j + WIN); j2++) {
            if ((k2 === m + 1) !== (j2 === n + 1)) continue;
            const dt = pStart(j2) - t0;
            if (dt <= 0.05) continue;
            const dev = Math.log(dt / (dw * r0));
            const skP = (j2 <= n ? sp[j2 - 1] : sp[n]) - sp[j];
            const c = c0 + 6 * dev * dev * Math.min(3, Math.sqrt(dw / 20)) + skS + skP;
            if (c < best[k2][j2]) {
              best[k2][j2] = c;
              from[k2][j2] = k * (n + 2) + j;
            }
          }
        }
      }
    }
    // Whole clip: it ends at the end. Partial: end at any match, skipping the pauses after it.
    let ek = m + 1;
    let ej = n + 1;
    if (partial) {
      let c = INF;
      for (let k = 1; k <= m; k++)
        for (let j = 1; j <= n; j++) {
          const v = best[k][j] + sp[n] - sp[j];
          if (v < c) [c, ek, ej] = [v, k, j];
        }
      if (c >= INF) return null;
    } else if (best[ek][ej] >= INF) return null;
    const pairs: [number, number][] = [];
    for (let k = ek, j = ej; ; ) {
      pairs.push([k, j]);
      const f = from[k][j];
      if (f < 0) break;
      k = Math.floor(f / (n + 2));
      j = f % (n + 2);
    }
    pairs.reverse();
    return pairs[0][0] === 0 && pairs[0][1] === 0 ? pairs : null;
  };

  let pairs: [number, number][] | null;
  if (!partial) pairs = match((tail - lead - quiet) / cum[toks.length]);
  else {
    // First guess at the pace from earlier clips (speech is ~80% of a reading), then again at the pace just found.
    pairs = match((partial.rate * text.length * 0.8) / cum[toks.length]);
    if (pairs && pairs.length > 2) {
      const [k, j] = pairs[pairs.length - 1];
      const talk = pStart(j) - lead - ps.slice(0, j - 1).reduce((a, p) => a + p.b - p.a, 0);
      if (talk > 1) pairs = match(talk / bw(k)) ?? pairs;
    }
  }
  if (!pairs) return null;
  const [lastK, lastJ] = pairs[pairs.length - 1];
  // Too few sentence ends found a pause: this audio and text don't agree, keep the estimate.
  const upTo = lastK > m ? toks.length : bs[lastK - 1].i + 1;
  const sentences = bs.filter((b) => b.s >= 4 && b.i < upTo - 1).length;
  const matchedSentences = pairs.filter(([k]) => k > 0 && k <= m && bs[k - 1].s >= 4).length;
  if (sentences >= 3 && matchedSentences < sentences * 0.6) return null;

  // Between two matched pauses, share the speaking time out by word weight (plus a little for skipped commas).
  const extra = (i: number) => (i + 1 < toks.length ? stopAfter(text, text.slice(toks[i].s, toks[i].e), text.slice(toks[i].e, toks[i + 1].s)) * 1.5 : 0);
  const out = new Array<number>(toks.length).fill(0);
  for (let p = 0; p + 1 < pairs.length; p++) {
    const [k, j] = pairs[p];
    const [k2, j2] = pairs[p + 1];
    const i0 = k === 0 ? 0 : bs[k - 1].i + 1;
    const i1 = k2 === m + 1 ? toks.length : bs[k2 - 1].i + 1;
    const ww: number[] = [];
    for (let i = i0; i < i1; i++) ww.push(w[i] + (i + 1 < i1 ? extra(i) : 0));
    const st = wordsIn(pEnd(j), pStart(j2), ww);
    for (let i = i0; i < i1; i++) out[i] = Math.max(0, st[i - i0] - 0.03);
  }
  if (upTo < toks.length) {
    // Not heard yet: on from the last pause at the pace so far.
    const k = pairs.length > 1 ? pairs[pairs.length - 1][0] : 0;
    const talk = pStart(lastJ) - lead - ps.slice(0, lastJ - 1).reduce((a, p) => a + p.b - p.a, 0);
    const r = talk > 1 && bw(k) > 0 ? talk / bw(k) : (partial!.rate * text.length * 0.8) / cum[toks.length];
    let t = pEnd(lastJ);
    for (let i = upTo; i < toks.length; i++) {
      out[i] = Math.max(0, t - 0.03);
      t += (w[i] + extra(i)) * r;
    }
  }
  for (let i = 1; i < out.length; i++) if (out[i] < out[i - 1]) out[i] = out[i - 1];
  return out;
}
